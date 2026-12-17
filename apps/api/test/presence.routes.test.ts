import { createServer, type Server as HttpServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import type { Server as SocketIOServer } from "socket.io";
import {
  SOCKET_EVENTS,
  type BoardJoinAck,
  type BoardPresencePayload,
  type BoardRemovedPayload,
  type ListEventPayload,
} from "@cardsystem/shared";
import { createApp } from "../src/app";
import { initRealtime } from "../src/realtime";
import { prisma } from "../src/db";
import { makeConfig } from "./helpers/app";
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

function join(socket: Socket, boardId: string): Promise<BoardJoinAck> {
  return new Promise((resolve) => {
    socket.emit(SOCKET_EVENTS.boardJoin, { boardId }, (ack: BoardJoinAck) => resolve(ack));
  });
}

interface Fx {
  ownerCookie: string;
  ownerUserId: string;
  otherCookie: string;
  otherUserId: string;
  boardId: string;
  workspaceId: string;
}

async function fixture(email: string, opts: { otherWorkspaceMember: boolean }): Promise<Fx> {
  const owner = await createActor(email);
  const other = await createActor(`other-${email}`);
  const ws = await seedWorkspace(owner.user.id);
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  await seedList(board.id, "Backlog", "a0");
  if (opts.otherWorkspaceMember) {
    await seedWorkspaceMember(ws.id, other.user.id, "MEMBER");
  } else {
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: other.user.id, role: "MEMBER" },
    });
  }
  return {
    ownerCookie: cookie(owner.token),
    ownerUserId: owner.user.id,
    otherCookie: cookie(other.token),
    otherUserId: other.user.id,
    boardId: board.id,
    workspaceId: ws.id,
  };
}

describe("board presence", () => {
  it("returns the current viewers on the join ack", async () => {
    const fx = await fixture("presence-ack@example.test", { otherWorkspaceMember: true });
    const socket = await connect(fx.ownerCookie);
    const ack = await join(socket, fx.boardId);

    expect(ack.ok).toBe(true);
    expect(ack.presence).toHaveLength(1);
    expect(ack.presence?.[0]).toMatchObject({ role: "ADMIN", name: "Test Actor" });
    socket.disconnect();
  });

  it("broadcasts presence updates when users join and leave", async () => {
    const fx = await fixture("presence-broadcast@example.test", { otherWorkspaceMember: true });
    const socketA = await connect(fx.ownerCookie);
    await join(socketA, fx.boardId);

    // Second viewer joins -> first socket sees two viewers.
    const updated = nextEvent<BoardPresencePayload>(socketA, SOCKET_EVENTS.boardPresenceUpdated);
    const socketB = await connect(fx.otherCookie);
    const ackB = await join(socketB, fx.boardId);
    expect(ackB.presence).toHaveLength(2);

    const payload = await updated;
    expect(payload.boardId).toBe(fx.boardId);
    // The broadcast after the second join matches the joiner's own ack list.
    expect(payload.viewers.map((v) => v.userId).sort()).toEqual(
      (ackB.presence ?? []).map((v) => v.userId).sort(),
    );

    // Second viewer disconnects -> presence drops back to one.
    const afterLeave = nextEvent<BoardPresencePayload>(
      socketA,
      SOCKET_EVENTS.boardPresenceUpdated,
    );
    socketB.disconnect();
    expect((await afterLeave).viewers).toHaveLength(1);

    socketA.disconnect();
  });

  it("deduplicates viewers across sockets of the same user", async () => {
    const fx = await fixture("presence-dedupe@example.test", { otherWorkspaceMember: true });

    const first = await connect(fx.ownerCookie);
    await join(first, fx.boardId);

    // A second tab for the same user does not add a second viewer.
    const second = await connect(fx.ownerCookie);
    const ackSecond = await join(second, fx.boardId);
    expect(ackSecond.presence).toHaveLength(1);

    // Closing one tab keeps the viewer present.
    second.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 150));

    const third = await connect(fx.otherCookie);
    const ackThird = await join(third, fx.boardId);
    expect(ackThird.presence).toHaveLength(2);

    first.disconnect();
    third.disconnect();
  });

  it("removes a viewer on board:leave", async () => {
    const fx = await fixture("presence-leave@example.test", { otherWorkspaceMember: true });
    const socketA = await connect(fx.ownerCookie);
    await join(socketA, fx.boardId);
    const socketB = await connect(fx.otherCookie);
    await join(socketB, fx.boardId);

    const updated = nextEvent<BoardPresencePayload>(socketA, SOCKET_EVENTS.boardPresenceUpdated);
    socketB.emit(SOCKET_EVENTS.boardLeave, { boardId: fx.boardId });

    expect((await updated).viewers).toHaveLength(1);
    socketA.disconnect();
    socketB.disconnect();
  });
});

