import type { Response } from "express";
import type { z } from "zod";

/** Small HTTP helpers shared by the resource routers. */

export function sendValidationError(res: Response, issues: z.ZodIssue[]): void {
  // Zod issues contain paths and messages only, never the offending values.
  res.status(400).json({
    error: "validation_error",
    issues: issues.map((i) => ({ path: i.path.join("."), message: i.message })),
  });
}

export function sendError(res: Response, status: number, error: string): void {
  res.status(status).json({ error });
}
