import type { AuthConfigResponse, AuthSuccessResponse, MeResponse } from "@cardsystem/shared";
import { LoginSchema, LogoutResponseSchema, RegisterSchema } from "@cardsystem/shared";
import { Prisma } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { prisma } from "../db";
import { clearSessionCookieOptions, readSessionCookie, SESSION_COOKIE_NAME, sessionCookieOptions } from "../auth/cookies";
import { requireAuth } from "../auth/middleware";
import { hashPassword, verifyPassword } from "../auth/password";
import { authRateLimiter } from "../rateLimit";
import { randomBytes } from "node:crypto";
import { createSession, resolveSession, revokeSession } from "../auth/sessions";
import type { User } from "@prisma/client";

const SESSION_ABSOLUTE_TTL_MS = (minutes: number): number => minutes * 60_000;

/**
 * Cached hash used only to keep failed logins as slow as successful ones:
 * unknown accounts still pay a bcrypt comparison, so response latency does not
 * reveal whether an email exists. Never a real credential.
 */
let dummyHashPromise: Promise<string> | null = null;
async function dummyPasswordHash(): Promise<string> {
  if (!dummyHashPromise) dummyHashPromise = hashPassword(randomBytes(16).toString("hex"));
  return dummyHashPromise;
}

function toAuthUser(user: User): AuthSuccessResponse["user"] {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    authProvider: user.authProvider,
  };
}

function badRequest(res: Response, issues: z.ZodIssue[]): void {
  // Zod issues contain paths and messages, never the offending values.
  res.status(400).json({
    error: "validation_error",
    issues: issues.map((i) => ({ path: i.path.join("."), message: i.message })),
  });
}

