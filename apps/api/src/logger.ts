/**
 * Zero-PHI logger.
 *
 * Hard rule: application logs MUST NOT contain PHI or secrets. Never log:
 *   - request/response bodies
 *   - card titles or descriptions
 *   - comments, checklist items, attachment names
 *   - session tokens or token hashes
 *   - email addresses or other direct identifiers
 *
 * Only structural, non-identifying fields are permitted (ids, http status,
 * durations, error names/messages from our own code, request ids).
 */

type Level = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const MIN_LEVEL: Level = (process.env.LOG_LEVEL as Level) || "info";

export type LogFields = Record<string, unknown>;

/**
 * Allow-list of field names that are safe to emit. Anything else is dropped,
 * which makes accidental PHI logging structurally hard.
 */
const SAFE_FIELDS = new Set([
  "msg",
  "requestId",
  "method",
  "path",
  "status",
  "durationMs",
  "errName",
  "errMessage",
  "event",
  "socketId",
  "room",
  "boardId",
  "userId",
  "sessionId",
  "action",
  "entityType",
  "entityId",
  "count",
  "port",
  "env",
  "component",
  "target",
]);

function sanitize(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!SAFE_FIELDS.has(key)) continue;
    out[key] = value;
  }
  return out;
}

function emit(level: Level, msg: string, fields: LogFields = {}): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[MIN_LEVEL]) return;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg,
    ...sanitize(fields),
  });
  if (level === "error" || level === "warn") {
    process.stderr.write(line + "\n");
  } else {
    process.stdout.write(line + "\n");
  }
}

export const logger = {
  debug: (msg: string, fields?: LogFields) => emit("debug", msg, fields),
  info: (msg: string, fields?: LogFields) => emit("info", msg, fields),
  warn: (msg: string, fields?: LogFields) => emit("warn", msg, fields),
  error: (msg: string, fields?: LogFields) => emit("error", msg, fields),
};

/**
 * Describe an error without leaking payloads. Only the error name and a
 * truncated message are kept; a message containing PHI is the caller's
 * responsibility to avoid, but we cap the length as defence in depth.
 */
export function describeError(err: unknown): { errName: string; errMessage: string } {
  if (err instanceof Error) {
    return { errName: err.name, errMessage: err.message.slice(0, 200) };
  }
  return { errName: "UnknownError", errMessage: String(err).slice(0, 200) };
}
