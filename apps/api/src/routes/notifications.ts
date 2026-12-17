import type { NotificationListResponse, NotificationReadResponse } from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { prisma } from "../db";
import { notificationInclude, toNotificationDto } from "../dto";
import { sendError } from "../http";
import { requireAuth } from "../auth/middleware";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

/**
 * In-app notifications, strictly scoped to the authenticated user. A
 * notification that belongs to somebody else is reported as 404 so no
 * existence information leaks.
 */
export function createNotificationsRouter(config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth(config));

  router.get("/", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const unreadOnly = req.query.unreadOnly === "true";
    const rawLimit = Number(req.query.limit ?? DEFAULT_LIMIT);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_LIMIT)
      : DEFAULT_LIMIT;
    const cursor =
      typeof req.query.cursor === "string" && req.query.cursor.length > 0
        ? req.query.cursor
        : undefined;

    const notifications = await prisma.notification.findMany({
      where: { userId, ...(unreadOnly ? { readAt: null } : {}) },
      include: notificationInclude,
      orderBy: { createdAt: "desc" },
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const unreadCount = await prisma.notification.count({ where: { userId, readAt: null } });

    const body: NotificationListResponse = {
      notifications: notifications.map(toNotificationDto),
      unreadCount,
    };
    res.status(200).json(body);
  });

  router.patch("/:notificationId/read", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const notificationId = req.params.notificationId;

    const existing = await prisma.notification.findUnique({ where: { id: notificationId } });
    if (!existing || existing.userId !== userId) {
      sendError(res, 404, "notification_not_found");
      return;
    }

    await prisma.notification.update({
      where: { id: notificationId },
      data: { readAt: existing.readAt ?? new Date() },
    });
    const unreadCount = await prisma.notification.count({ where: { userId, readAt: null } });

    const body: NotificationReadResponse = { ok: true, unreadCount };
    res.status(200).json(body);
  });

  router.post("/read-all", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    await prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });

    const body: NotificationReadResponse = { ok: true, unreadCount: 0 };
    res.status(200).json(body);
  });

  return router;
}
