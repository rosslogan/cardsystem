import { createServer, type Server as HttpServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import type { Server as SocketIOServer } from "socket.io";
import {
  SOCKET_EVENTS,
  type ActivityEventPayload,
  type CommentEventPayload,
} from "@cardsystem/shared";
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
  ownerUserId: string;
  memberCookie: string;
  memberUserId: string;
  viewerCookie: string;
  boardId: string;
  listId: string;
  cardId: string;
}

async function fixture(email: string): Promise<Fx> {
  const owner = await createActor(email);
  const member = await createActor(`member-${email}`);
  const viewer = await createActor(`viewer-${email}`);
  const ws = await seedWorkspace(owner.user.id);
  await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");
  await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  await prisma.boardMember.create({
    data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
  });
  const list = await seedList(board.id, "Backlog", "a0");

  // Create the card through the API so the activity stream is populated.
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
    viewerCookie: cookie(viewer.token),
    boardId: board.id,
    listId: list.id,
    cardId: created.body.card.id,
  };
}

describe("card comments", () => {
  it("requires authentication", async () => {
    await request(makeApp()).get(`/api/cards/x/comments`).expect(401);
  });

  it("creates and lists comments with the author display name", async () => {
    const fx = await fixture("comment-create@example.test");

    const created = await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.memberCookie)
      .send({ body: "Looks good to me" })
      .expect(201);
    expect(created.body.comment.body).toBe("Looks good to me");
    expect(created.body.comment.authorId).toBe(fx.memberUserId);
    expect(created.body.comment.authorName).toBe("Test Actor");
    expect(created.body.comment.editedAt).toBeNull();

    const listed = await request(baseUrl)
      .get(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    expect(listed.body.comments).toHaveLength(1);
  });

  it("blocks a board VIEWER with 403 and audits the denial", async () => {
    const fx = await fixture("comment-viewer@example.test");

    await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.viewerCookie)
      .send({ body: "Nope" })
      .expect(403);

    expect(await prisma.comment.count()).toBe(0);
    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(denied.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "comment.create" });
  });

  it("blocks non-members and 404s for unknown cards", async () => {
    const fx = await fixture("comment-outsider@example.test");
    const outsider = await createActor("comment-outsider-2@example.test");

    await request(baseUrl)
      .get(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", cookie(outsider.token))
      .expect(403);

    await request(baseUrl)
      .get(`/api/cards/clzzzzzzzzzzzzzzzzzzzzzzzz/comments`)
      .set("Cookie", fx.ownerCookie)
      .expect(404);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(denied.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "comment.list" });
  });

  it("lets the author edit their comment and records editedAt", async () => {
    const fx = await fixture("comment-edit@example.test");
    const created = await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.memberCookie)
      .send({ body: "v1" })
      .expect(201);

    const updated = await request(baseUrl)
      .patch(`/api/comments/${created.body.comment.id}`)
      .set("Cookie", fx.memberCookie)
      .send({ body: "v2" })
      .expect(200);
    expect(updated.body.comment.body).toBe("v2");
    expect(updated.body.comment.editedAt).not.toBeNull();
  });

  it("blocks a non-author member and lets a board admin moderate", async () => {
    const fx = await fixture("comment-mod@example.test");
    const created = await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.memberCookie)
      .send({ body: "mine" })
      .expect(201);
    const commentId = created.body.comment.id;

    // Another plain member cannot edit or delete it.
    const other = await createActor("comment-other@example.test");
    const ws = await prisma.board.findUniqueOrThrow({
      where: { id: fx.boardId },
      select: { workspaceId: true },
    });
    await seedWorkspaceMember(ws.workspaceId, other.user.id, "MEMBER");

    await request(baseUrl)
      .patch(`/api/comments/${commentId}`)
      .set("Cookie", cookie(other.token))
      .send({ body: "hijack" })
      .expect(403);
    await request(baseUrl)
      .delete(`/api/comments/${commentId}`)
      .set("Cookie", cookie(other.token))
      .expect(403);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    const actions = denied.map((a) => (a.metadataJson as { deniedAction: string }).deniedAction);
    expect(actions).toContain("comment.update");
    expect(actions).toContain("comment.delete");

    // The board ADMIN (owner) can moderate it.
    await request(baseUrl)
      .patch(`/api/comments/${commentId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "moderated" })
      .expect(200);
    await request(baseUrl)
      .delete(`/api/comments/${commentId}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    expect(await prisma.comment.count()).toBe(0);
  });

  it("404s when deleting an unknown comment twice", async () => {
    const fx = await fixture("comment-delete@example.test");
    const created = await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "bye" })
      .expect(201);

    await request(baseUrl)
      .delete(`/api/comments/${created.body.comment.id}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    await request(baseUrl)
      .delete(`/api/comments/${created.body.comment.id}`)
      .set("Cookie", fx.ownerCookie)
      .expect(404);
  });
});

describe("activity stream", () => {
  it("records card and comment activity without user content", async () => {
    const fx = await fixture("activity-record@example.test");

    await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "secret clinical note" })
      .expect(201);

    const verbs = (await prisma.activityLog.findMany({ where: { boardId: fx.boardId } })).map(
      (row) => row.verb,
    );
    expect(verbs).toContain("card.created");
    expect(verbs).toContain("comment.created");

    // Payloads carry ids only - never the comment body or card title.
    const rows = await prisma.activityLog.findMany({ where: { boardId: fx.boardId } });
    const serialized = JSON.stringify(rows.map((row) => row.payloadJson));
    expect(serialized).not.toContain("secret clinical note");
    expect(serialized).not.toContain("Task");

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "COMMENT_CREATE" },
    });
    expect(audit.metadataJson).toEqual({ boardId: fx.boardId, cardId: fx.cardId });
    expect(JSON.stringify(audit.metadataJson)).not.toContain("secret clinical note");
  });

  it("records activity for card update, move and archive", async () => {
    const fx = await fixture("activity-card@example.test");
    const second = await request(baseUrl)
      .post(`/api/boards/${fx.boardId}/lists`)
      .set("Cookie", fx.ownerCookie)
      .send({ name: "Doing" })
      .expect(201);

    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "Renamed" })
      .expect(200);
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}/move`)
      .set("Cookie", fx.ownerCookie)
      .send({ targetListId: second.body.list.id })
      .expect(200);
    await request(baseUrl)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ archived: true })
      .expect(200);

    const verbs = (await prisma.activityLog.findMany({ where: { cardId: fx.cardId } })).map(
      (row) => row.verb,
    );
    expect(verbs).toEqual(
      expect.arrayContaining(["card.created", "card.updated", "card.moved", "card.archived"]),
    );
  });

  it("serves board and card activity with RBAC", async () => {
    const fx = await fixture("activity-read@example.test");
    const outsider = await createActor("activity-outsider@example.test");

    const boardFeed = await request(baseUrl)
      .get(`/api/boards/${fx.boardId}/activity`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    expect(boardFeed.body.activity.length).toBeGreaterThan(0);
    expect(boardFeed.body.activity[0]).toHaveProperty("verb");

    const cardFeed = await request(baseUrl)
      .get(`/api/cards/${fx.cardId}/activity`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    expect(cardFeed.body.activity.every((item: { cardId: string }) => item.cardId === fx.cardId)).toBe(
      true,
    );

    await request(baseUrl)
      .get(`/api/boards/${fx.boardId}/activity`)
      .set("Cookie", cookie(outsider.token))
      .expect(403);
    await request(baseUrl)
      .get(`/api/boards/clzzzzzzzzzzzzzzzzzzzzzzzz/activity`)
      .set("Cookie", fx.ownerCookie)
      .expect(404);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(denied.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "activity.read" });
  });
});

