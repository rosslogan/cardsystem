import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { AppConfig } from "./config";
import { logger } from "./logger";

/**
 * Fixed-window rate limiting for credential endpoints.
 *
 * Deliberately dependency-free and in-process: the counters live in memory, so
 * a multi-instance deployment would move them to shared storage. Keys are
 * hashed - a submitted email never sits in a plaintext map key - and only the
 * scope name is ever logged (zero-PHI).
 */

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

export interface RateLimitOptions {
  scope: string;
  windowSeconds: number;
  max: number;
  /**
   * Optional secondary key (e.g. the submitted email). When it yields a value
   * the bucket is per-key (credential stuffing against one account); otherwise
   * the bucket is per client IP (spraying from one source). Chain two limiters
   * to enforce both.
   */
  keyExtra?: (req: Request) => string | undefined;
}

/** Test helper: forget every counter. */
export function resetRateLimits(): void {
  buckets.clear();
}

/** Current number of tracked buckets (introspection for tests/metrics). */
export function rateLimitBucketCount(): number {
  return buckets.size;
}

function hashedExtra(value: string | undefined): string {
  if (!value) return "";
  return createHash("sha256").update(value.toLowerCase()).digest("hex").slice(0, 16);
}

function sweep(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

export function createRateLimiter(options: RateLimitOptions) {
  const windowMs = options.windowSeconds * 1000;

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    sweep(now);

    const extra = hashedExtra(options.keyExtra?.(req));
    const key = extra
      ? `${options.scope}|acct|${extra}`
      : `${options.scope}|ip|${req.ip ?? "unknown"}`;

    const existing = buckets.get(key);
    const bucket =
      !existing || existing.resetAt <= now ? { count: 0, resetAt: now + windowMs } : existing;
    bucket.count += 1;
    buckets.set(key, bucket);

    res.setHeader("X-RateLimit-Limit", String(options.max));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, options.max - bucket.count)));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > options.max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      logger.warn("rate_limit_exceeded", { component: "rate-limit", action: options.scope });
      res.status(429).json({ error: "rate_limited", retryAfterSeconds: retryAfter });
      return;
    }

    next();
  };
}

/**
 * Limiter for an auth endpoint, or a pass-through when rate limiting is
 * disabled (tests and trusted internal callers).
 */
export function authRateLimiter(
  config: AppConfig,
  scope: string,
  options: { max: number; keyExtra?: (req: Request) => string | undefined },
) {
  if (!config.RATE_LIMIT_ENABLED) {
    return (_req: Request, _res: Response, next: NextFunction): void => next();
  }
  return createRateLimiter({
    scope,
    windowSeconds: config.AUTH_RATE_LIMIT_WINDOW_SECONDS,
    max: options.max,
    keyExtra: options.keyExtra,
  });
}
