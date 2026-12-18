import { createServer } from "node:http";
import { loadConfig } from "./config";
import { createApp } from "./app";
import { logger, describeError } from "./logger";
import { disconnectDatabase } from "./db";
import { initRealtime } from "./realtime";
import { createAutomationSweeper } from "./scheduler";

async function main(): Promise<void> {
  const config = loadConfig();
  const app = createApp(config);
  const httpServer = createServer(app);

  // Socket.IO gateway: session-cookie auth, board rooms and post-commit
  // broadcasts (see realtime.ts).
  const io = initRealtime(httpServer, config);

  await new Promise<void>((resolve) => {
    httpServer.listen(config.PORT, () => {
      logger.info("api_listening", { port: config.PORT, env: config.NODE_ENV });
      resolve();
    });
  });

  // Opt-in due-date automation sweep (no external cron). No-op unless enabled.
  const sweeper = createAutomationSweeper(config);
  sweeper.start();

  const shutdown = async (signal: string): Promise<void> => {
    logger.info("shutdown_started", { event: signal });
    sweeper.stop();
    io.close();
    httpServer.close();
    try {
      await disconnectDatabase();
    } catch (err) {
      logger.warn("shutdown_db_error", describeError(err));
    }
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.error("fatal_startup_error", describeError(err));
  process.exit(1);
});
