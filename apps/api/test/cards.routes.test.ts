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

const OUTSIDER_EMAIL = "card-outsider@example.test";

interface Fixture {
  ownerCookie: string;
  boardId: string;
  listId: string;
}

/** Board + one seeded list (rank "a0") for list-scoped tests. */
async function fixture(email: string): Promise<Fixture> {
  const base = await boardFixture(email);
  const list = await seedList(base.boardId, "Backlog", "a0");
  return { ...base, listId: list.id };
}

/** Actor + workspace + board with no lists yet. */
async function boardFixture(email: string): Promise<{ ownerCookie: string; boardId: string }> {
  const owner = await createActor(email);
  const ws = await seedWorkspace(owner.user.id);
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  return { ownerCookie: owner.cookie, boardId: board.id };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("POST /api/lists/:listId/cards", () => {
  it("requires authentication", async () => {
    await request(makeApp()).post(`/api/lists/${UNKNOWN_ID}/cards`).send({ title: "x" }).expect(401);
  });

  it("creates a card at the end with optional dates and writes an audit row", async () => {
    const fx = await fixture("card-create-owner@example.test");
    const due = new Date("2027-01-15T12:00:00.000Z").toISOString();

    const res = await request(makeApp())
      .post(`/api/lists/${fx.listId}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "Review intake", description: "Initial pass", dueDate: due })
      .expect(201);

    expect(res.body.card.title).toBe("Review intake");
    expect(res.body.card.description).toBe("Initial pass");
    expect(res.body.card.dueDate).toBe(due);
    expect(res.body.card.startDate).toBeNull();
    expect(res.body.card.archivedAt).toBeNull();
    expect(typeof res.body.card.rank).toBe("string");

    const audits = await prisma.auditLog.findMany({ where: { action: "CARD_CREATE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(res.body.card.id);
    const meta = JSON.stringify(audits[0].metadataJson);
    expect(meta).not.toContain("Review intake");
    expect(meta).not.toContain("Initial pass");
  });

  it("orders sequential cards by fractional rank and inserts between neighbours", async () => {
    const fx = await fixture("card-order-owner@example.test");
    const app = makeApp();

    const c1 = await request(app)
      .post(`/api/lists/${fx.listId}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "One" })
      .expect(201);
    const c2 = await request(app)
      .post(`/api/lists/${fx.listId}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "Two" })
      .expect(201);
    const c3 = await request(app)
      .post(`/api/lists/${fx.listId}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "Three" })
      .expect(201);

    const r1 = c1.body.card.rank as string;
    const r2 = c2.body.card.rank as string;
    const r3 = c3.body.card.rank as string;
    expect(r1 < r2).toBe(true);
    expect(r2 < r3).toBe(true);

    const mid = await request(app)
      .post(`/api/lists/${fx.listId}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "One-B", afterCardId: c1.body.card.id })
      .expect(201);
    const rMid = mid.body.card.rank as string;
    expect(r1 < rMid).toBe(true);
    expect(rMid < r2).toBe(true);

    const stored = await prisma.card.findMany({ where: { listId: fx.listId } });
    const byId = new Map(stored.map((row) => [row.id, row.rank]));
    expect(byId.get(c1.body.card.id)).toBe(r1);
    expect(byId.get(c2.body.card.id)).toBe(r2);
    expect(byId.get(c3.body.card.id)).toBe(r3);
  });

  it("returns 400 for an unknown afterCardId and 404 for an unknown list", async () => {
    const fx = await fixture("card-badids@example.test");
    await request(makeApp())
      .post(`/api/lists/${fx.listId}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "X", afterCardId: UNKNOWN_ID })
      .expect(400);

    await request(makeApp())
      .post(`/api/lists/${UNKNOWN_ID}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "X" })
      .expect(404);
  });

  it("returns 400 for an empty title", async () => {
    const fx = await fixture("card-400@example.test");
    await request(makeApp())
      .post(`/api/lists/${fx.listId}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "   " })
      .expect(400);
  });

  it("returns 403 for a non-member and audits the denial", async () => {
    const fx = await fixture("card-403-owner@example.test");
    const outsider = await createActor(OUTSIDER_EMAIL);

    await request(makeApp())
      .post(`/api/lists/${fx.listId}/cards`)
      .set("Cookie", outsider.cookie)
      .send({ title: "Nope" })
      .expect(403);

    expect(await prisma.card.count()).toBe(0);
    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "card.create" });
  });
});

