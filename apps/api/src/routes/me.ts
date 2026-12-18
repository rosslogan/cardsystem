import { UpdateUserPreferencesSchema, type UserPreferencesResponse } from "@cardsystem/shared";
import { Prisma } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { requireAuth } from "../auth/middleware";
import { prisma } from "../db";
import { toUserPreferenceDto } from "../dto";
import { sendValidationError } from "../http";

/**
 * Per-user UI preferences.
 *
 * These are the server-side source of truth for a signed-in user; the web client
 * mirrors them into localStorage as a fast cache/fallback. Reads create the row
 * lazily with the documented defaults (pattern mode off, compact density).
 */
export function createMeRouter(config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth(config));

  /** Read-or-create: a first-time caller gets the defaults persisted. */
  async function loadOrCreate(userId: string) {
    return prisma.userPreference.upsert({
      where: { userId },
      create: { userId },
      update: {},
    });
  }

  router.get("/preferences", async (req: Request, res: Response) => {
    const pref = await loadOrCreate(req.user!.id);
    const body: UserPreferencesResponse = { preferences: toUserPreferenceDto(pref) };
    res.status(200).json(body);
  });

  router.patch("/preferences", async (req: Request, res: Response) => {
    const parsed = UpdateUserPreferencesSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const data = parsed.data;
    // Only supplied fields are written, so a PATCH is a true partial update.
    const create = {
      userId,
      ...(data.colorblindPatternMode !== undefined
        ? { colorblindPatternMode: data.colorblindPatternMode }
        : {}),
      ...(data.densityMode !== undefined ? { densityMode: data.densityMode } : {}),
      ...(data.uiOverrides !== undefined
        ? { uiOverridesJson: data.uiOverrides ?? Prisma.DbNull }
        : {}),
    };
    const update = {
      ...(data.colorblindPatternMode !== undefined
        ? { colorblindPatternMode: data.colorblindPatternMode }
        : {}),
      ...(data.densityMode !== undefined ? { densityMode: data.densityMode } : {}),
      ...(data.uiOverrides !== undefined
        ? { uiOverridesJson: data.uiOverrides ?? Prisma.DbNull }
        : {}),
    };

    const pref = await prisma.userPreference.upsert({ where: { userId }, create, update });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.PREFERENCE_UPDATE,
      entityType: "UserPreference",
      entityId: userId,
      ipAddress: req.ip ?? null,
      metadataJson: null,
    });

    const body: UserPreferencesResponse = { preferences: toUserPreferenceDto(pref) };
    res.status(200).json(body);
  });

  return router;
}
