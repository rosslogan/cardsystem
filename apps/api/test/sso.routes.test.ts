import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createHash } from "node:crypto";
import {
  createApp,
  type AppDependencies,
} from "../src/app";
import { prisma } from "../src/db";
import { makeConfig } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor, seedWorkspace, seedWorkspaceMember } from "./helpers/seed";
import {
  consumeSsoFlow,
  createPkcePair,
  resetSsoFlows,
  startSsoFlow,
  type EntraClaims,
  type OidcTokenBoundary,
} from "../src/oidc";
import { SESSION_COOKIE_NAME } from "../src/auth/cookies";

/** Deterministic, offline stand-in for the Entra token boundary. */
class FakeOidcBoundary implements OidcTokenBoundary {
  claims: EntraClaims = {
    oid: "entra-oid-1",
    email: "sso.user@example.test",
    name: "SSO User",
    groups: [],
  };
  failExchange = false;
  failVerify = false;
  lastNonce: string | null = null;
  lastVerifier: string | null = null;

  buildAuthorizeUrl(input: { state: string; nonce: string; codeChallenge: string }): string {
    this.lastNonce = input.nonce;
    const url = new URL("https://login.microsoftonline.test/authorize");
    url.searchParams.set("state", input.state);
    url.searchParams.set("nonce", input.nonce);
    url.searchParams.set("code_challenge", input.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  }

  async exchangeCode(input: { code: string; codeVerifier: string }): Promise<{ idToken: string }> {
    if (this.failExchange) throw new Error("token_exchange_failed_400");
    this.lastVerifier = input.codeVerifier;
    return { idToken: "fake.id.token" };
  }

  async verifyIdToken(input: { idToken: string; nonce: string }): Promise<EntraClaims> {
    if (this.failVerify) throw new Error("nonce_mismatch");
    if (input.nonce !== this.lastNonce) throw new Error("nonce_mismatch");
    return this.claims;
  }
}

const ENTRA_ENV = {
  ENTRA_TENANT_ID: "tenant-1",
  ENTRA_CLIENT_ID: "client-1",
  ENTRA_CLIENT_SECRET: "secret-1",
  ENTRA_REDIRECT_URI: "http://127.0.0.1:3999/api/auth/sso/entra/callback",
  CORS_ORIGIN: "http://127.0.0.1:3999",
};

function makeSsoApp(
  overrides: Record<string, string> = {},
  boundary: OidcTokenBoundary | null = new FakeOidcBoundary(),
  deps?: AppDependencies,
) {
  const config = makeConfig({ ...ENTRA_ENV, ...overrides });
  return createApp(config, deps ?? { oidc: boundary });
}

beforeEach(async () => {
  await resetDatabase();
  await resetSsoFlows();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("PKCE and flow state", () => {
  it("derives the S256 challenge from the verifier", () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });

  it("consumes a flow exactly once and honours the TTL", async () => {
    const flow = await startSsoFlow(600);
    const consumed = await consumeSsoFlow(flow.state);
    expect(consumed?.verifier).toBeTruthy();
    expect(consumed?.nonce).toBe(flow.nonce);
    // Replay of the same state fails.
    expect(await consumeSsoFlow(flow.state)).toBeNull();

    // An expired flow is not usable either.
    const expired = await startSsoFlow(-1);
    expect(await consumeSsoFlow(expired.state)).toBeNull();
  });
});

describe("auth config for SSO", () => {
  it("reports SSO disabled when Entra is not configured", async () => {
    const config = makeConfig({});
    const res = await request(createApp(config)).get("/api/auth/config").expect(200);
    expect(res.body.ssoEnabled).toBe(false);
    expect(res.body.ssoProvider).toBeNull();
    expect(res.body.ssoLoginUrl).toBeNull();
    expect(res.body.localLoginEnabled).toBe(true);
  });

  it("reports SSO enabled and local login disabled when configured so", async () => {
    const res = await request(makeSsoApp({ DISABLE_LOCAL_LOGIN: "true" }))
      .get("/api/auth/config")
      .expect(200);
    expect(res.body.ssoEnabled).toBe(true);
    expect(res.body.ssoProvider).toBe("entra");
    expect(res.body.ssoLoginUrl).toBe("/api/auth/sso/entra/start");
    expect(res.body.localLoginEnabled).toBe(false);
  });
});

describe("OIDC authorization flow", () => {
  it("starts the flow with state, nonce and an S256 challenge", async () => {
    const boundary = new FakeOidcBoundary();
    const res = await request(makeSsoApp({}, boundary))
      .get("/api/auth/sso/entra/start")
      .redirects(0)
      .expect(302);

    const location = new URL(res.headers.location);
    expect(location.origin).toBe("https://login.microsoftonline.test");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    const challenge = location.searchParams.get("code_challenge");
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(location.searchParams.get("state")).toBeTruthy();
    expect(location.searchParams.get("nonce")).toBe(boundary.lastNonce);
  });

  it("404s when SSO is not configured", async () => {
    const config = makeConfig({});
    await request(createApp(config, { oidc: null }))
      .get("/api/auth/sso/entra/start")
      .expect(404);
  });

  it("provisions a new Entra user, issues a session and audits the login", async () => {
    const boundary = new FakeOidcBoundary();
    const app = makeSsoApp({}, boundary);

    const start = await request(app).get("/api/auth/sso/entra/start").redirects(0).expect(302);
    const state = new URL(start.headers.location).searchParams.get("state")!;

    const callback = await request(app)
      .get("/api/auth/sso/entra/callback")
      .query({ code: "auth-code-1", state })
      .redirects(0)
      .expect(302);

    expect(callback.headers.location).toBe("http://127.0.0.1:3999/?sso=success");
    // The authorization code is never echoed back to the browser.
    expect(callback.headers.location).not.toContain("auth-code-1");
    expect(callback.headers["set-cookie"]?.[0]).toContain(`${SESSION_COOKIE_NAME}=`);

    const user = await prisma.user.findFirstOrThrow({ where: { externalId: "entra-oid-1" } });
    expect(user.authProvider).toBe("entra");
    expect(user.passwordHash).toBeNull();
    expect(user.email).toBe("sso.user@example.test");
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "AUTH_SSO_LOGIN_SUCCESS" },
    });
    const metadata = audit.metadataJson as Record<string, unknown>;
    expect(Object.keys(metadata).sort()).toEqual(["created", "linked", "provider", "rolesMapped"]);
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain("sso.user@example.test");
    expect(serialized).not.toContain("entra-oid-1");
    expect(serialized).not.toContain("auth-code-1");
  });

