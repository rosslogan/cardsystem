import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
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
  UNKNOWN_ID,
} from "./helpers/seed";

interface Fx {
  app: Express;
  ownerCookie: string;
  boardId: string;
  listId: string;
  cardId: string;
}

async function fixture(email: string): Promise<Fx> {
  const app = makeApp();
  const owner = await createActor(email);
  const ws = await seedWorkspace(owner.user.id);
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  const list = await seedList(board.id, "Backlog", "a0");
  const card = await seedCard(list.id, "Original", "a0");
  return {
    app,
    ownerCookie: owner.cookie,
    boardId: board.id,
    listId: list.id,
    cardId: card.id,
  };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /api/cards/:cardId", () => {
  it("requires authentication", async () => {
    await request(makeApp()).get(`/api/cards/${UNKNOWN_ID}`).expect(401);
  });

  it("returns the card with its assignees", async () => {
    const fx = await fixture("detail-owner@example.test");
    const member = await createActor("detail-member@example.test");
    const workspace = await prisma.board.findUniqueOrThrow({
      where: { id: fx.boardId },
      select: { workspaceId: true },
    });
    await seedWorkspaceMember(workspace.workspaceId, member.user.id, "MEMBER");
    await prisma.cardAssignee.create({ data: { cardId: fx.cardId, userId: member.user.id } });

    const res = await request(fx.app)
      .get(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);

    expect(res.body.card.id).toBe(fx.cardId);
    expect(res.body.card.title).toBe("Original");
    expect(res.body.card.assignees).toHaveLength(1);
    expect(res.body.card.assignees[0]).toMatchObject({
      userId: member.user.id,
      email: "detail-member@example.test",
    });
  });

  it("returns 403 and audits the denial for a non-member, and 404 when missing", async () => {
    const fx = await fixture("detail-403-owner@example.test");
    const outsider = await createActor("detail-outsider@example.test");

    await request(fx.app)
      .get(`/api/cards/${fx.cardId}`)
      .set("Cookie", outsider.cookie)
      .expect(403);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "card.read" });

    await request(fx.app)
      .get(`/api/cards/${UNKNOWN_ID}`)
      .set("Cookie", fx.ownerCookie)
      .expect(404);
  });
});

describe("PATCH /api/cards/:cardId detail editing", () => {
  it("updates title/description and clears start and due dates with null", async () => {
    const fx = await fixture("patch-owner@example.test");
    const start = new Date("2027-01-01T00:00:00.000Z").toISOString();
    const due = new Date("2027-02-01T00:00:00.000Z").toISOString();

    await request(fx.app)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: start, dueDate: due, description: "First" })
      .expect(200);

    const withDates = await prisma.card.findUniqueOrThrow({ where: { id: fx.cardId } });
    expect(withDates.startDate?.toISOString()).toBe(start);
    expect(withDates.dueDate?.toISOString()).toBe(due);

    const res = await request(fx.app)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ startDate: null, dueDate: null, description: null })
      .expect(200);

    expect(res.body.card.startDate).toBeNull();
    expect(res.body.card.dueDate).toBeNull();
    expect(res.body.card.description).toBeNull();

    const audits = await prisma.auditLog.findMany({ where: { action: "CARD_UPDATE" } });
    expect(audits).toHaveLength(2);
    // Structural metadata only - no titles, descriptions or dates. The edit
    // snapshot adds a zero-PHI `history` digest map.
    expect(audits[0].metadataJson).toEqual({
      boardId: fx.boardId,
      listId: fx.listId,
      archived: false,
      history: expect.any(Object),
    });
  });

  it("archives with archived:true and restores with archivedAt:null", async () => {
    const fx = await fixture("patch-archive@example.test");

    const archived = await request(fx.app)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ archived: true })
      .expect(200);
    expect(archived.body.card.archivedAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "CARD_ARCHIVE" } })).toBe(1);

    const restored = await request(fx.app)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({ archivedAt: null })
      .expect(200);
    expect(restored.body.card.archivedAt).toBeNull();
  });

  it("returns 400 for an empty patch and 404 for an unknown card", async () => {
    const fx = await fixture("patch-400@example.test");
    await request(fx.app)
      .patch(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.ownerCookie)
      .send({})
      .expect(400);
    await request(fx.app)
      .patch(`/api/cards/${UNKNOWN_ID}`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "X" })
      .expect(404);
  });
});

