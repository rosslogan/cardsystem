import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "../src/db";
import { makeApp } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedBoard, seedWorkspace, seedWorkspaceMember, UNKNOWN_ID } from "./helpers/seed";

const ADMIN_EMAIL = "ws-admin@example.test";
const MEMBER_EMAIL = "ws-member@example.test";
const OUTSIDER_EMAIL = "ws-outsider@example.test";

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("POST /api/workspaces", () => {
  it("requires authentication", async () => {
    await request(makeApp()).post("/api/workspaces").send({ name: "Nope" }).expect(401);
  });

  it("creates a workspace, assigns the creator OWNER and writes an audit row", async () => {
    const owner = await createActor("ws-owner@example.test");
    const res = await request(makeApp())
      .post("/api/workspaces")
      .set("Cookie", owner.cookie)
      .send({ name: "Clinical Ops" })
      .expect(201);

    expect(res.body.workspace.name).toBe("Clinical Ops");
    expect(res.body.workspace.role).toBe("OWNER");

    const membership = await prisma.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: res.body.workspace.id, userId: owner.user.id } },
    });
    expect(membership.role).toBe("OWNER");

    const audits = await prisma.auditLog.findMany({ where: { action: "WORKSPACE_CREATE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe(owner.user.id);
    expect(audits[0].entityId).toBe(res.body.workspace.id);
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain("Clinical Ops");
  });

  it("rejects an empty name with 400", async () => {
    const owner = await createActor("ws-owner2@example.test");
    await request(makeApp())
      .post("/api/workspaces")
      .set("Cookie", owner.cookie)
      .send({ name: "   " })
      .expect(400);
  });
});

describe("GET /api/workspaces", () => {
  it("lists only workspaces the caller belongs to", async () => {
    const owner = await createActor("ws-list-owner@example.test");
    const outsider = await createActor(OUTSIDER_EMAIL);
    const mine = await seedWorkspace(owner.user.id, "Mine");
    await seedWorkspace(outsider.user.id, "Theirs");

    const res = await request(makeApp())
      .get("/api/workspaces")
      .set("Cookie", owner.cookie)
      .expect(200);

    expect(res.body.workspaces).toHaveLength(1);
    expect(res.body.workspaces[0].id).toBe(mine.id);
    expect(res.body.workspaces[0].role).toBe("OWNER");
  });
});

describe("GET /api/workspaces/:workspaceId", () => {
  it("returns the workspace and members for a member", async () => {
    const owner = await createActor("ws-get-owner@example.test");
    const member = await createActor(MEMBER_EMAIL);
    const ws = await seedWorkspace(owner.user.id, "Detail");
    await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");

    const res = await request(makeApp())
      .get(`/api/workspaces/${ws.id}`)
      .set("Cookie", member.cookie)
      .expect(200);

    expect(res.body.workspace.id).toBe(ws.id);
    expect(res.body.workspace.role).toBe("MEMBER");
    expect(res.body.members).toHaveLength(2);
  });

  it("returns 403 and audits the denial for a non-member", async () => {
    const owner = await createActor("ws-403-owner@example.test");
    const outsider = await createActor(OUTSIDER_EMAIL);
    const ws = await seedWorkspace(owner.user.id);

    await request(makeApp())
      .get(`/api/workspaces/${ws.id}`)
      .set("Cookie", outsider.cookie)
      .expect(403);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe(outsider.user.id);
    expect(audits[0].metadataJson).toMatchObject({ deniedAction: "workspace.read" });
  });

  it("returns 404 for a non-existent workspace", async () => {
    const owner = await createActor("ws-404@example.test");
    await request(makeApp())
      .get(`/api/workspaces/${UNKNOWN_ID}`)
      .set("Cookie", owner.cookie)
      .expect(404);
  });
});

