import { defineConfig, devices } from "@playwright/test";
import { E2E_BASE_URL } from "./e2e/config";

/**
 * Playwright config for the 2-context realtime E2E.
 *
 * `e2e/global-setup.ts` provisions an ephemeral Postgres + API + web server and
 * `e2e/global-teardown.ts` removes them again.
 */
export default defineConfig({
  testDir: "./e2e/tests",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  reporter: [["list"]],
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  use: {
    baseURL: E2E_BASE_URL,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
