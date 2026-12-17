import type { Session, User } from "@prisma/client";
import { prisma } from "../db";
import { generateSessionToken, hashToken } from "./tokens";

export interface CreateSessionOptions {
  /** Idle window; the session dies if unused for this long. */
  idleTimeoutMinutes: number;
  /** Absolute upper bound on session lifetime, independent of activity. */
  absoluteTtlMinutes: number;
}

export interface CreatedSession {
  token: string;
  sessionId: string;
  expiresAt: Date;
  lastSeenAt: Date;
}

/**
 * Create a session for a user. Returns the *raw* token exactly once; only its
 * SHA-256 hash is persisted.
 */
export async function createSession(
  userId: string,
  options: CreateSessionOptions,
): Promise<CreatedSession> {
  const token = generateSessionToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + options.absoluteTtlMinutes * 60_000);

  const session = await prisma.session.create({
    data: {
      tokenHash: hashToken(token),
      userId,
      expiresAt,
      lastSeenAt: now,
    },
    select: { id: true, expiresAt: true, lastSeenAt: true },
  });

  return { token, sessionId: session.id, expiresAt: session.expiresAt, lastSeenAt: session.lastSeenAt };
}

export type SessionResolution =
  | { status: "ok"; session: Session; user: User }
  | { status: "missing" }
  | { status: "revoked" }
  | { status: "expired"; reason: "idle" | "absolute" };

/**
 * Resolve a raw token to a live session.
 *
 * Enforces both the idle timeout and the absolute expiry. When either is
 * breached the session is revoked (soft-delete) and reported as expired.
 */
export async function resolveSession(
  rawToken: string,
  idleTimeoutMinutes: number,
): Promise<SessionResolution> {
  const tokenHash = hashToken(rawToken);
  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!session) return { status: "missing" };
  if (session.revokedAt) return { status: "revoked" };

  const now = Date.now();
  if (session.expiresAt.getTime() <= now) {
    await revokeSession(session.id);
    return { status: "expired", reason: "absolute" };
  }

  const idleMs = now - session.lastSeenAt.getTime();
  if (idleMs > idleTimeoutMinutes * 60_000) {
    await revokeSession(session.id);
    return { status: "expired", reason: "idle" };
  }

  return { status: "ok", session, user: session.user };
}

/** Mark a session revoked. No-op when already revoked. */
export async function revokeSession(sessionId: string): Promise<void> {
  await prisma.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/** Revoke every active session for a user (e.g. password change). */
export async function revokeAllSessionsForUser(userId: string): Promise<number> {
  const result = await prisma.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

/** Record activity for idle-timeout accounting. */
export async function touchSession(sessionId: string, when: Date = new Date()): Promise<void> {
  await prisma.session.update({ where: { id: sessionId }, data: { lastSeenAt: when } });
}
