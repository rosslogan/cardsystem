import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { AppConfig } from "./config";
import { prisma } from "./db";

/**
 * Microsoft Entra ID (OIDC) support.
 *
 * The token exchange / ID-token verification boundary is injectable so tests
 * run fully offline and deterministically. The production implementation talks
 * to Entra directly and never logs authorization codes, tokens or claims.
 */

export interface EntraClaims {
  oid: string;
  sub?: string;
  email: string | null;
  name: string | null;
  groups: string[];
}

export interface OidcTokenBoundary {
  buildAuthorizeUrl(input: { state: string; nonce: string; codeChallenge: string }): string;
  exchangeCode(input: { code: string; codeVerifier: string }): Promise<{ idToken: string }>;
  verifyIdToken(input: { idToken: string; nonce: string }): Promise<EntraClaims>;
}

export interface EntraSettings {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** PKCE (RFC 7636): a random verifier and its S256 challenge. */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

interface FlowRecord {
  state: string;
  nonce: string;
  verifier: string;
  expiresAt: number;
}

export interface SsoFlowStart {
  state: string;
  nonce: string;
  codeChallenge: string;
}

/** Pluggable storage for pending SSO authorization flows. */
export interface SsoFlowStore {
  start(ttlSeconds: number): Promise<SsoFlowStart>;
  /** Consume a flow: returns the record once, then it is gone (replay-safe). */
  consume(state: string): Promise<Omit<FlowRecord, "expiresAt"> | null>;
  reset(): Promise<void>;
}

/**
 * Single-node store.
 *
 * SUFFICIENT FOR ONE PROCESS ONLY: a multi-instance deployment must supply a
 * shared implementation (Redis/Postgres) so that the callback can be handled by
 * any replica; see `createSsoFlowStore`.
 */
export class InMemorySsoFlowStore implements SsoFlowStore {
  private readonly flows = new Map<string, FlowRecord>();

  async start(ttlSeconds: number): Promise<SsoFlowStart> {
    const now = Date.now();
    for (const [key, record] of [...this.flows]) {
      if (record.expiresAt <= now) this.flows.delete(key);
    }

    const { verifier, challenge } = createPkcePair();
    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(16).toString("base64url");
    this.flows.set(state, { state, nonce, verifier, expiresAt: now + ttlSeconds * 1000 });
    return { state, nonce, codeChallenge: challenge };
  }

  async consume(state: string): Promise<Omit<FlowRecord, "expiresAt"> | null> {
    const record = this.flows.get(state);
    if (!record) return null;
    this.flows.delete(state);
    if (record.expiresAt <= Date.now()) return null;
    return { state: record.state, nonce: record.nonce, verifier: record.verifier };
  }

  async reset(): Promise<void> {
    this.flows.clear();
  }
}

/**
 * Postgres-backed store (the default).
 *
 * Pending flows live in `SsoFlowState`, so the authorization callback can be
 * handled by any replica and survives API restarts. Consume is an atomic
 * conditional delete, which makes a flow single-use (replay-safe) even under
 * concurrent callbacks; expired rows are pruned on every start/reset.
 */
export class PrismaSsoFlowStore implements SsoFlowStore {
  async start(ttlSeconds: number): Promise<SsoFlowStart> {
    await prisma.ssoFlowState.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    const { verifier, challenge } = createPkcePair();
    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(16).toString("base64url");
    await prisma.ssoFlowState.create({
      data: {
        state,
        nonce,
        codeVerifier: verifier,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      },
    });
    return { state, nonce, codeChallenge: challenge };
  }

  async consume(state: string): Promise<Omit<FlowRecord, "expiresAt"> | null> {
    // Atomic single-use: `delete` returns the row exactly once (or throws when
    // absent), so a replayed or already-consumed state yields null.
    const row = await prisma.ssoFlowState.delete({ where: { state } }).catch(() => null);
    if (!row) return null;
    if (row.expiresAt.getTime() <= Date.now()) return null;
    return { state: row.state, nonce: row.nonce, verifier: row.codeVerifier };
  }