describe("realtime comment broadcasts", () => {
  it("broadcasts comment events and the activity entry after commit", async () => {
    const fx = await fixture("comment-realtime@example.test");
    const socket = await connect(fx.ownerCookie);
    await new Promise((resolve) =>
      socket.emit(SOCKET_EVENTS.boardJoin, { boardId: fx.boardId }, resolve),
    );

    const createdEvent = nextEvent<CommentEventPayload>(socket, SOCKET_EVENTS.commentCreated);
    const activityEvent = nextEvent<ActivityEventPayload>(socket, SOCKET_EVENTS.activityCreated);
    const created = await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.memberCookie)
      .send({ body: "live comment" })
      .expect(201);

    const payload = await createdEvent;
    expect(payload.cardId).toBe(fx.cardId);
    expect(payload.comment?.body).toBe("live comment");
    expect((await activityEvent).activity.verb).toBe("comment.created");

    const updatedEvent = nextEvent<CommentEventPayload>(socket, SOCKET_EVENTS.commentUpdated);
    await request(baseUrl)
      .patch(`/api/comments/${created.body.comment.id}`)
      .set("Cookie", fx.memberCookie)
      .send({ body: "edited live" })
      .expect(200);
    expect((await updatedEvent).comment?.body).toBe("edited live");

    const deletedEvent = nextEvent<CommentEventPayload>(socket, SOCKET_EVENTS.commentDeleted);
    await request(baseUrl)
      .delete(`/api/comments/${created.body.comment.id}`)
      .set("Cookie", fx.memberCookie)
      .expect(200);
    const deletedPayload = await deletedEvent;
    expect(deletedPayload.comment).toBeNull();
    expect(deletedPayload.commentId).toBe(created.body.comment.id);

    socket.disconnect();
  });

  it("does not broadcast for a rejected comment create", async () => {
    const fx = await fixture("comment-noemit@example.test");
    const socket = await connect(fx.ownerCookie);
    await new Promise((resolve) =>
      socket.emit(SOCKET_EVENTS.boardJoin, { boardId: fx.boardId }, resolve),
    );

    await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.viewerCookie)
      .send({ body: "nope" })
      .expect(403);

    await expectNoEvent(socket, SOCKET_EVENTS.commentCreated);
    socket.disconnect();
  });

  it("records comment.updated and comment.deleted activity entries", async () => {
    const fx = await fixture("comment-activity@example.test");
    const created = await request(baseUrl)
      .post(`/api/cards/${fx.cardId}/comments`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "first" })
      .expect(201);

    await request(baseUrl)
      .patch(`/api/comments/${created.body.comment.id}`)
      .set("Cookie", fx.ownerCookie)
      .send({ body: "second" })
      .expect(200);

    let verbs = (await prisma.activityLog.findMany({ where: { cardId: fx.cardId } })).map(
      (row) => row.verb,
    );
    expect(verbs).toContain("comment.updated");

    await request(baseUrl)
      .delete(`/api/comments/${created.body.comment.id}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);

    verbs = (await prisma.activityLog.findMany({ where: { cardId: fx.cardId } })).map(
      (row) => row.verb,
    );
    expect(verbs).toContain("comment.deleted");

    // Comment audit entries carry ids only, never the body text.
    const audits = await prisma.auditLog.findMany({
      where: { action: { in: ["COMMENT_UPDATE", "COMMENT_DELETE"] } },
    });
    expect(audits).toHaveLength(2);
    const updateAudit = audits.find((row) => row.action === "COMMENT_UPDATE")!;
    const deleteAudit = audits.find((row) => row.action === "COMMENT_DELETE")!;
    // Update carries ids plus a zero-PHI edit digest map; delete carries ids only.
    expect(Object.keys(updateAudit.metadataJson as Record<string, unknown>).sort()).toEqual([
      "boardId",
      "cardId",
      "history",
    ]);
    expect(Object.keys(deleteAudit.metadataJson as Record<string, unknown>).sort()).toEqual([
      "boardId",
      "cardId",
    ]);
  });
});
