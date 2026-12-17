import { createServer, type Server as HttpServer } from "node:http";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { io as ioClient, type Socket } from "socket.io-client";
import type { Server as SocketIOServer } from "socket.io";
import { SOCKET_EVENTS, type AttachmentEventPayload } from "@cardsystem/shared";
import { createApp } from "../src/app";
import { initRealtime } from "../src/realtime";
import { prisma } from "../src/db";
import { makeConfig } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedCard, seedList, seedWorkspace, seedWorkspaceMember } from "./helpers/seed";
import { SESSION_COOKIE_NAME } from "../src/auth/cookies";
import {
  AttachmentValidationError,
  LocalStorageProvider,
  sanitizeFileName,
} from "../src/storage";

const STORAGE_ROOT = resolve(__dirname, "..", ".test-uploads");
const MAX_BYTES = 2048;

let httpServer: HttpServer;
let socketServer: SocketIOServer;
let baseUrl: string;

beforeAll(async () => {
  rmSync(STORAGE_ROOT, { recursive: true, force: true });
  mkdirSync(STORAGE_ROOT, { recursive: true });

  const config = makeConfig({
    NODE_ENV: "test",
    CORS_ORIGIN: "",
    STORAGE_PROVIDER: "local",
    LOCAL_STORAGE_PATH: STORAGE_ROOT,
    MAX_UPLOAD_BYTES: String(MAX_BYTES),
  });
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
  rmSync(STORAGE_ROOT, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetDatabase();
});

const cookie = (token: string): string => `${SESSION_COOKIE_NAME}=${token}`;

/** Collect a binary response body. */
function binaryParser(res: NodeJS.ReadableStream, callback: (err: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => chunks.push(chunk));
  res.on("end", () => callback(null, Buffer.concat(chunks)));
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
  memberCookie: string;
  memberUserId: string;
  viewerCookie: string;
  boardId: string;
  cardId: string;
}

async function fixture(email: string): Promise<Fx> {
  const owner = await createActor(email, "Owner Alpha");
  const member = await createActor(`member-${email}`, "Member Beta");
  const viewer = await createActor(`viewer-${email}`, "Viewer Gamma");
  const ws = await seedWorkspace(owner.user.id);
  await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");
  await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  await prisma.boardMember.create({
    data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
  });
  const list = await seedList(board.id, "Backlog", "a0");
  const card = await seedCard(list.id, "Task", "a0");

  return {
    ownerCookie: cookie(owner.token),
    memberCookie: cookie(member.token),
    memberUserId: member.user.id,
    viewerCookie: cookie(viewer.token),
    boardId: board.id,
    cardId: card.id,
  };
}

function upload(
  cookieHeader: string,
  cardId: string,
  content: Buffer,
  fileName = "notes.txt",
  contentType = "text/plain",
): request.Test {
  return request(baseUrl)
    .post(`/api/cards/${cardId}/attachments`)
    .set("Cookie", cookieHeader)
    .attach("file", content, { filename: fileName, contentType });
}

describe("attachment upload and listing", () => {
  it("requires authentication", async () => {
    await request(baseUrl).get("/api/cards/x/attachments").expect(401);
  });

  it("stores an upload, persists metadata and audits without the file name", async () => {
    const fx = await fixture("attach-upload@example.test");
    const content = Buffer.from("hello attachment");

    const res = await upload(fx.memberCookie, fx.cardId, content).expect(201);
    expect(res.body.attachment).toMatchObject({
      cardId: fx.cardId,
      fileName: "notes.txt",
      mimeType: "text/plain",
      byteSize: content.length,
      uploaderName: "Member Beta",
    });
    expect(res.body.attachment.checksumSha256).toMatch(/^[0-9a-f]{64}$/);

    const stored = await prisma.attachment.findUniqueOrThrow({
      where: { id: res.body.attachment.id },
    });
    expect(stored.storageProvider).toBe("local");
    expect(existsSync(join(STORAGE_ROOT, stored.storageKey))).toBe(true);
    // The key never contains the user supplied name.
    expect(stored.storageKey).not.toContain("notes");

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "ATTACHMENT_CREATE" } });
    const metadata = audit.metadataJson as Record<string, unknown>;
    expect(Object.keys(metadata).sort()).toEqual(["boardId", "byteSize", "cardId", "mimeType"]);
    expect(JSON.stringify(metadata)).not.toContain("notes.txt");

    const activity = await prisma.activityLog.findFirstOrThrow({
      where: { verb: "attachment.created" },
    });
    expect(activity.cardId).toBe(fx.cardId);
    expect(JSON.stringify(activity.payloadJson)).not.toContain("notes.txt");
  });

  it("lists attachments with the upload policy", async () => {
    const fx = await fixture("attach-list@example.test");
    await upload(fx.memberCookie, fx.cardId, Buffer.from("one")).expect(201);

    const res = await request(baseUrl)
      .get(`/api/cards/${fx.cardId}/attachments`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);

    expect(res.body.attachments).toHaveLength(1);
    expect(res.body.attachments[0].fileName).toBe("notes.txt");
    expect(res.body.policy.storageProvider).toBe("local");
    expect(res.body.policy.maxBytes).toBe(MAX_BYTES);
    expect(res.body.policy.allowedMimeTypes).toContain("text/plain");
  });

  it("downloads the stored bytes with hardening headers", async () => {
    const fx = await fixture("attach-download@example.test");
    const content = Buffer.from("download me exactly");
    const created = await upload(fx.memberCookie, fx.cardId, content).expect(201);

    const res = await request(baseUrl)
      .get(`/api/attachments/${created.body.attachment.id}/download`)
      .set("Cookie", fx.viewerCookie)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);

    expect(Buffer.compare(res.body as Buffer, content)).toBe(0);
    expect(res.headers["content-disposition"]).toContain("attachment;");
    expect(res.headers["content-disposition"]).toContain("notes.txt");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-type"]).toContain("text/plain");
  });

  it("deletes the row and the stored file", async () => {
    const fx = await fixture("attach-delete@example.test");
    const created = await upload(fx.memberCookie, fx.cardId, Buffer.from("bye")).expect(201);
    const stored = await prisma.attachment.findUniqueOrThrow({
      where: { id: created.body.attachment.id },
    });
    expect(existsSync(join(STORAGE_ROOT, stored.storageKey))).toBe(true);

    await request(baseUrl)
      .delete(`/api/attachments/${created.body.attachment.id}`)
      .set("Cookie", fx.memberCookie)
      .expect(200);

    expect(await prisma.attachment.count()).toBe(0);
    expect(existsSync(join(STORAGE_ROOT, stored.storageKey))).toBe(false);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "ATTACHMENT_DELETE" } });
    expect(JSON.stringify(audit.metadataJson)).not.toContain("notes.txt");
    expect(
      await prisma.activityLog.count({ where: { verb: "attachment.deleted" } }),
    ).toBe(1);
  });
});

