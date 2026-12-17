import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "../src/db";
import { makeApp } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import {
  createActor,
  seedBoard,
  seedList,
  seedWorkspace,
  seedWorkspaceMember,
  UNKNOWN_ID,
} from "./helpers/seed";

const OUTSIDER_EMAIL = "list-outsider@example.test";

async function boardFor(ownerId: string): Promise<string> {
  const ws = await seedWorkspace(ownerId);
  const board = await seedBoard(ws.id, "Board", ownerId);
  return board.id;
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("POST /api/boards/:boardId/lists", () => {
  it("requires authentication", async () => {
    await request(makeApp()).post(`/api/boards/${UNKNOWN_ID}/lists`).send({ name: "x" }).expect(401);
  });

  it("creates a list at the end and writes an audit row", async () => {
    const owner = await createActor("list-create-owner@example.test");
    const boardId = await boardFor(owner.user.id);

    const res = await request(makeApp())
      .post(`/api/boards/${boardId}/lists`)
      .set("Cookie", owner.cookie)
      .send({ name: "Backlog" })
      .expect(201);

    expect(res.body.list.name).toBe("Backlog");
    expect(typeof res.body.list.rank).toBe("string");
    expect(res.body.list.rank.length).toBeGreaterThan(0);
    expect(res.body.list.archivedAt).toBeNull();

    const audits = await prisma.auditLog.findMany({ where: { action: "LIST_CREATE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(res.body.list.id);
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain("Backlog");
  });

  it("produces strictly ascending ranks for sequential appends without touching other rows", async () => {
    const owner = await createActor("list-order-owner@example.test");
    const boardId = await boardFor(owner.user.id);
    const app = makeApp();

    const first = await request(app)
      .post(`/api/boards/${boardId}/lists`)
      .set("Cookie", owner.cookie)
      .send({ name: "One" })
      .expect(201);
    const second = await request(app)
      .post(`/api/boards/${boardId}/lists`)
      .set("Cookie", owner.cookie)
      .send({ name: "Two" })
      .expect(201);
    const third = await request(app)
      .post(`/api/boards/${boardId}/lists`)
      .set("Cookie", owner.cookie)
      .send({ name: "Three" })
      .expect(201);

    const r1 = first.body.list.rank as string;
    const r2 = second.body.list.rank as string;
    const r3 = third.body.list.rank as string;
    expect(r1 < r2).toBe(true);
    expect(r2 < r3).toBe(true);

    // Insert between the first and second: only a new key is minted.
    const inserted = await request(app)
      .post(`/api/boards/${boardId}/lists`)
      .set("Cookie", owner.cookie)
      .send({ name: "One-and-a-half", afterListId: first.body.list.id })
      .expect(201);

    const ri = inserted.body.list.rank as string;
    expect(r1 < ri).toBe(true);
    expect(ri < r2).toBe(true);

    // Existing ranks are unchanged (no integer index cascade).
    const rows = await prisma.list.findMany({ where: { boardId } });
    const byId = new Map(rows.map((row) => [row.id, row.rank]));
    expect(byId.get(first.body.list.id)).toBe(r1);
    expect(byId.get(second.body.list.id)).toBe(r2);
    expect(byId.get(third.body.list.id)).toBe(r3);
    expect(await prisma.list.count({ where: { boardId } })).toBe(4);
  });

  it("returns 400 for an unknown afterListId", async () => {
    const owner = await createActor("list-badafter-owner@example.test");
    const boardId = await boardFor(owner.user.id);
    await request(makeApp())
      .post(`/api/boards/${boardId}/lists`)
      .set("Cookie", owner.cookie)
      .send({ name: "X", afterListId: UNKNOWN_ID })
      .expect(400);
  });

  it("returns 403 for a non-member and audits the denial", async () => {
    const owner = await createActor("list-403-owner@example.test");
    const outsider = await createActor(OUTSIDER_EMAIL);
    const boardId = await boardFor(owner.user.id);

    await request(makeApp())
      .post(`/api/boards/${boardId}/lists`)
      .set("Cookie", outsider.cookie)
      .send({ name: "Nope" })
      .expect(403);

    expect(await prisma.list.count()).toBe(0);
    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "list.create" });
  });

  it("returns 403 for a board VIEWER", async () => {
    const owner = await createActor("list-viewer-owner@example.test");
    const viewer = await createActor("list-viewer@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
    const board = await seedBoard(ws.id, "Board", owner.user.id);
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
    });

    await request(makeApp())
      .post(`/api/boards/${board.id}/lists`)
      .set("Cookie", viewer.cookie)
      .send({ name: "Nope" })
      .expect(403);
  });
});

describe("PATCH /api/lists/:listId", () => {
  it("renames a list and writes an audit row", async () => {
    const owner = await createActor("list-patch-owner@example.test");
    const boardId = await boardFor(owner.user.id);
    const list = await seedList(boardId, "Old", "a0");

    const res = await request(makeApp())
      .patch(`/api/lists/${list.id}`)
      .set("Cookie", owner.cookie)
      .send({ name: "New" })
      .expect(200);

    expect(res.body.list.name).toBe("New");
    const audits = await prisma.auditLog.findMany({ where: { action: "LIST_UPDATE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(list.id);
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain("New");
  });

  it("archives a list via archived:true and audits LIST_ARCHIVE", async () => {
    const owner = await createActor("list-archive-owner@example.test");
    const boardId = await boardFor(owner.user.id);
    const list = await seedList(boardId, "Doomed", "a0");

    const res = await request(makeApp())
      .patch(`/api/lists/${list.id}`)
      .set("Cookie", owner.cookie)
      .send({ archived: true })
      .expect(200);

    expect(res.body.list.archivedAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "LIST_ARCHIVE" } })).toBe(1);
  });

  it("blocks a board VIEWER with 403", async () => {
    const owner = await createActor("list-patchv-owner@example.test");
    const viewer = await createActor("list-patchviewer@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
    const board = await seedBoard(ws.id, "Board", owner.user.id);
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
    });
    const list = await seedList(board.id, "Read Only", "a0");

    await request(makeApp())
      .patch(`/api/lists/${list.id}`)
      .set("Cookie", viewer.cookie)
      .send({ name: "Nope" })
      .expect(403);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "list.update" });
  });

  it("returns 404 for an unknown list and 400 for an empty patch", async () => {
    const owner = await createActor("list-404-owner@example.test");
    await request(makeApp())
      .patch(`/api/lists/${UNKNOWN_ID}`)
      .set("Cookie", owner.cookie)
      .send({ name: "X" })
      .expect(404);

    const boardId = await boardFor(owner.user.id);
    const list = await seedList(boardId, "A", "a0");
    await request(makeApp())
      .patch(`/api/lists/${list.id}`)
      .set("Cookie", owner.cookie)
      .send({})
      .expect(400);
  });
});

describe("DELETE /api/lists/:listId", () => {
  it("archives the list and audits LIST_ARCHIVE", async () => {
    const owner = await createActor("list-del-owner@example.test");
    const boardId = await boardFor(owner.user.id);
    const list = await seedList(boardId, "Gone", "a0");

    const res = await request(makeApp())
      .delete(`/api/lists/${list.id}`)
      .set("Cookie", owner.cookie)
      .expect(200);

    expect(res.body.list.archivedAt).not.toBeNull();
    const stored = await prisma.list.findUniqueOrThrow({ where: { id: list.id } });
    expect(stored.archivedAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "LIST_ARCHIVE" } })).toBe(1);
  });

  it("returns 403 for a non-member", async () => {
    const owner = await createActor("list-del2-owner@example.test");
    const outsider = await createActor(OUTSIDER_EMAIL);
    const boardId = await boardFor(owner.user.id);
    const list = await seedList(boardId, "Safe", "a0");

    await request(makeApp())
      .delete(`/api/lists/${list.id}`)
      .set("Cookie", outsider.cookie)
      .expect(403);
  });
});
