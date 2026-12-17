import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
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
  spawnSync("sudo", [COMPOSE_BIN, "-f", "docker-compose.yml", "down", "-v"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });

  rmSync(`${REPO_ROOT}/.e2e`, { recursive: true, force: true });
}
