import {
  CreateCardSchema,
  MoveListSchema,
  SOCKET_EVENTS,
  UpdateListSchema,
  type CardResponse,
  type ListResponse,
  type OkResponse,
} from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { auditAuthzDenied, canEditBoardContent, canManageBoard, getListAccess } from "../access";
import { prisma } from "../db";
import { toCardDto, toListDto } from "../dto";
import { cardInclude } from "../dto";
import { sendError, sendValidationError } from "../http";
import { rankBetween, resolveInsertNeighbours, resolveMoveNeighbours, sortByRank } from "../rank";
import { requireAuth } from "../auth/middleware";
import { emitToBoard } from "../realtime";
import { recordActivity } from "../activity";
import { notifyMentionsInText } from "../notifications";
import { removeStoredObjects, type StorageProvider } from "../storage";

export function createListsRouter(config: AppConfig, storage: StorageProvider): Router {
  const router = Router();
  router.use(requireAuth(config));

  // Rename or (un)archive a list.
  router.patch("/:listId", async (req: Request, res: Response) => {
    const parsed = UpdateListSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const listId = req.params.listId;
    const access = await getListAccess(userId, listId);

    if (access.status === "not_found") {
      sendError(res, 404, "list_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "list.update", "List", listId);
      sendError(res, 403, "forbidden");
      return;
    }

    const data: { name?: string; archivedAt?: Date | null } = {};
    if (parsed.data.name !== undefined) data.name = parsed.data.name;
    if (parsed.data.archived !== undefined) {
      data.archivedAt = parsed.data.archived ? (access.list.archivedAt ?? new Date()) : null;
    }

    const updated = await prisma.list.update({ where: { id: listId }, data });
    const wasArchivedByThisCall = parsed.data.archived === true && access.list.archivedAt === null;

    await writeAudit({
      actorId: userId,
      action: wasArchivedByThisCall ? AUDIT_ACTIONS.LIST_ARCHIVE : AUDIT_ACTIONS.LIST_UPDATE,
      entityType: "List",
      entityId: listId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, archived: updated.archivedAt !== null },
    });

    // Broadcast only after the update has committed.
    emitToBoard(
      access.board.id,
      wasArchivedByThisCall ? SOCKET_EVENTS.listArchived : SOCKET_EVENTS.listUpdated,
      { boardId: access.board.id, list: toListDto(updated) },
    );

    const patchActivity = await recordActivity({
      boardId: access.board.id,
      actorId: userId,
      verb: wasArchivedByThisCall ? "list.archived" : "list.updated",
      payload: { listId: listId, archived: updated.archivedAt !== null },
    });
    if (patchActivity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity: patchActivity,
      });
    }

    const body: ListResponse = { list: toListDto(updated) };
    res.status(200).json(body);
  });

  // Move a list to a new position on its board (fractional rank only).
  router.patch("/:listId/move", async (req: Request, res: Response) => {
    const parsed = MoveListSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const listId = req.params.listId;
    const access = await getListAccess(userId, listId);

    if (access.status === "not_found") {
      sendError(res, 404, "list_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "list.move", "List", listId);
      sendError(res, 403, "forbidden");
      return;
    }

    const siblings = sortByRank(
      await prisma.list.findMany({
        where: { boardId: access.list.boardId, archivedAt: null, id: { not: listId } },
      }),
    );
    const neighbours = resolveMoveNeighbours(
      siblings.map((l) => ({ id: l.id, rank: l.rank })),
      parsed.data.beforeListId,
      parsed.data.afterListId,
    );
    if (!neighbours.ok) {
      sendError(res, 400, "invalid_position");
      return;
    }

    const updated = await prisma.list.update({
      where: { id: listId },
      data: { rank: rankBetween(neighbours.prevRank, neighbours.nextRank) },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.LIST_MOVE,
      entityType: "List",
      entityId: listId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.list.boardId },
    });

    emitToBoard(access.list.boardId, SOCKET_EVENTS.listMoved, {
      boardId: access.list.boardId,
      list: toListDto(updated),
    });

    const moveActivity = await recordActivity({
      boardId: access.list.boardId,
      actorId: userId,
      verb: "list.moved",
      payload: { listId: listId },
    });
    if (moveActivity) {
      emitToBoard(access.list.boardId, SOCKET_EVENTS.activityCreated, {
        boardId: access.list.boardId,
        activity: moveActivity,
      });
    }

    const body: ListResponse = { list: toListDto(updated) };
    res.status(200).json(body);
  });

  // Archive a list (soft delete).
  router.delete("/:listId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const listId = req.params.listId;
    const access = await getListAccess(userId, listId);

    if (access.status === "not_found") {
      sendError(res, 404, "list_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "list.archive", "List", listId);
      sendError(res, 403, "forbidden");
      return;
    }

    const updated = await prisma.list.update({
      where: { id: listId },
      data: { archivedAt: access.list.archivedAt ?? new Date() },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.LIST_ARCHIVE,
      entityType: "List",
      entityId: listId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.listArchived, {
      boardId: access.board.id,
      list: toListDto(updated),
    });

    const deleteActivity = await recordActivity({
      boardId: access.board.id,
      actorId: userId,
      verb: "list.archived",
      payload: { listId: listId },
    });
    if (deleteActivity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity: deleteActivity,
      });
    }

    const body: ListResponse = { list: toListDto(updated) };
    res.status(200).json(body);
  });

  // Create a card at the end of a list (or after a specific card).
  router.post("/:listId/cards", async (req: Request, res: Response) => {
    const parsed = CreateCardSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const listId = req.params.listId;
    const access = await getListAccess(userId, listId);

    if (access.status === "not_found") {
      sendError(res, 404, "list_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "card.create", "List", listId);
      sendError(res, 403, "forbidden");
      return;
    }

    const siblings = sortByRank(await prisma.card.findMany({ where: { listId, archivedAt: null } }));
    const neighbours = resolveInsertNeighbours(
      siblings.map((c) => ({ id: c.id, rank: c.rank })),
      parsed.data.afterCardId,
    );
    if (!neighbours.ok) {
      sendError(res, 400, "invalid_position");
      return;
    }

    const card = await prisma.card.create({
      data: {
        listId,
        title: parsed.data.title,
        description: parsed.data.description ?? null,
        startDate: parsed.data.startDate ? new Date(parsed.data.startDate) : null,
        dueDate: parsed.data.dueDate ? new Date(parsed.data.dueDate) : null,
        rank: rankBetween(neighbours.prevRank, neighbours.nextRank),
      },
      include: cardInclude,
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CARD_CREATE,
      entityType: "Card",
      entityId: card.id,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, listId },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.cardCreated, {
      boardId: access.board.id,
      card: toCardDto(card),
    });

    const cardActivity = await recordActivity({
      boardId: access.board.id,
      cardId: card.id,
      actorId: userId,
      verb: "card.created",
      payload: { listId },
    });
    if (cardActivity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity: cardActivity,
      });
    }

    // Mentions in a new card description notify after the card has committed.
    await notifyMentionsInText({
      boardId: access.board.id,
      cardId: card.id,
      actorId: userId,
      text: parsed.data.description ?? null,
      ipAddress: req.ip ?? null,
    });

    const body: CardResponse = { card: toCardDto(card) };
    res.status(201).json(body);
  });

  // Permanently delete a list and its cards (board ADMIN). Removes every
  // attachment byte belonging to the list's cards first, then cascades rows.
  router.delete("/:listId/permanent", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const listId = req.params.listId;
    const access = await getListAccess(userId, listId);

    if (access.status === "not_found") {
      sendError(res, 404, "list_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canManageBoard(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "list.delete", "List", listId);
      sendError(res, 403, "forbidden");
      return;
    }

    const boardId = access.board.id;
    const attachments = await prisma.attachment.findMany({
      where: { card: { listId } },
      select: { storageKey: true },
    });

    await prisma.list.delete({ where: { id: listId } });
    const removed = await removeStoredObjects(storage, attachments.map((row) => row.storageKey));

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.LIST_DELETE,
      entityType: "List",
      entityId: listId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId, attachmentsRemoved: removed },
    });

    emitToBoard(boardId, SOCKET_EVENTS.listDeleted, { boardId, listId });

    const body: OkResponse = { ok: true };
    res.status(200).json(body);
  });

  return router;
}
