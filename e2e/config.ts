import { resolve } from "node:path";

/** Shared e2e configuration (kept in one place for setup, teardown and spec). */

export const REPO_ROOT = resolve(__dirname, "..");

export const E2E_API_PORT = Number(process.env.E2E_API_PORT ?? "3101");
export const E2E_WEB_PORT = Number(process.env.E2E_WEB_PORT ?? "5273");

export const E2E_DB_NAME = "cardsystem_e2e";

/**
 * Connection string for the ephemeral E2E database.
 *
 * The password is never a literal: the E2E bootstrap uses POSTGRES_PASSWORD when
 * the operator set one, otherwise it generates a throwaway value for the run and
 * passes the same value to docker compose.
 */
export function buildE2eDbUrl(password: string, database: string = E2E_DB_NAME): string {
  const user = process.env.POSTGRES_USER ?? "cardsystem";
  const port = process.env.POSTGRES_PORT ?? "55432";
  return `postgresql://${user}:${encodeURIComponent(password)}@localhost:${port}/${database}?schema=public`;
}

export const E2E_BASE_URL = `http://127.0.0.1:${E2E_WEB_PORT}`;
export const E2E_API_URL = `http://127.0.0.1:${E2E_API_PORT}`;

export const E2E_STATE_FILE = resolve(REPO_ROOT, ".e2e", "state.json");
export const COMPOSE_BIN = resolve(REPO_ROOT, ".tools", "docker-compose");
export const PRISMA_BIN = resolve(REPO_ROOT, "node_modules", ".bin", "prisma");
export const VITE_BIN = resolve(REPO_ROOT, "node_modules", ".bin", "vite");

export const E2E_PASSWORD = "cardsystem-e2e-password";
