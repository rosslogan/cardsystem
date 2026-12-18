import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config as dotenvConfig } from "dotenv";
import { z } from "zod";
import { EntraGroupRoleMapSchema, type EntraGroupRoleRule } from "@cardsystem/shared";
import { DEFAULT_ALLOWED_MIME_TYPES } from "./storage";
import type { EntraSettings } from "./oidc";

/**
 * Load `.env` files from the workspace.
 *
 * Precedence (highest first): real process environment > `<cwd>/.env` >
 * `<repo-root>/.env`. The repo root is derived from this file's location so it
 * works both under `tsx` (src/) and the compiled build (dist/).
 */
function loadEnvFiles(): void {
  const repoRoot = resolve(__dirname, "..", "..", "..");
  const candidates = [resolve(process.cwd(), ".env"), resolve(repoRoot, ".env")];
  for (const path of candidates) {
    if (existsSync(path)) {
      dotenvConfig({ path, override: false });
    }
  }
}

/**
 * Environment validation. The process refuses to start on a bad config rather
 * than failing later at request time.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  SESSION_IDLE_TIMEOUT_MINUTES: z.coerce.number().int().positive().default(30),
  // Absolute session lifetime (upper bound independent of activity).
  SESSION_ABSOLUTE_TTL_MINUTES: z.coerce.number().int().positive().default(720),
  // Force the Secure cookie flag regardless of NODE_ENV.
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  ALLOW_PUBLIC_REGISTRATION: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  STORAGE_PROVIDER: z.enum(["local", "s3"]).default("local"),  LOCAL_STORAGE_PATH: z.string().default("/app/uploads"),
  /** Maximum accepted attachment size in bytes (default 10 MiB). */
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(10 * 1024 * 1024),
  /** Comma-separated MIME allow-list for attachments. */
  ALLOWED_UPLOAD_MIME_TYPES: z
    .string()
    .optional()
    .transform((value) =>
      value === undefined || value.trim().length === 0
        ? DEFAULT_ALLOWED_MIME_TYPES
        : value
            .split(",")
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0),
    ),
  // Comma-separated list of allowed browser origins.
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  // --- Microsoft Entra ID (OIDC) SSO -------------------------------------
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  ENTRA_CLIENT_SECRET: z.string().optional(),
  ENTRA_REDIRECT_URI: z.string().optional(),
  /** JSON array of { groupId, workspaceId, role } mapping rules. */
  ENTRA_GROUP_ROLE_MAP_JSON: z.string().optional(),
  /** When true, local password login and registration are refused. */
  DISABLE_LOCAL_LOGIN: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  /** Lifetime of a pending SSO authorization flow. */
  SSO_FLOW_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  /** SSO flow store backend. `memory` is single-node only. */
  SSO_FLOW_STORE: z.enum(["memory", "postgres"]).default("postgres"),
  // --- Edge hardening ----------------------------------------------------
  /** Express `trust proxy` value: "loopback" (default), "false", a hop count,
   *  or a comma-separated list of trusted proxy addresses/CIDRs. */
  TRUST_PROXY: z.string().default("loopback"),
  RATE_LIMIT_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  AUTH_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  SSO_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),
  // Automation due-date sweep: opt-in, in-process interval (no external cron).
  AUTOMATION_SWEEP_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  AUTOMATION_SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  // Optional system actor (by email) used to attribute POST_SYSTEM_COMMENT.
  AUTOMATION_SYSTEM_ACTOR_EMAIL: z.string().trim().email().max(254).optional(),
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  corsOrigins: string[];
  cookieSecure: boolean;
  /** Entra settings, or null when SSO is not configured. */
  entra: EntraSettings | null;
  entraGroupRoleMap: EntraGroupRoleRule[];
  /** Origin the SSO callback redirects back to. */
  webAppUrl: string;
  /** Parsed `trust proxy` setting passed to Express. */
  trustProxy: boolean | number | string;
};

/** Translate the configured trust-proxy string into an Express value. */
export function parseTrustProxy(value: string): boolean | number | string {
  const trimmed = value.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  // Express also accepts "loopback", "linklocal", "uniquelocal" and lists.
  return trimmed;
}

export function loadConfig(env?: NodeJS.ProcessEnv): AppConfig {
  if (env === undefined) {
    loadEnvFiles();
    env = process.env;
  }
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    // Do not echo values: they may contain credentials.
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const corsOrigins = parsed.data.CORS_ORIGIN.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const cookieSecure =
    parsed.data.COOKIE_SECURE ?? parsed.data.NODE_ENV === "production";

  // Entra is all-or-nothing: a partial configuration is a startup error rather
  // than a silently broken login button.
  const entraValues = [
    parsed.data.ENTRA_TENANT_ID,
    parsed.data.ENTRA_CLIENT_ID,
    parsed.data.ENTRA_CLIENT_SECRET,
    parsed.data.ENTRA_REDIRECT_URI,
  ];
  const anyEntraValue = entraValues.some((value) => value !== undefined && value.length > 0);
  if (anyEntraValue && entraValues.some((value) => !value)) {
    throw new Error(
      "Incomplete Entra configuration: set ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET and ENTRA_REDIRECT_URI together",
    );
  }
  const entra: EntraSettings | null = anyEntraValue
    ? {
        tenantId: parsed.data.ENTRA_TENANT_ID!,
        clientId: parsed.data.ENTRA_CLIENT_ID!,
        clientSecret: parsed.data.ENTRA_CLIENT_SECRET!,
        redirectUri: parsed.data.ENTRA_REDIRECT_URI!,
      }
    : null;

  let entraGroupRoleMap: EntraGroupRoleRule[] = [];
  if (parsed.data.ENTRA_GROUP_ROLE_MAP_JSON && parsed.data.ENTRA_GROUP_ROLE_MAP_JSON.trim()) {
    let raw: unknown;
    try {
      raw = JSON.parse(parsed.data.ENTRA_GROUP_ROLE_MAP_JSON);
    } catch {
      throw new Error("ENTRA_GROUP_ROLE_MAP_JSON must be valid JSON");
    }
    const mapped = EntraGroupRoleMapSchema.safeParse(raw);
    if (!mapped.success) {
      throw new Error(
        `ENTRA_GROUP_ROLE_MAP_JSON is invalid: ${mapped.error.issues
          .map((issue) => issue.path.join("."))
          .join(", ")}`,
      );
    }
    entraGroupRoleMap = mapped.data;
  }

  return {
    ...parsed.data,
    corsOrigins,
    cookieSecure,
    entra,
    entraGroupRoleMap,
    webAppUrl: corsOrigins[0] ?? "http://localhost:5173",
    trustProxy: parseTrustProxy(parsed.data.TRUST_PROXY),
  };
}
