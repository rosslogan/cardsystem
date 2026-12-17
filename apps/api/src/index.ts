import { createServer } from "node:http";
import { Server as SocketIOServer } from "socket.io";
import { loadConfig } from "./config";
import { createApp } from "./app";
import { logger, describeError } from "./logger";
import { disconnectDatabase } from "./db";

async function main(): Promise<void> {
  const config = loadConfig();
  const app = createApp(config);
  const httpServer = createServer(app);

  // Socket.IO gateway. Board-room event broadcasting lands in milestone M3.0;
  // the transport is wired now so the contract is stable.
  const io = new SocketIOServer(httpServer, {
    path: "/socket.io",
    cors: { origin: config.corsOrigins.length > 0 ? config.corsOrigins : false, credentials: true },
  });

  io.on("connection", (socket) => {
    logger.debug("socket_connected", { socketId: socket.id });
    socket.on("disconnect", (reason) => {
      logger.debug("socket_disconnected", { socketId: socket.id, event: reason });
    });
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(config.PORT, () => {
      logger.info("api_listening", { port: config.PORT, env: config.NODE_ENV });
      resolve();
    });
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info("shutdown_started", { event: signal });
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