  it("rejects a replayed state and audits the failure", async () => {
    const boundary = new FakeOidcBoundary();
    const app = makeSsoApp({}, boundary);
    const start = await request(app).get("/api/auth/sso/entra/start").redirects(0).expect(302);
    const state = new URL(start.headers.location).searchParams.get("state")!;

    await request(app)
      .get("/api/auth/sso/entra/callback")
      .query({ code: "auth-code-1", state })
      .redirects(0)
      .expect(302);

    const replay = await request(app)
      .get("/api/auth/sso/entra/callback")
      .query({ code: "auth-code-1", state })
      .redirects(0)
      .expect(302);
    expect(replay.headers.location).toContain("sso=error");
    expect(replay.headers.location).toContain("invalid_state");

    expect(await prisma.user.count()).toBe(1);
    const failures = await prisma.auditLog.findMany({
      where: { action: "AUTH_SSO_LOGIN_FAILURE" },
    });
    expect(failures).toHaveLength(1);
    expect(failures[0].metadataJson).toEqual({ provider: "entra", reason: "invalid_state" });
  });

  it("rejects unknown state, missing parameters and nonce mismatches", async () => {
    const boundary = new FakeOidcBoundary();
    const app = makeSsoApp({}, boundary);

    const unknown = await request(app)
      .get("/api/auth/sso/entra/callback")
      .query({ code: "c", state: "not-a-real-state" })
      .redirects(0)
      .expect(302);
    expect(unknown.headers.location).toContain("invalid_state");

    const missing = await request(app)
      .get("/api/auth/sso/entra/callback")
      .redirects(0)
      .expect(302);
    expect(missing.headers.location).toContain("invalid_request");

    boundary.failVerify = true;
    const start = await request(app).get("/api/auth/sso/entra/start").redirects(0).expect(302);
    const state = new URL(start.headers.location).searchParams.get("state")!;
    const mismatch = await request(app)
      .get("/api/auth/sso/entra/callback")
      .query({ code: "c", state })
      .redirects(0)
      .expect(302);
    expect(mismatch.headers.location).toContain("exchange_failed");
    expect(await prisma.user.count()).toBe(0);

    const reasons = (
      await prisma.auditLog.findMany({ where: { action: "AUTH_SSO_LOGIN_FAILURE" } })
    ).map((row) => (row.metadataJson as { reason: string }).reason);
    expect(reasons).toEqual(
      expect.arrayContaining(["invalid_state", "invalid_request", "exchange_failed"]),
    );
  });
});

