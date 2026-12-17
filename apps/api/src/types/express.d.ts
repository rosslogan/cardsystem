import type { AuthUser } from "@cardsystem/shared";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Populated by `requireAuth` / `attachUser`. Absent when anonymous. */
      user?: AuthUser & { sessionId: string };
      /** Session metadata for the authenticated request (set by requireAuth). */
      sessionInfo?: { id: string; expiresAt: Date; lastSeenAt: Date };
    }
  }
}

export {};