describe("PATCH /api/cards/:cardId", () => {
  it("updates title/description/dates and writes CARD_UPDATE", async () => {
    const fx = await fixture("card-patch-owner@example.test");
    const card = await seedCard(fx.listId, "Old", "a0");
    const due = new Date("2027-03-01T00:00:00.000Z").toISOString();

    const res = await request(makeApp())
      .patch(`/api/cards/${card.id}`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "New", description: "More detail", dueDate: due })
      .expect(200);

    expect(res.body.card.title).toBe("New");
    expect(res.body.card.description).toBe("More detail");
    expect(res.body.card.dueDate).toBe(due);

    const audits = await prisma.auditLog.findMany({ where: { action: "CARD_UPDATE" } });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain("New");
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain("More detail");
  });

  it("archives via archived:true and audits CARD_ARCHIVE", async () => {
    const fx = await fixture("card-arch-owner@example.test");
    const card = await seedCard(fx.listId, "Doomed", "a0");

    const res = await request(makeApp())
      .patch(`/api/cards/${card.id}`)
      .set("Cookie", fx.ownerCookie)
      .send({ archived: true })
      .expect(200);

    expect(res.body.card.archivedAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "CARD_ARCHIVE" } })).toBe(1);
  });

  it("returns 404 for an unknown card and 400 for an empty patch", async () => {
    const fx = await fixture("card-patch-404@example.test");
    await request(makeApp())
      .patch(`/api/cards/${UNKNOWN_ID}`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "X" })
      .expect(404);

    const card = await seedCard(fx.listId, "A", "a0");
    await request(makeApp())
      .patch(`/api/cards/${card.id}`)
      .set("Cookie", fx.ownerCookie)
      .send({})
      .expect(400);
  });
});

describe("DELETE /api/cards/:cardId", () => {
  it("archives the card and audits CARD_ARCHIVE", async () => {
    const fx = await fixture("card-del-owner@example.test");
    const card = await seedCard(fx.listId, "Gone", "a0");

    const res = await request(makeApp())
      .delete(`/api/cards/${card.id}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);

    expect(res.body.card.archivedAt).not.toBeNull();
    const stored = await prisma.card.findUniqueOrThrow({ where: { id: card.id } });
    expect(stored.archivedAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "CARD_ARCHIVE" } })).toBe(1);
  });

  it("returns 403 for a board VIEWER", async () => {
    const owner = await createActor("card-delv-owner@example.test");
    const viewer = await createActor("card-delviewer@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
    const board = await seedBoard(ws.id, "Board", owner.user.id);
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
    });
    const list = await seedList(board.id, "Read Only", "a0");
    const card = await seedCard(list.id, "Safe", "a0");

    await request(makeApp())
      .delete(`/api/cards/${card.id}`)
      .set("Cookie", viewer.cookie)
      .expect(403);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "card.archive" });
  });
});

describe("GET /api/boards/:boardId snapshot", () => {
  it("returns non-archived lists ordered by rank with non-archived cards ordered by rank", async () => {
    const fx = await boardFixture("card-snapshot-owner@example.test");
    const app = makeApp();

    const one = await request(app)
      .post(`/api/boards/${fx.boardId}/lists`)
      .set("Cookie", fx.ownerCookie)
      .send({ name: "One" })
      .expect(201);
    const two = await request(app)
      .post(`/api/boards/${fx.boardId}/lists`)
      .set("Cookie", fx.ownerCookie)
      .send({ name: "Two" })
      .expect(201);
    const three = await request(app)
      .post(`/api/boards/${fx.boardId}/lists`)
      .set("Cookie", fx.ownerCookie)
      .send({ name: "Three" })
      .expect(201);

    const c1 = await request(app)
      .post(`/api/lists/${one.body.list.id}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "Card A" })
      .expect(201);
    const c2 = await request(app)
      .post(`/api/lists/${one.body.list.id}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "Card B" })
      .expect(201);
    const c3 = await request(app)
      .post(`/api/lists/${one.body.list.id}/cards`)
      .set("Cookie", fx.ownerCookie)
      .send({ title: "Card C" })
      .expect(201);

    // Archive the middle list and the middle card.
    await request(app)
      .delete(`/api/lists/${two.body.list.id}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);
    await request(app).delete(`/api/cards/${c2.body.card.id}`).set("Cookie", fx.ownerCookie).expect(200);

    const res = await request(app)
      .get(`/api/boards/${fx.boardId}`)
      .set("Cookie", fx.ownerCookie)
      .expect(200);

    const names = res.body.lists.map((l: { name: string }) => l.name);
    expect(names).toEqual(["One", "Three"]);

    const oneList = res.body.lists.find((l: { id: string }) => l.id === one.body.list.id);
    expect(oneList.cards.map((c: { id: string }) => c.id)).toEqual([
      c1.body.card.id,
      c3.body.card.id,
    ]);
    expect(oneList.cards.map((c: { title: string }) => c.title)).toEqual(["Card A", "Card C"]);
    expect(three.body.list.rank > two.body.list.rank).toBe(true);
  });
});
