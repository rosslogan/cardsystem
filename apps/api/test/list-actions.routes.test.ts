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
 * List actions & duplication: duplicate card, copy list, sort list, move all
 * cards. Every mutation is board-authorized and audited with ids/counts only.
 */

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function fixture(email: string) {
  const owner = await createActor(email, "Owner");
  const member = await createActor(`member-${email}`, "Member");
  const viewer = await createActor(`viewer-${email}`, "Viewer");
  const ws = await seedWorkspace(owner.user.id);
  await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");
  await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  await prisma.boardMember.create({
    data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
  });
  const list = await seedList(board.id, "Backlog", "a0");
  const other = await seedList(board.id, "Done", "a1");
  const card = await seedCard(list.id, "Task", "a0");
  return { owner, member, viewer, board, list, other, card };
}

function orderedTitles(body: { lists: Array<{ id: string; cards: Array<{ title: string; rank: string }> }> }, listId: string): string[] {
  const list = body.lists.find((entry) => entry.id === listId);
  return list ? list.cards.map((card) => card.title) : [];
}

describe("POST /api/cards/:id/duplicate", () => {
  it("copies content and places the copy directly below the source", async () => {
    const fx = await fixture("act-dup@example.test");
    const app = makeApp();

    const label = await prisma.label.create({ data: { boardId: fx.board.id, name: "Urgent", color: "red" } });
    await prisma.cardLabel.create({ data: { cardId: fx.card.id, labelId: label.id } });
    const checklist = await prisma.checklist.create({
      data: { cardId: fx.card.id, title: "Steps", rank: "a0" },
    });
    await prisma.checklistItem.create({
      data: { checklistId: checklist.id, content: "Step 1", isDone: true, rank: "a0" },
    });
    await prisma.card.update({
      where: { id: fx.card.id },
      data: { description: "notes", dueDate: new Date("2030-01-02T00:00:00.000Z") },
    });
    await seedCard(fx.list.id, "Next", "a1");

    const res = await request(app)
      .post(`/api/cards/${fx.card.id}/duplicate`)
      .set("Cookie", fx.member.cookie)
      .send({})
      .expect(201);

    expect(res.body.card.title).toBe("Copy of Task");
    expect(res.body.card.description).toBe("notes");
    expect(res.body.card.dueDate).not.toBeNull();
    expect(res.body.card.labels.map((l: { name: string }) => l.name)).toContain("Urgent");
    expect(res.body.card.checklists).toHaveLength(1);
    expect(res.body.card.checklists[0].items[0]).toMatchObject({ content: "Step 1", isDone: true });

    const board = await request(app).get(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);
    const titles = orderedTitles(board.body, fx.list.id);
    // below source, before the next card
    expect(titles).toEqual(["Task", "Copy of Task", "Next"]);

    const audits = await prisma.auditLog.findMany({ where: { action: "CARD_CREATE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].metadataJson).toMatchObject({ duplicatedFrom: fx.card.id });
  });

  it("appends to another list when a target list is given", async () => {
    const fx = await fixture("act-dup-target@example.test");
    const app = makeApp();
    await seedCard(fx.other.id, "Existing", "a0");

    const res = await request(app)
      .post(`/api/cards/${fx.card.id}/duplicate`)
      .set("Cookie", fx.member.cookie)
      .send({ targetListId: fx.other.id })
      .expect(201);
    expect(res.body.card.listId).toBe(fx.other.id);

    const board = await request(app).get(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);
    expect(orderedTitles(board.body, fx.other.id)).toEqual(["Existing", "Copy of Task"]);
  });

  it("forbids a viewer", async () => {
    const fx = await fixture("act-dup-viewer@example.test");
    await request(makeApp())
      .post(`/api/cards/${fx.card.id}/duplicate`)
      .set("Cookie", fx.viewer.cookie)
      .send({})
      .expect(403);
  });
});

describe("POST /api/lists/:id/copy", () => {
  it("copies the list and its non-archived cards", async () => {
    const fx = await fixture("act-copy@example.test");
    const app = makeApp();

    const archived = await seedCard(fx.list.id, "Archived card", "a1");
    await prisma.card.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
    const label = await prisma.label.create({ data: { boardId: fx.board.id, name: "Bug", color: "orange" } });
    await prisma.cardLabel.create({ data: { cardId: fx.card.id, labelId: label.id } });

    const res = await request(app)
      .post(`/api/lists/${fx.list.id}/copy`)
      .set("Cookie", fx.member.cookie)
      .send({})
      .expect(201);
    expect(res.body.list.name).toBe("Copy of Backlog");

    const copiedList = res.body.list.id as string;
    const board = await request(app).get(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);
    const copiedTitles = orderedTitles(board.body, copiedList);
    expect(copiedTitles).toEqual(["Task"]);

    const copiedCards = await prisma.card.findMany({ where: { listId: copiedList }, include: { labels: true } });
    expect(copiedCards).toHaveLength(1);
    expect(copiedCards[0].labels).toHaveLength(1);
  });

  it("forbids a viewer", async () => {
    const fx = await fixture("act-copy-viewer@example.test");
    await request(makeApp())
      .post(`/api/lists/${fx.list.id}/copy`)
      .set("Cookie", fx.viewer.cookie)
      .send({})
      .expect(403);
  });
});

describe("POST /api/lists/:id/sort", () => {
  it("sorts by due date (nulls last) and persists the order", async () => {
    const fx = await fixture("act-sort@example.test");
    const app = makeApp();
    const later = await seedCard(fx.list.id, "Later", "a1");
    const sooner = await seedCard(fx.list.id, "Sooner", "a2");
    const none = await seedCard(fx.list.id, "No date", "a3");
    await prisma.card.update({ where: { id: later.id }, data: { dueDate: new Date("2031-01-01T00:00:00.000Z") } });
    await prisma.card.update({ where: { id: sooner.id }, data: { dueDate: new Date("2030-01-01T00:00:00.000Z") } });
    // fx.card ("Task") has no due date; `none` has none too.

    const res = await request(app)
      .post(`/api/lists/${fx.list.id}/sort`)
      .set("Cookie", fx.member.cookie)
      .send({ by: "dueDateAsc" })
      .expect(200);
    expect(res.body.cards.map((c: { title: string }) => c.title)).toEqual([
      "Sooner",
      "Later",
      "Task",
      "No date",
    ]);

    const board = await request(app).get(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);
    expect(orderedTitles(board.body, fx.list.id)).toEqual(["Sooner", "Later", "Task", "No date"]);
  });

  it("sorts by title ascending and rejects an unknown key", async () => {
    const fx = await fixture("act-sort-title@example.test");
    const app = makeApp();
    await seedCard(fx.list.id, "Alpha", "a1");
    await seedCard(fx.list.id, "Zeta", "a2");

    const res = await request(app)
      .post(`/api/lists/${fx.list.id}/sort`)
      .set("Cookie", fx.member.cookie)
      .send({ by: "titleAsc" })
      .expect(200);
    expect(res.body.cards.map((c: { title: string }) => c.title)).toEqual(["Alpha", "Task", "Zeta"]);

    await request(app)
      .post(`/api/lists/${fx.list.id}/sort`)
      .set("Cookie", fx.member.cookie)
      .send({ by: "sideways" })
      .expect(400);
  });
});

describe("POST /api/lists/:id/move-all-cards", () => {
  it("moves every non-archived card to the target list", async () => {
    const fx = await fixture("act-moveall@example.test");
    const app = makeApp();
    const second = await seedCard(fx.list.id, "Second", "a1");
    const archived = await seedCard(fx.list.id, "Archived", "a2");
    await prisma.card.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
    await seedCard(fx.other.id, "Existing", "a0");

    const res = await request(app)
      .post(`/api/lists/${fx.list.id}/move-all-cards`)
      .set("Cookie", fx.member.cookie)
      .send({ targetListId: fx.other.id })
      .expect(200);
    expect(res.body.moved).toBe(2);
    expect(res.body.targetListId).toBe(fx.other.id);

    const remaining = await prisma.card.findMany({ where: { listId: fx.list.id, archivedAt: null } });
    expect(remaining).toHaveLength(0);
    void second;

    const board = await request(app).get(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);
    expect(orderedTitles(board.body, fx.other.id)).toEqual(["Existing", "Task", "Second"]);
  });

  it("rejects moving a list onto itself", async () => {
    const fx = await fixture("act-moveall-self@example.test");
    await request(makeApp())
      .post(`/api/lists/${fx.list.id}/move-all-cards`)
      .set("Cookie", fx.owner.cookie)
      .send({ targetListId: fx.list.id })
      .expect(400);
  });
});

describe("filter contract", () => {
  it("supports the completed (archived) and unassigned filters", async () => {
    const fx = await fixture("act-filter@example.test");
    const app = makeApp();
    await request(app).delete(`/api/cards/${fx.card.id}`).set("Cookie", fx.owner.cookie).expect(200);

    const completed = await request(app)
      .get(`/api/boards/${fx.board.id}?dueFilter=completed`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);
    expect(orderedTitles(completed.body, fx.list.id)).toEqual(["Task"]);

    const unassigned = await request(app)
      .get(`/api/boards/${fx.board.id}?assigneeIds=unassigned`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);
    expect(unassigned.body.summary.matchedCards).toBe(0);
  });
});
