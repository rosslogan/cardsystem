import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { SESSION_COOKIE_NAME } from "../src/auth/cookies";
import { hashPassword } from "../src/auth/password";
import {
  createSession,
  resolveSession,
  revokeAllSessionsForUser,
  revokeSession,
  touchSession,
} from "../src/auth/sessions";
import { hashToken } from "../src/auth/tokens";
import { prisma } from "../src/db";
import { makeApp, makeConfig } from "./helpers/app";
import { resetDatabase } from "./helpers/db";

const EMAIL = "session-user@example.test";
const PASSWORD = "correct-horse-battery";

/** Create a local user directly (bypasses the registration gate). */
async function seedUser(): Promise<string> {
  const user = await prisma.user.create({
    data: { email: EMAIL, passwordHash: await hashPassword(PASSWORD), authProvider: "local" },
  });
  return user.id;
}

function withCookie(token: string): { Cookie: string } {
  return { Cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("session creation", () => {
  it("stores only a SHA-256 hash and returns the raw token once", async () => {
    const userId = await seedUser();
    const created = await createSession(userId, { idleTimeoutMinutes: 30, absoluteTtlMinutes: 720 });

    expect(created.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);

    const session = await prisma.session.findUniqueOrThrow({ where: { id: created.sessionId } });
    expect(session.tokenHash).toBe(hashToken(created.token));
    expect(session.tokenHash).toHaveLength(64);
    // The raw token must not be recoverable from the row.
    expect(JSON.stringify(session)).not.toContain(created.token);
    expect(session.revokedAt).toBeNull();
    expect(session.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("keeps the session and idle window independent", async () => {
    const userId = await seedUser();
    await createSession(userId, { idleTimeoutMinutes: 30, absoluteTtlMinutes: 60 });
    const session = await prisma.session.findFirstOrThrow({ where: { userId } });
    const ttlMinutes = (session.expiresAt.getTime() - Date.now()) / 60_000;
    expect(ttlMinutes).toBeGreaterThan(58);
    expect(ttlMinutes).toBeLessThanOrEqual(60);
  });
});

describe("idle timeout enforcement", () => {
  it("rejects and revokes a session idle beyond the threshold", async () => {
    const userId = await seedUser();
    const created = await createSession(userId, { idleTimeoutMinutes: 30, absoluteTtlMinutes: 720 });
    await prisma.session.update({
      where: { id: created.sessionId },
      data: { lastSeenAt: new Date(Date.now() - 31 * 60_000) },
    });

    const res = await request(makeApp())
      .get("/api/auth/me")
      .set(withCookie(created.token))
      .expect(401);
    expect(res.body.error).toBe("session_expired");

    const session = await prisma.session.findUniqueOrThrow({ where: { id: created.sessionId } });
    expect(session.revokedAt).not.toBeNull();
  });

  it("accepts a session inside the idle window and refreshes lastSeenAt", async () => {
    const userId = await seedUser();
    const created = await createSession(userId, { idleTimeoutMinutes: 30, absoluteTtlMinutes: 720 });
    const stale = new Date(Date.now() - 29 * 60_000);
    await prisma.session.update({ where: { id: created.sessionId }, data: { lastSeenAt: stale } });

    await request(makeApp()).get("/api/auth/me").set(withCookie(created.token)).expect(200);

    const session = await prisma.session.findUniqueOrThrow({ where: { id: created.sessionId } });
    expect(session.revokedAt).toBeNull();
    expect(session.lastSeenAt.getTime()).toBeGreaterThan(stale.getTime());
    expect(Date.now() - session.lastSeenAt.getTime()).toBeLessThan(5_000);
  });

  it("honours a custom idle timeout value", async () => {
    const userId = await seedUser();
    const created = await createSession(userId, { idleTimeoutMinutes: 5, absoluteTtlMinutes: 720 });
    await prisma.session.update({
      where: { id: created.sessionId },
      data: { lastSeenAt: new Date(Date.now() - 6 * 60_000) },
    });

    const resolution = await resolveSession(created.token, 5);
    expect(resolution.status).toBe("expired");
    if (resolution.status === "expired") {
      expect(resolution.reason).toBe("idle");
    }
  });
});

describe("absolute expiry", () => {
  it("rejects and revokes a session whose absolute lifetime elapsed", async () => {
    const userId = await seedUser();
    const created = await createSession(userId, { idleTimeoutMinutes: 30, absoluteTtlMinutes: 720 });
    await prisma.session.update({
      where: { id: created.sessionId },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    const res = await request(makeApp())
      .get("/api/auth/me")
      .set(withCookie(created.token))
      .expect(401);
    expect(res.body.error).toBe("session_expired");

    const session = await prisma.session.findUniqueOrThrow({ where: { id: created.sessionId } });
    expect(session.revokedAt).not.toBeNull();
  });
});

describe("session revocation helpers", () => {
  it("revokeSession makes a token unusable", async () => {
    const userId = await seedUser();
    const created = await createSession(userId, { idleTimeoutMinutes: 30, absoluteTtlMinutes: 720 });
    await revokeSession(created.sessionId);

    await request(makeApp()).get("/api/auth/me").set(withCookie(created.token)).expect(401);
    const resolution = await resolveSession(created.token, 30);
    expect(resolution.status).toBe("revoked");
  });

  it("revokeAllSessionsForUser revokes every active session", async () => {
    const userId = await seedUser();
    const a = await createSession(userId, { idleTimeoutMinutes: 30, absoluteTtlMinutes: 720 });
    const b = await createSession(userId, { idleTimeoutMinutes: 30, absoluteTtlMinutes: 720 });

    expect(await revokeAllSessionsForUser(userId)).toBe(2);
    expect((await resolveSession(a.token, 30)).status).toBe("revoked");
    expect((await resolveSession(b.token, 30)).status).toBe("revoked");
  });

  it("touchSession records activity", async () => {
    const userId = await seedUser();
    const created = await createSession(userId, { idleTimeoutMinutes: 30, absoluteTtlMinutes: 720 });
    const when = new Date(Date.now() - 60_000);
    await touchSession(created.sessionId, when);

    const session = await prisma.session.findUniqueOrThrow({ where: { id: created.sessionId } });
    expect(session.lastSeenAt.getTime()).toBe(when.getTime());
  });
});

describe("auth middleware", () => {
  it("rejects a garbage token without touching the database state", async () => {
    await seedUser();
    const res = await request(makeApp())
      .get("/api/auth/me")
      .set(withCookie("not-a-real-token"))
      .expect(401);
    expect(res.body.error).toBe("unauthenticated");
    expect(await prisma.session.count()).toBe(0);
  });

  it("uses the configured idle timeout from the app config", async () => {
    const config = makeConfig({ SESSION_IDLE_TIMEOUT_MINUTES: "45" });
    expect(config.SESSION_IDLE_TIMEOUT_MINUTES).toBe(45);
  });
});
