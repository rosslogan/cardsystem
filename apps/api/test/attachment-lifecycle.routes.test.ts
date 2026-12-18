import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "../src/db";
import { makeApp } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import {
  createActor,
  seedBoard,
  seedCard,
  seedList,
  seedWorkspace,
  seedWorkspaceMember,
} from "./helpers/seed";

/**
 * Attachment lifecycle audit: MIME/size validation is covered elsewhere; here we
 * prove the counts surfaced on card DTOs and that permanent deletion removes the
 * underlying bytes so no orphaned files accumulate.
 */

const STORAGE_ROOT = resolve(__dirname, "..", ".test-uploads-lifecycle");
const MAX_BYTES = 2048;

beforeEach(async () => {
  await resetDatabase();
  rmSync(STORAGE_ROOT, { recursive: true, force: true });
  mkdirSync(STORAGE_ROOT, { recursive: true });
});

afterAll(async () => {
  await prisma.$disconnect();
  rmSync(STORAGE_ROOT, { recursive: true, force: true });
});

function app() {
  return makeApp({
    NODE_ENV: "test",
    CORS_ORIGIN: "",
    STORAGE_PROVIDER: "local",
    LOCAL_STORAGE_PATH: STORAGE_ROOT,
    MAX_UPLOAD_BYTES: String(MAX_BYTES),
  });
}

async function fixture(email: string) {
  const owner = await createActor(email, "Owner");
  const member = await createActor(`member-${email}`, "Member");
  const ws = await seedWorkspace(owner.user.id);
  await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  const list = await seedList(board.id, "Backlog", "a0");
  const card = await seedCard(list.id, "Task", "a0");
  return { owner, member, board, list, card };
}

/** Upload a file and return the on-disk storage key (never exposed via the API). */
async function uploadAndGetKey(
  application: import("express").Express,
  cookieHeader: string,
  cardId: string,
): Promise<string> {
  await request(application)
    .post(`/api/cards/${cardId}/attachments`)
    .set("Cookie", cookieHeader)
    .attach("file", Buffer.from("hello"), { filename: "notes.txt", contentType: "text/plain" })
    .expect(201);
  const row = await prisma.attachment.findFirstOrThrow({ where: { cardId } });
  return row.storageKey;
}

describe("card metadata counts", () => {
  it("exposes attachmentCount and commentCount on the card DTO", async () => {
    const fx = await fixture("life-counts@example.test");
    const application = app();

    await request(application)
      .post(`/api/cards/${fx.card.id}/attachments`)
      .set("Cookie", fx.owner.cookie)
      .attach("file", Buffer.from("hello"), { filename: "notes.txt", contentType: "text/plain" })
      .expect(201);
    await request(application)
      .post(`/api/cards/${fx.card.id}/comments`)
      .set("Cookie", fx.member.cookie)
      .send({ body: "first" })
      .expect(201);

    const board = await request(application)
      .get(`/api/boards/${fx.board.id}`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);
    const card = board.body.lists[0].cards[0];
    expect(card.attachmentCount).toBe(1);
    expect(card.commentCount).toBe(1);

    const detail = await request(application)
      .get(`/api/cards/${fx.card.id}`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);
    expect(detail.body.card.attachmentCount).toBe(1);
    expect(detail.body.card.commentCount).toBe(1);
  });
});

describe("attachment cleanup on permanent deletion", () => {
  it("keeps bytes while archived, then removes them on permanent card delete", async () => {
    const fx = await fixture("life-card-purge@example.test");
    const application = app();
    const key = await uploadAndGetKey(application, fx.owner.cookie, fx.card.id);
    expect(existsSync(join(STORAGE_ROOT, key))).toBe(true);

    // Soft-archive keeps the file (the card can be restored).
    await request(application).delete(`/api/cards/${fx.card.id}`).set("Cookie", fx.owner.cookie).expect(200);
    expect(existsSync(join(STORAGE_ROOT, key))).toBe(true);

    // Permanent delete removes the row and the bytes.
    await request(application)
      .delete(`/api/cards/${fx.card.id}/permanent`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);

    expect(await prisma.attachment.count()).toBe(0);
    expect(existsSync(join(STORAGE_ROOT, key))).toBe(false);

    const audits = await prisma.auditLog.findMany({ where: { action: "CARD_DELETE" } });
    expect(audits).toHaveLength(1);
    // Zero-PHI: the audit row carries ids/counts, never the file name.
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain("notes");
  });

  it("removes bytes for every card under a permanently deleted list", async () => {
    const fx = await fixture("life-list-purge@example.test");
    const application = app();
    const key = await uploadAndGetKey(application, fx.owner.cookie, fx.card.id);

    await request(application)
      .delete(`/api/lists/${fx.list.id}/permanent`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);

    expect(await prisma.attachment.count()).toBe(0);
    expect(existsSync(join(STORAGE_ROOT, key))).toBe(false);
  });

  it("removes bytes for every card on a permanently deleted board", async () => {
    const fx = await fixture("life-board-purge@example.test");
    const application = app();
    const key = await uploadAndGetKey(application, fx.owner.cookie, fx.card.id);

    await request(application).delete(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);

    expect(await prisma.attachment.count()).toBe(0);
    expect(existsSync(join(STORAGE_ROOT, key))).toBe(false);
  });

  it("rejects disallowed types (validation unchanged) and keeps no rows", async () => {
    const fx = await fixture("life-validation@example.test");
    const application = app();

    const bad = await request(application)
      .post(`/api/cards/${fx.card.id}/attachments`)
      .set("Cookie", fx.owner.cookie)
      .attach("file", Buffer.from("x"), { filename: "run.exe", contentType: "application/x-msdownload" })
      .expect(400);
    expect(bad.body.error).toBe("unsupported_type");
    expect(await prisma.attachment.count()).toBe(0);
  });
});
