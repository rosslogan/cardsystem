import { expect } from "vitest";

/** Small helpers for asserting on Set-Cookie headers from supertest. */

export interface ResponseLike {
  headers: Record<string, string | string[] | undefined>;
}

export function setCookies(res: ResponseLike): string[] {
  const raw = res.headers["set-cookie"];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

/** Find a raw Set-Cookie entry by name, e.g. "th_session=...". */
export function cookieEntry(cookies: string[], name: string): string | undefined {
  return cookies.find((c) => c.split(";")[0].trim().startsWith(`${name}=`));
}

/** Extract the value of a named cookie from Set-Cookie headers. */
export function cookieValue(cookies: string[], name: string): string | undefined {
  const entry = cookieEntry(cookies, name);
  if (!entry) return undefined;
  const pair = entry.split(";")[0];
  const idx = pair.indexOf("=");
  return idx < 0 ? undefined : pair.slice(idx + 1).trim();
}

export function expectCookieAttributes(entry: string, opts: { secure: boolean }): void {
  expect(entry).toContain("HttpOnly");
  expect(entry).toContain("SameSite=Lax");
  expect(entry).toContain("Path=/");
  if (opts.secure) {
    expect(entry).toMatch(/;\s*Secure(;|$)/i);
  } else {
    expect(entry).not.toMatch(/;\s*Secure(;|$)/i);
  }
}
