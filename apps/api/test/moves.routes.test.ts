import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { prisma } from "../src/db";
import { makeApp } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedWorkspace, seedWorkspaceMember, UNKNOWN_ID } from "./helpers/seed";

const OUTSIDER_EMAIL = "move-outsider@example.test";

interface Actor {
  cookie: string;
}

async function ownerBoard(email: string): Promise<{ actor: Actor; boardId: string; workspaceId: string }> {
  const owner = await createActor(email);
  const ws = await seedWorkspace(owner.user.id);
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  return { actor: { cookie: owner.cookie }, boardId: board.id, workspaceId: ws.id };
}

async function addLists(
  app: Express,
  actor: Actor,
  boardId: string,
  names: string[],
): Promise<Array<{ id: string; name: string; rank: string }>> {
  const out: Array<{ id: string; name: string; rank: string }> = [];
  for (const name of names) {
    const res = await request(app)
      .post(`/api/boards/${boardId}/lists`)
      .set("Cookie", actor.cookie)
      .send({ name })
      .expect(201);
    out.push({ id: res.body.list.id, name, rank: res.body.list.rank });
  }
  return out;
}

async function addCards(
  app: Express,
  actor: Actor,
  listId: string,
  titles: string[],
): Promise<Array<{ id: string; title: string; rank: string }>> {
  const out: Array<{ id: string; title: string; rank: string }> = [];
  for (const title of titles) {
    const res = await request(app)
      .post(`/api/lists/${listId}/cards`)
      .set("Cookie", actor.cookie)
      .send({ title })
      .expect(201);
    out.push({ id: res.body.card.id, title, rank: res.body.card.rank });
  }
  return out;
}

/** Read the current rank order of a list's cards. */
async function cardOrder(listId: string): Promise<string[]> {
  const rows = await prisma.card.findMany({ where: { listId, archivedAt: null } });
  return rows.sort((a, b) => (a.rank < b.rank ? -1 : 1)).map((r) => r.title);
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("PATCH /api/lists/:listId/move", () => {
  it("requires authentication", async () => {
    await request(makeApp()).patch(`/api/lists/${UNKNOWN_ID}/move`).send({}).expect(401);
  });

  it("moves a list to the start, to the end and between neighbours", async () => {
    const app = makeApp();
    const { actor, boardId } = await ownerBoard("move-list-owner@example.test");
    const [a, b, c] = await addLists(app, actor, boardId, ["A", "B", "C"]);

    // C to the start.
    const toStart = await request(app)
      .patch(`/api/lists/${c.id}/move`)
      .set("Cookie", actor.cookie)
      .send({ beforeListId: a.id })
      .expect(200);
    expect(toStart.body.list.rank < a.rank).toBe(true);

    // C to the end.
    const toEnd = await request(app)
      .patch(`/api/lists/${c.id}/move`)
      .set("Cookie", actor.cookie)
      .send({})
      .expect(200);
    expect(toEnd.body.list.rank > b.rank).toBe(true);

    // C between A and B.
    const between = await request(app)
      .patch(`/api/lists/${c.id}/move`)
      .set("Cookie", actor.cookie)
      .send({ afterListId: a.id })
      .expect(200);
    expect(a.rank < between.body.list.rank).toBe(true);
    expect(between.body.list.rank < b.rank).toBe(true);

    // Only the moved row's rank changed.
    const rows = await prisma.list.findMany({ where: { boardId } });
    const byId = new Map(rows.map((r) => [r.id, r.rank]));
    expect(byId.get(a.id)).toBe(a.rank);
    expect(byId.get(b.id)).toBe(b.rank);

    const audits = await prisma.auditLog.findMany({ where: { action: "LIST_MOVE" } });
    expect(audits).toHaveLength(3);
    expect(audits[0].entityId).toBe(c.id);
    // Metadata carries structural identifiers only - never names or content.
    expect(audits[0].metadataJson).toEqual({ boardId });
  });

  it("preserves ordering across repeated moves between the same items", async () => {
    const app = makeApp();
    const { actor, boardId } = await ownerBoard("move-list-mono@example.test");
    const [a, b, c] = await addLists(app, actor, boardId, ["A", "B", "C"]);

    const orderedNames = async (): Promise<string[]> => {
      const rows = await prisma.list.findMany({ where: { boardId } });
      return rows.sort((x, y) => (x.rank < y.rank ? -1 : 1)).map((r) => r.name);
    };

    // Alternate B between "directly after A" and "at the end" several times.
    for (let i = 0; i < 6; i += 1) {
      const after = i % 2 === 0;
      const res = await request(app)
        .patch(`/api/lists/${b.id}/move`)
        .set("Cookie", actor.cookie)
        .send(after ? { afterListId: a.id } : {})
        .expect(200);

      const rank = res.body.list.rank as string;
      if (after) {
        expect(a.rank < rank).toBe(true);
        expect(rank < c.rank).toBe(true);
        expect(await orderedNames()).toEqual(["A", "B", "C"]);
      } else {
        expect(rank > c.rank).toBe(true);
        expect(await orderedNames()).toEqual(["A", "C", "B"]);
      }

      // Anchors are never renumbered by a move.
      const anchors = await prisma.list.findMany({ where: { id: { in: [a.id, c.id] } } });
      const byId = new Map(anchors.map((r) => [r.id, r.rank]));
      expect(byId.get(a.id)).toBe(a.rank);
      expect(byId.get(c.id)).toBe(c.rank);
    }
  });

  it("blocks a board VIEWER with 403 and logs AUTHZ_DENIED", async () => {
    const app = makeApp();
    const owner = await createActor("move-list-v-owner@example.test");
    const viewer = await createActor("move-list-viewer@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
    const board = await seedBoard(ws.id, "Board", owner.user.id);
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
    });
    const [a] = await addLists(app, { cookie: owner.cookie }, board.id, ["A"]);

    await request(app)
      .patch(`/api/lists/${a.id}/move`)
      .set("Cookie", viewer.cookie)
      .send({})
      .expect(403);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((x) => x.metadataJson)).toContainEqual({ deniedAction: "list.move" });
  });

  it("returns 404 for an unknown list and 400 for an unknown neighbour", async () => {
    const app = makeApp();
    const { actor, boardId } = await ownerBoard("move-list-404@example.test");
    const [a] = await addLists(app, actor, boardId, ["A"]);

    await request(app)
      .patch(`/api/lists/${UNKNOWN_ID}/move`)
      .set("Cookie", actor.cookie)
      .send({})
      .expect(404);

    await request(app)
      .patch(`/api/lists/${a.id}/move`)
      .set("Cookie", actor.cookie)
      .send({ afterListId: UNKNOWN_ID })
      .expect(400);
  });

  it("returns 403 for a non-member", async () => {
    const app = makeApp();
    const { actor, boardId } = await ownerBoard("move-list-outsider-owner@example.test");
    const outsider = await createActor(OUTSIDER_EMAIL);
    const [a] = await addLists(app, actor, boardId, ["A"]);

    await request(app)
      .patch(`/api/lists/${a.id}/move`)
      .set("Cookie", outsider.cookie)
      .send({})
      .expect(403);
  });
});

