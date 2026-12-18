import {
  AddBoardMemberSchema,
  BoardFilterSchema,
  CreateBoardSchema,
  CreateListSchema,
  SOCKET_EVENTS,
  UpdateBoardSchema,
  UpdateBoardThemeSchema,
  type BoardDetailResponse,
  type ArchivedBoardResponse,
  type BoardMemberResponse,
  type BoardResponse,
  type ListResponse,
  type OkResponse,
} from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { auditAuthzDenied, canEditBoardContent, canManageBoard, getBoardAccess, getWorkspaceAccess } from "../access";
import { prisma } from "../db";
import { toBoardDto, toBoardMemberDto, toCardDto, toLabelDto, toListDto } from "../dto";
import { cardInclude } from "../dto";
import { sendError, sendValidationError } from "../http";
import { rankBetween, resolveInsertNeighbours, sortByRank } from "../rank";
import { matchesFilter, resolveFilter, scopeOnlyFilter } from "../filter";
import { createBoardLabelsRouter } from "./labels";
import { createBoardActivityRouter } from "./activity";
import { createBoardMentionsRouter } from "./mentions";
import { emitToBoard, kickUserFromBoard } from "../realtime";
import { recordActivity } from "../activity";
import { requireAuth } from "../auth/middleware";
import { removeStoredObjects, type StorageProvider } from "../storage";
import { createBoardAutomationsRouter } from "./automations";
import { createBoardExportRouter } from "./export";
import { buildChangeSnapshot } from "../history";
import { RankPositionError, withRankLock } from "../locks";

