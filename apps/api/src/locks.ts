import type { Prisma } from "@prisma/client";

/**
 * Serialize rank assignment for a scope (a target list, or a board's list
 * ordering) using a transaction-scoped Postgres advisory lock.
 *
 * Fractional indexing reads the current neighbour ranks and computes a new key
 * between them; two concurrent inserts/moves into the same list would otherwise
 * read the same neighbours and produce a duplicate key. Taking
 * `pg_advisory_xact_lock` for the scope makes the read+write atomic per scope
 * (released automatically at transaction end), so ranks stay unique without a
 * schema-level constraint.
 */
export async function withRankLock<T>(
  tx: Prisma.TransactionClient,
  scopeKey: string,
  fn: () => Promise<T>,
): Promise<T> {
  // hashtext() maps the scope string to a stable int4 key.
  await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1), 0)", scopeKey);
  return fn();
}

/** Thrown inside a locked rank computation when the requested position is invalid. */
export class RankPositionError extends Error {
  constructor() {
    super("invalid_position");
    this.name = "RankPositionError";
  }
}