describe("PATCH /api/workspaces/:workspaceId", () => {
  it("allows an OWNER to rename and writes an audit row", async () => {
    const owner = await createActor("ws-patch-owner@example.test");
    const ws = await seedWorkspace(owner.user.id, "Old");

    const res = await request(makeApp())
      .patch(`/api/workspaces/${ws.id}`)
      .set("Cookie", owner.cookie)
      .send({ name: "New" })
      .expect(200);
    expect(res.body.workspace.name).toBe("New");

    const audits = await prisma.auditLog.findMany({ where: { action: "WORKSPACE_UPDATE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(ws.id);
  });

  it("allows an ADMIN to rename", async () => {
    const owner = await createActor("ws-patch-admin-owner@example.test");
    const admin = await createActor(ADMIN_EMAIL);
    const ws = await seedWorkspace(owner.user.id, "Old");
    await seedWorkspaceMember(ws.id, admin.user.id, "ADMIN");

    await request(makeApp())
      .patch(`/api/workspaces/${ws.id}`)
      .set("Cookie", admin.cookie)
      .send({ name: "By Admin" })
      .expect(200);
  });

  it("rejects a plain MEMBER with 403 and audits the denial", async () => {
    const owner = await createActor("ws-patch-m-owner@example.test");
    const member = await createActor(MEMBER_EMAIL);
    const ws = await seedWorkspace(owner.user.id, "Old");
    await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");

    await request(makeApp())
      .patch(`/api/workspaces/${ws.id}`)
      .set("Cookie", member.cookie)
      .send({ name: "Hacked" })
      .expect(403);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTHZ_DENIED" } });
    expect(audits.map((a) => a.metadataJson)).toContainEqual({
      deniedAction: "workspace.update",
    });
  });
});

describe("POST /api/workspaces/:workspaceId/members", () => {
  it("adds a registered user by email and writes an audit row", async () => {
    const owner = await createActor("ws-add-owner@example.test");
    const invitee = await createActor(MEMBER_EMAIL);
    const ws = await seedWorkspace(owner.user.id);

    const res = await request(makeApp())
      .post(`/api/workspaces/${ws.id}/members`)
      .set("Cookie", owner.cookie)
      .send({ email: MEMBER_EMAIL, role: "MEMBER" })
      .expect(201);

    expect(res.body.created).toBe(true);
    expect(res.body.member.userId).toBe(invitee.user.id);
    expect(res.body.member.role).toBe("MEMBER");

    const audits = await prisma.auditLog.findMany({ where: { action: "WORKSPACE_MEMBER_ADD" } });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain(MEMBER_EMAIL);
  });

  it("adds by userId and upgrades the role on a repeat call", async () => {
    const owner = await createActor("ws-add2-owner@example.test");
    const invitee = await createActor(MEMBER_EMAIL);
    const ws = await seedWorkspace(owner.user.id);

    const app = makeApp();
    await request(app)
      .post(`/api/workspaces/${ws.id}/members`)
      .set("Cookie", owner.cookie)
      .send({ userId: invitee.user.id, role: "MEMBER" })
      .expect(201);

    const second = await request(app)
      .post(`/api/workspaces/${ws.id}/members`)
      .set("Cookie", owner.cookie)
      .send({ userId: invitee.user.id, role: "ADMIN" })
      .expect(200);

    expect(second.body.created).toBe(false);
    expect(second.body.member.role).toBe("ADMIN");
    expect(await prisma.workspaceMember.count({ where: { workspaceId: ws.id } })).toBe(2);
    expect(
      await prisma.auditLog.count({ where: { action: "WORKSPACE_MEMBER_ROLE_UPDATE" } }),
    ).toBe(1);
  });

  it("returns 404 when the target user does not exist", async () => {
    const owner = await createActor("ws-add3-owner@example.test");
    const ws = await seedWorkspace(owner.user.id);

    await request(makeApp())
      .post(`/api/workspaces/${ws.id}/members`)
      .set("Cookie", owner.cookie)
      .send({ email: "nobody@example.test", role: "MEMBER" })
      .expect(404);
  });

  it("rejects a MEMBER trying to add others with 403", async () => {
    const owner = await createActor("ws-add4-owner@example.test");
    const member = await createActor(MEMBER_EMAIL);
    const invitee = await createActor("ws-invitee@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await seedWorkspaceMember(ws.id, member.user.id, "MEMBER");

    await request(makeApp())
      .post(`/api/workspaces/${ws.id}/members`)
      .set("Cookie", member.cookie)
      .send({ userId: invitee.user.id, role: "MEMBER" })
      .expect(403);
  });

  it("requires exactly one of userId/email", async () => {
    const owner = await createActor("ws-add5-owner@example.test");
    const ws = await seedWorkspace(owner.user.id);
    await request(makeApp())
      .post(`/api/workspaces/${ws.id}/members`)
      .set("Cookie", owner.cookie)
      .send({ userId: owner.user.id, email: MEMBER_EMAIL, role: "MEMBER" })
      .expect(400);
  });
});

describe("GET /api/workspaces/:workspaceId/boards", () => {
  it("lists boards with the caller's board role where one exists", async () => {
    const owner = await createActor("ws-boards-owner@example.test");
    const ws = await seedWorkspace(owner.user.id);
    const withRole = await seedBoard(ws.id, "Owned Board", owner.user.id);
    await seedBoard(ws.id, "Other Board");

    const res = await request(makeApp())
      .get(`/api/workspaces/${ws.id}/boards`)
      .set("Cookie", owner.cookie)
      .expect(200);

    expect(res.body.boards).toHaveLength(2);
    const owned = res.body.boards.find((b: { id: string }) => b.id === withRole.id);
    const other = res.body.boards.find((b: { id: string }) => b.id !== withRole.id);
    expect(owned.role).toBe("ADMIN");
    expect(other.role).toBeNull();
  });

  it("returns 403 for a non-member", async () => {
    const owner = await createActor("ws-boards-owner2@example.test");
    const outsider = await createActor(OUTSIDER_EMAIL);
    const ws = await seedWorkspace(owner.user.id);

    await request(makeApp())
      .get(`/api/workspaces/${ws.id}/boards`)
      .set("Cookie", outsider.cookie)
      .expect(403);
  });
});
