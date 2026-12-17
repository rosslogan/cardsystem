import type { MentionCandidateListResponse } from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { auditAuthzDenied, getBoardAccess } from "../access";
import { boardMentionCandidates } from "../mentions";
import { sendError } from "../http";
import { requireAuth } from "../auth/middleware";

/**
 * Mentionable members for a board: GET /api/boards/:boardId/mentions.
 * Read access is required; the list is limited to board/workspace members so
 * nothing about non-members is revealed.
 */
export function createBoardMentionsRouter(config: AppConfig): Router {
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
      await auditAuthzDenied(req, "mention.list", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const candidates = await boardMentionCandidates(boardId);
    const body: MentionCandidateListResponse = { candidates };
    res.status(200).json(body);
  });

  return router;
}
