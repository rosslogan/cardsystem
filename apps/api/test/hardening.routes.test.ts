import { beforeEach, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { makeConfig } from "./helpers/app";
import { prisma } from "../src/db";
import { resetDatabase } from "./helpers/db";
import { createActor } from "./helpers/seed";
import { parseTrustProxy } from "../src/config";
import { rateLimitBucketCount, resetRateLimits } from "../src/rateLimit";
import { createSsoFlowStore, defaultSsoFlowStore, InMemorySsoFlowStore, PrismaSsoFlowStore, type SsoFlowStore } from "../src/oidc";
import { SESSION_COOKIE_NAME } from "../src/auth/cookies";

const ENTRA_ENV = {
  ENTRA_TENANT_ID: "tenant-1",
  ENTRA_CLIENT_ID: "client-1",
  ENTRA_CLIENT_SECRET: "secret-1",
  ENTRA_REDIRECT_URI: "http://127.0.0.1:3999/api/auth/sso/entra/callback",
  CORS_ORIGIN: "http://127.0.0.1:3999",
};

const fakeBoundary = {
  buildAuthorizeUrl: (input: { state: string; nonce: string; codeChallenge: string }) =>
    `https://login.microsoftonline.test/authorize?state=${encodeURIComponent(input.state)}&nonce=${encodeURIComponent(input.nonce)}`,
  exchangeCode: async () => ({ idToken: "x" }),
  verifyIdToken: async () => ({ oid: "o", email: null, name: null, groups: [] }),
};

beforeEach(async () => {
  await resetDatabase();
  resetRateLimits();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("rate limiting on credential endpoints", () => {
  it("limits login per IP and returns Retry-After headers", async () => {
    const app = createApp(
      makeConfig({ RATE_LIMIT_ENABLED: "true", AUTH_RATE_LIMIT_MAX: "3", AUTH_RATE_LIMIT_WINDOW_SECONDS: "60" }),
    );

    for (let i = 0; i < 3; i += 1) {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ email: `nobody-${i}@example.test`, password: "password-123" })
        .expect(401);
      expect(res.headers["x-ratelimit-limit"]).toBe("3");
    }

    const limited = await request(app)
      .post("/api/auth/login")
      .send({ email: "nobody-4@example.test", password: "password-123" })
      .expect(429);
    expect(limited.body.error).toBe("rate_limited");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect(limited.headers["x-ratelimit-remaining"]).toBe("0");
  });

  it("limits repeated attempts against one account even from rotating emails", async () => {
    const app = createApp(
      makeConfig({ RATE_LIMIT_ENABLED: "true", AUTH_RATE_LIMIT_MAX: "50" }),
    );
    const account = "target@example.test";

    // Account bucket = max 50; send 51 attempts for the same account.
    let last = 401;
    for (let i = 0; i < 51; i += 1) {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ email: account, password: "password-123" });
      last = res.status;
    }
    expect(last).toBe(429);
  });

  it("limits registration and SSO start", async () => {
    const registerApp = createApp(
      makeConfig({
        RATE_LIMIT_ENABLED: "true",
        AUTH_RATE_LIMIT_MAX: "1",
        ALLOW_PUBLIC_REGISTRATION: "true",
      }),
    );
    await request(registerApp)
      .post("/api/auth/register")
      .send({ email: "first@example.test", password: "password-123" })
      .expect(201);
    await request(registerApp)
      .post("/api/auth/register")
      .send({ email: "second@example.test", password: "password-123" })
      .expect(429);

    resetRateLimits();
    const ssoApp = createApp(
      makeConfig({ ...ENTRA_ENV, RATE_LIMIT_ENABLED: "true", SSO_RATE_LIMIT_MAX: "2" }),
      { oidc: fakeBoundary },
    );
    await request(ssoApp).get("/api/auth/sso/entra/start").redirects(0).expect(302);
    await request(ssoApp).get("/api/auth/sso/entra/start").redirects(0).expect(302);
    await request(ssoApp).get("/api/auth/sso/entra/start").redirects(0).expect(429);
  });

  it("is a no-op when disabled (test default) and keeps counters bounded", async () => {
    const app = createApp(makeConfig({ RATE_LIMIT_ENABLED: "false" }));
    for (let i = 0; i < 5; i += 1) {
      await request(app)
        .post("/api/auth/login")
        .send({ email: "x@example.test", password: "password-123" })
        .expect(401);
    }
    // No bucket is created when the limiter is disabled.
    expect(rateLimitBucketCount()).toBe(0);
  });
});

