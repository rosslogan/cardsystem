import {
  AssignCardUserSchema,
  DuplicateCardSchema,
  MoveCardSchema,
  SOCKET_EVENTS,
  UpdateCardSchema,
  type CardResponse,
  type OkResponse,
} from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { auditAuthzDenied, canEditBoardContent, canManageBoard, getCardAccess } from "../access";
import { prisma } from "../db";
import { cardInclude, toCardDto } from "../dto";
import { sendError, sendValidationError } from "../http";
import { rankAtEnd, rankBetween, resolveMoveNeighbours, sortByRank } from "../rank";
import { emitToBoard } from "../realtime";
import { requireAuth } from "../auth/middleware";
import { createCardChecklistsRouter } from "./checklists";
import { createCardLabelsRouter } from "./labels";
import { createCardCommentsRouter } from "./comments";
import { createCardActivityRouter } from "./activity";
import { createCardAttachmentsRouter } from "./attachments";
import { removeStoredObjects, type StorageProvider } from "../storage";
import { recordActivity } from "../activity";
import { notifyNewMentions } from "../notifications";
import { safeRunAutomationTriggers } from "../automations";
import { RankPositionError, withRankLock } from "../locks";
import { buildChangeSnapshot } from "../history";

export function createCardsRouter(config: AppConfig, storage: StorageProvider): Router {
  const router = Router();
  router.use(requireAuth(config));

  // Card sub-resources (labels, checklists, comments, activity, attachments).
  router.use("/:cardId/labels", createCardLabelsRouter(config));
  router.use("/:cardId/checklists", createCardChecklistsRouter(config));
  router.use("/:cardId/comments", createCardCommentsRouter(config));
  router.use("/:cardId/activity", createCardActivityRouter(config));
  router.use("/:cardId/attachments", createCardAttachmentsRouter(config, storage));

  // Card detail, including current assignees. Archived cards remain readable so
  // they can be inspected and restored.
  router.get("/:cardId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const cardId = req.params.cardId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "card.read", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const body: CardResponse = { card: toCardDto(access.card) };
    res.status(200).json(body);
  });

  // Update card title/description/dates, or (un)archive it.
  router.patch("/:cardId", async (req: Request, res: Response) => {
    const parsed = UpdateCardSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const cardId = req.params.cardId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "card.update", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const data: {
      title?: string;
      description?: string | null;
      startDate?: Date | null;
      dueDate?: Date | null;
      archivedAt?: Date | null;
    } = {};

    if (parsed.data.title !== undefined) data.title = parsed.data.title;
    if (parsed.data.description !== undefined) data.description = parsed.data.description;
    if (parsed.data.startDate !== undefined) {
      data.startDate = parsed.data.startDate ? new Date(parsed.data.startDate) : null;
    }
    if (parsed.data.dueDate !== undefined) {
      data.dueDate = parsed.data.dueDate ? new Date(parsed.data.dueDate) : null;
    }

    // Validate the resulting span (a patch may touch only one of the dates).
    const nextStart =
      parsed.data.startDate !== undefined
        ? parsed.data.startDate
          ? new Date(parsed.data.startDate)
          : null
        : access.card.startDate;
    const nextDue =
      parsed.data.dueDate !== undefined
        ? parsed.data.dueDate
          ? new Date(parsed.data.dueDate)
          : null
        : access.card.dueDate;
    if (nextStart && nextDue && nextStart.getTime() > nextDue.getTime()) {
      sendError(res, 400, "invalid_date_range");
      return;
    }

    const wasArchived = access.card.archivedAt !== null;
    const touchesArchive =
      parsed.data.archived !== undefined || parsed.data.archivedAt !== undefined;

    if (touchesArchive) {
      let nextArchivedAt: Date | null = access.card.archivedAt;
      if (parsed.data.archived !== undefined) {
        nextArchivedAt = parsed.data.archived ? (access.card.archivedAt ?? new Date()) : null;
      }
      if (parsed.data.archivedAt !== undefined) {
        nextArchivedAt = parsed.data.archivedAt ? new Date(parsed.data.archivedAt) : null;
      }
      data.archivedAt = nextArchivedAt;
    }

    const updated = await prisma.card.update({
      where: { id: cardId },
      data,
      include: cardInclude,
    });

    const nowArchived = updated.archivedAt !== null;
    // Zero-PHI edit history: field digests/lengths only.
    const history = buildChangeSnapshot(
      {
        title: access.card.title,
        description: access.card.description,
        startDate: access.card.startDate,
        dueDate: access.card.dueDate,
        archivedAt: access.card.archivedAt,
      },
      {
        title: updated.title,
        description: updated.description,
        startDate: updated.startDate,
        dueDate: updated.dueDate,
        archivedAt: updated.archivedAt,
      },
    );
    await writeAudit({
      actorId: userId,
      action: !wasArchived && nowArchived ? AUDIT_ACTIONS.CARD_ARCHIVE : AUDIT_ACTIONS.CARD_UPDATE,
      entityType: "Card",
      entityId: cardId,
      ipAddress: req.ip ?? null,
      metadataJson: {
        boardId: access.board.id,
        listId: access.list.id,
        archived: nowArchived,
        history,
      },
    });

    emitToBoard(
      access.board.id,
      !wasArchived && nowArchived ? SOCKET_EVENTS.cardArchived : SOCKET_EVENTS.cardUpdated,
      { boardId: access.board.id, card: toCardDto(updated) },
    );

    const verb =
      !wasArchived && nowArchived
        ? "card.archived"
        : wasArchived && !nowArchived
          ? "card.restored"
          : "card.updated";
    const changedFields = Object.keys(data).filter((key) => key !== "archivedAt");
    const activity = await recordActivity({
      boardId: access.board.id,
      cardId,
      actorId: userId,
      verb,
      payload: { listId: access.list.id, archived: nowArchived, fields: changedFields },
    });
    if (activity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity,
      });
    }

    // Notify only members whose handle was newly added to the description.
    if (parsed.data.description !== undefined) {
      await notifyNewMentions({
        boardId: access.board.id,
        cardId,
        actorId: userId,
        previousText: access.card.description,
        nextText: updated.description,
        ipAddress: req.ip ?? null,
      });
    }

    const body: CardResponse = { card: toCardDto(updated) };
    res.status(200).json(body);
  });

  // Move a card within its list or into another list on the same board.
  router.patch("/:cardId/move", async (req: Request, res: Response) => {
    const parsed = MoveCardSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const cardId = req.params.cardId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "card.move", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const targetListId = parsed.data.targetListId ?? access.card.listId;
    const targetList = await prisma.list.findUnique({ where: { id: targetListId } });
    if (!targetList) {
      sendError(res, 404, "list_not_found");
      return;
    }
    if (targetList.boardId !== access.board.id) {
      sendError(res, 400, "cross_board_move");
      return;
    }

    let updated;
    try {
      updated = await prisma.$transaction(async (tx) =>
        withRankLock(tx, `list:${targetListId}`, async () => {
          const siblings = sortByRank(
            await tx.card.findMany({
              where: { listId: targetListId, archivedAt: null, id: { not: cardId } },
            }),
          );
          const neighbours = resolveMoveNeighbours(
            siblings.map((c) => ({ id: c.id, rank: c.rank })),
            parsed.data.beforeCardId,
            parsed.data.afterCardId,
          );
          if (!neighbours.ok) throw new RankPositionError();
          return tx.card.update({
            where: { id: cardId },
            data: {
              listId: targetListId,
              rank: rankBetween(neighbours.prevRank, neighbours.nextRank),
            },
            include: cardInclude,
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
      action: AUDIT_ACTIONS.CARD_MOVE,
      entityType: "Card",
      entityId: cardId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, listId: targetListId },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.cardMoved, {
      boardId: access.board.id,
      card: toCardDto(updated),
    });

    const moveActivity = await recordActivity({
      boardId: access.board.id,
      cardId,
      actorId: userId,
      verb: "card.moved",
      payload: { fromListId: access.card.listId, toListId: targetListId },
    });
    if (moveActivity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity: moveActivity,
      });
    }

    // Event trigger: a card landed in a list.
    await safeRunAutomationTriggers(
      {
        type: "CARD_MOVED_TO_LIST",
        boardId: access.board.id,
        cardId,
        toListId: targetListId,
        actorId: userId,
      },
      config.AUTOMATION_SYSTEM_ACTOR_EMAIL,
    );

    const body: CardResponse = { card: toCardDto(updated) };
    res.status(200).json(body);
  });

  // Duplicate a card (title/description/dates/labels/checklists), optionally
  // into another list on the same board. The copy sits directly below the
  // source when it stays in the same list, otherwise it appends to the target.
  router.post("/:cardId/duplicate", async (req: Request, res: Response) => {
    const parsed = DuplicateCardSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const cardId = req.params.cardId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "card.duplicate", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const source = access.card;
    const targetListId = parsed.data.targetListId ?? source.listId;
    const targetList = await prisma.list.findUnique({ where: { id: targetListId } });
    if (!targetList) {
      sendError(res, 404, "list_not_found");
      return;
    }
    if (targetList.boardId !== access.board.id) {
      sendError(res, 400, "cross_board_move");
      return;
    }

    const siblings = sortByRank(
      await prisma.card.findMany({ where: { listId: targetListId, archivedAt: null } }),
    );
    let rank: string;
    if (targetListId === source.listId) {
      const index = siblings.findIndex((c) => c.id === source.id);
      const prevRank = index >= 0 ? siblings[index].rank : siblings.length > 0 ? siblings[siblings.length - 1].rank : null;
      const nextRank = index >= 0 && index + 1 < siblings.length ? siblings[index + 1].rank : null;
      rank = rankBetween(prevRank, nextRank);
    } else {
      rank = rankAtEnd(siblings.length > 0 ? siblings[siblings.length - 1].rank : null);
    }

    const created = await prisma.$transaction(async (tx) => {
      const copy = await tx.card.create({
        data: {
          listId: targetListId,
          title: `Copy of ${source.title}`,
          description: source.description,
          startDate: source.startDate,
          dueDate: source.dueDate,
          rank,
        },
      });
      if (source.labels.length > 0) {
        await tx.cardLabel.createMany({
          data: source.labels.map((link) => ({ cardId: copy.id, labelId: link.labelId })),
        });
      }
      for (const checklist of sortByRank(source.checklists)) {
        const newChecklist = await tx.checklist.create({
          data: { cardId: copy.id, title: checklist.title, rank: checklist.rank },
        });
        const items = sortByRank(checklist.items);
        if (items.length > 0) {
          await tx.checklistItem.createMany({
            data: items.map((item) => ({
              checklistId: newChecklist.id,
              content: item.content,
              isDone: item.isDone,
              rank: item.rank,
            })),
          });
        }
      }
      return copy;
    });

    const card = await prisma.card.findUniqueOrThrow({
      where: { id: created.id },
      include: cardInclude,
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CARD_CREATE,
      entityType: "Card",
      entityId: card.id,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, listId: targetListId, duplicatedFrom: source.id },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.cardCreated, {
      boardId: access.board.id,
      card: toCardDto(card),
    });

    const activity = await recordActivity({
      boardId: access.board.id,
      cardId: card.id,
      actorId: userId,
      verb: "card.created",
      payload: { listId: targetListId, duplicatedFrom: source.id },
    });
    if (activity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity,
      });
    }

    const body: CardResponse = { card: toCardDto(card) };
    res.status(201).json(body);
  });

  // Assign a board/workspace member to a card.
  router.post("/:cardId/assignees", async (req: Request, res: Response) => {
    const parsed = AssignCardUserSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const cardId = req.params.cardId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "card.assignee.add", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const target = await prisma.user.findUnique({ where: { id: parsed.data.userId } });
    if (!target) {
      sendError(res, 404, "user_not_found");
      return;
    }

    // The assignee must already have access to the board or its workspace.
    const [boardMember, workspaceMember] = await Promise.all([
      prisma.boardMember.findUnique({
        where: { boardId_userId: { boardId: access.board.id, userId: target.id } },
      }),
      prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: access.board.workspaceId, userId: target.id } },
      }),
    ]);
    if (!boardMember && !workspaceMember) {
      sendError(res, 400, "assignee_not_a_member");
      return;
    }

    const existing = await prisma.cardAssignee.findUnique({
      where: { cardId_userId: { cardId, userId: target.id } },
    });

    if (!existing) {
      await prisma.cardAssignee.create({ data: { cardId, userId: target.id } });
      await writeAudit({
        actorId: userId,
        action: AUDIT_ACTIONS.CARD_ASSIGNEE_ADD,
        entityType: "Card",
        entityId: cardId,
        ipAddress: req.ip ?? null,
        metadataJson: {
          boardId: access.board.id,
          listId: access.list.id,
          assigneeUserId: target.id,
        },
      });
    }

    const card = await prisma.card.findUniqueOrThrow({ where: { id: cardId }, include: cardInclude });
    const body: CardResponse = { card: toCardDto(card) };
    emitToBoard(access.board.id, SOCKET_EVENTS.cardAssigneeUpdated, {
      boardId: access.board.id,
      card: body.card,
    });
    res.status(existing ? 200 : 201).json(body);
  });

  // Remove an assignee from a card.
  router.delete("/:cardId/assignees/:userId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const cardId = req.params.cardId;
    const targetUserId = req.params.userId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "card.assignee.remove", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const existing = await prisma.cardAssignee.findUnique({
      where: { cardId_userId: { cardId, userId: targetUserId } },
    });
    if (!existing) {
      sendError(res, 404, "assignee_not_found");
      return;
    }

    await prisma.cardAssignee.delete({ where: { id: existing.id } });
    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CARD_ASSIGNEE_REMOVE,
      entityType: "Card",
      entityId: cardId,
      ipAddress: req.ip ?? null,
      metadataJson: {
        boardId: access.board.id,
        listId: access.list.id,
        assigneeUserId: targetUserId,
      },
    });

    const card = await prisma.card.findUniqueOrThrow({ where: { id: cardId }, include: cardInclude });
    const body: CardResponse = { card: toCardDto(card) };
    emitToBoard(access.board.id, SOCKET_EVENTS.cardAssigneeUpdated, {
      boardId: access.board.id,
      card: body.card,
    });
    res.status(200).json(body);
  });

  // Archive a card (soft delete).
  router.delete("/:cardId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const cardId = req.params.cardId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "card.archive", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const updated = await prisma.card.update({
      where: { id: cardId },
      data: { archivedAt: access.card.archivedAt ?? new Date() },
      include: cardInclude,
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CARD_ARCHIVE,
      entityType: "Card",
      entityId: cardId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, listId: access.list.id, archived: true },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.cardArchived, {
      boardId: access.board.id,
      card: toCardDto(updated),
    });

    const body: CardResponse = { card: toCardDto(updated) };
    res.status(200).json(body);
  });

  // Permanently delete a card (board ADMIN). Attachment bytes are removed from
  // storage first so nothing is orphaned, then the row cascades.
  router.delete("/:cardId/permanent", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const cardId = req.params.cardId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canManageBoard(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "card.delete", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const boardId = access.board.id;
    const listId = access.card.listId;
    const attachments = await prisma.attachment.findMany({
      where: { cardId },
      select: { storageKey: true },
    });

    await prisma.card.delete({ where: { id: cardId } });
    const removed = await removeStoredObjects(storage, attachments.map((row) => row.storageKey));

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CARD_DELETE,
      entityType: "Card",
      entityId: cardId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId, listId, attachmentsRemoved: removed },
    });

    emitToBoard(boardId, SOCKET_EVENTS.cardDeleted, { boardId, cardId, listId });

    const body: OkResponse = { ok: true };
    res.status(200).json(body);
  });

  return router;
}
