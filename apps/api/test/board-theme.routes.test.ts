import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "../src/db";
import { makeApp } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedWorkspace, seedWorkspaceMember, UNKNOWN_ID } from "./helpers/seed";

/**
 * Board theme persistence (`PATCH /api/boards/:boardId/theme`).
 *
 * A theme is a curated preset id plus an optional bounded custom accent hex;
 * every board defaults to `deep-ocean`.
 */

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Board theme persistence", () => {
  it("defaults new boards to the deep-ocean theme", async () => {
    const owner = await createActor("theme-owner@example.test");
    const ws = await seedWorkspace(owner.user.id);

    const res = await request(makeApp())
      .post("/api/boards")
      .set("Cookie", owner.cookie)
      .send({ workspaceId: ws.id, name: "Themed" })
      .expect(201);

    expect(res.body.board.theme).toBe("deep-ocean");
    expect(res.body.board.customAccentHex).toBeNull();
  });

  it("requires authentication", async () => {
    await request(makeApp())
      .patch(`/api/boards/${UNKNOWN_ID}/theme`)
      .send({ theme: "forest" })
      .expect(401);
  });

  it("persists a preset theme and custom accent for a board ADMIN", async () => {
    const owner = await createActor("theme-admin@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Themed", owner.user.id);
    const app = makeApp();

    const res = await request(app)
      .patch(`/api/boards/${board.id}/theme`)
      .set("Cookie", owner.cookie)
      .send({ theme: "forest", customAccentHex: "#166534" })
      .expect(200);
    expect(res.body.board.theme).toBe("forest");
    expect(res.body.board.customAccentHex).toBe("#166534");

    const row = await prisma.board.findUniqueOrThrow({ where: { id: board.id } });
    expect(row.theme).toBe("forest");
    expect(row.customAccentHex).toBe("#166534");

    const detail = await request(app)
      .get(`/api/boards/${board.id}`)
      .set("Cookie", owner.cookie)
      .expect(200);
    expect(detail.body.board.theme).toBe("forest");
    expect(detail.body.board.customAccentHex).toBe("#166534");

    const audits = await prisma.auditLog.findMany({ where: { action: "BOARD_THEME_UPDATE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(board.id);
    expect(audits[0].metadataJson).toMatchObject({ theme: "forest" });
  });

  it("clears the custom accent when null is supplied", async () => {
    const owner = await createActor("theme-clear@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Themed", owner.user.id);
    const app = makeApp();

    await request(app)
      .patch(`/api/boards/${board.id}/theme`)
      .set("Cookie", owner.cookie)
      .send({ theme: "plum", customAccentHex: "#7e22ce" })
      .expect(200);

    const res = await request(app)
      .patch(`/api/boards/${board.id}/theme`)
      .set("Cookie", owner.cookie)
      .send({ theme: "plum", customAccentHex: null })
      .expect(200);
    expect(res.body.board.customAccentHex).toBeNull();
  });

  it("rejects an unknown theme id and a malformed accent with 400", async () => {
    const owner = await createActor("theme-400@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Themed", owner.user.id);
    const app = makeApp();

    await request(app)
      .patch(`/api/boards/${board.id}/theme`)
      .set("Cookie", owner.cookie)
      .send({ theme: "neon-explosion" })
      .expect(400);

    await request(app)
      .patch(`/api/boards/${board.id}/theme`)
      .set("Cookie", owner.cookie)
      .send({ theme: "forest", customAccentHex: "green" })
      .expect(400);
  });

  it("forbids a board MEMBER and audits the denial", async () => {
    const owner = await createActor("theme-owner2@example.test");
    const member = await createActor("theme-member@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Themed", owner.user.id);
    await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");

    await request(makeApp())
      .patch(`/api/boards/${board.id}/theme`)
      .set("Cookie", member.cookie)
      .send({ theme: "forest" })
      .expect(403);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].metadataJson).toMatchObject({ deniedAction: "board.theme.update" });
  });

  it("returns 403 for a non-workspace-member outsider", async () => {
    const owner = await createActor("theme-owner3@example.test");
    const outsider = await createActor("theme-outsider@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Themed", owner.user.id);

    await request(makeApp())
      .patch(`/api/boards/${board.id}/theme`)
      .set("Cookie", outsider.cookie)
      .send({ theme: "forest" })
      .expect(403);
  });

  it("returns 404 for an unknown board", async () => {
    const owner = await createActor("theme-404@example.test");
    await request(makeApp())
      .patch(`/api/boards/${UNKNOWN_ID}/theme`)
      .set("Cookie", owner.cookie)
      .send({ theme: "forest" })
      .expect(404);
  });
});
