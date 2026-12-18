import {
  CreateChecklistItemSchema,
  CreateChecklistSchema,
  SOCKET_EVENTS,
  UpdateChecklistItemSchema,
  UpdateChecklistSchema,
  type ChecklistItemResponse,
  type ChecklistResponse,
  type OkResponse,
} from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import {
  auditAuthzDenied,
  canEditBoardContent,
  getCardAccess,
  getChecklistAccess,
  getChecklistItemAccess,
} from "../access";
import { prisma } from "../db";
import { toChecklistDto, toChecklistItemDto, cardInclude, toCardDto } from "../dto";
import { sendError, sendValidationError } from "../http";
import { rankAtEnd, rankBetween, resolveInsertNeighbours, resolveMoveNeighbours, sortByRank } from "../rank";
import { requireAuth } from "../auth/middleware";
import { safeRunAutomationTriggers } from "../automations";
import { emitToBoard } from "../realtime";

/**
 * A checklist mutation changes the card's checklist state; broadcast the
 * refreshed card so clients can reconcile. Runs after the write committed.
 */
async function emitCardChecklistUpdated(boardId: string, cardId: string): Promise<void> {
  const card = await prisma.card.findUnique({ where: { id: cardId }, include: cardInclude });
  if (!card) return;
  emitToBoard(boardId, SOCKET_EVENTS.checklistUpdated, { boardId, card: toCardDto(card) });
}

/** POST /api/cards/:cardId/checklists (mounted with mergeParams). */
export function createCardChecklistsRouter(config: AppConfig): Router {
  const router = Router({ mergeParams: true });
  router.use(requireAuth(config));

  router.post("/", async (req: Request, res: Response) => {
    const parsed = CreateChecklistSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const cardId = (req.params as { cardId: string }).cardId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "checklist.create", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const siblings = sortByRank(await prisma.checklist.findMany({ where: { cardId } }));
    const last = siblings.length > 0 ? siblings[siblings.length - 1].rank : null;

    const checklist = await prisma.checklist.create({
      data: { cardId, title: parsed.data.title, rank: rankAtEnd(last) },
      include: { items: true },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CHECKLIST_CREATE,
      entityType: "Checklist",
      entityId: checklist.id,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, cardId },
    });

    await emitCardChecklistUpdated(access.board.id, cardId);

    const body: ChecklistResponse = { checklist: toChecklistDto(checklist) };
    res.status(201).json(body);
  });

  return router;
}

/** Mounted at /api/checklists. */
export function createChecklistsRouter(config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth(config));

  // Rename a checklist.
  router.patch("/:checklistId", async (req: Request, res: Response) => {
    const parsed = UpdateChecklistSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const checklistId = req.params.checklistId;
    const access = await getChecklistAccess(userId, checklistId);

    if (access.status === "not_found") {
      sendError(res, 404, "checklist_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "checklist.update", "Checklist", checklistId);
      sendError(res, 403, "forbidden");
      return;
    }

    const updated = await prisma.checklist.update({
      where: { id: checklistId },
      data: { title: parsed.data.title },
      include: { items: true },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CHECKLIST_UPDATE,
      entityType: "Checklist",
      entityId: checklistId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, cardId: access.checklist.cardId },
    });

    await emitCardChecklistUpdated(access.board.id, access.checklist.cardId);

    const body: ChecklistResponse = { checklist: toChecklistDto(updated) };
    res.status(200).json(body);
  });

  // Delete a checklist (cascades its items).
  router.delete("/:checklistId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const checklistId = req.params.checklistId;
    const access = await getChecklistAccess(userId, checklistId);

    if (access.status === "not_found") {
      sendError(res, 404, "checklist_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "checklist.delete", "Checklist", checklistId);
      sendError(res, 403, "forbidden");
      return;
    }

    await prisma.checklist.delete({ where: { id: checklistId } });
    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CHECKLIST_DELETE,
      entityType: "Checklist",
      entityId: checklistId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, cardId: access.checklist.cardId },
    });

    await emitCardChecklistUpdated(access.board.id, access.checklist.cardId);

    const body: OkResponse = { ok: true };
    res.status(200).json(body);
  });

  // Add an item to a checklist (append, or after a sibling item).
  router.post("/:checklistId/items", async (req: Request, res: Response) => {
    const parsed = CreateChecklistItemSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const checklistId = req.params.checklistId;
    const access = await getChecklistAccess(userId, checklistId);

    if (access.status === "not_found") {
      sendError(res, 404, "checklist_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "checklist.item.create", "Checklist", checklistId);
      sendError(res, 403, "forbidden");
      return;
    }

    const siblings = sortByRank(
      await prisma.checklistItem.findMany({ where: { checklistId } }),
    );
    const neighbours = resolveInsertNeighbours(
      siblings.map((i) => ({ id: i.id, rank: i.rank })),
      parsed.data.afterItemId,
    );
    if (!neighbours.ok) {
      sendError(res, 400, "invalid_position");
      return;
    }

    const item = await prisma.checklistItem.create({
      data: {
        checklistId,
        content: parsed.data.content,
        rank: rankBetween(neighbours.prevRank, neighbours.nextRank),
      },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CHECKLIST_ITEM_CREATE,
      entityType: "ChecklistItem",
      entityId: item.id,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, cardId: access.checklist.cardId, checklistId },
    });

    await emitCardChecklistUpdated(access.board.id, access.checklist.cardId);

    const body: ChecklistItemResponse = { item: toChecklistItemDto(item) };
    res.status(201).json(body);
  });

  return router;
}