describe("attachment RBAC", () => {
  it("blocks a VIEWER from uploading and deleting", async () => {
    const fx = await fixture("attach-viewer@example.test");

    await upload(fx.viewerCookie, fx.cardId, Buffer.from("nope")).expect(403);
    expect(await prisma.attachment.count()).toBe(0);

    const created = await upload(fx.memberCookie, fx.cardId, Buffer.from("mine")).expect(201);
    await request(baseUrl)
      .delete(`/api/attachments/${created.body.attachment.id}`)
      .set("Cookie", fx.viewerCookie)
      .expect(403);
    expect(await prisma.attachment.count()).toBe(1);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    const actions = denied.map((a) => (a.metadataJson as { deniedAction: string }).deniedAction);
    expect(actions).toContain("attachment.create");
    expect(actions).toContain("attachment.delete");
  });

  it("blocks non-members and 404s unknown resources", async () => {
    const fx = await fixture("attach-outsider@example.test");
    const outsider = await createActor("attach-outsider-2@example.test", "Outside Person");
    const created = await upload(fx.memberCookie, fx.cardId, Buffer.from("x")).expect(201);

    await request(baseUrl)
      .get(`/api/cards/${fx.cardId}/attachments`)
      .set("Cookie", cookie(outsider.token))
      .expect(403);

    await request(baseUrl)
      .get(`/api/attachments/${created.body.attachment.id}/download`)
      .set("Cookie", cookie(outsider.token))
      .expect(403);

    await request(baseUrl)
      .get(`/api/cards/clzzzzzzzzzzzzzzzzzzzzzzzz/attachments`)
      .set("Cookie", fx.ownerCookie)
      .expect(404);

    await request(baseUrl)
      .get(`/api/attachments/clzzzzzzzzzzzzzzzzzzzzzzzz/download`)
      .set("Cookie", fx.ownerCookie)
      .expect(404);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    const actions = denied.map((a) => (a.metadataJson as { deniedAction: string }).deniedAction);
    expect(actions).toContain("attachment.list");
    expect(actions).toContain("attachment.download");
  });

  it("lets only the uploader or a board admin delete", async () => {
    const fx = await fixture("attach-delete-rbac@example.test");
    const created = await upload(fx.memberCookie, fx.cardId, Buffer.from("shared")).expect(201);
    const attachmentId = created.body.attachment.id;

    // Another plain member cannot delete somebody else's upload.
    const other = await createActor("attach-other@example.test", "Other Person");
    const ws = await prisma.board.findUniqueOrThrow({
      where: { id: fx.boardId },
      select: { workspaceId: true },
    });
    await seedWorkspaceMember(ws.workspaceId, other.user.id, "MEMBER");

    await request(baseUrl)
      .delete(`/api/attachments/${attachmentId}`)
      .set("Cookie", cookie(other.token))
      .expect(403);

    // The board admin (owner) can.
    await request(baseUrl)
      .delete(`/api/attachments/${attachmentId}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    expect(await prisma.attachment.count()).toBe(0);
  });
});

describe("attachment validation and storage safety", () => {
  it("rejects disallowed types, empty files and oversized uploads", async () => {
    const fx = await fixture("attach-validation@example.test");

    const badType = await upload(fx.memberCookie, fx.cardId, Buffer.from("x"), "run.exe", "application/x-msdownload");
    expect(badType.status).toBe(400);
    expect(badType.body.error).toBe("unsupported_type");

    const empty = await upload(fx.memberCookie, fx.cardId, Buffer.alloc(0));
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe("empty");

    const tooBig = await upload(fx.memberCookie, fx.cardId, Buffer.alloc(MAX_BYTES + 100));
    expect(tooBig.status).toBe(413);

    expect(await prisma.attachment.count()).toBe(0);
  });

  it("sanitizes file names and refuses keys outside the storage root", () => {
    expect(sanitizeFileName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFileName("..\\..\\windows\\system32\\cmd.exe")).toBe("cmd.exe");
    expect(sanitizeFileName(".hidden")).toBe("hidden");
    expect(sanitizeFileName("  spaced name.txt  ")).toBe("spaced name.txt");
    expect(sanitizeFileName("weird\u0000name.txt")).toBe("weirdname.txt");
    expect(sanitizeFileName("")).toBe("file");

    const provider = new LocalStorageProvider(STORAGE_ROOT, {
      maxBytes: MAX_BYTES,
      allowedMimeTypes: ["text/plain"],
    });

    expect(() => provider["resolveSafe"]("../escape.txt")).toThrow(AttachmentValidationError);
    expect(() => provider["resolveSafe"]("ok/file.txt")).not.toThrow();
  });

  it("enforces provider limits directly", async () => {
    const provider = new LocalStorageProvider(STORAGE_ROOT, {
      maxBytes: 16,
      allowedMimeTypes: ["text/plain"],
    });

    await expect(
      provider.save({ cardId: "c1", fileName: "a.txt", contentType: "text/plain", data: Buffer.alloc(32) }),
    ).rejects.toBeInstanceOf(AttachmentValidationError);

    await expect(
      provider.save({ cardId: "c1", fileName: "a.bin", contentType: "application/octet-stream", data: Buffer.from("x") }),
    ).rejects.toBeInstanceOf(AttachmentValidationError);

    const stored = await provider.save({
      cardId: "c1",
      fileName: "a.txt",
      contentType: "text/plain",
      data: Buffer.from("ok"),
    });
    await provider.remove(stored.key);
    await expect(provider.read(stored.key)).rejects.toBeTruthy();
  });
});

describe("attachment realtime", () => {
  it("broadcasts attachment events after commit only", async () => {
    const fx = await fixture("attach-realtime@example.test");
    const socket = await connect(fx.ownerCookie);
    await new Promise((resolve) =>
      socket.emit(SOCKET_EVENTS.boardJoin, { boardId: fx.boardId }, resolve),
    );

    const createdEvent = nextEvent<AttachmentEventPayload>(socket, SOCKET_EVENTS.attachmentCreated);
    const created = await upload(fx.memberCookie, fx.cardId, Buffer.from("live")).expect(201);
    const payload = await createdEvent;
    expect(payload.cardId).toBe(fx.cardId);
    expect(payload.attachment?.fileName).toBe("notes.txt");

    const deletedEvent = nextEvent<AttachmentEventPayload>(socket, SOCKET_EVENTS.attachmentDeleted);
    await request(baseUrl)
      .delete(`/api/attachments/${created.body.attachment.id}`)
      .set("Cookie", fx.memberCookie)
      .expect(200);
    const deletedPayload = await deletedEvent;
    expect(deletedPayload.attachment).toBeNull();
    expect(deletedPayload.attachmentId).toBe(created.body.attachment.id);

    // A rejected upload emits nothing.
    await upload(fx.viewerCookie, fx.cardId, Buffer.from("nope")).expect(403);
    await expectNoEvent(socket, SOCKET_EVENTS.attachmentCreated);

    socket.disconnect();
  });
});
