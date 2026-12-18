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
  listId: string;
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
  const card = await seedCard(list.id, "Schedulable", "a0");
  return {
    ownerCookie: cookie(owner.token),
    viewerCookie: cookie(viewer.token),
    boardId: board.id,
    listId: list.id,
    cardId: card.id,
  };
}

const DAY = 86_400_000;

describe("calendar rescheduling", () => {
  it("sets a due date and reflects it in the filtered board snapshot", async () => {
    const fx = await fixture("calendar-set@example.test");
    const target = new Date(Date.now() + 3 * DAY);
    const iso = new Date(`${target.toISOString().slice(0, 10)}T00:00:00.000Z`).toISOString();

    const res = await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ dueDate: iso })
      .expect(200);
    expect(res.body.card.dueDate).toBe(iso);

    // The calendar plots cards from the (filtered) snapshot.
    const snapshot = await request(baseUrl)
      .get(`/api/boards/${fx.boardId}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    const card = snapshot.body.lists[0].cards[0];
    expect(card.dueDate).toBe(iso);
    expect(card.dueDate.slice(0, 10)).toBe(iso.slice(0, 10));

    // Rescheduling records activity and audits without dates or titles.
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { verb: "card.updated" } });
    expect(activity.cardId).toBe(fx.cardId);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "CARD_UPDATE" } });
    expect(Object.keys(audit.metadataJson as Record<string, unknown>).sort()).toEqual([
      "archived",
      "boardId",
      "history",
      "listId",
    ]);
    expect(JSON.stringify(audit.metadataJson)).not.toContain("Schedulable");
  });

  it("moves a card between due-date buckets and back to the undated set", async () => {
    const fx = await fixture("calendar-buckets@example.test");
    const overdueIso = new Date(Date.now() - 2 * DAY).toISOString();

    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ dueDate: overdueIso })
      .expect(200);

    const overdue = await request(baseUrl)
      .get(`/api/boards/${fx.boardId}?dueFilter=overdue`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    expect(overdue.body.lists[0].cards).toHaveLength(1);

    // Clearing the date returns the card to the undated set.
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ dueDate: null })
      .expect(200);

    const undated = await request(baseUrl)
      .get(`/api/boards/${fx.boardId}?dueFilter=no_due_date`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    expect(undated.body.lists[0].cards).toHaveLength(1);

    const overdueAfter = await request(baseUrl)
      .get(`/api/boards/${fx.boardId}?dueFilter=overdue`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    expect(overdueAfter.body.lists[0].cards).toHaveLength(0);
  });

  it("supports a start date alongside the due date and leaves other cards untouched", async () => {
    const fx = await fixture("calendar-range@example.test");
    const other = await seedCard(fx.listId, "Untouched", "a1");
    const startIso = new Date(Date.now() - 1 * DAY).toISOString();
    const dueIso = new Date(Date.now() + 4 * DAY).toISOString();

    const res = await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: startIso, dueDate: dueIso })
      .expect(200);
    expect(res.body.card.startDate).toBe(startIso);
    expect(res.body.card.dueDate).toBe(dueIso);

    const untouched = await prisma.card.findUniqueOrThrow({ where: { id: other.id } });
    expect(untouched.dueDate).toBeNull();
    expect(untouched.startDate).toBeNull();
  });

  it("rejects an invalid date payload with 400", async () => {
    const fx = await fixture("calendar-invalid@example.test");
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ dueDate: "not-a-date" })
      .expect(400);
  });

  it("blocks a VIEWER from rescheduling and audits the denial", async () => {
    const fx = await fixture("calendar-viewer@example.test");
    const iso = new Date(Date.now() + DAY).toISOString();

    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.viewerCookie)
      .send({ dueDate: iso })
      .expect(403);

    const stored = await prisma.card.findUniqueOrThrow({ where: { id: fx.cardId } });
    expect(stored.dueDate).toBeNull();

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(denied.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "card.update" });
  });

  it("blocks non-members from rescheduling", async () => {
    const fx = await fixture("calendar-outsider@example.test");
    const outsider = await createActor("calendar-outsider-2@example.test", "Outside Person");

    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", cookie(outsider.token))
      .send({ dueDate: new Date().toISOString() })
      .expect(403);
  });
});

describe("calendar realtime", () => {
  it("broadcasts card.updated after a reschedule commits, and nothing for a denied one", async () => {
    const fx = await fixture("calendar-realtime@example.test");
    const socket = await connect(fx.ownerCookie);
    await new Promise((resolve) =>
      socket.emit(SOCKET_EVENTS.boardJoin, { boardId: fx.boardId }, resolve),
    );

    const iso = new Date(`${new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10)}T00:00:00.000Z`)
      .toISOString();
    const updated = nextEvent<CardEventPayload>(socket, SOCKET_EVENTS.cardUpdated);
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ dueDate: iso })
      .expect(200);

    const payload = await updated;
    expect(payload.card.id).toBe(fx.cardId);
    expect(payload.card.dueDate).toBe(iso);

    // A denied reschedule emits nothing.
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.viewerCookie)
      .send({ dueDate: null })
      .expect(403);
    await expectNoEvent(socket, SOCKET_EVENTS.cardUpdated);

    socket.disconnect();
  });
});
