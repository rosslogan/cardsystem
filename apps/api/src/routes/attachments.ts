import {
  SOCKET_EVENTS,
  type AttachmentListResponse,
  type AttachmentResponse,
  type AttachmentDeleteResponse,
} from "@cardsystem/shared";
import { Router, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import {
  auditAuthzDenied,
  canEditBoardContent,
  canManageBoard,
  getAttachmentAccess,
  getCardAccess,
} from "../access";
import { prisma } from "../db";
import { attachmentInclude, toAttachmentDto } from "../dto";
import { recordActivity } from "../activity";
import { sendError } from "../http";
import { emitToBoard } from "../realtime";
import {
  AttachmentValidationError,
  sanitizeFileName,
  type StorageProvider,
} from "../storage";
import { requireAuth } from "../auth/middleware";

/** Per-card attachments: list + multipart upload. */
export function createCardAttachmentsRouter(
  config: AppConfig,
  storage: StorageProvider,
): Router {
  const router = Router({ mergeParams: true });
  router.use(requireAuth(config));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.MAX_UPLOAD_BYTES, files: 1 },
  });

  // Authorize *before* buffering the upload so unauthorized callers cannot
  // consume memory or disk.
  const preflight = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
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
      await auditAuthzDenied(req, "attachment.create", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    res.locals.cardAccess = access;
    next();
  };

  router.get("/", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const cardId = (req.params as { cardId: string }).cardId;
    const access = await getCardAccess(userId, cardId);

    if (access.status === "not_found") {
      sendError(res, 404, "card_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "attachment.list", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const rows = await prisma.attachment.findMany({
      where: { cardId },
      include: attachmentInclude,
      orderBy: { createdAt: "desc" },
    });

    const body: AttachmentListResponse = {
      attachments: rows.map(toAttachmentDto),
      policy: storage.policy(),
    };
    res.status(200).json(body);
  });

  router.post(
    "/",
    preflight,
    (req: Request, res: Response, next: NextFunction) => {
      upload.single("file")(req, res, (err: unknown) => {
        if (!err) {
          next();
          return;
        }
        if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
          sendError(res, 413, "payload_too_large");
          return;
        }
        if (err instanceof multer.MulterError) {
          sendError(res, 400, "invalid_upload");
          return;
        }
        next(err);
      });
    },
    async (req: Request, res: Response) => {
      const userId = req.user!.id;
      const cardId = (req.params as { cardId: string }).cardId;
      const access = res.locals.cardAccess as Awaited<ReturnType<typeof getCardAccess>>;
      if (access.status !== "ok") {
        sendError(res, 403, "forbidden");
        return;
      }

      const file = req.file;
      if (!file) {
        sendError(res, 400, "no_file");
        return;
      }

      const safeName = sanitizeFileName(file.originalname);

      let stored;
      try {
        stored = await storage.save({
          cardId,
          fileName: safeName,
          contentType: file.mimetype,
          data: file.buffer,
        });
      } catch (err) {
        if (err instanceof AttachmentValidationError) {
          sendError(res, err.code === "too_large" ? 413 : 400, err.code);
          return;
        }
        throw err;
      }

      const attachment = await prisma.attachment.create({
        data: {
          cardId,
          uploaderId: userId,
          fileName: safeName,
          mimeType: file.mimetype,
          byteSize: stored.sizeBytes,
          storageProvider: storage.kind,
          storageKey: stored.key,
          checksumSha256: stored.checksumSha256,
        },
        include: attachmentInclude,
      });

      // Structural metadata only: no file name, no content.
      await writeAudit({
        actorId: userId,
        action: AUDIT_ACTIONS.ATTACHMENT_CREATE,
        entityType: "Attachment",
        entityId: attachment.id,
        ipAddress: req.ip ?? null,
        metadataJson: {
          boardId: access.board.id,
          cardId,
          byteSize: stored.sizeBytes,
          mimeType: file.mimetype,
        },
      });

      const dto = toAttachmentDto(attachment);
      const activity = await recordActivity({
        boardId: access.board.id,
        cardId,
        actorId: userId,
        verb: "attachment.created",
        payload: { attachmentId: attachment.id, byteSize: stored.sizeBytes },
      });

      emitToBoard(access.board.id, SOCKET_EVENTS.attachmentCreated, {
        boardId: access.board.id,
        cardId,
        attachmentId: attachment.id,
        attachment: dto,
      });
      if (activity) {
        emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
          boardId: access.board.id,
          activity,
        });
      }

      const body: AttachmentResponse = { attachment: dto };
      res.status(201).json(body);
    },
  );

  return router;
}

/** Mounted at /api/attachments. */
export function createAttachmentsRouter(config: AppConfig, storage: StorageProvider): Router {
  const router = Router();
  router.use(requireAuth(config));

  // Stream the stored bytes back with hardening headers.
  router.get("/:attachmentId/download", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const attachmentId = req.params.attachmentId;
    const access = await getAttachmentAccess(userId, attachmentId);

    if (access.status === "not_found") {
      sendError(res, 404, "attachment_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "attachment.download", "Attachment", attachmentId);
      sendError(res, 403, "forbidden");
      return;
    }

    let data: Buffer;
    try {
      data = await storage.read(access.attachment.storageKey);
    } catch {
      sendError(res, 404, "file_missing");
      return;
    }

    const asciiFallback = access.attachment.fileName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    res.setHeader("Content-Type", access.attachment.mimeType);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(
        access.attachment.fileName,
      )}`,
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Length", String(data.length));
    res.status(200).end(data);
  });

  // Delete an attachment (uploader or board/workspace admin).
  router.delete("/:attachmentId", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const attachmentId = req.params.attachmentId;
    const access = await getAttachmentAccess(userId, attachmentId);

    if (access.status === "not_found") {
      sendError(res, 404, "attachment_not_found");
      return;
    }

    const isUploader = access.status === "ok" && access.attachment.uploaderId === userId;
    const isAdmin =
      access.status === "ok" &&
      canManageBoard(access.boardMembership?.role, access.workspaceMembership?.role);
    const canEditContent =
      access.status === "ok" &&
      canEditBoardContent(access.effectiveBoardRole, access.workspaceMembership?.role);

    if (access.status === "forbidden" || !canEditContent || (!isUploader && !isAdmin)) {
      await auditAuthzDenied(req, "attachment.delete", "Attachment", attachmentId);
      sendError(res, 403, "forbidden");
      return;
    }

    const { cardId, storageKey, byteSize, mimeType } = access.attachment;
    await prisma.attachment.delete({ where: { id: attachmentId } });
    await storage.remove(storageKey);

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.ATTACHMENT_DELETE,
      entityType: "Attachment",
      entityId: attachmentId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: access.board.id, cardId, byteSize, mimeType },
    });

    const activity = await recordActivity({
      boardId: access.board.id,
      cardId,
      actorId: userId,
      verb: "attachment.deleted",
      payload: { attachmentId },
    });

    emitToBoard(access.board.id, SOCKET_EVENTS.attachmentDeleted, {
      boardId: access.board.id,
      cardId,
      attachmentId,
      attachment: null,
    });
    if (activity) {
      emitToBoard(access.board.id, SOCKET_EVENTS.activityCreated, {
        boardId: access.board.id,
        activity,
      });
    }

    const body: AttachmentDeleteResponse = { ok: true };
    res.status(200).json(body);
  });

  return router;
}
