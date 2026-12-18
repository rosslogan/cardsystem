import {
  CreateCommentSchema,
  SOCKET_EVENTS,
  UpdateCommentSchema,
  type CommentListResponse,
  type CommentResponse,
  type OkResponse,
} from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import {
  auditAuthzDenied,
  canEditBoardContent,
  canManageBoard,
  getCardAccess,
  getCommentAccess,
} from "../access";
import { prisma } from "../db";
import { commentInclude, toCommentDto } from "../dto";
import { recordActivity } from "../activity";
import { notifyMentionsInText, notifyNewMentions } from "../notifications";
import { sendError, sendValidationError } from "../http";
import { emitToBoard } from "../realtime";
import { requireAuth } from "../auth/middleware";
import { buildChangeSnapshot } from "../history";

/** Comments on a card: GET/POST /api/cards/:cardId/comments. */
export function createCardCommentsRouter(config: AppConfig): Router {
  const router = Router({ mergeParams: true });
  router.use(requireAuth(config));

  router.get("/", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const cardId = (req.params as { cardId: string }).cardId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "comment.list", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const comments = await prisma.comment.findMany({
      where: { cardId },
      include: commentInclude,
      orderBy: { createdAt: "asc" },
    });
    const body: CommentListResponse = { comments: comments.map(toCommentDto) };
    res.status(200).json(body);
  });

  router.post("/", async (req: Request, res: Response) => {
    const parsed = CreateCommentSchema.safeParse(req.body);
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
      await auditAuthzDenied(req, "comment.create", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const comment = await prisma.comment.create({
      data: { cardId, authorId: userId, body: parsed.data.body },
      include: commentInclude,
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.COMMENT_CREATE,
      entityType: "Comment",
      entityId: comment.id,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, cardId },
    });

    const dto = toCommentDto(comment);
    const activity = await recordActivity({
      boardId: access.board.id,
      cardId,
      actorId: userId,
      verb: "comment.created",
      payload: { commentId: comment.id },
    });

    // Broadcast only after the writes above have committed.
    emitToBoard(access.board.id, SOCKET_EVENTS.commentCreated, {
      boardId: access.board.id,
      cardId,
      commentId: comment.id,
      comment: dto,
    });
    if (activity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity,
      });
    }

    // Mention notifications are created after the comment (and its activity)
    // have committed.
    await notifyMentionsInText({
      boardId: access.board.id,
      cardId,
      commentId: comment.id,
      actorId: userId,
      text: parsed.data.body,
      ipAddress: req.ip ?? null,
    });

    const body: CommentResponse = { comment: dto };
    res.status(201).json(body);
  });

  return router;
}

/** Mounted at /api/comments. */
export function createCommentsRouter(config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth(config));

  // Edit a comment (author or board/workspace admin).
  router.patch("/:commentId", async (req: Request, res: Response) => {
    const parsed = UpdateCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const commentId = req.params.commentId;
    const access = await getCommentAccess(userId, commentId);

    if (access.status === "not_found") {
      sendError(res, 404, "comment_not_found");
      return;
    }

    const isAuthor = access.status === "ok" && access.comment.authorId === userId;
    const isAdmin =
      access.status === "ok" &&
      canManageBoard(access.boardMembership?.role, access.workspaceMembership?.role);
    const canEditContent =
      access.status === "ok" &&
      canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role);

    if (access.status === "forbidden" || !canEditContent || (!isAuthor && !isAdmin)) {
      await auditAuthzDenied(req, "comment.update", "Comment", commentId);
      sendError(res, 403, "forbidden");
      return;
    }

    const updated = await prisma.comment.update({
      where: { id: commentId },
      data: { body: parsed.data.body, editedAt: new Date() },
      include: commentInclude,
    });

    // Zero-PHI edit history: digests/lengths only (no comment text).
    const history = buildChangeSnapshot(
      { body: access.comment.body },
      { body: parsed.data.body },
    );

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.COMMENT_UPDATE,
      entityType: "Comment",
      entityId: commentId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, cardId: access.comment.cardId, history },
    });

    const dto = toCommentDto(updated);
    const activity = await recordActivity({
      boardId: access.board.id,
      cardId: access.comment.cardId,
      actorId: userId,
      verb: "comment.updated",
      payload: { commentId },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.commentUpdated, {
      boardId: access.board.id,
      cardId: access.comment.cardId,
      commentId,
      comment: dto,
    });
    if (activity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity,
      });
    }

    // Only newly added mentions notify, so edits do not re-alert.
    await notifyNewMentions({
      boardId: access.board.id,
      cardId: access.comment.cardId,
      commentId,
      actorId: userId,
      previousText: access.comment.body,
      nextText: parsed.data.body,
      ipAddress: req.ip ?? null,
    });

    const body: CommentResponse = { comment: dto };
    res.status(200).json(body);
  });

  // Delete a comment (author or board/workspace admin).
  router.delete("/:commentId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const commentId = req.params.commentId;
    const access = await getCommentAccess(userId, commentId);

    if (access.status === "not_found") {
      sendError(res, 404, "comment_not_found");
      return;
    }

    const isAuthor = access.status === "ok" && access.comment.authorId === userId;
    const isAdmin =
      access.status === "ok" &&
      canManageBoard(access.boardMembership?.role, access.workspaceMembership?.role);
    const canEditContent =
      access.status === "ok" &&
      canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role);

    if (access.status === "forbidden" || !canEditContent || (!isAuthor && !isAdmin)) {
      await auditAuthzDenied(req, "comment.delete", "Comment", commentId);
      sendError(res, 403, "forbidden");
      return;
    }

    const cardId = access.comment.cardId;
    await prisma.comment.delete({ where: { id: commentId } });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.COMMENT_DELETE,
      entityType: "Comment",
      entityId: commentId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, cardId },
    });

    const activity = await recordActivity({
      boardId: access.board.id,
      cardId,
      actorId: userId,
      verb: "comment.deleted",
      payload: { commentId },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.commentDeleted, {
      boardId: access.board.id,
      cardId,
      commentId,
      comment: null,
    });
    if (activity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity,
      });
    }

    const body: OkResponse = { ok: true };
    res.status(200).json(body);
  });

  return router;
}
