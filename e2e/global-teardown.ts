import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { COMPOSE_BIN, E2E_STATE_FILE, REPO_ROOT } from "./config";

type State = { pids: number[]; baseUrl?: string; apiUrl?: string };

function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
}

export default async function globalTeardown(): Promise<void> {
  if (existsSync(E2E_STATE_FILE)) {
    try {
      const state = JSON.parse(readFileSync(E2E_STATE_FILE, "utf8")) as State;
      for (const pid of state.pids ?? []) killProcessGroup(pid);
    } catch {
      // ignore malformed state
    }
    rmSync(E2E_STATE_FILE, { force: true });
  }

  // Stop and remove the ephemeral stack (container, network and volumes).
  // `down` still needs POSTGRES_PASSWORD to resolve the compose file, so make
  // sure an env file exists (the actual value is irrelevant for teardown).
  const composeEnvFile = resolve(REPO_ROOT, ".e2e", "compose.env");
  if (!existsSync(composeEnvFile)) {
    mkdirSync(dirname(composeEnvFile), { recursive: true });
    writeFileSync(composeEnvFile, "POSTGRES_PASSWORD=teardown-placeholder\n");
  }
  spawnSync(
    "sudo",
    [COMPOSE_BIN, "--env-file", composeEnvFile, "-f", "docker-compose.yml", "down", "-v"],
    { cwd: REPO_ROOT, stdio: "inherit" },
  );

  rmSync(`${REPO_ROOT}/.e2e`, { recursive: true, force: true });
}
