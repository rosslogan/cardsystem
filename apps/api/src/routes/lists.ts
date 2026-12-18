import {
  CopyListSchema,
  CreateCardSchema,
  MoveAllCardsSchema,
  MoveListSchema,
  SOCKET_EVENTS,
  SortListCardsSchema,
  UpdateListSchema,
  type CardResponse,
  type ListResponse,
  type ListSortKey,
  type MoveAllCardsResponse,
  type OkResponse,
  type SortListResponse,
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
import { buildChangeSnapshot } from "../history";
import { removeStoredObjects, type StorageProvider } from "../storage";
import { RankPositionError, withRankLock } from "../locks";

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

    const history = buildChangeSnapshot(
      { name: access.list.name, archivedAt: access.list.archivedAt },
      { name: updated.name, archivedAt: updated.archivedAt },
    );

    await writeAudit({
      actorId: userId,
      action: wasArchivedByThisCall ? AUDIT_ACTIONS.LIST_ARCHIVE : AUDIT_ACTIONS.LIST_UPDATE,
      entityType: "List",
      entityId: listId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, archived: updated.archivedAt !== null, history },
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

    let card;
    try {
      card = await prisma.$transaction(async (tx) =>
        withRankLock(tx, `list:${listId}`, async () => {
          const siblings = sortByRank(
            await tx.card.findMany({ where: { listId, archivedAt: null } }),
          );
          const neighbours = resolveInsertNeighbours(
            siblings.map((c) => ({ id: c.id, rank: c.rank })),
            parsed.data.afterCardId,
          );
          if (!neighbours.ok) throw new RankPositionError();
          return tx.card.create({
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

  // Copy a list and its non-archived cards within the same board. Cards keep
  // their order, labels, checklists (and items), description and dates.
  router.post("/:listId/copy", async (req: Request, res: Response) => {
    const parsed = CopyListSchema.safeParse(req.body ?? {});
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
      await auditAuthzDenied(req, "list.copy", "List", listId);
      sendError(res, 403, "forbidden");
      return;
    }

    const source = access.list;
    const sourceCards = sortByRank(
      await prisma.card.findMany({
        where: { listId, archivedAt: null },
        include: { labels: true, checklists: { include: { items: true } } },
      }),
    );

    const siblings = sortByRank(
      await prisma.list.findMany({ where: { boardId: source.boardId, archivedAt: null } }),
    );
    const index = siblings.findIndex((l) => l.id === listId);
    const prevRank =
      index >= 0 ? siblings[index].rank : siblings.length > 0 ? siblings[siblings.length - 1].rank : null;
    const nextRank = index >= 0 && index + 1 < siblings.length ? siblings[index + 1].rank : null;
    const listRank = rankBetween(prevRank, nextRank);

    const created = await prisma.$transaction(async (tx) => {
      const list = await tx.list.create({
        data: {
          boardId: source.boardId,
          name: parsed.data.name ?? `Copy of ${source.name}`,
          rank: listRank,
        },
      });
      let prevCardRank: string | null = null;
      for (const card of sourceCards) {
        const cardRank = rankBetween(prevCardRank, null);
        prevCardRank = cardRank;
        const copy = await tx.card.create({
          data: {
            listId: list.id,
            title: card.title,
            description: card.description,
            startDate: card.startDate,
            dueDate: card.dueDate,
            rank: cardRank,
          },
        });
        if (card.labels.length > 0) {
          await tx.cardLabel.createMany({
            data: card.labels.map((link) => ({ cardId: copy.id, labelId: link.labelId })),
          });
        }
        for (const checklist of sortByRank(card.checklists)) {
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
      }
      return list;
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.LIST_CREATE,
      entityType: "List",
      entityId: created.id,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: source.boardId, copiedFrom: listId, cards: sourceCards.length },
    });

    emitToBoard(source.boardId, SOCKET_EVENTS.listCreated, {
      boardId: source.boardId,
      list: toListDto(created),
    });

    const activity = await recordActivity({
      boardId: source.boardId,
      actorId: userId,
      verb: "list.created",
      payload: { listId: created.id, copiedFrom: listId },
    });
    if (activity) {
      emitToBoard(source.boardId, SOCKET_EVENTS.activityCreated, {
        boardId: source.boardId,
        activity,
      });
    }

    const body: ListResponse = { list: toListDto(created) };
    res.status(201).json(body);
  });

  // Sort a list's non-archived cards by a deterministic key, persisting fresh
  // ascending fractional ranks.
  router.post("/:listId/sort", async (req: Request, res: Response) => {
    const parsed = SortListCardsSchema.safeParse(req.body ?? {});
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
      await auditAuthzDenied(req, "list.sort", "List", listId);
      sendError(res, 403, "forbidden");
      return;
    }

    const cards = sortByRank(await prisma.card.findMany({ where: { listId, archivedAt: null } }));
    const ordered = sortCardsFor(cards, parsed.data.by);

    await prisma.$transaction(async (tx) => {
      let prev: string | null = null;
      for (const card of ordered) {
        const rank = rankBetween(prev, null);
        prev = rank;
        await tx.card.update({ where: { id: card.id }, data: { rank } });
      }
    });

    const refreshed = sortByRank(
      await prisma.card.findMany({ where: { listId, archivedAt: null }, include: cardInclude }),
    );

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.LIST_UPDATE,
      entityType: "List",
      entityId: listId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, sortBy: parsed.data.by },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.listUpdated, {
      boardId: access.board.id,
      list: toListDto(access.list),
    });

    const activity = await recordActivity({
      boardId: access.board.id,
      actorId: userId,
      verb: "list.updated",
      payload: { listId, sortBy: parsed.data.by },
    });
    if (activity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity,
      });
    }

    const body: SortListResponse = {
      list: toListDto(access.list),
      cards: refreshed.map(toCardDto),
    };
    res.status(200).json(body);
  });

  // Move every non-archived card from this list to another list on the same
  // board, in one transaction, appended in order.
  router.post("/:listId/move-all-cards", async (req: Request, res: Response) => {
    const parsed = MoveAllCardsSchema.safeParse(req.body ?? {});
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
      await auditAuthzDenied(req, "list.move_all", "List", listId);
      sendError(res, 403, "forbidden");
      return;
    }

    const targetListId = parsed.data.targetListId;
    if (targetListId === listId) {
      sendError(res, 400, "same_list");
      return;
    }
    const target = await prisma.list.findUnique({ where: { id: targetListId } });
    if (!target) {
      sendError(res, 404, "list_not_found");
      return;
    }
    if (target.boardId !== access.board.id) {
      sendError(res, 400, "cross_board_move");
      return;
    }

    const sourceCards = sortByRank(
      await prisma.card.findMany({ where: { listId, archivedAt: null } }),
    );
    const targetCards = sortByRank(
      await prisma.card.findMany({ where: { listId: targetListId, archivedAt: null } }),
    );
    let prev = targetCards.length > 0 ? targetCards[targetCards.length - 1].rank : null;

    await prisma.$transaction(async (tx) => {
      for (const card of sourceCards) {
        const rank = rankBetween(prev, null);
        prev = rank;
        await tx.card.update({ where: { id: card.id }, data: { listId: targetListId, rank } });
      }
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CARD_MOVE,
      entityType: "List",
      entityId: listId,
      ipAddress: req.ip ?? null,
      metadataJson: {
        boardId: access.board.id,
        fromListId: listId,
        toListId: targetListId,
        count: sourceCards.length,
      },
    });

    const sourceList = await prisma.list.findUniqueOrThrow({ where: { id: listId } });
    emitToBoard(access.board.id, SOCKET_EVENTS.listUpdated, {
      boardId: access.board.id,
      list: toListDto(sourceList),
    });
    emitToBoard(access.board.id, SOCKET_EVENTS.listUpdated, {
      boardId: access.board.id,
      list: toListDto(target),
    });

    const activity = await recordActivity({
      boardId: access.board.id,
      actorId: userId,
      verb: "list.updated",
      payload: { listId, targetListId, count: sourceCards.length },
    });
    if (activity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity,
      });
    }

    const body: MoveAllCardsResponse = { moved: sourceCards.length, targetListId };
    res.status(200).json(body);
  });

  return router;
}

/** Deterministic card ordering for a list sort (ties fall back to rank). */
function sortCardsFor<T extends { title: string; dueDate: Date | null; createdAt: Date; rank: string }>(
  cards: T[],
  key: ListSortKey,
): T[] {
  const byRankTie = (a: T, b: T): number => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);
  const copy = [...cards];
  switch (key) {
    case "titleAsc":
      return copy.sort(
        (a, b) =>
          a.title.toLowerCase().localeCompare(b.title.toLowerCase()) || byRankTie(a, b),
      );
    case "createdAtDesc":
      return copy.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || byRankTie(a, b));
    case "dueDateDesc":
      return copy.sort((a, b) => {
        if (!a.dueDate && !b.dueDate) return byRankTie(a, b);
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return b.dueDate.getTime() - a.dueDate.getTime() || byRankTie(a, b);
      });
    case "dueDateAsc":
    default:
      return copy.sort((a, b) => {
        if (!a.dueDate && !b.dueDate) return byRankTie(a, b);
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return a.dueDate.getTime() - b.dueDate.getTime() || byRankTie(a, b);
      });
  }
}
