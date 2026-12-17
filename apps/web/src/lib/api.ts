import { HealthResponseSchema, type HealthResponse } from "@trello-hipaa/shared";

/**
 * Same-origin API client. Requests go to the local API only; the browser
 * never calls a third-party origin.
 *
 * The response is validated against the shared Zod contract so the client and
 * server cannot silently drift.
 */
export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const res = await fetch("/api/health", {
    method: "GET",
    headers: { accept: "application/json" },
    credentials: "same-origin",
    signal,
  });
  const json: unknown = await res.json();
  return HealthResponseSchema.parse(json);
}
