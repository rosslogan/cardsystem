import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { SESSION_COOKIE_NAME } from "../src/auth/cookies";
import { hashPassword } from "../src/auth/password";
import { hashToken } from "../src/auth/tokens";
import { prisma } from "../src/db";
import { makeApp } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { cookieValue, expectCookieAttributes, setCookies } from "./helpers/http";

const REGISTRATION_ON = { ALLOW_PUBLIC_REGISTRATION: "true" } as const;
const REGISTRATION_OFF = { ALLOW_PUBLIC_REGISTRATION: "false" } as const;

const EMAIL = "clinician@example.test";
const PASSWORD = "correct-horse-battery";

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /api/auth/config", () => {
  it("reports registration disabled and the idle timeout by default", async () => {
    const res = await request(makeApp(REGISTRATION_OFF)).get("/api/auth/config").expect(200);
    // M6.0 extended this payload with the SSO/local-login availability fields.
    expect(res.body).toEqual({
      allowPublicRegistration: false,
      idleTimeoutMinutes: 30,
      ssoEnabled: false,
      ssoProvider: null,
      ssoLoginUrl: null,
      localLoginEnabled: true,
    });
  });

  it("reports registration enabled when configured", async () => {
    const res = await request(makeApp(REGISTRATION_ON)).get("/api/auth/config").expect(200);
    expect(res.body.allowPublicRegistration).toBe(true);
  });
});

