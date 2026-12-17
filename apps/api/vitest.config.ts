import { defineConfig } from "vitest/config";

/**
 * API test configuration.
 *
 * Tests run against a real PostgreSQL instance (the same engine as production)
 * because session/idle-timeout/audit behaviour is DB-backed. The bootstrap in
 * `test/global-setup.ts` creates and migrates a dedicated test database.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup-env.ts"],
    // Serial: the suite shares one database.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    teardownTimeout: 20_000,
  },
});