  async reset(): Promise<void> {
    await prisma.ssoFlowState.deleteMany({});
  }
}

let singletonStore: SsoFlowStore | null = null;
let memoryStore: InMemorySsoFlowStore | null = null;

/** The process-wide default store (Postgres-backed). */
export function defaultSsoFlowStore(): SsoFlowStore {
  if (!singletonStore) singletonStore = new PrismaSsoFlowStore();
  return singletonStore;
}

/**
 * Select the flow store for the configured backend. `postgres` is the default
 * (survives restarts / multi-replica); `memory` is single-node only.
 */
export function createSsoFlowStore(config: AppConfig): SsoFlowStore {
  if (config.SSO_FLOW_STORE === "memory") {
    if (!memoryStore) memoryStore = new InMemorySsoFlowStore();
    return memoryStore;
  }
  return defaultSsoFlowStore();
}

/** Convenience wrappers over the default store (used by tests and routes). */
export async function startSsoFlow(ttlSeconds: number): Promise<SsoFlowStart> {
  return defaultSsoFlowStore().start(ttlSeconds);
}

export async function consumeSsoFlow(state: string): Promise<Omit<FlowRecord, "expiresAt"> | null> {
  return defaultSsoFlowStore().consume(state);
}

export async function resetSsoFlows(): Promise<void> {
  await defaultSsoFlowStore().reset();
}

/** Production boundary: real Entra endpoints, verified with the tenant JWKS. */
export class EntraOidcBoundary implements OidcTokenBoundary {
  private readonly issuer: string;
  private readonly authorizeEndpoint: string;
  private readonly tokenEndpoint: string;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(private readonly entra: EntraSettings) {
    const base = `https://login.microsoftonline.com/${entra.tenantId}`;
    this.issuer = `${base}/v2.0`;
    this.authorizeEndpoint = `${base}/oauth2/v2.0/authorize`;
    this.tokenEndpoint = `${base}/oauth2/v2.0/token`;
    this.jwks = createRemoteJWKSet(new URL(`${base}/discovery/v2.0/keys`));
  }

  buildAuthorizeUrl(input: { state: string; nonce: string; codeChallenge: string }): string {
    const url = new URL(this.authorizeEndpoint);
    url.searchParams.set("client_id", this.entra.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", this.entra.redirectUri);
    url.searchParams.set("response_mode", "query");
    url.searchParams.set("scope", "openid profile email");
    url.searchParams.set("state", input.state);
    url.searchParams.set("nonce", input.nonce);
    url.searchParams.set("code_challenge", input.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  }

  async exchangeCode(input: { code: string; codeVerifier: string }): Promise<{ idToken: string }> {
    const body = new URLSearchParams({
      client_id: this.entra.clientId,
      client_secret: this.entra.clientSecret,
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: this.entra.redirectUri,
      code_verifier: input.codeVerifier,
    });

    const res = await fetch(this.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) {
      // Status only: response bodies can contain codes/tokens.
      throw new Error(`token_exchange_failed_${res.status}`);
    }

    const json = (await res.json()) as { id_token?: unknown };
    if (typeof json.id_token !== "string") throw new Error("missing_id_token");
    return { idToken: json.id_token };
  }

  async verifyIdToken(input: { idToken: string; nonce: string }): Promise<EntraClaims> {
    const { payload } = await jwtVerify(input.idToken, this.jwks, {
      issuer: this.issuer,
      audience: this.entra.clientId,
    });

    if (typeof payload.nonce !== "string" || payload.nonce !== input.nonce) {
      throw new Error("nonce_mismatch");
    }

    const oid = typeof payload.oid === "string" ? payload.oid : null;
    if (!oid) throw new Error("missing_oid");

    const email =
      typeof payload.email === "string"
        ? payload.email
        : typeof payload.preferred_username === "string"
          ? payload.preferred_username
          : null;

    const groups = Array.isArray(payload.groups)
      ? payload.groups.filter((group): group is string => typeof group === "string")
      : [];

    return {
      oid,
      sub: typeof payload.sub === "string" ? payload.sub : undefined,
      email,
      name: typeof payload.name === "string" ? payload.name : null,
      groups,
    };
  }
}

/** Build the boundary for the current configuration (null when unconfigured). */
export function createOidcBoundary(config: AppConfig): OidcTokenBoundary | null {
  return config.entra ? new EntraOidcBoundary(config.entra) : null;
}