export function createAuthRouter(config: AppConfig): Router {
  const router = Router();
  const cookieMaxAgeMs = SESSION_ABSOLUTE_TTL_MS(config.SESSION_ABSOLUTE_TTL_MINUTES);
  const sessionOptions = {
    idleTimeoutMinutes: config.SESSION_IDLE_TIMEOUT_MINUTES,
    absoluteTtlMinutes: config.SESSION_ABSOLUTE_TTL_MINUTES,
  };

  // Public: tells the client whether self-service registration is available.
  router.get("/config", (_req: Request, res: Response) => {
    const body: AuthConfigResponse = {
      allowPublicRegistration: config.ALLOW_PUBLIC_REGISTRATION,
      idleTimeoutMinutes: config.SESSION_IDLE_TIMEOUT_MINUTES,
      ssoEnabled: config.entra !== null,
      ssoProvider: config.entra !== null ? "entra" : null,
      ssoLoginUrl: config.entra !== null ? "/api/auth/sso/entra/start" : null,
      localLoginEnabled: !config.DISABLE_LOCAL_LOGIN,
    };
    res.status(200).json(body);
  });

  router.post("/register", authRateLimiter(config, "auth:register", { max: config.AUTH_RATE_LIMIT_MAX }), async (req: Request, res: Response) => {
    if (config.DISABLE_LOCAL_LOGIN) {
      res.status(403).json({ error: "local_login_disabled" });
      return;
    }
    if (!config.ALLOW_PUBLIC_REGISTRATION) {
      res.status(403).json({ error: "registration_disabled" });
      return;
    }

    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      badRequest(res, parsed.error.issues);
      return;
    }

    const passwordHash = await hashPassword(parsed.data.password);

    let user: User;
    try {
      user = await prisma.user.create({
        data: {
          email: parsed.data.email,
          name: parsed.data.name ?? null,
          passwordHash,
          authProvider: "local",
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        res.status(409).json({ error: "email_taken" });
        return;
      }
      throw err;
    }

    const session = await createSession(user.id, sessionOptions);
    res.cookie(SESSION_COOKIE_NAME, session.token, sessionCookieOptions(config, cookieMaxAgeMs));

    await writeAudit({
      actorId: user.id,
      action: AUDIT_ACTIONS.AUTH_REGISTER,
      entityType: "User",
      entityId: user.id,
      ipAddress: req.ip ?? null,
      metadataJson: { authProvider: "local" },
    });

    const body: AuthSuccessResponse = { user: toAuthUser(user) };
    res.status(201).json(body);
  });

  router.post(
    "/login",
    // Per-IP bucket (spraying) plus per-account bucket (stuffing); the account
    // key is the submitted email, hashed before use.
    authRateLimiter(config, "auth:login:ip", { max: config.AUTH_RATE_LIMIT_MAX }),
    authRateLimiter(config, "auth:login:account", {
      max: config.AUTH_RATE_LIMIT_MAX,
      keyExtra: (req) => (typeof req.body?.email === "string" ? req.body.email : undefined),
    }),
    async (req: Request, res: Response) => {
    if (config.DISABLE_LOCAL_LOGIN) {
      res.status(403).json({ error: "local_login_disabled" });
      return;
    }

    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      badRequest(res, parsed.error.issues);
      return;
    }

    const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });

    // Uniform failure path: no distinction between "unknown user" and "bad
    // password", and no PHI (email/password) ever recorded. Any account with a
    // password hash may sign in locally - including a user who also linked an
    // SSO identity, so linking never removes working credentials.
    const canLoginLocally = Boolean(user && user.passwordHash);
    let passwordOk = false;
    if (canLoginLocally) {
      passwordOk = await verifyPassword(parsed.data.password, user!.passwordHash!);
    } else {
      // Equalize timing with the success path (see dummyPasswordHash).
      await verifyPassword(parsed.data.password, await dummyPasswordHash());
    }

    if (!user || !canLoginLocally || !passwordOk) {
      await writeAudit({
        actorId: null,
        action: AUDIT_ACTIONS.AUTH_LOGIN_FAILURE,
        entityType: "User",
        entityId: "",
        ipAddress: req.ip ?? null,
        metadataJson: { reason: "invalid_credentials" },
      });
      res.status(401).json({ error: "invalid_credentials" });
      return;
    }

    const session = await createSession(user.id, sessionOptions);
    res.cookie(SESSION_COOKIE_NAME, session.token, sessionCookieOptions(config, cookieMaxAgeMs));

    await writeAudit({
      actorId: user.id,
      action: AUDIT_ACTIONS.AUTH_LOGIN_SUCCESS,
      entityType: "User",
      entityId: user.id,
      ipAddress: req.ip ?? null,
      metadataJson: { authProvider: "local" },
    });

    const body: AuthSuccessResponse = { user: toAuthUser(user) };
    res.status(200).json(body);
  });

  router.post("/logout", async (req: Request, res: Response) => {
    const token = readSessionCookie(req);
    if (token) {
      const resolution = await resolveSession(token, config.SESSION_IDLE_TIMEOUT_MINUTES);
      if (resolution.status === "ok") {
        await revokeSession(resolution.session.id);
        await writeAudit({
          actorId: resolution.user.id,
          action: AUDIT_ACTIONS.AUTH_LOGOUT,
          entityType: "User",
          entityId: resolution.user.id,
          ipAddress: req.ip ?? null,
          metadataJson: null,
        });
      }
    }

    res.clearCookie(SESSION_COOKIE_NAME, clearSessionCookieOptions(config));
    res.status(200).json(LogoutResponseSchema.parse({ ok: true }));
  });

  router.get("/me", requireAuth(config), (req: Request, res: Response) => {
    const user = req.user!;
    const sessionInfo = req.sessionInfo!;
    const body: MeResponse = {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        authProvider: user.authProvider,
      },
      session: {
        id: sessionInfo.id,
        expiresAt: sessionInfo.expiresAt.toISOString(),
        lastSeenAt: sessionInfo.lastSeenAt.toISOString(),
        idleTimeoutMinutes: config.SESSION_IDLE_TIMEOUT_MINUTES,
      },
    };
    res.status(200).json(body);
  });

  return router;
}
