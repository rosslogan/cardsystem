import { createServer, type Server as HttpServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import type { Server as SocketIOServer } from "socket.io";
import { SOCKET_EVENTS, type CardEventPayload, type ListEventPayload } from "@cardsystem/shared";
import { createApp } from "../src/app";
import { initRealtime } from "../src/realtime";
import { prisma } from "../src/db";
import { makeConfig } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import {
  createActor,
  seedBoard,
  seedCard,
  seedList,
  seedWorkspace,
  seedWorkspaceMember,
} from "./helpers/seed";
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

function cookieFor(token: string): string {
  return `${SESSION_COOKIE_NAME}=${token}`;
}

function connect(cookie: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl, {
      path: "/socket.io",
      transports: ["websocket"],
      reconnection: false,
      extraHeaders: { Cookie: cookie },
    });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", (err) => reject(err));
  });
}

function connectExpectFailure(cookie: string): Promise<Error> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl, {
      path: "/socket.io",
      transports: ["websocket"],
      reconnection: false,
      extraHeaders: { Cookie: cookie },
    });
    socket.once("connect", () => {
      socket.close();
      reject(new Error("expected the connection to be rejected"));
    });
    socket.once("connect_error", (err) => {
      socket.close();
      resolve(err);
    });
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

function join(socket: Socket, boardId: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    socket.emit(SOCKET_EVENTS.boardJoin, { boardId }, (ack: { ok: boolean; error?: string }) =>
      resolve(ack),
    );
  });
}

async function boardFixture(email: string): Promise<{
  cookie: string;
  boardId: string;
  listId: string;
  workspaceId: string;
  userId: string;
}> {
  const owner = await createActor(email);
  const ws = await seedWorkspace(owner.user.id);
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  const list = await seedList(board.id, "Backlog", "a0");
  return {
    cookie: cookieFor(owner.token),
    boardId: board.id,
    listId: list.id,
    workspaceId: ws.id,
    userId: owner.user.id,
  };
}

describe("socket session authentication", () => {
  it("rejects a connection without a session cookie", async () => {
    await expect(connectExpectFailure("")).resolves.toBeInstanceOf(Error);
  });

  it("rejects a revoked session", async () => {
    const owner = await createActor("ws-revoked@example.test");
    await prisma.session.updateMany({ where: { userId: owner.user.id }, data: { revokedAt: new Date() } });
    await expect(connectExpectFailure(cookieFor(owner.token))).resolves.toBeInstanceOf(Error);
  });

  it("accepts a valid session", async () => {
    const fx = await boardFixture("ws-valid@example.test");
    const socket = await connect(fx.cookie);
    expect(socket.connected).toBe(true);
    socket.disconnect();
  });
});

describe("board room join RBAC", () => {
  it("lets a workspace member join and acknowledges", async () => {
    const fx = await boardFixture("join-member@example.test");
    const socket = await connect(fx.cookie);
    const ack = await join(socket, fx.boardId);
    // The ack also carries the current presence list (M3.1).
    expect(ack.ok).toBe(true);
    expect(ack.boardId).toBe(fx.boardId);
    expect(ack.presence).toHaveLength(1);
    socket.disconnect();
  });

  it("lets a direct board member join", async () => {
    const fx = await boardFixture("join-board-member@example.test");
    const member = await createActor("join-direct@example.test");
    await prisma.boardMember.create({
      data: { boardId: fx.boardId, userId: member.user.id, role: "MEMBER" },
    });

    const socket = await connect(cookieFor(member.token));
    const ack = await join(socket, fx.boardId);
    expect(ack.ok).toBe(true);
    socket.disconnect();
  });

  it("denies a non-member and reports a board:error", async () => {
    const fx = await boardFixture("join-denied@example.test");
    const outsider = await createActor("join-outsider@example.test");

    const socket = await connect(cookieFor(outsider.token));
    const errorPromise = nextEvent<{ code: string }>(socket, SOCKET_EVENTS.boardError);
    const ack = await join(socket, fx.boardId);

    expect(ack.ok).toBe(false);
    expect(ack.error).toBe("forbidden");
    expect((await errorPromise).code).toBe("forbidden");
    socket.disconnect();
  });

  it("reports board_not_found and invalid_payload", async () => {
    const fx = await boardFixture("join-errors@example.test");
    const socket = await connect(fx.cookie);

    const notFound = nextEvent<{ code: string }>(socket, SOCKET_EVENTS.boardError);
    const ackMissing = await join(socket, "clzzzzzzzzzzzzzzzzzzzzzzzz");
    expect(ackMissing.error).toBe("board_not_found");
    expect((await notFound).code).toBe("board_not_found");

    const invalid = nextEvent<{ code: string }>(socket, SOCKET_EVENTS.boardError);
    socket.emit(SOCKET_EVENTS.boardJoin, { boardId: 42 });
    expect((await invalid).code).toBe("invalid_payload");

    socket.disconnect();
  });

  it("disconnects a socket whose session went idle before joining", async () => {
    const fx = await boardFixture("join-idle@example.test");
    const socket = await connect(fx.cookie);

    // Backdate the session beyond the idle window (default 30 minutes).
    await prisma.session.updateMany({
      where: { userId: fx.userId },
      data: { lastSeenAt: new Date(Date.now() - 31 * 60_000) },
    });

    const errorPromise = nextEvent<{ code: string }>(socket, SOCKET_EVENTS.boardError);
    const ack = await join(socket, fx.boardId);
    expect(ack.error).toBe("session_expired");
    expect((await errorPromise).code).toBe("session_expired");

    socket.disconnect();
  });
});

