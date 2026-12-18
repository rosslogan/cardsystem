import type { EntraGroupRoleRule } from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { prisma } from "../db";
import { logger } from "../logger";
import { SESSION_COOKIE_NAME, sessionCookieOptions } from "../auth/cookies";
import { createSession } from "../auth/sessions";
import {
  defaultSsoFlowStore,
  type EntraClaims,
  type OidcTokenBoundary,
  type SsoFlowStore,
} from "../oidc";
import { authRateLimiter } from "../rateLimit";
import { sendError } from "../http";

/**
 * Microsoft Entra ID SSO (authorization code + PKCE).
 *
 * Zero-PHI: authorization codes, tokens and claims are never logged, and audit
 * rows carry structural metadata only (provider, outcome, mapped role counts).
 */

export interface ProvisionedUser {
  id: string;
  linked: boolean;
  created: boolean;
}

async function provisionEntraUser(claims: EntraClaims): Promise<ProvisionedUser> {
  const existingByOid = await prisma.user.findFirst({ where: { externalId: claims.oid } });
  if (existingByOid) return { id: existingByOid.id, linked: false, created: false };

  if (claims.email) {
    const existingByEmail = await prisma.user.findUnique({ where: { email: claims.email } });
    if (existingByEmail) {
      // Link the SSO identity to the existing account. The password hash is
      // preserved so an already-working local credential is not silently lost.
      const linked = await prisma.user.update({
        where: { id: existingByEmail.id },
        data: {
          externalId: existingByEmail.externalId ?? claims.oid,
          authProvider: "entra",
          name: existingByEmail.name ?? claims.name,
        },
      });
      return { id: linked.id, linked: true, created: false };
    }
  }

  if (!claims.email) throw new Error("missing_email");

  const created = await prisma.user.create({
    data: {
      email: claims.email,
      name: claims.name,
      authProvider: "entra",
      externalId: claims.oid,
      passwordHash: null,
    },
  });
  return { id: created.id, linked: false, created: true };
}

async function applyGroupRoleMap(
  userId: string,
  groups: string[],
  rules: EntraGroupRoleRule[],
): Promise<number> {
  if (groups.length === 0 || rules.length === 0) return 0;
  const groupSet = new Set(groups);
  let applied = 0;

  for (const rule of rules) {
    if (!groupSet.has(rule.groupId)) continue;

    const workspace = await prisma.workspace.findUnique({ where: { id: rule.workspaceId } });
    if (!workspace) {
      // A stale mapping must not break sign-in.
      logger.warn("sso_role_map_workspace_missing", { entityId: rule.workspaceId });
      continue;
    }

    await prisma.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId: rule.workspaceId, userId } },
      create: { workspaceId: rule.workspaceId, userId, role: rule.role },
      update: { role: rule.role },
    });
    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.SSO_ROLE_MAPPED,
      entityType: "WorkspaceMember",
      entityId: rule.workspaceId,
      ipAddress: null,
      metadataJson: { workspaceId: rule.workspaceId, role: rule.role, provider: "entra" },
    });
    applied += 1;
  }

  return applied;
}

export function createSsoRouter(
  config: AppConfig,
  boundary: OidcTokenBoundary | null,
  flows: SsoFlowStore = defaultSsoFlowStore(),
): Router {
  const router = Router();
  const cookieMaxAgeMs = config.SESSION_ABSOLUTE_TTL_MINUTES * 60_000;
  const fail = (res: Response, reason: string): void => {
    res.redirect(302, `${config.webAppUrl}/?sso=error&reason=${encodeURIComponent(reason)}`);
  };

  const auditFailure = async (req: Request, reason: string): Promise<void> => {
    await writeAudit({
      actorId: null,
      action: AUDIT_ACTIONS.AUTH_SSO_LOGIN_FAILURE,
      entityType: "User",
      entityId: "",
      ipAddress: req.ip ?? null,
      metadataJson: { provider: "entra", reason },
    });
  };

  // Step 1: redirect the browser to Entra with state, nonce and PKCE challenge.
  router.get(
    "/entra/start",
    authRateLimiter(config, "auth:sso:start", { max: config.SSO_RATE_LIMIT_MAX }),
    async (_req: Request, res: Response) => {
      if (!config.entra || !boundary) {
        sendError(res, 404, "sso_not_configured");
        return;
      }
      const flow = await flows.start(config.SSO_FLOW_TTL_SECONDS);
      const authorizeUrl = boundary.buildAuthorizeUrl({
        state: flow.state,
        nonce: flow.nonce,
        codeChallenge: flow.codeChallenge,
      });
      res.redirect(302, authorizeUrl);
    },
  );

  // Step 2: validate state, exchange the code and issue the session cookie.
  router.get("/entra/callback", async (req: Request, res: Response) => {
    if (!config.entra || !boundary) {
      await auditFailure(req, "not_configured");
      fail(res, "not_configured");
      return;
    }

    const code = typeof req.query.code === "string" ? req.query.code : null;
    const state = typeof req.query.state === "string" ? req.query.state : null;
    if (!code || !state) {
      await auditFailure(req, "invalid_request");
      fail(res, "invalid_request");
      return;
    }

    const flow = await flows.consume(state);
    if (!flow) {
      await auditFailure(req, "invalid_state");
      fail(res, "invalid_state");
      return;
    }

    try {
      const { idToken } = await boundary.exchangeCode({
        code,
        codeVerifier: flow.verifier,
      });
      const claims = await boundary.verifyIdToken({ idToken, nonce: flow.nonce });

      const user = await provisionEntraUser(claims);
      const rolesMapped = await applyGroupRoleMap(user.id, claims.groups, config.entraGroupRoleMap);

      const session = await createSession(user.id, {
        idleTimeoutMinutes: config.SESSION_IDLE_TIMEOUT_MINUTES,
        absoluteTtlMinutes: config.SESSION_ABSOLUTE_TTL_MINUTES,
      });
      res.cookie(SESSION_COOKIE_NAME, session.token, sessionCookieOptions(config, cookieMaxAgeMs));

      await writeAudit({
        actorId: user.id,
        action: AUDIT_ACTIONS.AUTH_SSO_LOGIN_SUCCESS,
        entityType: "User",
        entityId: user.id,
        ipAddress: req.ip ?? null,
        metadataJson: {
          provider: "entra",
          linked: user.linked,
          created: user.created,
          rolesMapped,
        },
      });

      res.redirect(302, `${config.webAppUrl}/?sso=success`);
    } catch (err) {
      // Only a short machine code is recorded - never the code, token or claims.
      logger.warn("sso_callback_failed", { component: "sso" });
      await auditFailure(req, "exchange_failed");
      fail(res, "exchange_failed");
    }
  });

  return router;
}
