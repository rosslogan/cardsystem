import { generateKeyBetween } from "fractional-indexing";

/**
 * Fractional indexing helpers.
 *
 * Ranks are opaque base62 strings produced by `fractional-indexing`. They sort
 * lexicographically, so inserting between two neighbours never renumbers the
 * other rows (no integer index cascades).
 *
 * Ordering is applied in application code via plain string comparison rather
 * than by the database: Postgres collation is not guaranteed to match the
 * ASCII ordering the library assumes, so we sort defensively in JS.
 */

export function rankAtEnd(lastRank: string | null): string {
  return generateKeyBetween(lastRank, null);
}

export function rankBetween(prevRank: string | null, nextRank: string | null): string {
  return generateKeyBetween(prevRank, nextRank);
}

export function byRank<T extends { rank: string }>(a: T, b: T): number {
  if (a.rank === b.rank) return 0;
  return a.rank < b.rank ? -1 : 1;
}

export function sortByRank<T extends { rank: string }>(items: T[]): T[] {
  return [...items].sort(byRank);
}

export type NeighbourResult =
  | { ok: true; prevRank: string | null; nextRank: string | null }
  | { ok: false };

/**
 * Compute rank neighbours for an insertion into a rank-ordered sibling list.
 * When `afterId` is omitted the item is appended; when supplied it must be a
 * sibling, otherwise the result is `{ ok: false }`.
 */
export function resolveInsertNeighbours(
  siblings: Array<{ id: string; rank: string }>,
  afterId?: string,
): NeighbourResult {
  if (afterId === undefined) {
    const last = siblings.length > 0 ? siblings[siblings.length - 1].rank : null;
    return { ok: true, prevRank: last, nextRank: null };
  }

  const index = siblings.findIndex((s) => s.id === afterId);
  if (index === -1) return { ok: false };

  const prevRank = siblings[index].rank;
  const nextRank = index + 1 < siblings.length ? siblings[index + 1].rank : null;
  return { ok: true, prevRank, nextRank };
}

/**
 * Compute rank neighbours for a *move*.
 *
 * `siblings` must already exclude the item being moved and be rank-ordered.
 * Resolution: `afterId` wins when supplied, otherwise `beforeId`, otherwise the
 * item is placed at the end. Returns `{ ok: false }` when a supplied neighbour
 * id is not present in `siblings`.
 */
export function resolveMoveNeighbours(
  siblings: Array<{ id: string; rank: string }>,
  beforeId?: string | null,
  afterId?: string | null,
): NeighbourResult {
  if (afterId) {
    const index = siblings.findIndex((s) => s.id === afterId);
    if (index === -1) return { ok: false };
    return {
      ok: true,
      prevRank: siblings[index].rank,
      nextRank: index + 1 < siblings.length ? siblings[index + 1].rank : null,
    };
  }

  if (beforeId) {
    const index = siblings.findIndex((s) => s.id === beforeId);
    if (index === -1) return { ok: false };
    return {
      ok: true,
      prevRank: index > 0 ? siblings[index - 1].rank : null,
      nextRank: siblings[index].rank,
    };
  }

  const last = siblings.length > 0 ? siblings[siblings.length - 1].rank : null;
  return { ok: true, prevRank: last, nextRank: null };
}