describe("post-commit broadcasts", () => {
  it("broadcasts list and card lifecycle events", async () => {
    const fx = await boardFixture("broadcast-lifecycle@example.test");
    const socket = await connect(fx.cookie);
    await join(socket, fx.boardId);

    // list.created
    const listCreated = nextEvent<ListEventPayload>(socket, SOCKET_EVENTS.listCreated);
    const listRes = await request(baseUrl)
      .post(`/api/boards/${fx.boardId}/lists`)
      .set("Cookie", fx.cookie)
      .send({ name: "New column" })
      .expect(201);
    const listEvent = await listCreated;
    expect(listEvent.boardId).toBe(fx.boardId);
    expect(listEvent.list.id).toBe(listRes.body.list.id);

    // card.created
    const cardCreated = nextEvent<CardEventPayload>(socket, SOCKET_EVENTS.cardCreated);
    const cardRes = await request(baseUrl)
      .post(`/api/lists/${fx.listId}/cards`)
      .set("Cookie", fx.cookie)
      .send({ title: "Task" })
      .expect(201);
    const cardEvent = await cardCreated;
    expect(cardEvent.card.id).toBe(cardRes.body.card.id);
    expect(cardEvent.card.title).toBe("Task");

    // card.updated
    const cardUpdated = nextEvent<CardEventPayload>(socket, SOCKET_EVENTS.cardUpdated);
    await request(baseUrl)
      .patch(`/api/cards/${cardRes.body.card.id}`)
      .set("Cookie", fx.cookie)
      .send({ title: "Task v2" })
      .expect(200);
    expect((await cardUpdated).card.title).toBe("Task v2");

    // card.archived
    const cardArchived = nextEvent<CardEventPayload>(socket, SOCKET_EVENTS.cardArchived);
    await request(baseUrl)
      .patch(`/api/cards/${cardRes.body.card.id}`)
      .set("Cookie", fx.cookie)
      .send({ archived: true })
      .expect(200);
    expect((await cardArchived).card.archivedAt).not.toBeNull();

    // list.archived
    const listArchived = nextEvent<ListEventPayload>(socket, SOCKET_EVENTS.listArchived);
    await request(baseUrl)
      .delete(`/api/lists/${listRes.body.list.id}`)
      .set("Cookie", fx.cookie)
      .expect(200);
    expect((await listArchived).list.archivedAt).not.toBeNull();

    socket.disconnect();
  });

  it("broadcasts move, assignee, label and checklist events", async () => {
    const fx = await boardFixture("broadcast-mutations@example.test");
    const member = await createActor("broadcast-member@example.test");
    await seedWorkspaceMember(fx.workspaceId, member.user.id, "MEMBER");

    const socket = await connect(fx.cookie);
    await join(socket, fx.boardId);

    const cardA = await prisma.card.create({
      data: { listId: fx.listId, title: "A", rank: "a0" },
    });
    const cardB = await prisma.card.create({
      data: { listId: fx.listId, title: "B", rank: "a1" },
    });

    // card.moved
    const moved = nextEvent<CardEventPayload>(socket, SOCKET_EVENTS.cardMoved);
    await request(baseUrl)
      .patch(`/api/cards/${cardB.id}/move`)
      .set("Cookie", fx.cookie)
      .send({ targetListId: fx.listId, beforeCardId: cardA.id })
      .expect(200);
    expect((await moved).card.id).toBe(cardB.id);

    // card.assignee.updated
    const assigned = nextEvent<CardEventPayload>(socket, SOCKET_EVENTS.cardAssigneeUpdated);
    await request(baseUrl)
      .post(`/api/cards/${cardA.id}/assignees`)
      .set("Cookie", fx.cookie)
      .send({ userId: member.user.id })
      .expect(201);
    expect((await assigned).card.assignees).toHaveLength(1);

    // card.label.updated
    const labelCreated = await prisma.label.create({
      data: { boardId: fx.boardId, name: "Tag", color: "green" },
    });
    const labelled = nextEvent<CardEventPayload>(socket, SOCKET_EVENTS.cardLabelUpdated);
    await request(baseUrl)
      .post(`/api/cards/${cardA.id}/labels`)
      .set("Cookie", fx.cookie)
      .send({ labelId: labelCreated.id })
      .expect(201);
    expect((await labelled).card.labels).toHaveLength(1);

    // checklist.updated
    const checklist = nextEvent<CardEventPayload>(socket, SOCKET_EVENTS.checklistUpdated);
    await request(baseUrl)
      .post(`/api/cards/${cardA.id}/checklists`)
      .set("Cookie", fx.cookie)
      .send({ title: "Steps" })
      .expect(201);
    expect((await checklist).card.checklists).toHaveLength(1);

    // list.moved
    const listMoved = nextEvent<ListEventPayload>(socket, SOCKET_EVENTS.listMoved);
    await request(baseUrl)
      .patch(`/api/lists/${fx.listId}/move`)
      .set("Cookie", fx.cookie)
      .send({})
      .expect(200);
    expect((await listMoved).list.id).toBe(fx.listId);

    socket.disconnect();
  });

  it("does not broadcast for rejected or invalid mutations", async () => {
    const fx = await boardFixture("broadcast-none@example.test");
    const viewer = await createActor("broadcast-viewer@example.test");
    await seedWorkspaceMember(fx.workspaceId, viewer.user.id, "VIEWER");
    await prisma.boardMember.create({
      data: { boardId: fx.boardId, userId: viewer.user.id, role: "VIEWER" },
    });
    const card = await seedCard(fx.listId, "Read only", "a0");

    const socket = await connect(cookieFor(viewer.token));
    await join(socket, fx.boardId);

    // 403: the viewer cannot update the card.
    await request(baseUrl)
      .patch(`/api/cards/${card.id}`)
      .set("Cookie", cookieFor(viewer.token))
      .send({ title: "Nope" })
      .expect(403);
    await expectNoEvent(socket, SOCKET_EVENTS.cardUpdated);

    // 400: invalid move position.
    const ownerSocket = await connect(fx.cookie);
    await join(ownerSocket, fx.boardId);
    await request(baseUrl)
      .patch(`/api/cards/${card.id}/move`)
      .set("Cookie", fx.cookie)
      .send({ targetListId: fx.listId, afterCardId: "clzzzzzzzzzzzzzzzzzzzzzzzz" })
      .expect(400);
    await expectNoEvent(ownerSocket, SOCKET_EVENTS.cardMoved);

    socket.disconnect();
    ownerSocket.disconnect();
  });

  it("only delivers events to sockets inside the board room", async () => {
    const fxA = await boardFixture("room-a@example.test");
    const fxB = await boardFixture("room-b@example.test");

    const socketA = await connect(fxA.cookie);
    const socketB = await connect(fxB.cookie);
    await join(socketA, fxA.boardId);
    await join(socketB, fxB.boardId);

    const receivedA = nextEvent<ListEventPayload>(socketA, SOCKET_EVENTS.listCreated);
    await request(baseUrl)
      .post(`/api/boards/${fxA.boardId}/lists`)
      .set("Cookie", fxA.cookie)
      .send({ name: "A only" })
      .expect(201);

    expect((await receivedA).boardId).toBe(fxA.boardId);
    await expectNoEvent(socketB, SOCKET_EVENTS.listCreated);

    socketA.disconnect();
    socketB.disconnect();
  });
});
