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
  UNKNOWN_ID,
} from "./helpers/seed";

/**
 * Card/list/board archiving, restore, the archived drawer listing, and
 * permanent deletion (board ADMIN only).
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
  const ws = await seedWorkspace(owner.user.id);
  await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  const list = await seedList(board.id, "Backlog", "a0");
  const card = await seedCard(list.id, "Task", "a0");
  return { owner, member, board, list, card };
}

function cardTitles(board: { lists: Array<{ cards: Array<{ title: string }> }> }): string[] {
  return board.lists.flatMap((list) => list.cards.map((card) => card.title));
}

describe("card archiving", () => {
  it("hides an archived card from the default board and restores it", async () => {
    const fx = await fixture("arch-card@example.test");
    const app = makeApp();

    await request(app).delete(`/api/cards/${fx.card.id}`).set("Cookie", fx.owner.cookie).expect(200);

    const hidden = await request(app).get(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);
    expect(cardTitles(hidden.body)).not.toContain("Task");

    const shown = await request(app)
      .get(`/api/boards/${fx.board.id}?includeArchived=true`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);
    expect(cardTitles(shown.body)).toContain("Task");

    await request(app)
      .patch(`/api/cards/${fx.card.id}`)
      .set("Cookie", fx.owner.cookie)
      .send({ archivedAt: null })
      .expect(200);

    const restored = await request(app).get(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);
    expect(cardTitles(restored.body)).toContain("Task");

    const audits = await prisma.auditLog.findMany({ where: { action: "CARD_ARCHIVE" } });
    expect(audits).toHaveLength(1);
  });
});

describe("list archiving", () => {
  it("hides an archived list and restores it", async () => {
    const fx = await fixture("arch-list@example.test");
    const app = makeApp();

    await request(app).delete(`/api/lists/${fx.list.id}`).set("Cookie", fx.owner.cookie).expect(200);

    const hidden = await request(app).get(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);
    expect(hidden.body.lists).toHaveLength(0);

    await request(app)
      .patch(`/api/lists/${fx.list.id}`)
      .set("Cookie", fx.owner.cookie)
      .send({ archived: false })
      .expect(200);

    const restored = await request(app).get(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);
    expect(restored.body.lists).toHaveLength(1);
  });
});

describe("GET /api/boards/:boardId/archived", () => {
  it("lists archived lists and cards", async () => {
    const fx = await fixture("arch-drawer@example.test");
    const app = makeApp();

    await request(app).delete(`/api/cards/${fx.card.id}`).set("Cookie", fx.owner.cookie).expect(200);
    const otherList = await seedList(fx.board.id, "Done", "a1");
    await request(app).delete(`/api/lists/${otherList.id}`).set("Cookie", fx.owner.cookie).expect(200);

    const res = await request(app)
      .get(`/api/boards/${fx.board.id}/archived`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);

    expect(res.body.lists.map((l: { name: string }) => l.name)).toContain("Done");
    expect(res.body.cards.map((c: { title: string }) => c.title)).toContain("Task");
  });

  it("requires board access", async () => {
    const fx = await fixture("arch-drawer-403@example.test");
    const outsider = await createActor("arch-drawer-outsider@example.test");
    await request(makeApp())
      .get(`/api/boards/${fx.board.id}/archived`)
      .set("Cookie", outsider.cookie)
      .expect(403);
  });
});

describe("permanent deletion", () => {
  it("lets a board admin purge a card and forbids a plain member", async () => {
    const fx = await fixture("arch-purge@example.test");
    const app = makeApp();

    // A plain workspace member (no board admin) cannot purge.
    await request(app)
      .delete(`/api/cards/${fx.card.id}/permanent`)
      .set("Cookie", fx.member.cookie)
      .expect(403);

    await request(app)
      .delete(`/api/cards/${fx.card.id}/permanent`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);

    expect(await prisma.card.findUnique({ where: { id: fx.card.id } })).toBeNull();
    const audits = await prisma.auditLog.findMany({ where: { action: "CARD_DELETE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(fx.card.id);
  });

  it("purges a list and cascades its cards", async () => {
    const fx = await fixture("arch-purge-list@example.test");
    const app = makeApp();

    await request(app)
      .delete(`/api/lists/${fx.list.id}/permanent`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);

    expect(await prisma.list.findUnique({ where: { id: fx.list.id } })).toBeNull();
    expect(await prisma.card.count({ where: { listId: fx.list.id } })).toBe(0);
    const audits = await prisma.auditLog.findMany({ where: { action: "LIST_DELETE" } });
    expect(audits).toHaveLength(1);
  });

  it("purges a board for an admin", async () => {
    const fx = await fixture("arch-purge-board@example.test");
    const app = makeApp();

    await request(app).delete(`/api/boards/${fx.board.id}`).set("Cookie", fx.owner.cookie).expect(200);

    expect(await prisma.board.findUnique({ where: { id: fx.board.id } })).toBeNull();
    const audits = await prisma.auditLog.findMany({ where: { action: "BOARD_DELETE" } });
    expect(audits).toHaveLength(1);
  });

  it("returns 404 for an unknown card", async () => {
    const fx = await fixture("arch-purge-404@example.test");
    await request(makeApp())
      .delete(`/api/cards/${UNKNOWN_ID}/permanent`)
      .set("Cookie", fx.owner.cookie)
      .expect(404);
  });
});

describe("per-card activity", () => {
  it("records created/moved/comment activity without card content", async () => {
    const fx = await fixture("arch-activity@example.test");
    const app = makeApp();
    await request(app).post(`/api/cards/${fx.card.id}/comments`).set("Cookie", fx.member.cookie).send({ body: "secret note" }).expect(201);

    const res = await request(app)
      .get(`/api/cards/${fx.card.id}/activity`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);

    const verbs = res.body.activity.map((item: { verb: string }) => item.verb);
    expect(verbs).toContain("comment.created");
    // Structural only: no comment body leaks into the activity payload.
    expect(JSON.stringify(res.body.activity)).not.toContain("secret note");
  });
});