describe("card assignees", () => {
  it("adds a workspace member, is idempotent, and audits only real changes", async () => {
    const fx = await fixture("assign-owner@example.test");
    const member = await createActor("assign-member@example.test");
    const workspace = await prisma.board.findUniqueOrThrow({
      where: { id: fx.boardId },
      select: { workspaceId: true },
    });
    await seedWorkspaceMember(workspace.workspaceId, member.user.id, "MEMBER");

    const first = await request(fx.app)
      .post(`/api/cards/${fx.cardId}/assignees`)
      .set("Cookie", fx.ownerCookie)
      .send({ userId: member.user.id })
      .expect(201);

    expect(first.body.card.assignees).toHaveLength(1);
    expect(first.body.card.assignees[0].userId).toBe(member.user.id);

    const second = await request(fx.app)
      .post(`/api/cards/${fx.cardId}/assignees`)
      .set("Cookie", fx.ownerCookie)
      .send({ userId: member.user.id })
      .expect(200);
    expect(second.body.card.assignees).toHaveLength(1);

    expect(await prisma.cardAssignee.count({ where: { cardId: fx.cardId } })).toBe(1);
    const audits = await prisma.auditLog.findMany({ where: { action: "CARD_ASSIGNEE_ADD" } });
    expect(audits).toHaveLength(1);
    // IDs only - never the assignee's email or name.
    expect(audits[0].metadataJson).toEqual({
      boardId: fx.boardId,
      listId: fx.listId,
      assigneeUserId: member.user.id,
    });
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain("assign-member@example.test");
  });

  it("accepts a board member and rejects a non-member or unknown user", async () => {
    const fx = await fixture("assign2-owner@example.test");
    const boardOnly = await createActor("assign-boardonly@example.test");
    const stranger = await createActor("assign-stranger@example.test");
    await prisma.boardMember.create({
      data: { boardId: fx.boardId, userId: boardOnly.user.id, role: "MEMBER" },
    });

    await request(fx.app)
      .post(`/api/cards/${fx.cardId}/assignees`)
      .set("Cookie", fx.ownerCookie)
      .send({ userId: boardOnly.user.id })
      .expect(201);

    const rejected = await request(fx.app)
      .post(`/api/cards/${fx.cardId}/assignees`)
      .set("Cookie", fx.ownerCookie)
      .send({ userId: stranger.user.id })
      .expect(400);
    expect(rejected.body.error).toBe("assignee_not_a_member");

    await request(fx.app)
      .post(`/api/cards/${fx.cardId}/assignees`)
      .set("Cookie", fx.ownerCookie)
      .send({ userId: UNKNOWN_ID })
      .expect(404);
  });

  it("removes an assignee and audits it, and 404s for a missing assignment", async () => {
    const fx = await fixture("assign3-owner@example.test");
    const member = await createActor("assign3-member@example.test");
    const workspace = await prisma.board.findUniqueOrThrow({
      where: { id: fx.boardId },
      select: { workspaceId: true },
    });
    await seedWorkspaceMember(workspace.workspaceId, member.user.id, "MEMBER");

    await request(fx.app)
      .post(`/api/cards/${fx.cardId}/assignees`)
      .set("Cookie", fx.ownerCookie)
      .send({ userId: member.user.id })
      .expect(201);

    const removed = await request(fx.app)
      .delete(`/api/cards/${fx.cardId}/assignees/${member.user.id}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    expect(removed.body.card.assignees).toHaveLength(0);
    expect(await prisma.cardAssignee.count({ where: { cardId: fx.cardId } })).toBe(0);

    const audits = await prisma.auditLog.findMany({ where: { action: "CARD_ASSIGNEE_REMOVE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].metadataJson).toEqual({
      boardId: fx.boardId,
      listId: fx.listId,
      assigneeUserId: member.user.id,
    });

    await request(fx.app)
      .delete(`/api/cards/${fx.cardId}/assignees/${member.user.id}`)
      .set("Cookie", fx.ownerCookie)
      .expect(404);
  });

  it("blocks a board VIEWER from edits and assignee changes with 403 + AUTHZ_DENIED", async () => {
    const owner = await createActor("viewer-owner@example.test");
    const viewer = await createActor("viewer-viewer@example.test");
    const member = await createActor("viewer-member@example.test");
    const app = makeApp();
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
    await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");
    const board = await seedBoard(ws.id, "Board", owner.user.id);
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
    });
    const list = await seedList(board.id, "L", "a0");
    const card = await seedCard(list.id, "Read only", "a0");

    await request(app)
      .patch(`/api/cards/${card.id}`)
      .set("Cookie", viewer.cookie)
      .send({ title: "Nope" })
      .expect(403);

    await request(app)
      .post(`/api/cards/${card.id}/assignees`)
      .set("Cookie", viewer.cookie)
      .send({ userId: member.user.id })
      .expect(403);

    await request(app)
      .delete(`/api/cards/${card.id}/assignees/${member.user.id}`)
      .set("Cookie", viewer.cookie)
      .expect(403);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    const actions = denied.map((a) => (a.metadataJson as { deniedAction: string }).deniedAction);
    expect(actions).toContain("card.update");
    expect(actions).toContain("card.assignee.add");
    expect(actions).toContain("card.assignee.remove");

    // No unauthorized mutation happened.
    const stored = await prisma.card.findUniqueOrThrow({ where: { id: card.id } });
    expect(stored.title).toBe("Read only");
    expect(await prisma.cardAssignee.count({ where: { cardId: card.id } })).toBe(0);
  });
});

describe("assignees in board and move payloads", () => {
  it("includes assignees on cards returned by the board snapshot", async () => {
    const fx = await fixture("snapshot-owner@example.test");
    const member = await createActor("snapshot-member@example.test");
    const workspace = await prisma.board.findUniqueOrThrow({
      where: { id: fx.boardId },
      select: { workspaceId: true },
    });
    await seedWorkspaceMember(workspace.workspaceId, member.user.id, "MEMBER");
    await prisma.cardAssignee.create({ data: { cardId: fx.cardId, userId: member.user.id } });

    const res = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);

    const card = res.body.lists[0].cards[0];
    expect(card.assignees).toHaveLength(1);
    expect(card.assignees[0].userId).toBe(member.user.id);
  });

  it("includes assignees on the card returned by a move", async () => {
    const fx = await fixture("move-assignee-owner@example.test");
    const member = await createActor("move-assignee-member@example.test");
    const workspace = await prisma.board.findUniqueOrThrow({
      where: { id: fx.boardId },
      select: { workspaceId: true },
    });
    await seedWorkspaceMember(workspace.workspaceId, member.user.id, "MEMBER");
    await prisma.cardAssignee.create({ data: { cardId: fx.cardId, userId: member.user.id } });

    const res = await request(fx.app)
      .patch(`/api/cards/${fx.cardId}/move`)
      .set("Cookie", fx.ownerCookie)
      .send({ targetListId: fx.listId })
      .expect(200);

    expect(res.body.card.assignees).toHaveLength(1);
    expect(res.body.card.assignees[0].userId).toBe(member.user.id);
  });
});