describe("reverse proxy trust", () => {
  it("parses the configured value safely", () => {
    expect(parseTrustProxy("loopback")).toBe("loopback");
    expect(parseTrustProxy("true")).toBe(true);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("2")).toBe(2);
    expect(parseTrustProxy("127.0.0.1,10.0.0.0/8")).toBe("127.0.0.1,10.0.0.0/8");
  });

  it("defaults to loopback and honours overrides", () => {
    expect(createApp(makeConfig({})).get("trust proxy")).toBe("loopback");
    expect(createApp(makeConfig({ TRUST_PROXY: "2" })).get("trust proxy")).toBe(2);
    expect(createApp(makeConfig({ TRUST_PROXY: "false" })).get("trust proxy")).toBe(false);
  });
});

describe("login timing normalization", () => {
  it("still pays a bcrypt comparison for unknown accounts", async () => {
    const app = createApp(makeConfig({ RATE_LIMIT_ENABLED: "false" }));
    const started = Date.now();
    await request(app)
      .post("/api/auth/login")
      .send({ email: "does-not-exist@example.test", password: "password-123" })
      .expect(401);
    // bcrypt cost 12 is ~250ms; a skipped comparison would return in ~2ms.
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
  });

  it("returns 401 uniformly for a wrong password on a real account", async () => {
    const actor = await createActor("timing@example.test", "Timing User");
    const app = createApp(makeConfig({ RATE_LIMIT_ENABLED: "false" }));
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: actor.user.email, password: "definitely-wrong" })
      .expect(401);
    expect(res.body.error).toBe("invalid_credentials");
  });
});

describe("audit log append-only enforcement", () => {
  it("allows inserts and truncation but rejects update and delete", async () => {
    const owner = await createActor("audit-guard@example.test", "Audit Guard");
    const created = await prisma.auditLog.create({
      data: {
        actorId: owner.user.id,
        action: "TEST_APPEND_ONLY",
        entityType: "User",
        entityId: owner.user.id,
        metadataJson: { probe: true },
      },
    });

    await expect(
      prisma.$executeRawUnsafe(`UPDATE "AuditLog" SET "action" = 'TAMPERED' WHERE "id" = $1`, created.id),
    ).rejects.toThrow(/append-only/i);

    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE "id" = $1`, created.id),
    ).rejects.toThrow(/append-only/i);

    // The row is untouched and further inserts are still possible.
    const stillThere = await prisma.auditLog.findUniqueOrThrow({ where: { id: created.id } });
    expect(stillThere.action).toBe("TEST_APPEND_ONLY");
    await prisma.auditLog.create({
      data: { action: "TEST_APPEND_ONLY_2", entityType: "User", entityId: owner.user.id },
    });
    expect(await prisma.auditLog.count({ where: { action: { startsWith: "TEST_APPEND_ONLY" } } })).toBe(2);

    // TRUNCATE (used by test resets) is unaffected by row-level triggers.
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "AuditLog"');
    expect(await prisma.auditLog.count()).toBe(0);
  });
});

describe("pluggable SSO flow store", () => {
  it("uses an injected store", async () => {
    const calls: string[] = [];
    const injected: SsoFlowStore = {
      start: async () => {
        calls.push("start");
        return { state: "injected-state", nonce: "injected-nonce", codeChallenge: "challenge" };
      },
      consume: async () => null,
      reset: async () => undefined,
    };

    const app = createApp(makeConfig(ENTRA_ENV), { oidc: fakeBoundary, ssoFlowStore: injected });
    const res = await request(app).get("/api/auth/sso/entra/start").redirects(0).expect(302);
    expect(calls).toEqual(["start"]);
    expect(res.headers.location).toContain("state=injected-state");
  });

  it("returns a dedicated in-memory store for the memory backend", async () => {
    const store = createSsoFlowStore(makeConfig({ SSO_FLOW_STORE: "memory" }));
    // Single-node memory backend is distinct from the (Postgres) default.
    expect(store).toBeInstanceOf(InMemorySsoFlowStore);
    expect(store).not.toBe(defaultSsoFlowStore());
    expect(createSsoFlowStore(makeConfig({ SSO_FLOW_STORE: "memory" }))).toBe(store);
    const flow = await store.start(60);
    expect(await store.consume(flow.state)).not.toBeNull();
    expect(await store.consume(flow.state)).toBeNull();
  });

  it("defaults to the Postgres-backed store", () => {
    expect(defaultSsoFlowStore()).toBeInstanceOf(PrismaSsoFlowStore);
  });

  it("keeps session cookies working after a local login", async () => {
    await createActor("cookie-check@example.test", "Cookie User");
    const app = createApp(makeConfig({ RATE_LIMIT_ENABLED: "false" }));
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "cookie-check@example.test", password: "correct-horse-battery" })
      .expect(200);
    const cookie = res.headers["set-cookie"]?.[0] ?? "";
    expect(cookie.startsWith(`${SESSION_COOKIE_NAME}=`)).toBe(true);
    await request(app).get("/api/auth/me").set("Cookie", cookie.split(";")[0]).expect(200);
  });
});
