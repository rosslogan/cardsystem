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
  cookie: string;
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
  const card = await seedCard(list.id, "Card", "a0");
  return { app, cookie: owner.cookie, boardId: board.id, listId: list.id, cardId: card.id };
}

interface ViewerFx extends Fx {
  viewerCookie: string;
}

async function viewerFixture(email: string): Promise<ViewerFx> {
  const app = makeApp();
  const owner = await createActor(email);
  const viewer = await createActor(`viewer-${email}`);
  const ws = await seedWorkspace(owner.user.id);
  await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  await prisma.boardMember.create({
    data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
  });
  const list = await seedList(board.id, "Backlog", "a0");
  const card = await seedCard(list.id, "Card", "a0");
  return {
    app,
    cookie: owner.cookie,
    viewerCookie: viewer.cookie,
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

describe("board labels", () => {
  it("requires authentication", async () => {
    await request(makeApp()).post(`/api/boards/${UNKNOWN_ID}/labels`).send({}).expect(401);
  });

  it("creates, lists, updates and deletes a label with audits", async () => {
    const fx = await fixture("label-owner@example.test");

    const created = await request(fx.app)
      .post(`/api/boards/${fx.boardId}/labels`)
      .set("Cookie", fx.cookie)
      .send({ name: "Urgent", color: "red" })
      .expect(201);
    expect(created.body.label).toMatchObject({ boardId: fx.boardId, name: "Urgent", color: "red" });

    const listed = await request(fx.app)
      .get(`/api/boards/${fx.boardId}/labels`)
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(listed.body.labels).toHaveLength(1);

    const updated = await request(fx.app)
      .patch(`/api/labels/${created.body.label.id}`)
      .set("Cookie", fx.cookie)
      .send({ name: "Critical", color: "orange" })
      .expect(200);
    expect(updated.body.label).toMatchObject({ name: "Critical", color: "orange" });

    await request(fx.app)
      .delete(`/api/labels/${created.body.label.id}`)
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(await prisma.label.count()).toBe(0);

    const actions = (await prisma.auditLog.findMany()).map((a) => a.action);
    expect([...actions].sort()).toEqual(["LABEL_CREATE", "LABEL_DELETE", "LABEL_UPDATE"]);

    const createAudit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "LABEL_CREATE" },
    });
    // Structural metadata only - never the label name.
    expect(createAudit.metadataJson).toEqual({ boardId: fx.boardId, color: "red" });
  });

  it("returns 404 for unknown labels, 400 for an empty patch and 403 for a VIEWER", async () => {
    const fx = await fixture("label-errs@example.test");
    const created = await request(fx.app)
      .post(`/api/boards/${fx.boardId}/labels`)
      .set("Cookie", fx.cookie)
      .send({ name: "One", color: "blue" })
      .expect(201);

    await request(fx.app)
      .patch(`/api/labels/${UNKNOWN_ID}`)
      .set("Cookie", fx.cookie)
      .send({ name: "X" })
      .expect(404);

    await request(fx.app)
      .patch(`/api/labels/${created.body.label.id}`)
      .set("Cookie", fx.cookie)
      .send({})
      .expect(400);

    const vf = await viewerFixture("label-viewer-owner@example.test");
    await request(vf.app)
      .post(`/api/boards/${vf.boardId}/labels`)
      .set("Cookie", vf.viewerCookie)
      .send({ name: "Nope", color: "green" })
      .expect(403);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(denied.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "label.create" });
  });
});

