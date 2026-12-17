import { createServer, type Server as HttpServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import type { Server as SocketIOServer } from "socket.io";
import { SOCKET_EVENTS, type NotificationEventPayload } from "@cardsystem/shared";
import { createApp } from "../src/app";
import { initRealtime } from "../src/realtime";
import { prisma } from "../src/db";
import { makeApp, makeConfig } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedList, seedWorkspace, seedWorkspaceMember } from "./helpers/seed";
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

function expectNoEvent(socket: Socket, event: string, ms = 350): Promise<void> {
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
  ownerUserId: string;
  memberCookie: string;
  memberUserId: string;
  boardId: string;
  listId: string;
  cardId: string;
}

async function fixture(email: string): Promise<Fx> {
  const owner = await createActor(email, "Owner Alpha");
  const member = await createActor(`member-${email}`, "Member Beta");
  const ws = await seedWorkspace(owner.user.id);
  await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  const list = await seedList(board.id, "Backlog", "a0");
  const created = await request(baseUrl)
    .post(`/api/lists/${list.id}/cards`)
    .set("Cookie", cookie(owner.token))
    .send({ title: "Task" })
    .expect(201);

  return {
    ownerCookie: cookie(owner.token),
    ownerUserId: owner.user.id,
    memberCookie: cookie(member.token),
    memberUserId: member.user.id,
    boardId: board.id,
    listId: list.id,
    cardId: created.body.card.id,
  };
}

describe("mention candidates", () => {
  it("requires authentication and board access", async () => {
    const fx = await fixture("mention-access@example.test");
    await request(makeApp()).get(`/api/boards/${fx.boardId}/mentions`).expect(401);

    const outsider = await createActor("mention-outsider@example.test", "Outside Person");
    await request(baseUrl)
      .get(`/api/boards/${fx.boardId}/mentions`)
      .set("Cookie", cookie(outsider.token))
      .expect(403);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(denied.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "mention.list" });

    await request(baseUrl)
      .get(`/api/boards/clzzzzzzzzzzzzzzzzzzzzzzzz/mentions`)
      .set("Cookie", fx.ownerCookie)
      .expect(404);
  });

  it("lists handles derived from display names", async () => {
    const fx = await fixture("mention-candidates@example.test");
    const res = await request(baseUrl)
      .get(`/api/boards/${fx.boardId}/mentions`)
      .set("Cookie", fx.memberCookie)
      .expect(200);

    const handles = (res.body.candidates as Array<{ handle: string }>).map((c) => c.handle).sort();
    expect(handles).toEqual(["memberbeta", "owneralpha"]);
  });
});

