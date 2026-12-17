import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config as dotenvConfig } from "dotenv";
import { z } from "zod";
import { DEFAULT_ALLOWED_MIME_TYPES } from "./storage";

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
  STORAGE_PROVIDER: z.enum(["local", "s3"]).default("local"),
  LOCAL_STORAGE_PATH: z.string().default("/app/uploads"),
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
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  corsOrigins: string[];
  cookieSecure: boolean;
};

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
  return { ...parsed.data, corsOrigins, cookieSecure };
}