describe("PATCH /api/cards/:cardId/move", () => {
  it("requires authentication", async () => {
    await request(makeApp()).patch(`/api/cards/${UNKNOWN_ID}/move`).send({}).expect(401);
  });

  it("reorders a card within the same list", async () => {
    const app = makeApp();
    const { actor, boardId } = await ownerBoard("move-card-owner@example.test");
    const [list] = await addLists(app, actor, boardId, ["L"]);
    const [c1, c2, c3] = await addCards(app, actor, list.id, ["One", "Two", "Three"]);

    // Three to the top.
    const toTop = await request(app)
      .patch(`/api/cards/${c3.id}/move`)
      .set("Cookie", actor.cookie)
      .send({ targetListId: list.id, beforeCardId: c1.id })
      .expect(200);
    expect(toTop.body.card.rank < c1.rank).toBe(true);
    expect(await cardOrder(list.id)).toEqual(["Three", "One", "Two"]);

    // One to the end.
    const toEnd = await request(app)
      .patch(`/api/cards/${c1.id}/move`)
      .set("Cookie", actor.cookie)
      .send({ targetListId: list.id })
      .expect(200);
    expect(toEnd.body.card.rank > c2.rank).toBe(true);
    expect(await cardOrder(list.id)).toEqual(["Three", "Two", "One"]);

    const audits = await prisma.auditLog.findMany({ where: { action: "CARD_MOVE" } });
    expect(audits).toHaveLength(2);
    // Metadata carries structural identifiers only - never titles or content.
    expect(audits[0].metadataJson).toEqual({ boardId, listId: list.id });
  });

  it("moves a card across lists on the same board", async () => {
    const app = makeApp();
    const { actor, boardId } = await ownerBoard("move-card-cross@example.test");
    const [left, right] = await addLists(app, actor, boardId, ["Left", "Right"]);
    const [c1, c2] = await addCards(app, actor, left.id, ["One", "Two"]);
    const [r1] = await addCards(app, actor, right.id, ["R-One"]);

    const moved = await request(app)
      .patch(`/api/cards/${c2.id}/move`)
      .set("Cookie", actor.cookie)
      .send({ targetListId: right.id, afterCardId: r1.id })
      .expect(200);

    expect(moved.body.card.listId).toBe(right.id);
    expect(moved.body.card.rank > r1.rank).toBe(true);
    expect(await cardOrder(left.id)).toEqual(["One"]);
    expect(await cardOrder(right.id)).toEqual(["R-One", "Two"]);

    // Untouched rows keep their ranks.
    const c1row = await prisma.card.findUniqueOrThrow({ where: { id: c1.id } });
    const r1row = await prisma.card.findUniqueOrThrow({ where: { id: r1.id } });
    expect(c1row.rank).toBe(c1.rank);
    expect(r1row.rank).toBe(r1.rank);
  });

  it("moves a card into an empty list", async () => {
    const app = makeApp();
    const { actor, boardId } = await ownerBoard("move-card-empty@example.test");
    const [source, target] = await addLists(app, actor, boardId, ["Source", "Target"]);
    const [only] = await addCards(app, actor, source.id, ["Only"]);

    await request(app)
      .patch(`/api/cards/${only.id}/move`)
      .set("Cookie", actor.cookie)
      .send({ targetListId: target.id })
      .expect(200);

    expect(await cardOrder(source.id)).toEqual([]);
    expect(await cardOrder(target.id)).toEqual(["Only"]);
  });

  it("packing repeated moves between two anchors keeps ranks strictly ordered", async () => {
    const app = makeApp();
    const { actor, boardId } = await ownerBoard("move-card-mono@example.test");
    const [list] = await addLists(app, actor, boardId, ["L"]);
    const [a, b, x, y, z] = await addCards(app, actor, list.id, ["A", "B", "X", "Y", "Z"]);

    // Repeatedly move cards to sit directly after A, shrinking the gap each time.
    for (const card of [z, y, x]) {
      const res = await request(app)
        .patch(`/api/cards/${card.id}/move`)
        .set("Cookie", actor.cookie)
        .send({ targetListId: list.id, afterCardId: a.id })
        .expect(200);
      const rank = res.body.card.rank as string;
      expect(a.rank < rank).toBe(true);
      expect(rank < b.rank).toBe(true);
      // Anchors are never renumbered.
      const anchorA = await prisma.card.findUniqueOrThrow({ where: { id: a.id } });
      const anchorB = await prisma.card.findUniqueOrThrow({ where: { id: b.id } });
      expect(anchorA.rank).toBe(a.rank);
      expect(anchorB.rank).toBe(b.rank);
    }

    expect(await cardOrder(list.id)).toEqual(["A", "X", "Y", "Z", "B"]);
  });

  it("rejects a target list on another board with 400 and an unknown list with 404", async () => {
    const app = makeApp();
    const { actor, boardId, workspaceId } = await ownerBoard("move-card-board@example.test");
    const [list] = await addLists(app, actor, boardId, ["L"]);
    const [card] = await addCards(app, actor, list.id, ["One"]);

    // A list that belongs to a different board (same workspace).
    const otherBoard = await seedBoard(workspaceId, "Other");
    const otherList = await prisma.list.create({
      data: { boardId: otherBoard.id, name: "Other", rank: "a0" },
    });

    const res = await request(app)
      .patch(`/api/cards/${card.id}/move`)
      .set("Cookie", actor.cookie)
      .send({ targetListId: otherList.id })
      .expect(400);
    expect(res.body.error).toBe("cross_board_move");

    await request(app)
      .patch(`/api/cards/${card.id}/move`)
      .set("Cookie", actor.cookie)
      .send({ targetListId: UNKNOWN_ID })
      .expect(404);
  });

  it("blocks a board VIEWER with 403 and audits AUTHZ_DENIED", async () => {
    const app = makeApp();
    const owner = await createActor("move-card-v-owner@example.test");
    const viewer = await createActor("move-card-viewer@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
    const board = await seedBoard(ws.id, "Board", owner.user.id);
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
    });
    const [list] = await addLists(app, { cookie: owner.cookie }, board.id, ["L"]);
    const [card] = await addCards(app, { cookie: owner.cookie }, list.id, ["One"]);

    const before = await prisma.card.findUniqueOrThrow({ where: { id: card.id } });

    await request(app)
      .patch(`/api/cards/${card.id}/move`)
      .set("Cookie", viewer.cookie)
      .send({ targetListId: list.id })
      .expect(403);

    const after = await prisma.card.findUniqueOrThrow({ where: { id: card.id } });
    expect(after.rank).toBe(before.rank);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((x) => x.metadataJson)).toContainEqual({ deniedAction: "card.move" });
  });
});