/** Mounted at /api/checklist-items. */
export function createChecklistItemsRouter(config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth(config));

  // Update item content / done state, and optionally reorder it.
  router.patch("/:itemId", async (req: Request, res: Response) => {
    const parsed = UpdateChecklistItemSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const itemId = req.params.itemId;
    const access = await getChecklistItemAccess(userId, itemId);

    if (access.status === "not_found") {
      sendError(res, 404, "checklist_item_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "checklist.item.update", "ChecklistItem", itemId);
      sendError(res, 403, "forbidden");
      return;
    }

    const data: { content?: string; isDone?: boolean; rank?: string } = {};
    if (parsed.data.content !== undefined) data.content = parsed.data.content;
    if (parsed.data.isDone !== undefined) data.isDone = parsed.data.isDone;

    const touchesPosition =
      parsed.data.beforeItemId !== undefined || parsed.data.afterItemId !== undefined;

    if (touchesPosition) {
      const siblings = sortByRank(
        await prisma.checklistItem.findMany({
          where: { checklistId: access.item.checklistId, id: { not: itemId } },
        }),
      );
      const neighbours = resolveMoveNeighbours(
        siblings.map((i) => ({ id: i.id, rank: i.rank })),
        parsed.data.beforeItemId,
        parsed.data.afterItemId,
      );
      if (!neighbours.ok) {
        sendError(res, 400, "invalid_position");
        return;
      }
      data.rank = rankBetween(neighbours.prevRank, neighbours.nextRank);
    }

    const updated = await prisma.checklistItem.update({ where: { id: itemId }, data });

    await writeAudit({
      actorId: userId,
      action: touchesPosition
        ? AUDIT_ACTIONS.CHECKLIST_ITEM_MOVE
        : AUDIT_ACTIONS.CHECKLIST_ITEM_UPDATE,
      entityType: "ChecklistItem",
      entityId: itemId,
      ipAddress: req.ip ?? null,
      metadataJson: {
        boardId: access.board.id,
        cardId: access.checklist.cardId,
        checklistId: access.checklist.id,
      },
    });

    await emitCardChecklistUpdated(access.board.id, access.checklist.cardId);

    if (data.isDone === true) {
      // Event trigger: every checklist item on the card is now checked.
      const [total, remaining] = await Promise.all([
        prisma.checklistItem.count({ where: { checklist: { cardId: access.checklist.cardId } } }),
        prisma.checklistItem.count({
          where: { isDone: false, checklist: { cardId: access.checklist.cardId } },
        }),
      ]);
      if (total > 0 && remaining === 0) {
        await safeRunAutomationTriggers(
          {
            type: "CHECKLIST_COMPLETED",
            boardId: access.board.id,
            cardId: access.checklist.cardId,
            actorId: userId,
          },
          config.AUTOMATION_SYSTEM_ACTOR_EMAIL,
        );
      }
    }

    const body: ChecklistItemResponse = { item: toChecklistItemDto(updated) };
    res.status(200).json(body);
  });

  // Delete an item.
  router.delete("/:itemId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const itemId = req.params.itemId;
    const access = await getChecklistItemAccess(userId, itemId);

    if (access.status === "not_found") {
      sendError(res, 404, "checklist_item_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "checklist.item.delete", "ChecklistItem", itemId);
      sendError(res, 403, "forbidden");
      return;
    }

    await prisma.checklistItem.delete({ where: { id: itemId } });
    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CHECKLIST_ITEM_DELETE,
      entityType: "ChecklistItem",
      entityId: itemId,
      ipAddress: req.ip ?? null,
      metadataJson: {
        boardId: access.board.id,
        cardId: access.checklist.cardId,
        checklistId: access.checklist.id,
      },
    });

    await emitCardChecklistUpdated(access.board.id, access.checklist.cardId);

    const body: OkResponse = { ok: true };
    res.status(200).json(body);
  });

  return router;
}
