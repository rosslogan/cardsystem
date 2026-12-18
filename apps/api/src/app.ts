import express, { type Express, type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import { randomUUID } from "node:crypto";
import type { AppConfig } from "./config";
import { logger, describeError } from "./logger";
import { healthRouter } from "./routes/health";
import { createAuthRouter } from "./routes/auth";
import { createWorkspacesRouter } from "./routes/workspaces";
import { createBoardsRouter } from "./routes/boards";
import { createListsRouter } from "./routes/lists";
import { createCardsRouter } from "./routes/cards";
import { createCommentsRouter } from "./routes/comments";
import { createNotificationsRouter } from "./routes/notifications";
import { createAttachmentsRouter } from "./routes/attachments";
import { createStorageProvider } from "./storage";
import { createSsoRouter } from "./routes/sso";
import { createOidcBoundary, createSsoFlowStore, type OidcTokenBoundary, type SsoFlowStore } from "./oidc";

export interface AppDependencies {
  /** Inject the OIDC boundary so tests run offline and deterministically. */
  oidc?: OidcTokenBoundary | null;
  /** Inject the SSO flow store (shared store for multi-instance deployments). */
  ssoFlowStore?: SsoFlowStore;
}
import { createLabelsRouter } from "./routes/labels";
import { createChecklistsRouter, createChecklistItemsRouter } from "./routes/checklists";
import { createMeRouter } from "./routes/me";
import { createAutomationsRouter } from "./routes/automations";

/**
 * Build the Express application.
 *
 * Logging policy: only method, pathname (never query string), status and
 * duration are logged. Request/response bodies are never logged.
 */
export function createApp(config: AppConfig, deps: AppDependencies = {}): Express {
  const app = express();

  // Attachment storage backend (local disk by default).
  const storage = createStorageProvider(config);
  // OIDC boundary: injectable; defaults to the real Entra implementation when
  // SSO is configured.
  const oidc = deps.oidc !== undefined ? deps.oidc : createOidcBoundary(config);
  // SSO flow store: in-memory by default; inject a shared store for multi-node.
  const ssoFlows = deps.ssoFlowStore ?? createSsoFlowStore(config);

  app.disable("x-powered-by");
  // Reverse-proxy trust is explicit and configurable, defaulting to loopback so
  // a directly exposed API cannot be fed spoofed forwarding headers.
  app.set("trust proxy", config.trustProxy);

  app.use(helmet());
  app.use(
    cors({
      origin: config.corsOrigins.length > 0 ? config.corsOrigins : false,
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "1mb" }));

  // Correlation id + access log. The pathname is captured up-front (before
  // mounted routers strip their mount prefix) and the query string is never
  // logged. Request/response bodies are never logged either.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = (req.headers["x-request-id"] as string) || randomUUID();
    (req as Request & { requestId?: string }).requestId = requestId;
    res.setHeader("x-request-id", requestId);
    const pathname = req.path;
    const startedAt = process.hrtime.bigint();

    res.on("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
      logger.info("http_request", {
        requestId,
        method: req.method,
        path: pathname,
        status: res.statusCode,
        durationMs: Math.round(durationMs * 100) / 100,
      });
    });

    next();
  });

  app.use("/api/health", healthRouter);
  app.use("/api/auth", createAuthRouter(config));
  app.use("/api/auth/sso", createSsoRouter(config, oidc, ssoFlows));
  app.use("/api/workspaces", createWorkspacesRouter(config));
  app.use("/api/boards", createBoardsRouter(config, storage));
  app.use("/api/lists", createListsRouter(config, storage));
  app.use("/api/cards", createCardsRouter(config, storage));
  app.use("/api/attachments", createAttachmentsRouter(config, storage));
  app.use("/api/comments", createCommentsRouter(config));
  app.use("/api/notifications", createNotificationsRouter(config));
  app.use("/api/labels", createLabelsRouter(config));
  app.use("/api/checklists", createChecklistsRouter(config));
  app.use("/api/checklist-items", createChecklistItemsRouter(config));
  app.use("/api/me", createMeRouter(config));
  app.use("/api/automations", createAutomationsRouter(config));

  // 404 for anything unmatched under /api.
  app.use((req: Request, res: Response) => {
    res.status(404).json({ error: "not_found", path: req.path });
  });

  // Central error handler. Never echoes stack traces or payloads to clients.
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = (req as Request & { requestId?: string }).requestId;
    logger.error("unhandled_error", { requestId, ...describeError(err) });
    if (res.headersSent) return;
    res.status(500).json({ error: "internal_error", requestId });
  });

  return app;
}
