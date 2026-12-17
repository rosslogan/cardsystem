import type { ActivityListResponse } from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { auditAuthzDenied, getBoardAccess, getCardAccess } from "../access";
import { prisma } from "../db";
import { activityInclude, toActivityDto } from "../dto";
import { sendError } from "../http";
import { requireAuth } from "../auth/middleware";

const ACTIVITY_LIMIT = 50;

/** Board activity stream: GET /api/boards/:boardId/activity. */
export function createBoardActivityRouter(config: AppConfig): Router {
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
      await auditAuthzDenied(req, "activity.read", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const rows = await prisma.activityLog.findMany({
      where: { boardId },
      include: activityInclude,
      orderBy: { createdAt: "desc" },
      take: ACTIVITY_LIMIT,
    });
    const body: ActivityListResponse = { activity: rows.map(toActivityDto) };
    res.status(200).json(body);
  });

  return router;
}

/** Card activity stream: GET /api/cards/:cardId/activity. */
export function createCardActivityRouter(config: AppConfig): Router {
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
      await auditAuthzDenied(req, "activity.read", "Card", cardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const rows = await prisma.activityLog.findMany({
      where: { cardId },
      include: activityInclude,
      orderBy: { createdAt: "desc" },
      take: ACTIVITY_LIMIT,
    });
    const body: ActivityListResponse = { activity: rows.map(toActivityDto) };
    res.status(200).json(body);
  });

  return router;
}
