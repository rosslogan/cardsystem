/**
 * Worker-side test environment.
 *
 * Runs before any test file is imported, so the Prisma client (created at
 * module load in `src/db.ts`) points at the dedicated test database.
 */
process.env.NODE_ENV = "test";
const testUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!testUrl) {
  throw new Error("TEST_DATABASE_URL or DATABASE_URL must be set to run tests");
}
process.env.DATABASE_URL = testUrl;

import { afterAll } from "vitest";

afterAll(async () => {
  const { prisma } = await import("../src/db");
  await prisma.$disconnect();
});
