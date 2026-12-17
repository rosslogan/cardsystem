import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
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

const DAY = 86_400_000;

interface Fx {
  app: Express;
  cookie: string;
  boardId: string;
  listId: string;
  userId: string;
}

async function fixture(email: string): Promise<Fx> {
  const app = makeApp();
  const owner = await createActor(email);
  const ws = await seedWorkspace(owner.user.id);
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  const list = await seedList(board.id, "Backlog", "a0");
  return { app, cookie: owner.cookie, boardId: board.id, listId: list.id, userId: owner.user.id };
}

async function addCard(
  listId: string,
  data: {
    title: string;
    description?: string;
    dueDate?: Date | null;
    rank: string;
    archivedAt?: Date | null;
  },
): Promise<string> {
  const card = await prisma.card.create({
    data: {
      listId,
      title: data.title,
      description: data.description ?? null,
      dueDate: data.dueDate ?? null,
      rank: data.rank,
      archivedAt: data.archivedAt ?? null,
    },
  });
  return card.id;
}

/** Card titles returned across all lists. */
function titles(body: { lists: Array<{ cards: Array<{ title: string }> }> }): string[] {
  return body.lists.flatMap((list) => list.cards.map((card) => card.title));
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /api/boards/:boardId filtering", () => {
  it("returns the full active snapshot with no filters", async () => {
    const fx = await fixture("filter-default@example.test");
    await addCard(fx.listId, { title: "Alpha", rank: "a0" });
    await addCard(fx.listId, { title: "Beta", rank: "a1" });
    await addCard(fx.listId, { title: "Archived", rank: "a2", archivedAt: new Date() });

    const res = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .set("Cookie", fx.cookie)
      .expect(200);

    expect(titles(res.body)).toEqual(["Alpha", "Beta"]);
    expect(res.body.summary).toEqual({ matchedCards: 2, totalCards: 2, active: false });
  });

  it("matches keywords against title and description, case-insensitively", async () => {
    const fx = await fixture("filter-q@example.test");
    await addCard(fx.listId, { title: "Intake review", rank: "a0" });
    await addCard(fx.listId, { title: "Other", description: "includes INTAKE notes", rank: "a1" });
    await addCard(fx.listId, { title: "Unrelated", rank: "a2" });

    const res = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .query({ q: "intake" })
      .set("Cookie", fx.cookie)
      .expect(200);

    expect(titles(res.body).sort()).toEqual(["Intake review", "Other"]);
    expect(res.body.summary).toEqual({ matchedCards: 2, totalCards: 3, active: true });
  });

  it("returns an empty result set when nothing matches", async () => {
    const fx = await fixture("filter-empty@example.test");
    await addCard(fx.listId, { title: "Alpha", rank: "a0" });

    const res = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .query({ q: "no-such-card" })
      .set("Cookie", fx.cookie)
      .expect(200);

    expect(titles(res.body)).toEqual([]);
    expect(res.body.lists).toHaveLength(1);
    expect(res.body.summary).toEqual({ matchedCards: 0, totalCards: 1, active: true });
  });

  it("filters by label (any of the selected labels)", async () => {
    const fx = await fixture("filter-label@example.test");
    const ws = await prisma.board.findUniqueOrThrow({
      where: { id: fx.boardId },
      select: { workspaceId: true },
    });
    expect(ws.workspaceId).toBeTruthy();

    const urgent = await prisma.label.create({
      data: { boardId: fx.boardId, name: "Urgent", color: "red" },
    });
    const blocked = await prisma.label.create({
      data: { boardId: fx.boardId, name: "Blocked", color: "yellow" },
    });

    const a = await addCard(fx.listId, { title: "A", rank: "a0" });
    const b = await addCard(fx.listId, { title: "B", rank: "a1" });
    await addCard(fx.listId, { title: "C", rank: "a2" });
    await prisma.cardLabel.create({ data: { cardId: a, labelId: urgent.id } });
    await prisma.cardLabel.create({ data: { cardId: b, labelId: blocked.id } });

    const res = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .query({ labelIds: `${urgent.id},${blocked.id}` })
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(titles(res.body).sort()).toEqual(["A", "B"]);

    const single = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .query({ labelIds: blocked.id })
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(titles(single.body)).toEqual(["B"]);
  });

  it("filters by assignee", async () => {
    const fx = await fixture("filter-assignee@example.test");
    const other = await createActor("filter-assignee-other@example.test");
    const ws = await prisma.board.findUniqueOrThrow({
      where: { id: fx.boardId },
      select: { workspaceId: true },
    });
    await seedWorkspaceMember(ws.workspaceId, other.user.id, "MEMBER");

    const mine = await addCard(fx.listId, { title: "Mine", rank: "a0" });
    const theirs = await addCard(fx.listId, { title: "Theirs", rank: "a1" });
    await addCard(fx.listId, { title: "Nobody", rank: "a2" });
    await prisma.cardAssignee.create({ data: { cardId: mine, userId: fx.userId } });
    await prisma.cardAssignee.create({ data: { cardId: theirs, userId: other.user.id } });

    const res = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .query({ assigneeIds: other.user.id })
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(titles(res.body)).toEqual(["Theirs"]);
  });

  it("filters by due-date status", async () => {
    const fx = await fixture("filter-due@example.test");
    const now = Date.now();
    await addCard(fx.listId, { title: "Overdue", rank: "a0", dueDate: new Date(now - 5 * DAY) });
    await addCard(fx.listId, { title: "Soon", rank: "a1", dueDate: new Date(now + 2 * DAY) });
    await addCard(fx.listId, { title: "Later", rank: "a2", dueDate: new Date(now + 10 * DAY) });
    await addCard(fx.listId, { title: "None", rank: "a3", dueDate: null });

    const cases: Array<[string, string[]]> = [
      ["overdue", ["Overdue"]],
      ["due_soon", ["Soon"]],
      ["has_due_date", ["Overdue", "Soon", "Later"]],
      ["no_due_date", ["None"]],
    ];
    for (const [dueFilter, expected] of cases) {
      const res = await request(fx.app)
        .get(`/api/boards/${fx.boardId}`)
        .query({ dueFilter })
        .set("Cookie", fx.cookie)
        .expect(200);
      expect({ dueFilter, titles: titles(res.body).sort() }).toEqual({
        dueFilter,
        titles: [...expected].sort(),
      });
    }
  });

  it("combines keyword, label and due-date filters", async () => {
    const fx = await fixture("filter-combo@example.test");
    const now = Date.now();
    const label = await prisma.label.create({
      data: { boardId: fx.boardId, name: "Focus", color: "blue" },
    });

    const hit = await addCard(fx.listId, {
      title: "Review consent",
      rank: "a0",
      dueDate: new Date(now - 1 * DAY),
    });
    const wrongDue = await addCard(fx.listId, {
      title: "Review consent later",
      rank: "a1",
      dueDate: new Date(now + 20 * DAY),
    });
    const wrongLabel = await addCard(fx.listId, {
      title: "Review consent unlabelled",
      rank: "a2",
      dueDate: new Date(now - 2 * DAY),
    });
    await prisma.cardLabel.create({ data: { cardId: hit, labelId: label.id } });
    await prisma.cardLabel.create({ data: { cardId: wrongDue, labelId: label.id } });

    const res = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .query({ q: "review", labelIds: label.id, dueFilter: "overdue" })
      .set("Cookie", fx.cookie)
      .expect(200);

    expect(titles(res.body)).toEqual(["Review consent"]);
    expect(res.body.summary).toEqual({ matchedCards: 1, totalCards: 3, active: true });
    expect(wrongLabel).toBeTruthy();
  });

  it("only includes archived cards when includeArchived=true", async () => {
    const fx = await fixture("filter-archived@example.test");
    await addCard(fx.listId, { title: "Active", rank: "a0" });
    await addCard(fx.listId, { title: "Gone", rank: "a1", archivedAt: new Date() });

    const activeOnly = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(titles(activeOnly.body)).toEqual(["Active"]);

    const withArchived = await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .query({ includeArchived: "true" })
      .set("Cookie", fx.cookie)
      .expect(200);
    expect(titles(withArchived.body).sort()).toEqual(["Active", "Gone"]);
    expect(withArchived.body.summary.totalCards).toBe(2);
  });

  it("rejects an invalid dueFilter with 400", async () => {
    const fx = await fixture("filter-invalid@example.test");
    await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .query({ dueFilter: "whenever" })
      .set("Cookie", fx.cookie)
      .expect(400);
  });

  it("returns 403 and audits the denial for a non-member, and 404 when missing", async () => {
    const fx = await fixture("filter-403@example.test");
    const outsider = await createActor("filter-outsider@example.test");

    await request(fx.app)
      .get(`/api/boards/${fx.boardId}`)
      .query({ q: "anything" })
      .set("Cookie", outsider.cookie)
      .expect(403);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "board.read" });
    // The denied filter value is never persisted.
    expect(JSON.stringify(audits.map((a) => a.metadataJson))).not.toContain("anything");

    await request(fx.app)
      .get(`/api/boards/${UNKNOWN_ID}`)
      .set("Cookie", fx.cookie)
      .expect(404);
  });

  it("never writes the search term to application logs", async () => {
    const fx = await fixture("filter-logs@example.test");
    await addCard(fx.listId, { title: "Alpha", rank: "a0" });
    const canary = "canary-sensitive-term-9f2b";

    const captured: string[] = [];
    const originalOut = process.stdout.write.bind(process.stdout);
    const originalErr = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: unknown) => {
      captured.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown) => {
      captured.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;

    try {
      await request(fx.app)
        .get(`/api/boards/${fx.boardId}`)
        .query({ q: canary, dueFilter: "overdue" })
        .set("Cookie", fx.cookie)
        .expect(200);
    } finally {
      process.stdout.write = originalOut;
      process.stderr.write = originalErr;
    }

    const log = captured.join("\n");
    expect(log).not.toContain(canary);
    // The access log records the path only, without the query string.
    expect(log).toContain(`"path":"/api/boards/${fx.boardId}"`);
    expect(log).not.toContain("?q=");
  });
});
