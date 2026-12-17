import { PrismaClient } from "@prisma/client";
import { logger, describeError } from "./logger";

/**
 * Prisma client singleton.
 *
 * Note: we do not enable query logging of parameters. Prisma query logs can
 * contain values from PHI-bearing columns, so they stay disabled.
 */
export const prisma = new PrismaClient({
  log: [
    { emit: "event", level: "warn" },
    { emit: "event", level: "error" },
  ],
});

prisma.$on("warn", (e) => logger.warn("prisma_warning", { component: "prisma", errMessage: e.message.slice(0, 200) }));
prisma.$on("error", (e) => logger.error("prisma_error", { component: "prisma", errMessage: e.message.slice(0, 200) }));

/**
 * Cheap liveness probe for the health endpoint.
 * Returns true when a trivial query round-trips within the timeout.
 */
export async function isDatabaseUp(timeoutMs = 2000): Promise<boolean> {
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_resolve, reject) =>
        setTimeout(() => reject(new Error("db_probe_timeout")), timeoutMs).unref(),
      ),
    ]);
    return true;
  } catch (err) {
    logger.warn("db_probe_failed", { component: "db", ...describeError(err) });
    return false;
  }
}

export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect();
}
