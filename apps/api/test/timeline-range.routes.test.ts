import { createServer, type Server as HttpServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import type { Server as SocketIOServer } from "socket.io";
import { SOCKET_EVENTS, type CardEventPayload } from "@cardsystem/shared";
import { createApp } from "../src/app";
import { initRealtime } from "../src/realtime";
import { prisma } from "../src/db";
import { makeConfig } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedCard, seedList, seedWorkspace, seedWorkspaceMember } from "./helpers/seed";
import { SESSION_COOKIE_NAME } from "../src/auth/cookies";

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

const cookie = (token: string): string => `${SESSION_COOKIE_NAME}=${token}`;
const DAY = 86_400_000;

function dayIso(offsetDays: number): string {
  const target = new Date(Date.now() + offsetDays * DAY);
  return new Date(`${target.toISOString().slice(0, 10)}T00:00:00.000Z`).toISOString();
}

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

function nextEvent<T>(socket: Socket, event: string, timeoutMs = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function expectNoEvent(socket: Socket, event: string, ms = 300): Promise<void> {
  return new Promise((resolve, reject) => {
    const handler = (): void => {
      clearTimeout(timer);
      reject(new Error(`unexpected ${event}`));
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, ms);
    socket.once(event, handler);
  });
}

interface Fx {
  ownerCookie: string;
  viewerCookie: string;
  boardId: string;
  cardId: string;
}

async function fixture(email: string): Promise<Fx> {
  const owner = await createActor(email, "Owner Alpha");
  const viewer = await createActor(`viewer-${email}`, "Viewer Gamma");
  const ws = await seedWorkspace(owner.user.id);
  await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  await prisma.boardMember.create({
    data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
  });
  const list = await seedList(board.id, "Backlog", "a0");
  const card = await seedCard(list.id, "Span", "a0");
  return {
    ownerCookie: cookie(owner.token),
    viewerCookie: cookie(viewer.token),
    boardId: board.id,
    cardId: card.id,
  };
}

describe("timeline range updates", () => {
  it("sets a start/due range and returns it in the board snapshot", async () => {
    const fx = await fixture("timeline-set@example.test");
    const start = dayIso(-1);
    const due = dayIso(4);

    const res = await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: start, dueDate: due })
      .expect(200);
    expect(res.body.card.startDate).toBe(start);
    expect(res.body.card.dueDate).toBe(due);

    const snapshot = await request(baseUrl)
      .get(`/api/boards/${fx.boardId}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    const card = snapshot.body.lists[0].cards[0];
    expect([card.startDate, card.dueDate]).toEqual([start, due]);
  });

  it("shifts a whole range (both dates move together)", async () => {
    const fx = await fixture("timeline-shift@example.test");
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: dayIso(0), dueDate: dayIso(3) })
      .expect(200);

    const shifted = await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: dayIso(7), dueDate: dayIso(10) })
      .expect(200);

    const start = new Date(shifted.body.card.startDate).getTime();
    const due = new Date(shifted.body.card.dueDate).getTime();
    expect(due - start).toBe(3 * DAY);
    expect(shifted.body.card.startDate).toBe(dayIso(7));
  });

  it("falls back to a single-day span when only one date remains", async () => {
    const fx = await fixture("timeline-single@example.test");
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: dayIso(-2), dueDate: dayIso(2) })
      .expect(200);

    const res = await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: null })
      .expect(200);
    expect(res.body.card.startDate).toBeNull();
    expect(res.body.card.dueDate).toBe(dayIso(2));
  });

  it("accepts an equal start and due date", async () => {
    const fx = await fixture("timeline-equal@example.test");
    const day = dayIso(1);
    const res = await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: day, dueDate: day })
      .expect(200);
    expect(res.body.card.startDate).toBe(res.body.card.dueDate);
  });

  it("rejects an inverted range with 400 and leaves the card untouched", async () => {
    const fx = await fixture("timeline-inverted@example.test");

    const both = await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: dayIso(5), dueDate: dayIso(1) })
      .expect(400);
    expect(both.body.error).toBe("invalid_date_range");

    // A partial patch that would invert the existing span is rejected too.
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: dayIso(3), dueDate: dayIso(6) })
      .expect(200);

    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ dueDate: dayIso(1) })
      .expect(400);

    const stored = await prisma.card.findUniqueOrThrow({ where: { id: fx.cardId } });
    expect(stored.dueDate?.toISOString()).toBe(dayIso(6));
  });

  it("blocks a VIEWER from range updates and audits the denial", async () => {
    const fx = await fixture("timeline-viewer@example.test");

    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.viewerCookie)
      .send({ startDate: dayIso(0), dueDate: dayIso(2) })
      .expect(403);

    const stored = await prisma.card.findUniqueOrThrow({ where: { id: fx.cardId } });
    expect(stored.startDate).toBeNull();
    expect(stored.dueDate).toBeNull();

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(denied.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "card.update" });
  });

  it("records activity and structural-only audit metadata for a range update", async () => {
    const fx = await fixture("timeline-audit@example.test");
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: dayIso(0), dueDate: dayIso(2) })
      .expect(200);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "CARD_UPDATE" } });
    const metadata = audit.metadataJson as Record<string, unknown>;
    expect(Object.keys(metadata).sort()).toEqual(["archived", "boardId", "history", "listId"]);
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain("Span");
    expect(serialized).not.toContain(dayIso(0));

    expect(await prisma.activityLog.count({ where: { verb: "card.updated" } })).toBe(1);
  });
});

describe("timeline realtime", () => {
  it("broadcasts card.updated after a range change commits", async () => {
    const fx = await fixture("timeline-realtime@example.test");
    const socket = await connect(fx.ownerCookie);
    await new Promise((resolve) =>
      socket.emit(SOCKET_EVENTS.boardJoin, { boardId: fx.boardId }, resolve),
    );

    const updated = nextEvent<CardEventPayload>(socket, SOCKET_EVENTS.cardUpdated);
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: dayIso(0), dueDate: dayIso(2) })
      .expect(200);

    const payload = await updated;
    expect(payload.card.id).toBe(fx.cardId);
    expect(payload.card.startDate).toBe(dayIso(0));
    expect(payload.card.dueDate).toBe(dayIso(2));

    // A rejected range emits nothing.
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: dayIso(9), dueDate: dayIso(1) })
      .expect(400);
    await expectNoEvent(socket, SOCKET_EVENTS.cardUpdated);

    socket.disconnect();
  });
});
