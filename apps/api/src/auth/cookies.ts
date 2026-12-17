import type { CookieOptions, Request } from "express";
import type { AppConfig } from "../config";

export const SESSION_COOKIE_NAME = "th_session";

/**
 * Minimal, dependency-free cookie header parser. Values are URL-decoded; the
 * session token is base64url so it survives round-tripping unchanged.
 */
export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    const rawValue = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawValue);
    } catch {
      out[key] = rawValue;
    }
  }
  return out;
}

export function readSessionCookie(req: Request): string | undefined {
  return parseCookieHeader(req.headers.cookie)[SESSION_COOKIE_NAME];
}

/**
 * Cookie attributes for the session cookie.
 *
 * HttpOnly: not readable from JavaScript (limits XSS token theft).
 * SameSite=Lax: mitigates CSRF for cross-site requests while keeping normal
 *   top-level navigation usable.
 * Path=/: sent for every route.
 * Secure: only over HTTPS; forced on in production or via COOKIE_SECURE=true.
 */
export function sessionCookieOptions(config: AppConfig, maxAgeMs: number): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: config.cookieSecure,
    maxAge: maxAgeMs,
  };
}

export function clearSessionCookieOptions(config: AppConfig): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: config.cookieSecure,
  };
}
