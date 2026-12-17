import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname } from "node:path";
import { PrismaClient } from "@prisma/client";
import {
  COMPOSE_BIN,
  E2E_API_PORT,
  E2E_DB_NAME,
  E2E_DB_URL,
  E2E_STATE_FILE,
  E2E_WEB_PORT,
  PRISMA_BIN,
  REPO_ROOT,
  VITE_BIN,
} from "./config";

/**
 * E2E bootstrap: ephemeral Postgres + API + web dev server.
 *
 * Ports are probed (and the servers identified by their response) so the run
 * never attaches to an unrelated process that happens to hold a port. All
 * resources are created inside the repo and removed again by global-teardown.
 */

const children: ChildProcess[] = [];

function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): void {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? REPO_ROOT,
    stdio: "inherit",
    env: options.env ?? process.env,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with code ${result.status}`);
  }
}

function startDetached(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
): ChildProcess {
  const child = spawn(command, args, { cwd, env, detached: true, stdio: "inherit" });
  children.push(child);
  return child;
}

async function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
}

async function findFreePort(preferred: number): Promise<number> {
  if (await isPortFree(preferred)) return preferred;
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/** Wait until `check` succeeds, or fail with a clear message. */
async function waitFor(
  url: string,
  label: string,
  check: (res: Response, body: string) => boolean,
  timeoutMs = 90_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      const body = await res.text();
      if (check(res, body)) return;
      last = `unexpected response (${res.status})`;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`timed out waiting for ${label} at ${url}: ${last}`);
}

async function waitForPostgres(timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = spawnSync(
      "sudo",
      ["docker", "inspect", "--format", "{{.State.Health.Status}}", "cardsystem-postgres"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    if ((result.stdout ?? "").trim() === "healthy") return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("timed out waiting for the postgres container to become healthy");
}

async function ensureDatabase(): Promise<void> {
  const adminUrl = new URL(E2E_DB_URL);
  adminUrl.pathname = "/postgres";
  adminUrl.search = "schema=public";

  const admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
  try {
    const existing = await admin.$queryRawUnsafe<{ one: number }[]>(
      "SELECT 1 AS one FROM pg_database WHERE datname = $1 LIMIT 1",
      E2E_DB_NAME,
    );
    if (existing.length === 0) {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${E2E_DB_NAME}"`);
    }
  } finally {
    await admin.$disconnect();
  }
}

export default async function globalSetup(): Promise<void> {
  const apiPort = await findFreePort(E2E_API_PORT);
  const webPort = await findFreePort(E2E_WEB_PORT);
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const baseUrl = `http://127.0.0.1:${webPort}`;

  const apiEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "development",
    // Plain HTTP on loopback: the Secure cookie flag must stay off or the
    // browser will not store the session cookie.
    COOKIE_SECURE: "false",
    PORT: String(apiPort),
    DATABASE_URL: E2E_DB_URL,
    ALLOW_PUBLIC_REGISTRATION: "true",
    SESSION_IDLE_TIMEOUT_MINUTES: "30",
    CORS_ORIGIN: baseUrl,
    LOG_LEVEL: "warn",
  };

  // 1. Postgres (compose file + the git-ignored compose binary inside the repo).
  run("sudo", [COMPOSE_BIN, "-f", "docker-compose.yml", "up", "-d", "postgres"]);
  await waitForPostgres();

  // 2. Fresh schema for the run.
  await ensureDatabase();
  run(PRISMA_BIN, ["migrate", "deploy"], {
    cwd: `${REPO_ROOT}/apps/api`,
    env: { ...process.env, DATABASE_URL: E2E_DB_URL },
  });

  // 3. API (built output); identified by the health payload.
  run("npm", ["run", "build", "-w", "@cardsystem/api"]);
  startDetached("node", ["apps/api/dist/index.js"], apiEnv, REPO_ROOT);
  await waitFor(
    `${apiUrl}/api/health`,
    "e2e api",
    (res, body) => res.status === 200 && body.includes('"db":"up"'),
  );

  // 4. Web dev server proxying to the ephemeral API port; identified by the
  //    transformed entry module so we never attach to a foreign dev server.
  startDetached(
    VITE_BIN,
    ["--port", String(webPort), "--strictPort", "--host", "127.0.0.1"],
    { ...process.env, WEB_PORT: String(webPort), API_PROXY_TARGET: apiUrl },
    `${REPO_ROOT}/apps/web`,
  );
  await waitFor(
    `${baseUrl}/src/main.tsx`,
    "e2e web",
    (res, body) => res.status === 200 && body.includes("createRoot"),
  );

  mkdirSync(dirname(E2E_STATE_FILE), { recursive: true });
  writeFileSync(
    E2E_STATE_FILE,
    JSON.stringify(
      { pids: children.map((child) => child.pid).filter(Boolean), baseUrl, apiUrl },
      null,
      2,
    ),
  );

  process.env.E2E_BASE_URL = baseUrl;
}
