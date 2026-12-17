import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

/**
 * Vitest global setup.
 *
 * 1. Ensures a dedicated test database exists (creating it if needed).
 * 2. Applies migrations to it.
 *
 * Requires a reachable PostgreSQL server (the project's docker-compose
 * `postgres` service is the intended target).
 */

const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const prismaBin = resolve(apiDir, "../../node_modules/.bin/prisma");

function databaseNameFromUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Unsafe test database name: ${JSON.stringify(name)}`);
  }
  return name;
}

async function ensureDatabaseExists(testUrl: string): Promise<void> {
  const dbName = databaseNameFromUrl(testUrl);
  if (dbName === "postgres") return; // nothing to create

  const adminUrl = new URL(testUrl);
  adminUrl.pathname = "/postgres";
  adminUrl.search = "schema=public";

  const admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
  try {
    const existing = await admin.$queryRawUnsafe<{ one: number }[]>(
      "SELECT 1 AS one FROM pg_database WHERE datname = $1 LIMIT 1",
      dbName,
    );
    if (existing.length === 0) {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await admin.$disconnect();
  }
}

function applyMigrations(testUrl: string): void {
  if (!existsSync(prismaBin)) {
    throw new Error(`Prisma CLI not found at ${prismaBin}`);
  }
  execFileSync(prismaBin, ["migrate", "deploy"], {
    cwd: apiDir,
    env: { ...process.env, DATABASE_URL: testUrl },
    stdio: "inherit",
  });
}

export default async function setup(): Promise<void> {
  const testUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!testUrl) {
    throw new Error(
      "TEST_DATABASE_URL (preferred) or DATABASE_URL must be set to run the API tests",
    );
  }
  process.env.DATABASE_URL = testUrl;
  await ensureDatabaseExists(testUrl);
  applyMigrations(testUrl);
}
