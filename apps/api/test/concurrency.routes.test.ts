import { createServer, type Server as HttpServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import type { Server as SocketIOServer } from "socket.io";
import { SOCKET_EVENTS } from "@cardsystem/shared";
import { createApp } from "../src/app";
import { initRealtime } from "../src/realtime";
import { prisma } from "../src/db";
import { makeConfig } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedCard, seedList, seedWorkspace, seedWorkspaceMember } from "./helpers/seed";
import { SESSION_COOKIE_NAME } from "../src/auth/cookies";

/**
 * Deterministic concurrency / race suite.
 *
 * Fires parallel HTTP + Socket.IO bursts against the real Postgres-backed app to
 * prove rank assignment stays unique (no duplicate/corrupted fractional ranks,
 * no 500s) and that disconnect/reconnect resync catches up after missed events.
 */

let httpServer: HttpServer;
let socketServer: SocketIOServer;
let baseUrl: string;

beforeAll(async () => {
  const config = makeConfig({ NODE_ENV: "test", CORS_ORIGIN: "" });
  const app = createApp(config);
  httpServer = createServer(app);
  socketServer = initRealtime(httpServer, config);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
  const address = httpServer.address();
  const port = typeof address === "object" && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  socketServer.close();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase();
});

function connect(cookieHeader: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl, {
      path: "/socket.io",
      transports: ["websocket"],
      reconnection: false,
      extraHeaders: { Cookie: cookieHeader },
    });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (err) => reject(err));
  });
}

async function fixture(email: string) {
  const owner = await createActor(email, "Owner");
  const member = await createActor(`member-${email}`, "Member");
  const ws = await seedWorkspace(owner.user.id);
  await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  const source = await seedList(board.id, "Source", "a0");
  const target = await seedList(board.id, "Target", "a1");
  return { owner, member, board, source, target };
}

describe("parallel card moves into one list", () => {
  it("keeps ranks unique and never 500s", async () => {
    const fx = await fixture("conc-move@example.test");
    const cards = await Promise.all(
      Array.from({ length: 12 }, (_, index) => seedCard(fx.source.id, `C${index}`, `a${index}`)),
    );

    const responses = await Promise.all(
      cards.map((card) =>
        request(baseUrl)
          .patch(`/api/cards/${card.id}/move`)
          .set("Cookie", fx.member.cookie)
          .send({ targetListId: fx.target.id }),
      ),
    );

    expect(responses.every((res) => res.status === 200)).toBe(true);

    const moved = await prisma.card.findMany({ where: { listId: fx.target.id } });
    expect(moved).toHaveLength(12);
    const ranks = moved.map((card) => card.rank);
    expect(new Set(ranks).size).toBe(ranks.length);
  });
});

describe("parallel card creation", () => {
  it("assigns unique ranks to simultaneous creates", async () => {
    const fx = await fixture("conc-create@example.test");
    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        request(baseUrl)
          .post(`/api/lists/${fx.source.id}/cards`)
          .set("Cookie", fx.member.cookie)
          .send({ title: `New ${index}` }),
      ),
    );
    expect(responses.every((res) => res.status === 201)).toBe(true);

    const cards = await prisma.card.findMany({ where: { listId: fx.source.id } });
    expect(cards).toHaveLength(12);
    const ranks = cards.map((card) => card.rank);
    expect(new Set(ranks).size).toBe(ranks.length);
  });
});

describe("parallel checklist toggles and metadata edits", () => {
  it("handles concurrent done-state and card edits without conflict", async () => {
    const fx = await fixture("conc-checklist@example.test");
    const card = await seedCard(fx.source.id, "Task", "a0");
    const checklist = await prisma.checklist.create({
      data: { cardId: card.id, title: "Steps", rank: "a0" },
    });
    const items = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        prisma.checklistItem.create({
          data: { checklistId: checklist.id, content: `Step ${index}`, rank: `a${index}` },
        }),
      ),
    );

    const toggles = items.map((item) =>
      request(baseUrl)
        .patch(`/api/checklist-items/${item.id}`)
        .set("Cookie", fx.member.cookie)
        .send({ isDone: true }),
    );
    const edits = Array.from({ length: 4 }, (_, index) =>
      request(baseUrl)
        .patch(`/api/cards/${card.id}`)
        .set("Cookie", fx.member.cookie)
        .send({ description: `edit ${index}` }),
    );

    const responses = await Promise.all([...toggles, ...edits]);
    expect(responses.every((res) => res.status === 200)).toBe(true);

    const done = await prisma.checklistItem.count({ where: { checklistId: checklist.id, isDone: true } });
    expect(done).toBe(8);
  });
});

describe("duplicate-submit bursts", () => {
  it("does not corrupt rank ordering when the same list is created repeatedly", async () => {
    const fx = await fixture("conc-double@example.test");
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        request(baseUrl)
          .post(`/api/boards/${fx.board.id}/lists`)
          .set("Cookie", fx.member.cookie)
          .send({ name: `Dup ${index}` }),
      ),
    );
    expect(responses.every((res) => res.status === 201)).toBe(true);

    const lists = await prisma.list.findMany({ where: { boardId: fx.board.id, archivedAt: null } });
    const ranks = lists.map((list) => list.rank);
    expect(new Set(ranks).size).toBe(ranks.length);
  });
});

describe("rate limiting under burst", () => {
  it("returns 429 once the bucket is exhausted", async () => {
    const app = createApp(
      makeConfig({
        NODE_ENV: "test",
        CORS_ORIGIN: "",
        RATE_LIMIT_ENABLED: "true",
        AUTH_RATE_LIMIT_MAX: "3",
        AUTH_RATE_LIMIT_WINDOW_SECONDS: "300",
      }),
    );
    const statuses = await Promise.all(
      Array.from({ length: 8 }, () =>
        request(app).post("/api/auth/login").send({ email: "nobody@example.test", password: "x".repeat(12) }),
      ),
    );
    const codes = statuses.map((res) => res.status);
    expect(codes).toContain(429);
    expect(codes.filter((code) => code === 429).length).toBeGreaterThanOrEqual(1);
  });
});

describe("socket disconnect / reconnect resync", () => {
  it("catches up on missed mutations after reconnecting", async () => {
    const fx = await fixture("conc-resync@example.test");
    const cookie = `${SESSION_COOKIE_NAME}=`;
    void cookie;

    const socket = await connect(fx.owner.cookie);
    await new Promise((resolve) =>
      socket.emit(SOCKET_EVENTS.boardJoin, { boardId: fx.board.id }, resolve),
    );
    // Client goes away; mutations happen while it is disconnected.
    socket.disconnect();

    await request(baseUrl)
      .post(`/api/lists/${fx.source.id}/cards`)
      .set("Cookie", fx.member.cookie)
      .send({ title: "Created while offline" })
      .expect(201);

    // On reconnect the client re-joins and refetches the snapshot.
    const reconnected = await connect(fx.owner.cookie);
    await new Promise((resolve) =>
      reconnected.emit(SOCKET_EVENTS.boardJoin, { boardId: fx.board.id }, resolve),
    );
    const board = await request(baseUrl)
      .get(`/api/boards/${fx.board.id}`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);
    const titles = board.body.lists.flatMap((list: { cards: Array<{ title: string }> }) =>
      list.cards.map((card) => card.title),
    );
    expect(titles).toContain("Created while offline");
    reconnected.disconnect();
  });
});