describe("user linking and group role mapping", () => {
  it("links an existing local account and keeps its password working", async () => {
    const boundary = new FakeOidcBoundary();
    boundary.claims = { ...boundary.claims, email: "linked@example.test", oid: "entra-oid-9" };
    const local = await createActor("linked@example.test", "Existing Local");

    const app = makeSsoApp({}, boundary);
    const start = await request(app).get("/api/auth/sso/entra/start").redirects(0).expect(302);
    const state = new URL(start.headers.location).searchParams.get("state")!;
    await request(app)
      .get("/api/auth/sso/entra/callback")
      .query({ code: "c", state })
      .redirects(0)
      .expect(302);

    const linked = await prisma.user.findUniqueOrThrow({ where: { id: local.user.id } });
    expect(linked.externalId).toBe("entra-oid-9");
    expect(linked.authProvider).toBe("entra");
    // The existing credential is preserved, so local sign-in still works, and
    // DISABLE_LOCAL_LOGIN is off by default here.
    expect(linked.passwordHash).not.toBeNull();
    expect(await prisma.user.count()).toBe(1);
  });

  it("applies Entra group to workspace role mappings", async () => {
    const owner = await createActor("map-owner@example.test", "Map Owner");
    const workspace = await seedWorkspace(owner.user.id, "Mapped WS");

    const boundary = new FakeOidcBoundary();
    boundary.claims = {
      oid: "entra-oid-map",
      email: "mapped@example.test",
      name: "Mapped User",
      groups: ["group-a", "group-b"],
    };

    const app = makeSsoApp(
      {
        ENTRA_GROUP_ROLE_MAP_JSON: JSON.stringify([
          { groupId: "group-a", workspaceId: workspace.id, role: "ADMIN" },
          { groupId: "group-b", workspaceId: "clzzzzzzzzzzzzzzzzzzzzzzzz", role: "MEMBER" },
        ]),
      },
      boundary,
    );

    const start = await request(app).get("/api/auth/sso/entra/start").redirects(0).expect(302);
    const state = new URL(start.headers.location).searchParams.get("state")!;
    await request(app)
      .get("/api/auth/sso/entra/callback")
      .query({ code: "c", state })
      .redirects(0)
      .expect(302);

    const user = await prisma.user.findFirstOrThrow({ where: { externalId: "entra-oid-map" } });
    const membership = await prisma.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: workspace.id, userId: user.id } },
    });
    expect(membership.role).toBe("ADMIN");

    const mapped = await prisma.auditLog.findMany({ where: { action: "SSO_ROLE_MAPPED" } });
    expect(mapped).toHaveLength(1);
    expect(mapped[0].metadataJson).toEqual({
      workspaceId: workspace.id,
      role: "ADMIN",
      provider: "entra",
    });

    // Role changes are applied on later sign-ins too.
    const start2 = await request(app).get("/api/auth/sso/entra/start").redirects(0).expect(302);
    const state2 = new URL(start2.headers.location).searchParams.get("state")!;
    await request(app)
      .get("/api/auth/sso/entra/callback")
      .query({ code: "c2", state: state2 })
      .redirects(0)
      .expect(302);
    expect(await prisma.workspaceMember.count({ where: { userId: user.id } })).toBe(1);
  });

  it("ignores mapping rules for groups the user is not in", async () => {
    const owner = await createActor("map2-owner@example.test", "Map Owner");
    const workspace = await seedWorkspace(owner.user.id, "Other WS");

    const boundary = new FakeOidcBoundary();
    boundary.claims = { oid: "entra-oid-none", email: "nomap@example.test", name: null, groups: [] };
    const app = makeSsoApp(
      {
        ENTRA_GROUP_ROLE_MAP_JSON: JSON.stringify([
          { groupId: "group-x", workspaceId: workspace.id, role: "MEMBER" },
        ]),
      },
      boundary,
    );

    const start = await request(app).get("/api/auth/sso/entra/start").redirects(0).expect(302);
    const state = new URL(start.headers.location).searchParams.get("state")!;
    await request(app)
      .get("/api/auth/sso/entra/callback")
      .query({ code: "c", state })
      .redirects(0)
      .expect(302);

    expect(await prisma.auditLog.count({ where: { action: "SSO_ROLE_MAPPED" } })).toBe(0);
  });
});

describe("DISABLE_LOCAL_LOGIN", () => {
  it("refuses local login and registration when enabled", async () => {
    const app = makeSsoApp({ DISABLE_LOCAL_LOGIN: "true", ALLOW_PUBLIC_REGISTRATION: "true" });

    const login = await request(app)
      .post("/api/auth/login")
      .send({ email: "someone@example.test", password: "password-123" })
      .expect(403);
    expect(login.body.error).toBe("local_login_disabled");

    const register = await request(app)
      .post("/api/auth/register")
      .send({ email: "new@example.test", password: "password-123" })
      .expect(403);
    expect(register.body.error).toBe("local_login_disabled");
  });

  it("allows local login by default", async () => {
    const actor = await createActor("local-still@example.test", "Local User");
    const app = makeSsoApp();

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "local-still@example.test", password: "correct-horse-battery" })
      .expect(200);
    expect(res.body.user.id).toBe(actor.user.id);
  });
});
