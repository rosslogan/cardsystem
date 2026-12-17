import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "../src/db";
import { makeApp } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedWorkspace, seedWorkspaceMember, UNKNOWN_ID } from "./helpers/seed";

const OUTSIDER_EMAIL = "bd-outsider@example.test";

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("POST /api/boards", () => {
  it("requires authentication", async () => {
    await request(makeApp()).post("/api/boards").send({ workspaceId: UNKNOWN_ID, name: "x" }).expect(401);
  });

  it("creates a board with the creator as board ADMIN and writes an audit row", async () => {
    const owner = await createActor("bd-create-owner@example.test");
    const ws = await seedWorkspace(owner.user.id);

    const res = await request(makeApp())
      .post("/api/boards")
      .set("Cookie", owner.cookie)
      .send({ workspaceId: ws.id, name: "Care Plan" })
      .expect(201);

    expect(res.body.board.name).toBe("Care Plan");
    expect(res.body.board.role).toBe("ADMIN");

    const membership = await prisma.boardMember.findUniqueOrThrow({
      where: { boardId_userId: { boardId: res.body.board.id, userId: owner.user.id } },
    });
    expect(membership.role).toBe("ADMIN");

    const audits = await prisma.auditLog.findMany({ where: { action: "BOARD_CREATE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(res.body.board.id);
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain("Care Plan");
  });

  it("starts the board with no lists", async () => {
    const owner = await createActor("bd-empty-owner@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const res = await request(makeApp())
      .post("/api/boards")
      .set("Cookie", owner.cookie)
      .send({ workspaceId: ws.id, name: "Empty" })
      .expect(201);

    expect(await prisma.list.count({ where: { boardId: res.body.board.id } })).toBe(0);
  });

  it("returns 403 for a non-member of the workspace and audits the denial", async () => {
    const owner = await createActor("bd-403-owner@example.test");
    const outsider = await createActor(OUTSIDER_EMAIL);
    const ws = await seedWorkspace(owner.user.id);

    await request(makeApp())
      .post("/api/boards")
      .set("Cookie", outsider.cookie)
      .send({ workspaceId: ws.id, name: "Nope" })
      .expect(403);

    expect(await prisma.board.count()).toBe(0);
    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].metadataJson).toMatchObject({ deniedAction: "board.create" });
  });

  it("returns 404 for an unknown workspace", async () => {
    const owner = await createActor("bd-404-owner@example.test");
    await request(makeApp())
      .post("/api/boards")
      .set("Cookie", owner.cookie)
      .send({ workspaceId: UNKNOWN_ID, name: "Nope" })
      .expect(404);
  });

  it("rejects a malformed payload with 400", async () => {
    const owner = await createActor("bd-400-owner@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await request(makeApp())
      .post("/api/boards")
      .set("Cookie", owner.cookie)
      .send({ workspaceId: ws.id, name: "" })
      .expect(400);
  });
});

describe("GET /api/boards/:boardId", () => {
  it("is readable by a workspace member with a null board role", async () => {
    const owner = await createActor("bd-get-owner@example.test");
    const member = await createActor("bd-get-member@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");
    const board = await seedBoard(ws.id, "Shared", owner.user.id);

    const res = await request(makeApp())
      .get(`/api/boards/${board.id}`)
      .set("Cookie", member.cookie)
      .expect(200);

    expect(res.body.board.id).toBe(board.id);
    expect(res.body.board.role).toBeNull();
    expect(res.body.members).toHaveLength(1);
  });

  it("returns 403 and audits the denial for a non-member", async () => {
    const owner = await createActor("bd-get2-owner@example.test");
    const outsider = await createActor(OUTSIDER_EMAIL);
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Private", owner.user.id);

    await request(makeApp())
      .get(`/api/boards/${board.id}`)
      .set("Cookie", outsider.cookie)
      .expect(403);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "board.read" });
  });

  it("returns 404 for a non-existent board", async () => {
    const owner = await createActor("bd-get3-owner@example.test");
    await request(makeApp())
      .get(`/api/boards/${UNKNOWN_ID}`)
      .set("Cookie", owner.cookie)
      .expect(404);
  });
});

describe("PATCH /api/boards/:boardId", () => {
  it("allows a board ADMIN to rename and audits it", async () => {
    const owner = await createActor("bd-patch-owner@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Old", owner.user.id);

    const res = await request(makeApp())
      .patch(`/api/boards/${board.id}`)
      .set("Cookie", owner.cookie)
      .send({ name: "New" })
      .expect(200);
    expect(res.body.board.name).toBe("New");

    const audits = await prisma.auditLog.findMany({ where: { action: "BOARD_UPDATE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(board.id);
  });

  it("allows a workspace OWNER without a direct board membership", async () => {
    const owner = await createActor("bd-patch-wsowner@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Old");

    await request(makeApp())
      .patch(`/api/boards/${board.id}`)
      .set("Cookie", owner.cookie)
      .send({ name: "By Workspace Owner" })
      .expect(200);
  });

  it("rejects a board VIEWER with 403 and audits the denial", async () => {
    const owner = await createActor("bd-patch-viewer-owner@example.test");
    const viewer = await createActor("bd-viewer@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
    const board = await seedBoard(ws.id, "Read Only", owner.user.id);
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
    });

    await request(makeApp())
      .patch(`/api/boards/${board.id}`)
      .set("Cookie", viewer.cookie)
      .send({ name: "Nope" })
      .expect(403);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((a) => a.metadataJson)).toContainEqual({ deniedAction: "board.update" });
  });

  it("returns 403 for a non-member and 404 for a missing board", async () => {
    const owner = await createActor("bd-patch2-owner@example.test");
    const outsider = await createActor(OUTSIDER_EMAIL);
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "X", owner.user.id);

    await request(makeApp())
      .patch(`/api/boards/${board.id}`)
      .set("Cookie", outsider.cookie)
      .send({ name: "Nope" })
      .expect(403);

    await request(makeApp())
      .patch(`/api/boards/${UNKNOWN_ID}`)
      .set("Cookie", owner.cookie)
      .send({ name: "Nope" })
      .expect(404);
  });
});

describe("POST /api/boards/:boardId/members", () => {
  it("lets a board ADMIN add a member by email and audits it", async () => {
    const owner = await createActor("bd-add-owner@example.test");
    const invitee = await createActor("bd-invitee@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Team", owner.user.id);

    const res = await request(makeApp())
      .post(`/api/boards/${board.id}/members`)
      .set("Cookie", owner.cookie)
      .send({ email: "bd-invitee@example.test", role: "MEMBER" })
      .expect(201);

    expect(res.body.created).toBe(true);
    expect(res.body.member.userId).toBe(invitee.user.id);
    expect(res.body.member.role).toBe("MEMBER");

    const audits = await prisma.auditLog.findMany({ where: { action: "BOARD_MEMBER_ADD" } });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain("bd-invitee@example.test");
  });

  it("upgrades an existing member's role and audits the update", async () => {
    const owner = await createActor("bd-add2-owner@example.test");
    const invitee = await createActor("bd-invitee2@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Team", owner.user.id);

    const app = makeApp();
    await request(app)
      .post(`/api/boards/${board.id}/members`)
      .set("Cookie", owner.cookie)
      .send({ userId: invitee.user.id, role: "VIEWER" })
      .expect(201);

    const second = await request(app)
      .post(`/api/boards/${board.id}/members`)
      .set("Cookie", owner.cookie)
      .send({ userId: invitee.user.id, role: "ADMIN" })
      .expect(200);

    expect(second.body.created).toBe(false);
    expect(second.body.member.role).toBe("ADMIN");
    expect(await prisma.auditLog.count({ where: { action: "BOARD_MEMBER_ROLE_UPDATE" } })).toBe(1);
  });

  it("rejects a board VIEWER with 403", async () => {
    const owner = await createActor("bd-add3-owner@example.test");
    const viewer = await createActor("bd-viewer2@example.test");
    const invitee = await createActor("bd-invitee3@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, viewer.user.id, "VIEWER");
    const board = await seedBoard(ws.id, "Team", owner.user.id);
    await prisma.boardMember.create({
      data: { boardId: board.id, userId: viewer.user.id, role: "VIEWER" },
    });

    await request(makeApp())
      .post(`/api/boards/${board.id}/members`)
      .set("Cookie", viewer.cookie)
      .send({ userId: invitee.user.id, role: "MEMBER" })
      .expect(403);
  });

  it("returns 404 when the target user does not exist", async () => {
    const owner = await createActor("bd-add4-owner@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const board = await seedBoard(ws.id, "Team", owner.user.id);

    await request(makeApp())
      .post(`/api/boards/${board.id}/members`)
      .set("Cookie", owner.cookie)
      .send({ email: "ghost@example.test", role: "MEMBER" })
      .expect(404);
  });
});
