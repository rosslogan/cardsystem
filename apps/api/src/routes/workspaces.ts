import {
  AddWorkspaceMemberSchema,
  CreateWorkspaceSchema,
  UpdateWorkspaceSchema,
  type BoardListResponse,
  type OkResponse,
  type WorkspaceDetailResponse,
  type WorkspaceListResponse,
  type WorkspaceMemberResponse,
  type WorkspaceResponse,
} from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { auditAuthzDenied, canManageWorkspace, getWorkspaceAccess } from "../access";
import { prisma } from "../db";
import { toBoardDto, toWorkspaceDto, toWorkspaceMemberDto } from "../dto";
import { sendError, sendValidationError } from "../http";
import { requireAuth } from "../auth/middleware";
import { kickUserFromBoard } from "../realtime";

/** Resolve an existing user by id or email for membership operations. */
async function resolveTargetUser(input: { userId?: string; email?: string }) {
  if (input.userId) {
    return prisma.user.findUnique({ where: { id: input.userId } });
  }
  return prisma.user.findUnique({ where: { email: input.email! } });
}

export function createWorkspacesRouter(config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth(config));

  // List workspaces the caller is a member of.
  router.get("/", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const rows = await prisma.workspaceMember.findMany({
      where: { userId },
      include: { workspace: true },
      orderBy: { createdAt: "asc" },
    });
    const body: WorkspaceListResponse = {
      workspaces: rows.map((row) => toWorkspaceDto(row.workspace, row.role)),
    };
    res.status(200).json(body);
  });

  // Create a workspace; the creator becomes OWNER.
  router.post("/", async (req: Request, res: Response) => {
    const parsed = CreateWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const workspace = await prisma.$transaction(async (tx) => {
      const created = await tx.workspace.create({ data: { name: parsed.data.name } });
      await tx.workspaceMember.create({
        data: { workspaceId: created.id, userId, role: "OWNER" },
      });
      return created;
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.WORKSPACE_CREATE,
      entityType: "Workspace",
      entityId: workspace.id,
      ipAddress: req.ip ?? null,
      metadataJson: { role: "OWNER" },
    });

    const body: WorkspaceResponse = { workspace: toWorkspaceDto(workspace, "OWNER") };
    res.status(201).json(body);
  });

  // Workspace detail + members (any member may read).
  router.get("/:workspaceId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const workspaceId = req.params.workspaceId;
    const access = await getWorkspaceAccess(userId, workspaceId);

    if (access.status === "not_found") {
      sendError(res, 404, "workspace_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "workspace.read", "Workspace", workspaceId);
      sendError(res, 403, "forbidden");
      return;
    }

    const members = await prisma.workspaceMember.findMany({
      where: { workspaceId },
      include: { user: true },
      orderBy: { createdAt: "asc" },
    });

    const body: WorkspaceDetailResponse = {
      workspace: toWorkspaceDto(access.workspace, access.membership.role),
      members: members.map(toWorkspaceMemberDto),
    };
    res.status(200).json(body);
  });

  // Update a workspace (OWNER/ADMIN only).
  router.patch("/:workspaceId", async (req: Request, res: Response) => {
    const parsed = UpdateWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const workspaceId = req.params.workspaceId;
    const access = await getWorkspaceAccess(userId, workspaceId);

    if (access.status === "not_found") {
      sendError(res, 404, "workspace_not_found");
      return;
    }
    if (access.status === "forbidden" || !canManageWorkspace(access.membership.role)) {
      await auditAuthzDenied(req, "workspace.update", "Workspace", workspaceId);
      sendError(res, 403, "forbidden");
      return;
    }

    const updated = await prisma.workspace.update({
      where: { id: workspaceId },
      data: { name: parsed.data.name },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.WORKSPACE_UPDATE,
      entityType: "Workspace",
      entityId: workspaceId,
      ipAddress: req.ip ?? null,
      metadataJson: null,
    });

    const body: WorkspaceResponse = {
      workspace: toWorkspaceDto(updated, access.membership.role),
    };
    res.status(200).json(body);
  });

  // Add or update a member (OWNER/ADMIN only).
  router.post("/:workspaceId/members", async (req: Request, res: Response) => {
    const parsed = AddWorkspaceMemberSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const workspaceId = req.params.workspaceId;
    const access = await getWorkspaceAccess(userId, workspaceId);

    if (access.status === "not_found") {
      sendError(res, 404, "workspace_not_found");
      return;
    }
    if (access.status === "forbidden" || !canManageWorkspace(access.membership.role)) {
      await auditAuthzDenied(req, "workspace.member.add", "Workspace", workspaceId);
      sendError(res, 403, "forbidden");
      return;
    }

    const target = await resolveTargetUser(parsed.data);
    if (!target) {
      sendError(res, 404, "user_not_found");
      return;
    }

    const existing = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: target.id } },
    });

    const member = await prisma.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId, userId: target.id } },
      create: { workspaceId, userId: target.id, role: parsed.data.role },
      update: { role: parsed.data.role },
    });

    await writeAudit({
      actorId: userId,
      action: existing
        ? AUDIT_ACTIONS.WORKSPACE_MEMBER_ROLE_UPDATE
        : AUDIT_ACTIONS.WORKSPACE_MEMBER_ADD,
      entityType: "WorkspaceMember",
      entityId: member.id,
      ipAddress: req.ip ?? null,
      metadataJson: { role: parsed.data.role, workspaceId },
    });

    const body: WorkspaceMemberResponse = {
      member: toWorkspaceMemberDto({ ...member, user: target }),
      created: !existing,
    };
    res.status(existing ? 200 : 201).json(body);
  });

  // Remove a workspace member (OWNER/ADMIN only). Revokes board access.
  router.delete("/:workspaceId/members/:userId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const workspaceId = req.params.workspaceId;
    const targetUserId = req.params.userId;
    const access = await getWorkspaceAccess(userId, workspaceId);

    if (access.status === "not_found") {
      sendError(res, 404, "workspace_not_found");
      return;
    }
    if (access.status === "forbidden" || !canManageWorkspace(access.membership.role)) {
      await auditAuthzDenied(req, "workspace.member.remove", "Workspace", workspaceId);
      sendError(res, 403, "forbidden");
      return;
    }
    if (targetUserId === userId) {
      sendError(res, 400, "cannot_remove_self");
      return;
    }

    const existing = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
    });
    if (!existing) {
      sendError(res, 404, "member_not_found");
      return;
    }

    if (existing.role === "OWNER") {
      const owners = await prisma.workspaceMember.count({
        where: { workspaceId, role: "OWNER" },
      });
      if (owners <= 1) {
        sendError(res, 400, "last_owner");
        return;
      }
    }

    await prisma.workspaceMember.delete({ where: { id: existing.id } });
    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.WORKSPACE_MEMBER_REMOVE,
      entityType: "WorkspaceMember",
      entityId: existing.id,
      ipAddress: req.ip ?? null,
      metadataJson: { workspaceId, removedUserId: targetUserId },
    });

    // Workspace membership is what grants board access, so force the user out
    // of every board room in this workspace.
    const boards = await prisma.board.findMany({ where: { workspaceId }, select: { id: true } });
    for (const board of boards) kickUserFromBoard(board.id, targetUserId, "access_revoked");

    const body: OkResponse = { ok: true };
    res.status(200).json(body);
  });

  // Boards visible within a workspace (any member may list).
  router.get("/:workspaceId/boards", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const workspaceId = req.params.workspaceId;
    const access = await getWorkspaceAccess(userId, workspaceId);

    if (access.status === "not_found") {
      sendError(res, 404, "workspace_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "workspace.boards.list", "Workspace", workspaceId);
      sendError(res, 403, "forbidden");
      return;
    }

    const boards = await prisma.board.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "asc" },
    });
    const memberships = await prisma.boardMember.findMany({
      where: { userId, boardId: { in: boards.map((b) => b.id) } },
    });
    const roleByBoard = new Map(memberships.map((m) => [m.boardId, m.role]));

    const body: BoardListResponse = {
      boards: boards.map((board) => toBoardDto(board, roleByBoard.get(board.id) ?? null)),
    };
    res.status(200).json(body);
  });

  return router;
}
