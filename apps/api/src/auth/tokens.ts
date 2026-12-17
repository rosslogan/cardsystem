import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Opaque session tokens.
 *
 * The raw token is only ever sent to the client inside an HttpOnly cookie;
 * the database stores nothing but its SHA-256 hash. A leaked database row
 * therefore cannot be replayed as a session.
 */

const TOKEN_BYTES = 32; // 256 bits of entropy

export function generateSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Constant-time comparison for equal-length hex digests. */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}
