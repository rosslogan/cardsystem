import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "../src/db";
import { makeApp } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedCard, seedList, seedWorkspace, seedWorkspaceMember } from "./helpers/seed";

/**
 * Bounded trigger -> action automations: CRUD authorization, each trigger/action
 * path, loop-prevention termination and zero-PHI AuditLog entries.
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
  const listA = await seedList(board.id, "A", "a0");
  const listB = await seedList(board.id, "B", "a1");
  const listC = await seedList(board.id, "C", "a2");
  const label = await prisma.label.create({ data: { boardId: board.id, name: "Hot", color: "red" } });
  const card = await seedCard(listA.id, "Task", "a0");
  return { owner, member, board, listA, listB, listC, label, card };
}

function createRule(
  app: ReturnType<typeof makeApp>,
  fx: Awaited<ReturnType<typeof fixture>>,
  body: Record<string, unknown>,
): request.Test {
  return request(app)
    .post(`/api/boards/${fx.board.id}/automations`)
    .set("Cookie", fx.owner.cookie)
    .send(body);
}

describe("automation CRUD authorization", () => {
  it("lets a member view but forbids creating, and requires auth", async () => {
    const fx = await fixture("auto-crud@example.test");
    const app = makeApp();

    await request(app).get(`/api/boards/${fx.board.id}/automations`).expect(401);

    await request(app)
      .get(`/api/boards/${fx.board.id}/automations`)
      .set("Cookie", fx.member.cookie)
      .expect(200);

    await request(app)
      .post(`/api/boards/${fx.board.id}/automations`)
      .set("Cookie", fx.member.cookie)
      .send({ name: "x", triggerType: "CHECKLIST_COMPLETED", triggerConfig: {}, actionType: "ARCHIVE_CARD", actionConfig: {} })
      .expect(403);
  });

  it("creates, updates, dry-runs and deletes a rule for an admin", async () => {
    const fx = await fixture("auto-lifecycle@example.test");
    const app = makeApp();

    const created = await createRule(app, fx, {
      name: "Move to B -> label",
      triggerType: "CARD_MOVED_TO_LIST",
      triggerConfig: { listId: fx.listB.id },
      actionType: "ADD_LABEL",
      actionConfig: { labelId: fx.label.id },
    }).expect(201);
    expect(created.body.automation.enabled).toBe(true);
    const ruleId = created.body.automation.id as string;

    await request(app)
      .patch(`/api/automations/${ruleId}`)
      .set("Cookie", fx.owner.cookie)
      .send({ enabled: false })
      .expect(200)
      .expect((res) => expect(res.body.automation.enabled).toBe(false));

    await request(app)
      .post(`/api/automations/${ruleId}/test`)
      .set("Cookie", fx.owner.cookie)
      .expect(200)
      .expect((res) => expect(Array.isArray(res.body.planned)).toBe(true));

    await request(app)
      .delete(`/api/automations/${ruleId}`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);
    expect(await prisma.automationRule.count()).toBe(0);
  });

  it("rejects malformed configs and cross-board references", async () => {
    const fx = await fixture("auto-validate@example.test");
    const app = makeApp();

    // Missing required trigger config.
    await createRule(app, fx, {
      name: "bad",
      triggerType: "CARD_MOVED_TO_LIST",
      triggerConfig: {},
      actionType: "ARCHIVE_CARD",
      actionConfig: {},
    }).expect(400);

    // Unknown list id (not on the board).
    await createRule(app, fx, {
      name: "bad-list",
      triggerType: "CARD_MOVED_TO_LIST",
      triggerConfig: { listId: "clzzzzzzzzzzzzzzzzzzzzzzzz" },
      actionType: "ARCHIVE_CARD",
      actionConfig: {},
    }).expect(400);
  });
});

describe("deterministic triggers and actions", () => {
  it("CARD_MOVED_TO_LIST runs ADD_LABEL and audits the execution", async () => {
    const fx = await fixture("auto-move@example.test");
    const app = makeApp();
    await createRule(app, fx, {
      name: "on move to B",
      triggerType: "CARD_MOVED_TO_LIST",
      triggerConfig: { listId: fx.listB.id },
      actionType: "ADD_LABEL",
      actionConfig: { labelId: fx.label.id },
    }).expect(201);

    await request(app)
      .patch(`/api/cards/${fx.card.id}/move`)
      .set("Cookie", fx.member.cookie)
      .send({ targetListId: fx.listB.id })
      .expect(200);

    const attached = await prisma.cardLabel.count({ where: { cardId: fx.card.id, labelId: fx.label.id } });
    expect(attached).toBe(1);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTOMATION_EXECUTED" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBeNull();
    expect(audits[0].metadataJson).toMatchObject({
      source: "system:automation",
      triggerType: "CARD_MOVED_TO_LIST",
      actionType: "ADD_LABEL",
      depth: 0,
    });
    // Zero-PHI: no card title leaks into the audit metadata.
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain("Task");
  });

  it("LABEL_ADDED runs POST_SYSTEM_COMMENT", async () => {
    const fx = await fixture("auto-label@example.test");
    const app = makeApp();
    await createRule(app, fx, {
      name: "label -> comment",
      triggerType: "LABEL_ADDED",
      triggerConfig: { labelId: fx.label.id },
      actionType: "POST_SYSTEM_COMMENT",
      actionConfig: { commentTemplate: "Follow-up required" },
    }).expect(201);

    await request(app)
      .post(`/api/cards/${fx.card.id}/labels`)
      .set("Cookie", fx.member.cookie)
      .send({ labelId: fx.label.id })
      .expect(201);

    const comments = await prisma.comment.findMany({ where: { cardId: fx.card.id } });
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toBe("Follow-up required");
    expect(comments[0].authorId).toBe(fx.owner.user.id);
  });

  it("CHECKLIST_COMPLETED runs ARCHIVE_CARD when the last item is checked", async () => {
    const fx = await fixture("auto-checklist@example.test");
    const app = makeApp();
    const checklist = await prisma.checklist.create({ data: { cardId: fx.card.id, title: "Steps", rank: "a0" } });
    const item = await prisma.checklistItem.create({
      data: { checklistId: checklist.id, content: "Only step", isDone: false, rank: "a0" },
    });
    await createRule(app, fx, {
      name: "all done -> archive",
      triggerType: "CHECKLIST_COMPLETED",
      triggerConfig: {},
      actionType: "ARCHIVE_CARD",
      actionConfig: {},
    }).expect(201);

    await request(app)
      .patch(`/api/checklist-items/${item.id}`)
      .set("Cookie", fx.member.cookie)
      .send({ isDone: true })
      .expect(200);

    const card = await prisma.card.findUniqueOrThrow({ where: { id: fx.card.id } });
    expect(card.archivedAt).not.toBeNull();
  });

  it("terminates chained rules (A->B, B->A) without looping", async () => {
    const fx = await fixture("auto-loop@example.test");
    const app = makeApp();
    // Rule 1: moved to B -> move to C. Rule 2: moved to C -> move to B.
    await createRule(app, fx, {
      name: "B then C",
      triggerType: "CARD_MOVED_TO_LIST",
      triggerConfig: { listId: fx.listB.id },
      actionType: "MOVE_CARD_TO_LIST",
      actionConfig: { listId: fx.listC.id },
    }).expect(201);
    await createRule(app, fx, {
      name: "C then B",
      triggerType: "CARD_MOVED_TO_LIST",
      triggerConfig: { listId: fx.listC.id },
      actionType: "MOVE_CARD_TO_LIST",
      actionConfig: { listId: fx.listB.id },
    }).expect(201);

    await request(app)
      .patch(`/api/cards/${fx.card.id}/move`)
      .set("Cookie", fx.member.cookie)
      .send({ targetListId: fx.listB.id })
      .expect(200);

    // Depth 0 (B->C) and depth 1 (C->B) ran; depth 2 was clamped.
    const audits = await prisma.auditLog.findMany({ where: { action: "AUTOMATION_EXECUTED" }, orderBy: { createdAt: "asc" } });
    expect(audits).toHaveLength(2);
    expect((audits[0].metadataJson as { depth: number }).depth).toBe(0);
    expect((audits[1].metadataJson as { depth: number }).depth).toBe(1);

    const card = await prisma.card.findUniqueOrThrow({ where: { id: fx.card.id } });
    expect(card.listId).toBe(fx.listB.id);
  });
});

describe("due-date sweep and dry-run", () => {
  it("sweeps an overdue card deterministically and dry-runs without mutating", async () => {
    const fx = await fixture("auto-due@example.test");
    const app = makeApp();
    await prisma.card.update({
      where: { id: fx.card.id },
      data: { dueDate: new Date("2020-01-01T00:00:00.000Z") },
    });
    const created = await createRule(app, fx, {
      name: "overdue -> label",
      triggerType: "DUE_DATE_OVERDUE",
      triggerConfig: {},
      actionType: "ADD_LABEL",
      actionConfig: { labelId: fx.label.id },
    }).expect(201);
    const ruleId = created.body.automation.id as string;

    // Dry run reports a match but mutates nothing.
    const dry = await request(app)
      .post(`/api/automations/${ruleId}/test`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);
    expect(dry.body.matchedCards).toBeGreaterThanOrEqual(1);
    expect(await prisma.cardLabel.count()).toBe(0);

    const sweep = await request(app)
      .post(`/api/boards/${fx.board.id}/automations/sweep`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);
    expect(sweep.body.executed).toBeGreaterThanOrEqual(1);
    expect(await prisma.cardLabel.count({ where: { cardId: fx.card.id, labelId: fx.label.id } })).toBe(1);
  });
});
