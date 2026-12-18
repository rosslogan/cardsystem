import {
  CardLabelToggleSchema,
  CreateLabelSchema,
  SOCKET_EVENTS,
  UpdateLabelSchema,
  type CardResponse,
  type LabelListResponse,
  type LabelResponse,
  type OkResponse,
} from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { auditAuthzDenied, canEditBoardContent, getBoardAccess, getCardAccess, getLabelAccess } from "../access";
import { prisma } from "../db";
import { cardInclude, toCardDto, toLabelDto } from "../dto";
import { sendError, sendValidationError } from "../http";
import { requireAuth } from "../auth/middleware";
import { safeRunAutomationTriggers } from "../automations";
import { emitToBoard } from "../realtime";

export function createLabelsRouter(config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth(config));

  // Rename/recolour a label.
  router.patch("/:labelId", async (req: Request, res: Response) => {
    const parsed = UpdateLabelSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const labelId = req.params.labelId;
    const access = await getLabelAccess(userId, labelId);

    if (access.status === "not_found") {
      sendError(res, 404, "label_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "label.update", "Label", labelId);
      sendError(res, 403, "forbidden");
      return;
    }

    const updated = await prisma.label.update({
      where: { id: labelId },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.color !== undefined ? { color: parsed.data.color } : {}),
      },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.LABEL_UPDATE,
      entityType: "Label",
      entityId: labelId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.labelUpdated, {
      boardId: access.board.id,
      labelId,
      label: toLabelDto(updated),
    });

    const body: LabelResponse = { label: toLabelDto(updated) };
    res.status(200).json(body);
  });

  // Delete a label (cascades its card attachments).
  router.delete("/:labelId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const labelId = req.params.labelId;
    const access = await getLabelAccess(userId, labelId);

    if (access.status === "not_found") {
      sendError(res, 404, "label_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "label.delete", "Label", labelId);
      sendError(res, 403, "forbidden");
      return;
    }

    await prisma.label.delete({ where: { id: labelId } });
    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.LABEL_DELETE,
      entityType: "Label",
      entityId: labelId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.labelDeleted, {
      boardId: access.board.id,
      labelId,
      label: null,
    });

    const body: OkResponse = { ok: true };
    res.status(200).json(body);
  });

  return router;
}

/**
 * Board-scoped label routes. Mounted at /api/boards/:boardId/labels via the
 * boards router, but kept in its own module for clarity.
 */
export function createBoardLabelsRouter(config: AppConfig): Router {
  const router = Router({ mergeParams: true });
  router.use(requireAuth(config));

  router.get("/", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const boardId = (req.params as { boardId: string }).boardId;
    const access = await getBoardAccess(userId, boardId);

    if (access.status === "not_found") {
      sendError(res, 404, "board_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "label.list", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const labels = await prisma.label.findMany({ where: { boardId } });
    const body: LabelListResponse = { labels: labels.map(toLabelDto) };
    res.status(200).json(body);
  });

  router.post("/", async (req: Request, res: Response) => {
    const parsed = CreateLabelSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const boardId = (req.params as { boardId: string }).boardId;
    const access = await getBoardAccess(userId, boardId);

    if (access.status === "not_found") {
      sendError(res, 404, "board_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "label.create", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const label = await prisma.label.create({
      data: { boardId, name: parsed.data.name, color: parsed.data.color },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.LABEL_CREATE,
      entityType: "Label",
      entityId: label.id,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId, color: parsed.data.color },
    });

    emitToBoard(boardId, SOCKET_EVENTS.labelCreated, {
      boardId,
      labelId: label.id,
      label: toLabelDto(label),
    });

    const body: LabelResponse = { label: toLabelDto(label) };
    res.status(201).json(body);
  });

  return router;
}

/** Attach/detach language: mounted at /api/cards/:cardId/labels. */
export function createCardLabelsRouter(config: AppConfig): Router {
  const router = Router({ mergeParams: true });
  router.use(requireAuth(config));

  // Attach an existing board label to the card.
  router.post("/", async (req: Request, res: Response) => {
    const parsed = CardLabelToggleSchema.safeParse(req.body);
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
      await auditAuthzDenied(req, "card.label.add", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const label = await prisma.label.findUnique({ where: { id: parsed.data.labelId } });
    if (!label) {
      sendError(res, 404, "label_not_found");
      return;
    }
    if (label.boardId !== access.board.id) {
      sendError(res, 400, "label_not_on_board");
      return;
    }

    const existing = await prisma.cardLabel.findUnique({
      where: { cardId_labelId: { cardId, labelId: label.id } },
    });

    if (!existing) {
      await prisma.cardLabel.create({ data: { cardId, labelId: label.id } });
      await writeAudit({
        actorId: userId,
        action: AUDIT_ACTIONS.CARD_LABEL_ADD,
        entityType: "Card",
        entityId: cardId,
        ipAddress: req.ip ?? null,
        metadataJson: { boardId: access.board.id, cardId, labelId: label.id },
      });
    }

    const card = await prisma.card.findUniqueOrThrow({ where: { id: cardId }, include: cardInclude });
    const body: CardResponse = { card: toCardDto(card) };
    emitToBoard(access.board.id, SOCKET_EVENTS.cardLabelUpdated, {
      boardId: access.board.id,
      card: body.card,
    });
    if (!existing) {
      // Event trigger: a label was added to a card.
      await safeRunAutomationTriggers(
        {
          type: "LABEL_ADDED",
          boardId: access.board.id,
          cardId,
          labelId: label.id,
          actorId: userId,
        },
        config.AUTOMATION_SYSTEM_ACTOR_EMAIL,
      );
    }
    res.status(existing ? 200 : 201).json(body);
  });

  // Detach a label from the card.
  router.delete("/:labelId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const cardId = (req.params as { cardId: string }).cardId;
    const labelId = req.params.labelId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "card.label.remove", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const existing = await prisma.cardLabel.findUnique({
      where: { cardId_labelId: { cardId, labelId } },
    });
    if (!existing) {
      sendError(res, 404, "label_not_attached");
      return;
    }

    await prisma.cardLabel.delete({ where: { id: existing.id } });
    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.CARD_LABEL_REMOVE,
      entityType: "Card",
      entityId: cardId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, cardId, labelId },
    });

    const card = await prisma.card.findUniqueOrThrow({ where: { id: cardId }, include: cardInclude });
    const body: CardResponse = { card: toCardDto(card) };
    emitToBoard(access.board.id, SOCKET_EVENTS.cardLabelUpdated, {
      boardId: access.board.id,
      card: body.card,
    });
    res.status(200).json(body);
  });

  return router;
}