describe("mention notifications", () => {
  it("notifies a mentioned member and audits with ids only", async () => {
    const fx = await fixture("mention-notify@example.test");

    await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "Ping @memberbeta about the sensitive intake review" })
      .expect(201);

    const rows = await prisma.notification.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: fx.memberUserId,
      actorId: fx.ownerUserId,
      boardId: fx.boardId,
      cardId: fx.cardId,
      kind: "MENTION",
      readAt: null,
    });
    expect(rows[0].commentId).not.toBeNull();

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "MENTION_NOTIFY" } });
    const metadata = audit.metadataJson as Record<string, unknown>;
    expect(Object.keys(metadata).sort()).toEqual([
      "boardId",
      "cardId",
      "commentId",
      "recipientUserId",
    ]);
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain("sensitive intake review");
    expect(serialized).not.toContain("memberbeta");
    // The notification row itself never stores the comment text.
    expect(JSON.stringify(rows[0])).not.toContain("sensitive intake review");
  });

  it("ignores unknown handles and self-mentions", async () => {
    const fx = await fixture("mention-ignore@example.test");

    await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "@nobody-here and @owneralpha should not create rows" })
      .expect(201);

    expect(await prisma.notification.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "MENTION_NOTIFY" } })).toBe(0);
  });

  it("notifies on new card description mentions only", async () => {
    const fx = await fixture("mention-card@example.test");

    // Creating a card with a mention notifies.
    const second = await request(baseUrl)
      .post(`/api/lists/${fx.listId}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "Second", description: "Heads up @memberbeta" })
      .expect(201);
    const secondCardId = second.body.card.id as string;
    expect(await prisma.notification.count()).toBe(1);

    // Re-saving the same mention on the same card does not re-notify.
    await request(baseUrl)
      .patch(`/api/cards/${secondCardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ description: "Heads up @memberbeta" })
      .expect(200);
    expect(await prisma.notification.count()).toBe(1);

    // Adding the actor's own handle notifies nobody new (self-mentions skip).
    await request(baseUrl)
      .patch(`/api/cards/${secondCardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ description: "Heads up @memberbeta and @owneralpha" })
      .expect(200);
    expect(await prisma.notification.count()).toBe(1);
  });

  it("does not notify for an edited comment that keeps the same mention", async () => {
    const fx = await fixture("mention-comment-edit@example.test");
    const created = await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "Hello @memberbeta" })
      .expect(201);
    expect(await prisma.notification.count()).toBe(1);

    await request(baseUrl)
      .patch(`/api/comments/${created.body.comment.id}`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "Hello again @memberbeta" })
      .expect(200);
    expect(await prisma.notification.count()).toBe(1);
  });
});

describe("notification endpoints", () => {
  it("requires authentication", async () => {
    await request(makeApp()).get("/api/notifications").expect(401);
    await request(makeApp()).post("/api/notifications/read-all").expect(401);
  });

  it("lists only the caller's notifications with an unread count", async () => {
    const fx = await fixture("notif-list@example.test");
    await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "Hey @memberbeta" })
      .expect(201);

    const mine = await request(baseUrl)
      .get("/api/notifications")
      .set("Cookie", fx.memberCookie)
      .expect(200);
    expect(mine.body.notifications).toHaveLength(1);
    expect(mine.body.unreadCount).toBe(1);
    expect(mine.body.notifications[0].actorName).toBe("Owner Alpha");

    const others = await request(baseUrl)
      .get("/api/notifications")
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    expect(others.body.notifications).toHaveLength(0);
    expect(others.body.unreadCount).toBe(0);

    const unreadOnly = await request(baseUrl)
      .get("/api/notifications?unreadOnly=true&limit=1")
      .set("Cookie", fx.memberCookie)
      .expect(200);
    expect(unreadOnly.body.notifications).toHaveLength(1);
  });

  it("marks one notification read and isolates other users' rows", async () => {
    const fx = await fixture("notif-read@example.test");
    await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "Hey @memberbeta" })
      .expect(201);

    const notification = await prisma.notification.findFirstOrThrow();

    // Another user cannot touch it.
    await request(baseUrl)
      .patch(`/api/notifications/${notification.id}/read`)
      .set("Cookie", fx.ownerCookie)
      .expect(404);

    const read = await request(baseUrl)
      .patch(`/api/notifications/${notification.id}/read`)
      .set("Cookie", fx.memberCookie)
      .expect(200);
    expect(read.body).toEqual({ ok: true, unreadCount: 0 });

    const stored = await prisma.notification.findUniqueOrThrow({ where: { id: notification.id } });
    expect(stored.readAt).not.toBeNull();

    await request(baseUrl)
      .patch(`/api/notifications/clzzzzzzzzzzzzzzzzzzzzzzzz/read`)
      .set("Cookie", fx.memberCookie)
      .expect(404);
  });

  it("marks all of the caller's notifications read", async () => {
    const fx = await fixture("notif-read-all@example.test");
    for (const body of ["First @memberbeta", "Second @memberbeta"]) {
      await request(baseUrl)
        .post(`/api/cards/${fx.cardId}/comments`)
        .set("Cookie", fx.ownerCookie)
        .send({ body })
        .expect(201);
    }
    expect(await prisma.notification.count({ where: { readAt: null } })).toBe(2);

    const res = await request(baseUrl)
      .post("/api/notifications/read-all")
      .set("Cookie", fx.memberCookie)
      .expect(200);
    expect(res.body).toEqual({ ok: true, unreadCount: 0 });
    expect(await prisma.notification.count({ where: { userId: fx.memberUserId, readAt: null } })).toBe(
      0,
    );

    // The actor's own rows (none) are unaffected.
    expect(await prisma.notification.count({ where: { userId: fx.ownerUserId } })).toBe(0);
  });
});

describe("realtime notification delivery", () => {
  it("delivers notification.created to the mentioned user only", async () => {
    const fx = await fixture("notif-realtime@example.test");
    const memberSocket = await connect(fx.memberCookie);
    const ownerSocket = await connect(fx.ownerCookie);

    const delivered = nextEvent<NotificationEventPayload>(memberSocket, SOCKET_EVENTS.notificationCreated);
    await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "Heads up @memberbeta" })
      .expect(201);

    const payload = await delivered;
    expect(payload.notification.kind).toBe("MENTION");
    expect(payload.notification.cardId).toBe(fx.cardId);
    expect(payload.unreadCount).toBe(1);
    // The actor is not notified about their own mention.
    await expectNoEvent(ownerSocket, SOCKET_EVENTS.notificationCreated);

    memberSocket.disconnect();
    ownerSocket.disconnect();
  });
});
