import { Prisma } from "@prisma/client";
import type { ActivityItemDto, ActivityVerb } from "@cardsystem/shared";
import { prisma } from "./db";
import { activityInclude, toActivityDto } from "./dto";
import { logger, describeError } from "./logger";

/**
 * Append-only activity stream.
 *
 * `payload` must contain structural identifiers only (ids, booleans, ranks) -
 * never card titles, descriptions, comment bodies or other user content. The
 * compliance `AuditLog` stays separate and equally PHI-free.
 */
export interface ActivityEntry {
  boardId: string;
  cardId?: string | null;
  actorId?: string | null;
  verb: ActivityVerb;
  payload?: Record<string, unknown> | null;
}

export async function recordActivity(entry: ActivityEntry): Promise<ActivityItemDto | null> {
  try {
    const row = await prisma.activityLog.create({
      data: {
        boardId: entry.boardId,
        cardId: entry.cardId ?? null,
        actorId: entry.actorId ?? null,
        verb: entry.verb,
        payloadJson: (entry.payload ?? undefined) as Prisma.InputJsonValue | undefined,
      },
      include: activityInclude,
    });
    return toActivityDto(row);
  } catch (err) {
    // Activity recording must never break the request path.
    logger.warn("activity_write_failed", { verb: entry.verb, ...describeError(err) });
    return null;
  }
}