describe("POST /api/auth/register", () => {
  it("returns 403 and creates nothing when public registration is disabled", async () => {
    const res = await request(makeApp(REGISTRATION_OFF))
      .post("/api/auth/register")
      .send({ email: EMAIL, password: PASSWORD })
      .expect(403);

    expect(res.body.error).toBe("registration_disabled");
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("creates a local user, session and audit row, and sets a hardened cookie", async () => {
    const res = await request(makeApp(REGISTRATION_ON))
      .post("/api/auth/register")
      .send({ email: EMAIL, password: PASSWORD, name: "Dr. Example" })
      .expect(201);

    expect(res.body.user).toMatchObject({
      email: EMAIL,
      name: "Dr. Example",
      authProvider: "local",
    });
    expect(JSON.stringify(res.body)).not.toContain(PASSWORD);

    // Cookie is HttpOnly, SameSite=Lax, Path=/, and not Secure outside prod.
    const cookies = setCookies(res);
    const entry = cookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    expect(entry).toBeDefined();
    expectCookieAttributes(entry!, { secure: false });

    // Password is hashed (bcrypt), never stored or logged in the clear.
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });
    expect(user.passwordHash).toBeTruthy();
    expect(user.passwordHash).not.toBe(PASSWORD);
    expect(user.passwordHash!.startsWith("$2")).toBe(true);

    // Raw cookie token hashes to the stored tokenHash; raw token is not stored.
    const rawToken = cookieValue(cookies, SESSION_COOKIE_NAME)!;
    const session = await prisma.session.findFirstOrThrow({ where: { userId: user.id } });
    expect(session.tokenHash).toBe(hashToken(rawToken));
    expect(session.tokenHash).not.toBe(rawToken);
    expect(session.tokenHash).toHaveLength(64);

    // Append-only audit entry.
    const audits = await prisma.auditLog.findMany({ where: { action: "AUTH_REGISTER" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe(user.id);
    expect(audits[0].entityType).toBe("User");
    expect(audits[0].entityId).toBe(user.id);
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain(PASSWORD);
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain(EMAIL);
  });

  it("rejects an invalid payload with 400 and no PHI echo", async () => {
    const res = await request(makeApp(REGISTRATION_ON))
      .post("/api/auth/register")
      .send({ email: EMAIL, password: "short" })
      .expect(400);

    expect(res.body.error).toBe("validation_error");
    expect(JSON.stringify(res.body)).not.toContain("short");
    expect(await prisma.user.count()).toBe(0);
  });

  it("returns 409 on duplicate email", async () => {
    const app = makeApp(REGISTRATION_ON);
    await request(app).post("/api/auth/register").send({ email: EMAIL, password: PASSWORD }).expect(201);
    await request(app).post("/api/auth/register").send({ email: EMAIL, password: PASSWORD }).expect(409);
    expect(await prisma.user.count()).toBe(1);
  });
});

describe("POST /api/auth/login", () => {
  beforeEach(async () => {
    await prisma.user.create({
      data: {
        email: EMAIL,
        name: "Dr. Example",
        passwordHash: await hashPassword(PASSWORD),
        authProvider: "local",
      },
    });
  });

  it("returns 200, a session cookie and AUTH_LOGIN_SUCCESS for valid credentials", async () => {
    const res = await request(makeApp(REGISTRATION_OFF))
      .post("/api/auth/login")
      .send({ email: EMAIL, password: PASSWORD })
      .expect(200);

    expect(res.body.user.email).toBe(EMAIL);
    const cookies = setCookies(res);
    expect(cookieValue(cookies, SESSION_COOKIE_NAME)).toBeTruthy();

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTH_LOGIN_SUCCESS" } });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0].metadataJson)).not.toContain(EMAIL);
    expect(await prisma.session.count()).toBe(1);
  });

  it("returns 401 and records AUTH_LOGIN_FAILURE without PHI for a bad password", async () => {
    const res = await request(makeApp(REGISTRATION_OFF))
      .post("/api/auth/login")
      .send({ email: EMAIL, password: "wrong-password-123" })
      .expect(401);

    expect(res.body.error).toBe("invalid_credentials");
    expect(setCookies(res)).toHaveLength(0);
    expect(await prisma.session.count()).toBe(0);

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTH_LOGIN_FAILURE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBeNull();
    const serialized = JSON.stringify(audits[0]);
    expect(serialized).not.toContain(EMAIL);
    expect(serialized).not.toContain("wrong-password-123");
  });

  it("returns 401 for an unknown email", async () => {
    await request(makeApp(REGISTRATION_OFF))
      .post("/api/auth/login")
      .send({ email: "nobody@example.test", password: PASSWORD })
      .expect(401);
    expect(await prisma.auditLog.count({ where: { action: "AUTH_LOGIN_FAILURE" } })).toBe(1);
  });
});

describe("GET /api/auth/me", () => {
  it("returns 401 when unauthenticated", async () => {
    const res = await request(makeApp(REGISTRATION_OFF)).get("/api/auth/me").expect(401);
    expect(res.body.error).toBe("unauthenticated");
  });

  it("returns the user and session metadata when authenticated", async () => {
    const app = makeApp(REGISTRATION_ON);
    const agent = request.agent(app);
    await agent
      .post("/api/auth/register")
      .send({ email: EMAIL, password: PASSWORD, name: "Dr. Example" })
      .expect(201);

    const res = await agent.get("/api/auth/me").expect(200);
    expect(res.body.user).toMatchObject({ email: EMAIL, name: "Dr. Example", authProvider: "local" });
    expect(res.body.session.id).toBeTruthy();
    expect(res.body.session.idleTimeoutMinutes).toBe(30);
    expect(new Date(res.body.session.expiresAt).getTime()).toBeGreaterThan(Date.now());
    // No token or hash is ever exposed.
    expect(JSON.stringify(res.body)).not.toMatch(/tokenHash|passwordHash|th_session/);
  });
});

describe("POST /api/auth/logout", () => {
  it("revokes the active session, clears the cookie and writes AUTH_LOGOUT", async () => {
    const app = makeApp(REGISTRATION_ON);
    const agent = request.agent(app);
    const register = await agent
      .post("/api/auth/register")
      .send({ email: EMAIL, password: PASSWORD })
      .expect(201);
    expect(register.body.user.id).toBeTruthy();

    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });

    const logout = await agent.post("/api/auth/logout").expect(200);
    expect(logout.body).toEqual({ ok: true });

    // Cookie cleared (empty value + expiry in the past).
    const cleared = setCookies(logout).find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    expect(cleared).toBeDefined();
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);

    const session = await prisma.session.findFirstOrThrow({ where: { userId: user.id } });
    expect(session.revokedAt).not.toBeNull();

    const audits = await prisma.auditLog.findMany({ where: { action: "AUTH_LOGOUT" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe(user.id);

    // The revoked session is no longer accepted.
    const after = await agent.get("/api/auth/me");
    expect(after.status).toBe(401);
  });

  it("is idempotent for an anonymous caller", async () => {
    const res = await request(makeApp(REGISTRATION_ON)).post("/api/auth/logout").expect(200);
    expect(res.body).toEqual({ ok: true });
  });
});

describe("cookie hardening in production mode", () => {
  it("adds the Secure attribute when NODE_ENV=production", async () => {
    const app = makeApp({ ...REGISTRATION_ON, NODE_ENV: "production" });
    const res = await request(app)
      .post("/api/auth/register")
      .send({ email: EMAIL, password: PASSWORD })
      .expect(201);

    const entry = setCookies(res).find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))!;
    expect(entry).toContain("HttpOnly");
    expect(entry).toMatch(/;\s*Secure(;|$)/i);
  });
});