describe("card labels", () => {
  it("attaches and detaches a board label with audits", async () => {
    const fx = await fixture("card-label-owner@example.test");
    const label = await request(fx.app)
      .post(`/api/boards/${fx.boardId}/labels`)
      .set("Cookie", fx.cookie)
      .send({ name: "Blocked", color: "yellow" })
      .expect(201);

    const attached = await request(fx.app)
      .post(`/api/cards/${fx.cardId}/labels`)
      .set("Cookie", fx.cookie)
      .send({ labelId: label.body.label.id })
      .expect(201);
    expect(attached.body.card.labels).toHaveLength(1);
    expect(attached.body.card.labels[0].name).toBe("Blocked");

    // Idempotent: a second attach does not duplicate the row or the audit.
    const again = await request(fx.app)
      .post(`/api/cards/${fx.cardId}/labels`)
      .set("Cookie", fx.cookie)
      .send({ labelId: label.body.label.id })
      .expect(200);
    expect(again.body.card.labels).toHaveLength(1);
    expect(await prisma.auditLog.count({ where: { action: "CARD_LABEL_ADD" } })).toBe(1);

    await request(fx.app)
      .delete(`/api/cards/${fx.cardId}/labels/${label.body.label.id}`)
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(await prisma.cardLabel.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "CARD_LABEL_REMOVE" } })).toBe(1);

    await request(fx.app)
      .delete(`/api/cards/${fx.cardId}/labels/${label.body.label.id}`)
      .set("Cookie", fx.cookie)
      .expect(404);
  });

  it("rejects a label from another board and an unknown label", async () => {
    const fx = await fixture("card-label-2@example.test");
    const otherBoard = await seedBoard(
      (await prisma.board.findUniqueOrThrow({ where: { id: fx.boardId } })).workspaceId,
      "Other",
    );
    const foreign = await prisma.label.create({
      data: { boardId: otherBoard.id, name: "Foreign", color: "purple" },
    });

    const res = await request(fx.app)
      .post(`/api/cards/${fx.cardId}/labels`)
      .set("Cookie", fx.cookie)
      .send({ labelId: foreign.id })
      .expect(400);
    expect(res.body.error).toBe("label_not_on_board");

    await request(fx.app)
      .post(`/api/cards/${fx.cardId}/labels`)
      .set("Cookie", fx.cookie)
      .send({ labelId: UNKNOWN_ID })
      .expect(404);
  });

  it("blocks a VIEWER from attaching/detaching labels", async () => {
    const vf = await viewerFixture("card-label-viewer@example.test");
    const label = await prisma.label.create({
      data: { boardId: vf.boardId, name: "One", color: "lime" },
    });

    await request(vf.app)
      .post(`/api/cards/${vf.cardId}/labels`)
      .set("Cookie", vf.viewerCookie)
      .send({ labelId: label.id })
      .expect(403);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(denied.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "card.label.add" });
  });
});

describe("checklists", () => {
  it("creates a checklist and surfaces it on the card and board snapshot", async () => {
    const fx = await fixture("checklist-owner@example.test");

    const created = await request(fx.app)
      .post(`/api/cards/${fx.cardId}/checklists`)
      .set("Cookie", fx.cookie)
      .send({ title: "Intake" })
      .expect(201);
    expect(created.body.checklist).toMatchObject({ cardId: fx.cardId, title: "Intake" });
    expect(created.body.checklist.items).toEqual([]);

    const detail = await request(fx.app)
      .get(`/api/cards/${fx.cardId}`)
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(detail.body.card.checklists).toHaveLength(1);

    const snapshot = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(snapshot.body.labels).toEqual([]);
    expect(snapshot.body.lists[0].cards[0].checklists).toHaveLength(1);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "CHECKLIST_CREATE" } });
    expect(audit.metadataJson).toEqual({ boardId: fx.boardId, cardId: fx.cardId });
  });

  it("renames and deletes a checklist", async () => {
    const fx = await fixture("checklist-2@example.test");
    const checklist = await prisma.checklist.create({
      data: { cardId: fx.cardId, title: "Old", rank: "a0" },
    });

    const renamed = await request(fx.app)
      .patch(`/api/checklists/${checklist.id}`)
      .set("Cookie", fx.cookie)
      .send({ title: "New" })
      .expect(200);
    expect(renamed.body.checklist.title).toBe("New");

    await request(fx.app)
      .patch(`/api/checklists/${UNKNOWN_ID}`)
      .set("Cookie", fx.cookie)
      .send({ title: "X" })
      .expect(404);

    await request(fx.app)
      .delete(`/api/checklists/${checklist.id}`)
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(await prisma.checklist.count()).toBe(0);

    const actions = (await prisma.auditLog.findMany()).map((a) => a.action);
    expect(actions).toContain("CHECKLIST_UPDATE");
    expect(actions).toContain("CHECKLIST_DELETE");
  });

  it("blocks a VIEWER from checklist mutations", async () => {
    const vf = await viewerFixture("checklist-viewer@example.test");

    await request(vf.app)
      .post(`/api/cards/${vf.cardId}/checklists`)
      .set("Cookie", vf.viewerCookie)
      .send({ title: "Nope" })
      .expect(403);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(denied.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "checklist.create" });
  });
});