describe("membership removal kicks viewers", () => {
  it("removes a board-only member from the room and notifies them", async () => {
    const fx = await fixture("presence-kick-board@example.test", { otherWorkspaceMember: false });
    const ownerSocket = await connect(fx.ownerCookie);
    await join(ownerSocket, fx.boardId);
    const otherSocket = await connect(fx.otherCookie);
    await join(otherSocket, fx.boardId);

    const removed = nextEvent<BoardRemovedPayload>(otherSocket, SOCKET_EVENTS.boardRemoved);
    await request(baseUrl)
      .delete(`/api/boards/${fx.boardId}/members/${fx.otherUserId}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);

    const payload = await removed;
    expect(payload).toEqual({ boardId: fx.boardId, reason: "member_removed" });

    // The socket stays connected but no longer receives board events.
    expect(otherSocket.connected).toBe(true);
    await request(baseUrl)
      .post(`/api/boards/${fx.boardId}/lists`)
      .set("Cookie", fx.ownerCookie)
      .send({ name: "After removal" })
      .expect(201);
    await expectNoEvent(otherSocket, SOCKET_EVENTS.listCreated);

    // The remaining viewer sees the updated presence.
    expect(await prisma.auditLog.count({ where: { action: "BOARD_MEMBER_REMOVE" } })).toBe(1);

    ownerSocket.disconnect();
    otherSocket.disconnect();
  });

  it("revokes board access when a workspace member is removed", async () => {
    const fx = await fixture("presence-kick-ws@example.test", { otherWorkspaceMember: true });
    const ownerSocket = await connect(fx.ownerCookie);
    await join(ownerSocket, fx.boardId);
    const otherSocket = await connect(fx.otherCookie);
    await join(otherSocket, fx.boardId);

    const removed = nextEvent<BoardRemovedPayload>(otherSocket, SOCKET_EVENTS.boardRemoved);
    await request(baseUrl)
      .delete(`/api/workspaces/${fx.workspaceId}/members/${fx.otherUserId}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);

    expect((await removed).reason).toBe("access_revoked");
    expect(await prisma.auditLog.count({ where: { action: "WORKSPACE_MEMBER_REMOVE" } })).toBe(1);

    // A subsequent re-join is rejected now that access is gone.
    const ack = await join(otherSocket, fx.boardId);
    expect(ack.ok).toBe(false);
    expect(ack.error).toBe("forbidden");

    ownerSocket.disconnect();
    otherSocket.disconnect();
  });

  it("enforces RBAC and validation on the removal endpoints", async () => {
    const fx = await fixture("presence-remove-rbac@example.test", { otherWorkspaceMember: true });

    // A plain member cannot remove anyone.
    await request(baseUrl)
      .delete(`/api/boards/${fx.boardId}/members/${fx.otherUserId}`)
      .set("Cookie", fx.otherCookie)
      .expect(403);

    // Unknown member.
    await request(baseUrl)
      .delete(`/api/boards/${fx.boardId}/members/clzzzzzzzzzzzzzzzzzzzzzzzz`)
      .set("Cookie", fx.ownerCookie)
      .expect(404);

    // A workspace owner cannot remove themselves.
    const self = await request(baseUrl)
      .delete(`/api/workspaces/${fx.workspaceId}/members/${fx.ownerUserId}`)
      .set("Cookie", fx.ownerCookie)
      .expect(400);
    expect(self.body.error).toBe("cannot_remove_self");

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(denied.map((a) => a.metadataJson)).toContainEqual({
      deniedAction: "board.member.remove",
    });
  });
});
