import { MoveCardSchema, UpdateCardSchema, type CardResponse } from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { auditAuthzDenied, canEditBoardContent, getCardAccess } from "../access";
import { prisma } from "../db";
import { toCardDto } from "../dto";
import { sendError, sendValidationError } from "../http";
import { rankBetween, resolveMoveNeighbours, sortByRank } from "../rank";
import { requireAuth } from "../auth/middleware";

export function createCardsRouter(config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth(config));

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
    if (parsed.data.archived !== undefined) {
      data.archivedAt = parsed.data.archived ? (access.card.archivedAt ?? new Date()) : null;
    }

    const updated = await prisma.card.update({ where: { id: cardId }, data });
    const wasArchivedByThisCall = parsed.data.archived === true && access.card.archivedAt === null;

    await writeAudit({
      actorId: userId,
      action: wasArchivedByThisCall ? AUDIT_ACTIONS.CARD_ARCHIVE : AUDIT_ACTIONS.CARD_UPDATE,
      entityType: "Card",
      entityId: cardId,
      ipAddress: req.ip ?? null,
      metadataJson: {
        boardId: access.board.id,
        listId: access.list.id,
        archived: updated.archivedAt !== null,
      },
    });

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

    const siblings = sortByRank(
      await prisma.card.findMany({
        where: { listId: targetListId, archivedAt: null, id: { not: cardId } },
      }),
    );
    const neighbours = resolveMoveNeighbours(
      siblings.map((c) => ({ id: c.id, rank: c.rank })),
      parsed.data.beforeCardId,
      parsed.data.afterCardId,
    );
    if (!neighbours.ok) {
      sendError(res, 400, "invalid_position");
      return;
    }

    const updated = await prisma.card.update({
      where: { id: cardId },
      data: {
        listId: targetListId,
        rank: rankBetween(neighbours.prevRank, neighbours.nextRank),
      },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CARD_MOVE,
      entityType: "Card",
      entityId: cardId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, listId: targetListId },
    });

    const body: CardResponse = { card: toCardDto(updated) };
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
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CARD_ARCHIVE,
      entityType: "Card",
      entityId: cardId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, listId: access.list.id },
    });

    const body: CardResponse = { card: toCardDto(updated) };
    res.status(200).json(body);
  });

  return router;
}
