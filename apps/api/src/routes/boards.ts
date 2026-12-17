import {
  AddBoardMemberSchema,
  CreateBoardSchema,
  UpdateBoardSchema,
  type BoardDetailResponse,
  type BoardMemberResponse,
  type BoardResponse,
} from "@trello-hipaa/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { auditAuthzDenied, canManageBoard, getBoardAccess, getWorkspaceAccess } from "../access";
import { prisma } from "../db";
import { toBoardDto, toBoardMemberDto } from "../dto";
import { sendError, sendValidationError } from "../http";
import { requireAuth } from "../auth/middleware";

export function createBoardsRouter(config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth(config));

  // Create a board inside an accessible workspace. The creator becomes board ADMIN.
  // Boards start empty (no starter lists) so the MVP stays deterministic.
  router.post("/", async (req: Request, res: Response) => {
    const parsed = CreateBoardSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const access = await getWorkspaceAccess(userId, parsed.data.workspaceId);
    if (access.status === "not_found") {
      sendError(res, 404, "workspace_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "board.create", "Workspace", parsed.data.workspaceId);
      sendError(res, 403, "forbidden");
      return;
    }

    const board = await prisma.$transaction(async (tx) => {
      const created = await tx.board.create({
        data: { workspaceId: parsed.data.workspaceId, name: parsed.data.name },
      });
      await tx.boardMember.create({
        data: { boardId: created.id, userId, role: "ADMIN" },
      });
      return created;
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.BOARD_CREATE,
      entityType: "Board",
      entityId: board.id,
      ipAddress: req.ip ?? null,
      metadataJson: { role: "ADMIN", workspaceId: board.workspaceId },
    });

    const body: BoardResponse = { board: toBoardDto(board, "ADMIN") };
    res.status(201).json(body);
  });

  // Board detail + members (direct member, or any workspace member).
  router.get("/:boardId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const boardId = req.params.boardId;
    const access = await getBoardAccess(userId, boardId);

    if (access.status === "not_found") {
      sendError(res, 404, "board_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "board.read", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const members = await prisma.boardMember.findMany({
      where: { boardId },
      include: { user: true },
      orderBy: { createdAt: "asc" },
    });

    const body: BoardDetailResponse = {
      board: toBoardDto(access.board, access.effectiveBoardRole),
      members: members.map(toBoardMemberDto),
    };
    res.status(200).json(body);
  });

  // Update a board (board ADMIN, or workspace OWNER/ADMIN).
  router.patch("/:boardId", async (req: Request, res: Response) => {
    const parsed = UpdateBoardSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const boardId = req.params.boardId;
    const access = await getBoardAccess(userId, boardId);

    if (access.status === "not_found") {
      sendError(res, 404, "board_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canManageBoard(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "board.update", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const updated = await prisma.board.update({
      where: { id: boardId },
      data: { name: parsed.data.name },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.BOARD_UPDATE,
      entityType: "Board",
      entityId: boardId,
      ipAddress: req.ip ?? null,
      metadataJson: null,
    });

    const body: BoardResponse = {
      board: toBoardDto(updated, access.effectiveBoardRole),
    };
    res.status(200).json(body);
  });

  // Add or update a board member (board ADMIN, or workspace OWNER/ADMIN).
  router.post("/:boardId/members", async (req: Request, res: Response) => {
    const parsed = AddBoardMemberSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const boardId = req.params.boardId;
    const access = await getBoardAccess(userId, boardId);

    if (access.status === "not_found") {
      sendError(res, 404, "board_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canManageBoard(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "board.member.add", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const target = parsed.data.userId
      ? await prisma.user.findUnique({ where: { id: parsed.data.userId } })
      : await prisma.user.findUnique({ where: { email: parsed.data.email! } });
    if (!target) {
      sendError(res, 404, "user_not_found");
      return;
    }

    const existing = await prisma.boardMember.findUnique({
      where: { boardId_userId: { boardId, userId: target.id } },
    });

    const member = await prisma.boardMember.upsert({
      where: { boardId_userId: { boardId, userId: target.id } },
      create: { boardId, userId: target.id, role: parsed.data.role },
      update: { role: parsed.data.role },
    });

    await writeAudit({
      actorId: userId,
      action: existing ? AUDIT_ACTIONS.BOARD_MEMBER_ROLE_UPDATE : AUDIT_ACTIONS.BOARD_MEMBER_ADD,
      entityType: "BoardMember",
      entityId: member.id,
      ipAddress: req.ip ?? null,
      metadataJson: { role: parsed.data.role, boardId },
    });

    const body: BoardMemberResponse = {
      member: toBoardMemberDto({ ...member, user: target }),
      created: !existing,
    };
    res.status(existing ? 200 : 201).json(body);
  });

  return router;
}
