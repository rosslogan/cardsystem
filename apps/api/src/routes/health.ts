import { Router } from "express";
import type { HealthResponse } from "@trello-hipaa/shared";
import { isDatabaseUp } from "../db";

export const healthRouter = Router();

/**
 * GET /api/health
 * Liveness + database connectivity. Returns 200 when the DB is reachable and
 * 503 otherwise. No identifiers or payloads are echoed.
 */
healthRouter.get("/", async (_req, res) => {
  const dbUp = await isDatabaseUp();
  const body: HealthResponse = dbUp
    ? { status: "ok", db: "up" }
    : { status: "degraded", db: "down" };
  res.status(dbUp ? 200 : 503).json(body);
});