export function createBoardsRouter(config: AppConfig, storage: StorageProvider): Router {
  const router = Router();
  router.use(requireAuth(config));

  // Board-scoped labels, activity stream and mention candidates.
  router.use("/:boardId/labels", createBoardLabelsRouter(config));
  router.use("/:boardId/activity", createBoardActivityRouter(config));
  router.use("/:boardId/mentions", createBoardMentionsRouter(config));
  router.use("/:boardId/automations", createBoardAutomationsRouter(config));
  router.use("/:boardId/export", createBoardExportRouter(config));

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

    const parsedFilter = BoardFilterSchema.safeParse(req.query);
    if (!parsedFilter.success) {
      sendValidationError(res, parsedFilter.error.issues);
      return;
    }
    // Filter values may contain PHI; they are used for matching only and are
    // never logged (the access log records method/path/status only).
    const filter = resolveFilter(parsedFilter.data);

    // Board snapshot: non-archived lists (rank ascending), each with its cards
    // filtered in application code and ordered by rank - ordering does not
    // depend on the database collation.
    const lists = sortByRank(
      await prisma.list.findMany({
        where: { boardId, archivedAt: null },
        // Includes are written inline: spreading a shared constant here
        // defeats Prisma's literal type inference for nested includes.
        include: {
          cards: {
            include: {
              assignees: { include: { user: true } },
              labels: { include: { label: true } },
              checklists: { include: { items: true } },
              _count: { select: { comments: true, attachments: true } },
            },
          },
        },
      }),
    );

    const now = new Date();
    const allCards = lists.flatMap((list) => list.cards);
    const scope = scopeOnlyFilter(filter);
    const totalCards = allCards.filter((card) => matchesFilter(card, scope, now)).length;
    const matchedCards = allCards.filter((card) => matchesFilter(card, filter, now)).length;

    const boardLabels = await prisma.label.findMany({ where: { boardId } });
    boardLabels.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const body: BoardDetailResponse = {
      board: toBoardDto(access.board, access.effectiveBoardRole),
      members: members.map(toBoardMemberDto),
      lists: lists.map((list) => ({
        ...toListDto(list),
        cards: sortByRank(list.cards.filter((card) => matchesFilter(card, filter, now))).map(
          toCardDto,
        ),
      })),
      labels: boardLabels.map(toLabelDto),
      summary: { matchedCards, totalCards, active: filter.active },
      callerWorkspaceRole: (access.workspaceMembership?.role ??
        null) as BoardDetailResponse["callerWorkspaceRole"],
    };
    res.status(200).json(body);
  });

  // Archived lists and cards on the board, for the Archived drawer.
  router.get("/:boardId/archived", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const boardId = req.params.boardId;
    const access = await getBoardAccess(userId, boardId);

    if (access.status === "not_found") {
      sendError(res, 404, "board_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "board.archived.read", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const [lists, cards] = await Promise.all([
      prisma.list.findMany({
        where: { boardId, archivedAt: { not: null } },
        orderBy: { updatedAt: "desc" },
      }),
      prisma.card.findMany({
        where: { archivedAt: { not: null }, list: { boardId } },
        include: cardInclude,
        orderBy: { updatedAt: "desc" },
      }),
    ]);

    const body: ArchivedBoardResponse = {
      lists: lists.map(toListDto),
      cards: cards.map(toCardDto),
    };
    res.status(200).json(body);
  });

  // Permanently delete a board and everything under it (board ADMIN). Removes
  // every attachment byte on the board first so nothing is orphaned.
  router.delete("/:boardId", async (req: Request, res: Response) => {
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
      await auditAuthzDenied(req, "board.delete", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const attachments = await prisma.attachment.findMany({
      where: { card: { list: { boardId } } },
      select: { storageKey: true },
    });

    await prisma.board.delete({ where: { id: boardId } });
    const removed = await removeStoredObjects(storage, attachments.map((row) => row.storageKey));

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.BOARD_DELETE,
      entityType: "Board",
      entityId: boardId,
      ipAddress: req.ip ?? null,
      metadataJson: { attachmentsRemoved: removed },
    });

    emitToBoard(boardId, SOCKET_EVENTS.boardRemoved, { boardId, reason: "deleted" });

    const body: OkResponse = { ok: true };
    res.status(200).json(body);
  });

  // Create a list at the end of the board (or after a specified list).
  router.post("/:boardId/lists", async (req: Request, res: Response) => {
    const parsed = CreateListSchema.safeParse(req.body);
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
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "list.create", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    let list;
    try {
      list = await prisma.$transaction(async (tx) =>
        withRankLock(tx, `board:${boardId}`, async () => {
          const siblings = sortByRank(
            await tx.list.findMany({ where: { boardId, archivedAt: null } }),
          );
          const neighbours = resolveInsertNeighbours(
            siblings.map((l) => ({ id: l.id, rank: l.rank })),
            parsed.data.afterListId,
          );
          if (!neighbours.ok) throw new RankPositionError();
          return tx.list.create({
            data: {
              boardId,
              name: parsed.data.name,
              rank: rankBetween(neighbours.prevRank, neighbours.nextRank),
            },
          });
        }),
      );
    } catch (err) {
      if (err instanceof RankPositionError) {
        sendError(res, 400, "invalid_position");
        return;
      }
      throw err;
    }

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.LIST_CREATE,
      entityType: "List",
      entityId: list.id,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId },
    });

    // Broadcast only after the transaction above has committed.
    emitToBoard(boardId, SOCKET_EVENTS.listCreated, {
      boardId,
      list: toListDto(list),
    });

    const activity = await recordActivity({
      boardId,
      actorId: userId,
      verb: "list.created",
      payload: { listId: list.id },
    });
    if (activity) {
      emitToBoard(boardId, SOCKET_EVENTS.activityCreated, { boardId, activity });
    }

    const body: ListResponse = { list: toListDto(list) };
    res.status(201).json(body);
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
      metadataJson: { history: buildChangeSnapshot({ name: access.board.name }, { name: updated.name }) },
    });

    emitToBoard(boardId, SOCKET_EVENTS.boardUpdated, {
      board: toBoardDto(updated, access.effectiveBoardRole),
    });

    const activity = await recordActivity({
      boardId,
      actorId: userId,
      verb: "board.updated",
      payload: null,
    });
    if (activity) {
      emitToBoard(boardId, SOCKET_EVENTS.activityCreated, { boardId, activity });
    }

    const body: BoardResponse = {
      board: toBoardDto(updated, access.effectiveBoardRole),
    };
    res.status(200).json(body);
  });

  // Update a board's visual theme (board ADMIN, or workspace OWNER/ADMIN).
  router.patch("/:boardId/theme", async (req: Request, res: Response) => {
    const parsed = UpdateBoardThemeSchema.safeParse(req.body);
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
      await auditAuthzDenied(req, "board.theme.update", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const updated = await prisma.board.update({
      where: { id: boardId },
      data: {
        theme: parsed.data.theme,
        ...(parsed.data.customAccentHex !== undefined
          ? { customAccentHex: parsed.data.customAccentHex }
          : {}),
      },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.BOARD_THEME_UPDATE,
      entityType: "Board",
      entityId: boardId,
      ipAddress: req.ip ?? null,
      metadataJson: {
        theme: parsed.data.theme,
        history: buildChangeSnapshot(
          { theme: access.board.theme, customAccentHex: access.board.customAccentHex },
          { theme: updated.theme, customAccentHex: updated.customAccentHex },
        ),
      },
    });

    emitToBoard(boardId, SOCKET_EVENTS.boardUpdated, {
      board: toBoardDto(updated, access.effectiveBoardRole),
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

  // Remove a board member (board ADMIN, or workspace OWNER/ADMIN).
  router.delete("/:boardId/members/:userId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const boardId = req.params.boardId;
    const targetUserId = req.params.userId;
    const access = await getBoardAccess(userId, boardId);

    if (access.status === "not_found") {
      sendError(res, 404, "board_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canManageBoard(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "board.member.remove", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const existing = await prisma.boardMember.findUnique({
      where: { boardId_userId: { boardId, userId: targetUserId } },
    });
    if (!existing) {
      sendError(res, 404, "member_not_found");
      return;
    }

    await prisma.boardMember.delete({ where: { id: existing.id } });
    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.BOARD_MEMBER_REMOVE,
      entityType: "BoardMember",
      entityId: existing.id,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId, removedUserId: targetUserId },
    });

    // Only force the client out of the board view when access is truly gone:
    // a workspace member keeps read access through the workspace.
    const stillHasAccess = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: access.board.workspaceId, userId: targetUserId } },
    });
    if (!stillHasAccess) kickUserFromBoard(boardId, targetUserId, "member_removed");

    const body: OkResponse = { ok: true };
    res.status(200).json(body);
  });

  return router;
}
