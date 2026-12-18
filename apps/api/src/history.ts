import { createHash } from "node:crypto";

/**
 * Zero-PHI change history snapshots.
 *
 * Records *what* changed between a prior and a next value without ever storing
 * the raw value: each field becomes a truncated SHA-256 digest plus a length.
 * The snapshot is written into the existing `AuditLog.metadataJson`, so there is
 * no schema change and the append-only trigger is untouched. Body text, titles
 * and descriptions never leave the row as plaintext.
 */

export interface FieldSnapshot {
  priorHash: string | null;
  newHash: string | null;
  priorLength: number | null;
  newLength: number | null;
  changed: boolean;
}

export interface ChangeSnapshot {
  changed: string[];
  fields: Record<string, FieldSnapshot>;
}

function digest(value: unknown): { hash: string | null; length: number | null } {
  if (value === null || value === undefined) return { hash: null, length: null };
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return {
    hash: createHash("sha256").update(text).digest("hex").slice(0, 16),
    length: text.length,
  };
}

/**
 * Compare two field maps and return a non-PHI snapshot: which fields changed
 * plus a per-field prior/new digest and length. Callers pass only the fields
 * they care about (names + values are never copied out).
 */
export function buildChangeSnapshot(
  prior: Record<string, unknown>,
  next: Record<string, unknown>,
): ChangeSnapshot {
  const names = new Set([...Object.keys(prior), ...Object.keys(next)]);
  const fields: Record<string, FieldSnapshot> = {};
  const changed: string[] = [];
  for (const name of names) {
    const before = digest(prior[name]);
    const after = digest(next[name]);
    const isChanged = before.hash !== after.hash;
    fields[name] = {
      priorHash: before.hash,
      newHash: after.hash,
      priorLength: before.length,
      newLength: after.length,
      changed: isChanged,
    };
    if (isChanged) changed.push(name);
  }
  return { changed, fields };
}
