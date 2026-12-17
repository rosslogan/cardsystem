import type { AuthUser } from "@trello-hipaa/shared";
import type { NextFunction, Request, Response } from "express";
import type { AppConfig } from "../config";
import { clearSessionCookieOptions, readSessionCookie, SESSION_COOKIE_NAME } from "./cookies";
import { resolveSession, touchSession } from "./sessions";

export interface RequestUser extends AuthUser {
  sessionId: string;
}

/**
 * Attach the resolved session's user to `req.user` when a valid session cookie
 * is present. Never throws; used by handlers that work with or without auth.
 */
export async function attachUser(req: Request, config: AppConfig): Promise<RequestUser | null> {
  const token = readSessionCookie(req);
  if (!token) return null;

  const resolution = await resolveSession(token, config.SESSION_IDLE_TIMEOUT_MINUTES);
  if (resolution.status !== "ok") return null;

  await touchSession(resolution.session.id);

  return {
    id: resolution.user.id,
    email: resolution.user.email,
    name: resolution.user.name,
    authProvider: resolution.user.authProvider,
    sessionId: resolution.session.id,
  };
}

/**
 * Require a valid, non-idle session. Responds 401 and clears the cookie when
 * the session is missing, revoked, idle-expired, or absolutely expired.
 */
export function requireAuth(config: AppConfig) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const token = readSessionCookie(req);
    if (!token) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }

    const resolution = await resolveSession(token, config.SESSION_IDLE_TIMEOUT_MINUTES);
    if (resolution.status !== "ok") {
      res.clearCookie(SESSION_COOKIE_NAME, clearSessionCookieOptions(config));
      const error = resolution.status === "expired" ? "session_expired" : "unauthenticated";
      res.status(401).json({ error });
      return;
    }

    await touchSession(resolution.session.id);
    req.user = {
      id: resolution.user.id,
      email: resolution.user.email,
      name: resolution.user.name,
      authProvider: resolution.user.authProvider,
      sessionId: resolution.session.id,
    };
    req.sessionInfo = {
      id: resolution.session.id,
      expiresAt: resolution.session.expiresAt,
      lastSeenAt: resolution.session.lastSeenAt,
    };
    next();
  };
}
