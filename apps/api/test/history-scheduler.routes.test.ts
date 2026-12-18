import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "../src/db";
import { makeApp, makeConfig } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedCard, seedList, seedWorkspace, seedWorkspaceMember } from "./helpers/seed";
import { createAutomationSweeper } from "../src/scheduler";

/**
 * Morning decisions: change-history snapshots, theme authz widening, and the
 * opt-in automation sweeper + system-actor attribution.
 */

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function fixture(email: string) {
  const owner = await createActor(email, "Owner");
  const ws = await seedWorkspace(owner.user.id);
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  const list = await seedList(board.id, "Backlog", "a0");
  const card = await seedCard(list.id, "Task", "a0");
  return { owner, ws, board, list, card };
}

describe("change-history snapshots (zero-PHI)", () => {
  it("records an edit digest for comments without storing the body", async () => {
    const fx = await fixture("hist-comment@example.test");
    const app = makeApp();
    const created = await request(app)
      .post(`/api/cards/${fx.card.id}/comments`)
      .set("Cookie", fx.owner.cookie)
      .send({ body: "first version" })
      .expect(201);

    await request(app)
      .patch(`/api/comments/${created.body.comment.id}`)
      .set("Cookie", fx.owner.cookie)
      .send({ body: "second version" })
      .expect(200);

    const audits = await prisma.auditLog.findMany({ where: { action: "COMMENT_UPDATE" } });
    expect(audits).toHaveLength(1);
    const metadata = audits[0].metadataJson as {
      history: { changed: string[]; fields: Record<string, { priorHash: string; newHash: string }> };
    };
    expect(metadata.history.changed).toContain("body");
    expect(metadata.history.fields.body.priorHash).not.toBe(metadata.history.fields.body.newHash);
    // Zero-PHI: neither comment body appears in the audit metadata.
    const serialized = JSON.stringify(audits[0].metadataJson);
    expect(serialized).not.toContain("first version");
    expect(serialized).not.toContain("second version");
  });

  it("records changed field names for card, list and board edits", async () => {
    const fx = await fixture("hist-fields@example.test");
    const app = makeApp();

    await request(app)
      .patch(`/api/cards/${fx.card.id}`)
      .set("Cookie", fx.owner.cookie)
      .send({ dueDate: "2030-05-01T00:00:00.000Z" })
      .expect(200);
    await request(app)
      .patch(`/api/lists/${fx.list.id}`)
      .set("Cookie", fx.owner.cookie)
      .send({ name: "Renamed" })
      .expect(200);
    await request(app)
      .patch(`/api/boards/${fx.board.id}`)
      .set("Cookie", fx.owner.cookie)
      .send({ name: "Renamed board" })
      .expect(200);
    await request(app)
      .patch(`/api/boards/${fx.board.id}/theme`)
      .set("Cookie", fx.owner.cookie)
      .send({ theme: "forest" })
      .expect(200);

    const cardAudit = await prisma.auditLog.findFirst({ where: { action: "CARD_UPDATE" } });
    expect((cardAudit?.metadataJson as { history: { changed: string[] } }).history.changed).toContain("dueDate");

    const listAudit = await prisma.auditLog.findFirst({ where: { action: "LIST_UPDATE" } });
    expect((listAudit?.metadataJson as { history: { changed: string[] } }).history.changed).toContain("name");

    const boardAudit = await prisma.auditLog.findFirst({ where: { action: "BOARD_UPDATE" } });
    expect((boardAudit?.metadataJson as { history: { changed: string[] } }).history.changed).toContain("name");

    const themeAudit = await prisma.auditLog.findFirst({ where: { action: "BOARD_THEME_UPDATE" } });
    expect((themeAudit?.metadataJson as { history: { changed: string[] } }).history.changed).toContain("theme");
  });
});

