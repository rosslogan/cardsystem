import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { AppConfig } from "./config";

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

/**
 * Short-lived, single-use authorization flows.
 *
 * Held server-side (in memory) with a TTL; consuming a state deletes it, which
 * is what makes a replayed callback fail. A multi-instance deployment would
 * move this to shared storage.
 */
const flows = new Map<string, FlowRecord>();

export function startSsoFlow(ttlSeconds: number): {
  state: string;
  nonce: string;
  codeChallenge: string;
} {
  const now = Date.now();
  for (const [key, record] of [...flows]) {
    if (record.expiresAt <= now) flows.delete(key);
  }

  const { verifier, challenge } = createPkcePair();
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(16).toString("base64url");
  flows.set(state, { state, nonce, verifier, expiresAt: now + ttlSeconds * 1000 });
  return { state, nonce, codeChallenge: challenge };
}

/** Consume a flow: returns the record once, then it is gone (replay-safe). */
export function consumeSsoFlow(state: string): Omit<FlowRecord, "expiresAt"> | null {
  const record = flows.get(state);
  if (!record) return null;
  flows.delete(state);
  if (record.expiresAt <= Date.now()) return null;
  return { state: record.state, nonce: record.nonce, verifier: record.verifier };
}

export function resetSsoFlows(): void {
  flows.clear();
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