describe("checklist items", () => {
  async function checklistFx(email: string): Promise<Fx & { checklistId: string }> {
    const fx = await fixture(email);
    const checklist = await prisma.checklist.create({
      data: { cardId: fx.cardId, title: "Tasks", rank: "a0" },
    });
    return { ...fx, checklistId: checklist.id };
  }

  it("appends items in ascending rank order and supports insert-between", async () => {
    const fx = await checklistFx("item-owner@example.test");

    const first = await request(fx.app)
      .post(`/api/checklists/${fx.checklistId}/items`)
      .set("Cookie", fx.cookie)
      .send({ content: "One" })
      .expect(201);
    const second = await request(fx.app)
      .post(`/api/checklists/${fx.checklistId}/items`)
      .set("Cookie", fx.cookie)
      .send({ content: "Two" })
      .expect(201);

    expect(first.body.item.rank < second.body.item.rank).toBe(true);
    expect(first.body.item.isDone).toBe(false);

    const inserted = await request(fx.app)
      .post(`/api/checklists/${fx.checklistId}/items`)
      .set("Cookie", fx.cookie)
      .send({ content: "One-B", afterItemId: first.body.item.id })
      .expect(201);
    expect(first.body.item.rank < inserted.body.item.rank).toBe(true);
    expect(inserted.body.item.rank < second.body.item.rank).toBe(true);

    // Existing ranks are untouched.
    const rows = await prisma.checklistItem.findMany({ where: { checklistId: fx.checklistId } });
    const byId = new Map(rows.map((r) => [r.id, r.rank]));
    expect(byId.get(first.body.item.id)).toBe(first.body.item.rank);
    expect(byId.get(second.body.item.id)).toBe(second.body.item.rank);

    await request(fx.app)
      .post(`/api/checklists/${fx.checklistId}/items`)
      .set("Cookie", fx.cookie)
      .send({ content: "Bad", afterItemId: UNKNOWN_ID })
      .expect(400);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "CHECKLIST_ITEM_CREATE" },
    });
    // Structural metadata only - never item content.
    expect(audit.metadataJson).toEqual({
      boardId: fx.boardId,
      cardId: fx.cardId,
      checklistId: fx.checklistId,
    });
    expect(JSON.stringify(audit.metadataJson)).not.toContain("One");
  });

  it("updates content, toggles done, reorders and deletes an item", async () => {
    const fx = await checklistFx("item-2@example.test");
    const a = await prisma.checklistItem.create({
      data: { checklistId: fx.checklistId, content: "A", rank: "a0" },
    });
    const b = await prisma.checklistItem.create({
      data: { checklistId: fx.checklistId, content: "B", rank: "a1" },
    });

    const toggled = await request(fx.app)
      .patch(`/api/checklist-items/${a.id}`)
      .set("Cookie", fx.cookie)
      .send({ isDone: true, content: "A2" })
      .expect(200);
    expect(toggled.body.item.isDone).toBe(true);
    expect(toggled.body.item.content).toBe("A2");

    const moved = await request(fx.app)
      .patch(`/api/checklist-items/${a.id}`)
      .set("Cookie", fx.cookie)
      .send({ afterItemId: b.id })
      .expect(200);
    expect(moved.body.item.rank > b.rank).toBe(true);

    await request(fx.app)
      .patch(`/api/checklist-items/${a.id}`)
      .set("Cookie", fx.cookie)
      .send({ afterItemId: UNKNOWN_ID })
      .expect(400);

    await request(fx.app)
      .delete(`/api/checklist-items/${a.id}`)
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(await prisma.checklistItem.count()).toBe(1);

    await request(fx.app)
      .delete(`/api/checklist-items/${UNKNOWN_ID}`)
      .set("Cookie", fx.cookie)
      .expect(404);

    const actions = (await prisma.auditLog.findMany())
      .map((x) => x.action)
      .filter((x) => x.startsWith("CHECKLIST_ITEM"));
    expect(actions).toContain("CHECKLIST_ITEM_UPDATE");
    expect(actions).toContain("CHECKLIST_ITEM_MOVE");
    expect(actions).toContain("CHECKLIST_ITEM_DELETE");
  });

  it("blocks a VIEWER from item mutations", async () => {
    const vf = await viewerFixture("item-viewer@example.test");
    const checklist = await prisma.checklist.create({
      data: { cardId: vf.cardId, title: "Tasks", rank: "a0" },
    });
    const item = await prisma.checklistItem.create({
      data: { checklistId: checklist.id, content: "A", rank: "a0" },
    });

    await request(vf.app)
      .patch(`/api/checklist-items/${item.id}`)
      .set("Cookie", vf.viewerCookie)
      .send({ isDone: true })
      .expect(403);

    await request(vf.app)
      .delete(`/api/checklist-items/${item.id}`)
      .set("Cookie", vf.viewerCookie)
      .expect(403);

    const stored = await prisma.checklistItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(stored.isDone).toBe(false);

    const denied = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    const actions = denied.map((a) => (a.metadataJson as { deniedAction: string }).deniedAction);
    expect(actions).toContain("checklist.item.update");
    expect(actions).toContain("checklist.item.delete");
  });
});