describe("theme picker authz widening", () => {
  it("reports the caller workspace role and lets a workspace ADMIN set the theme", async () => {
    const owner = await createActor("theme-ws-owner@example.test", "Owner");
    const wsAdmin = await createActor("theme-ws-admin@example.test", "Ws Admin");
    const member = await createActor("theme-ws-member@example.test", "Member");
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, wsAdmin.user.id, "ADMIN");
    await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");
    const board = await seedBoard(ws.id, "Board", owner.user.id);
    const app = makeApp();

    // The caller's workspace role is surfaced for the picker.
    const detail = await request(app).get(`/api/boards/${board.id}`).set("Cookie", wsAdmin.cookie).expect(200);
    expect(detail.body.callerWorkspaceRole).toBe("ADMIN");
    expect(detail.body.board.role).toBeNull();

    // Workspace ADMIN (no direct board membership) may set the theme.
    await request(app)
      .patch(`/api/boards/${board.id}/theme`)
      .set("Cookie", wsAdmin.cookie)
      .send({ theme: "plum" })
      .expect(200);
    expect((await prisma.board.findUniqueOrThrow({ where: { id: board.id } })).theme).toBe("plum");

    // A plain workspace member may not.
    await request(app)
      .patch(`/api/boards/${board.id}/theme`)
      .set("Cookie", member.cookie)
      .send({ theme: "forest" })
      .expect(403);
  });
});

describe("opt-in automation sweeper", () => {
  it("skips an overlapping tick (in-flight mutex)", async () => {
    const sweeper = createAutomationSweeper(
      makeConfig({ AUTOMATION_SWEEP_ENABLED: "true", AUTOMATION_SWEEP_INTERVAL_MS: "1000" }),
    );
    const first = sweeper.runTick();
    const second = sweeper.runTick();
    const [a, b] = await Promise.all([first, second]);
    expect(a.ran).toBe(true);
    expect(b.ran).toBe(false);
    // Once the first tick settles, the guard releases.
    expect((await sweeper.runTick()).ran).toBe(true);
    sweeper.stop();
  });
});

describe("automation system-actor attribution", () => {
  it("attributes POST_SYSTEM_COMMENT to the configured system actor (fallback: creator)", async () => {
    const fx = await fixture("auto-system@example.test");
    const system = await createActor("automation-bot@example.test", "Automation Bot");
    const label = await prisma.label.create({ data: { boardId: fx.board.id, name: "Hot", color: "red" } });

    const app = makeApp({ AUTOMATION_SYSTEM_ACTOR_EMAIL: "automation-bot@example.test" });
    await request(app)
      .post(`/api/boards/${fx.board.id}/automations`)
      .set("Cookie", fx.owner.cookie)
      .send({
        name: "label -> comment",
        triggerType: "LABEL_ADDED",
        triggerConfig: { labelId: label.id },
        actionType: "POST_SYSTEM_COMMENT",
        actionConfig: { commentTemplate: "System follow-up" },
      })
      .expect(201);

    await request(app)
      .post(`/api/cards/${fx.card.id}/labels`)
      .set("Cookie", fx.owner.cookie)
      .send({ labelId: label.id })
      .expect(201);

    const comment = await prisma.comment.findFirstOrThrow({ where: { cardId: fx.card.id } });
    expect(comment.body).toBe("System follow-up");
    expect(comment.authorId).toBe(system.user.id);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTOMATION_EXECUTED" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBeNull();
    expect(audits[0].metadataJson).toMatchObject({ source: "system:automation" });
  });

  it("falls back to the rule creator when no system actor is configured", async () => {
    const fx = await fixture("auto-system-fallback@example.test");
    const label = await prisma.label.create({ data: { boardId: fx.board.id, name: "Hot", color: "red" } });
    const app = makeApp();

    await request(app)
      .post(`/api/boards/${fx.board.id}/automations`)
      .set("Cookie", fx.owner.cookie)
      .send({
        name: "label -> comment",
        triggerType: "LABEL_ADDED",
        triggerConfig: { labelId: label.id },
        actionType: "POST_SYSTEM_COMMENT",
        actionConfig: { commentTemplate: "Fallback follow-up" },
      })
      .expect(201);
    await request(app)
      .post(`/api/cards/${fx.card.id}/labels`)
      .set("Cookie", fx.owner.cookie)
      .send({ labelId: label.id })
      .expect(201);

    const comment = await prisma.comment.findFirstOrThrow({ where: { cardId: fx.card.id } });
    expect(comment.authorId).toBe(fx.owner.user.id);
  });
});
