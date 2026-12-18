import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "../src/db";
import { makeApp } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedCard, seedList, seedWorkspace, seedWorkspaceMember } from "./helpers/seed";

/**
 * AuditLog append-only guarantee and the board JSON/CSV export endpoints.
 */

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("AuditLog append-only enforcement", () => {
  it("installs the append-only trigger and rejects UPDATE / DELETE", async () => {
    const triggers = await prisma.$queryRawUnsafe<{ tgname: string }[]>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = '"AuditLog"'::regclass AND NOT tgisinternal`,
    );
    expect(triggers.map((row) => row.tgname)).toContain("audit_log_append_only");

    const row = await prisma.auditLog.create({
      data: { actorId: null, action: "TEST_APPEND_ONLY", entityType: "Test", entityId: "x" },
    });

    await expect(
      prisma.$executeRawUnsafe(`UPDATE "AuditLog" SET "action" = 'TAMPERED' WHERE "id" = $1`, row.id),
    ).rejects.toThrow(/append-only/i);
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE "id" = $1`, row.id),
    ).rejects.toThrow(/append-only/i);

    expect(await prisma.auditLog.count({ where: { id: row.id } })).toBe(1);
  });

  it("documents the DB-role note: the trigger guards rows for every role, TRUNCATE is owner-only", async () => {
    const [info] = await prisma.$queryRawUnsafe<{ current: string; owner: string }[]>(
      `SELECT current_user AS current, (SELECT tableowner FROM pg_tables WHERE tablename = 'AuditLog') AS owner`,
    );
    // Tests run as the table owner (so CASCADE test resets work); a production
    // application role should be a *non-owner* so it cannot TRUNCATE the log.
    expect(info.owner).toBeTruthy();
    expect(info.current).toBe(info.owner);
  });
});

async function fixture(email: string) {
  const owner = await createActor(email, "Owner");
  const outsider = await createActor(`outsider-${email}`, "Outsider");
  const ws = await seedWorkspace(owner.user.id);
  const board = await seedBoard(ws.id, "Board", owner.user.id);
  const list = await seedList(board.id, "Backlog", "a0");
  const card = await seedCard(list.id, "Export me", "a0");
  const label = await prisma.label.create({ data: { boardId: board.id, name: "Hot", color: "red" } });
  await prisma.cardLabel.create({ data: { cardId: card.id, labelId: label.id } });
  const checklist = await prisma.checklist.create({ data: { cardId: card.id, title: "Steps", rank: "a0" } });
  await prisma.checklistItem.create({ data: { checklistId: checklist.id, content: "do it", isDone: true, rank: "a0" } });
  await seedWorkspaceMember(ws.id, outsider.user.id, "MEMBER"); // member of ws, but let's use a true outsider
  await prisma.workspaceMember.deleteMany({ where: { workspaceId: ws.id, userId: outsider.user.id } });
  return { owner, outsider, board, list, card };
}

describe("GET /api/boards/:boardId/export", () => {
  it("returns a downloadable JSON snapshot and audits the export", async () => {
    const fx = await fixture("export-json@example.test");
    const res = await request(makeApp())
      .get(`/api/boards/${fx.board.id}/export?format=json`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);

    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.headers["content-type"]).toContain("application/json");
    const body = JSON.parse(res.text);
    expect(body.board.id).toBe(fx.board.id);
    expect(body.lists[0].cards[0].title).toBe("Export me");
    expect(body.lists[0].cards[0].labels[0].name).toBe("Hot");
    expect(body.lists[0].cards[0].checklists[0].done).toBe(1);
    // No secrets in the snapshot.
    expect(res.text).not.toContain("passwordHash");

    const audits = await prisma.auditLog.findMany({ where: { action: "BOARD_EXPORT" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].metadataJson).toMatchObject({ boardId: fx.board.id, format: "json" });
  });

  it("returns CSV with an attachment disposition", async () => {
    const fx = await fixture("export-csv@example.test");
    const res = await request(makeApp())
      .get(`/api/boards/${fx.board.id}/export?format=csv`)
      .set("Cookie", fx.owner.cookie)
      .expect(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.text.split("\r\n")[0]).toBe(
      "list,card,description,start_date,due_date,labels,assignees,checklist",
    );
    expect(res.text).toContain('"Export me"');
  });

  it("denies an outsider and requires auth", async () => {
    const fx = await fixture("export-403@example.test");
    await request(makeApp()).get(`/api/boards/${fx.board.id}/export`).expect(401);
    await request(makeApp())
      .get(`/api/boards/${fx.board.id}/export`)
      .set("Cookie", fx.outsider.cookie)
      .expect(403);
  });
});
