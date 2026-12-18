import { UNASSIGNED_ASSIGNEE, type BoardFilter, type DueFilter } from "@cardsystem/shared";
import type { CardWithRelations } from "./dto";

/**
 * Board card filtering.
 *
 * Filters are applied in application code after a single board-scoped query:
 * board sizes are small, and it keeps the default (unfiltered) path identical
 * to the plain snapshot.
 *
 * Zero-PHI note: filter values may contain PHI (a card title fragment, a user
 * id). They are used for matching only and are never logged.
 */

export interface ResolvedFilter {
  q: string | null;
  labelIds: string[];
  assigneeIds: string[];
  dueFilter: DueFilter | null;
  includeArchived: boolean;
  /** True when a filter actually narrows the result set. */
  active: boolean;
}

export function resolveFilter(filter: BoardFilter): ResolvedFilter {
  const q = filter.q && filter.q.trim().length > 0 ? filter.q.trim().toLowerCase() : null;
  const active =
    q !== null ||
    filter.labelIds.length > 0 ||
    filter.assigneeIds.length > 0 ||
    filter.dueFilter !== undefined;

  return {
    q,
    labelIds: filter.labelIds,
    assigneeIds: filter.assigneeIds,
    dueFilter: filter.dueFilter ?? null,
    // The `completed` bucket matches archived (completed) cards, so it must
    // look past the default archived exclusion.
    includeArchived: filter.includeArchived || filter.dueFilter === "completed",
    active,
  };
}

/** Only the archive scope of a filter (used for the "total before filtering"). */
export function scopeOnlyFilter(filter: ResolvedFilter): ResolvedFilter {
  return { ...filter, q: null, labelIds: [], assigneeIds: [], dueFilter: null, active: false };
}

export const DUE_SOON_MAX_DAYS = 3;

function dayStartUtc(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** Whole days from `now` to `dueDate`, using UTC day boundaries. */
export function daysUntilDue(dueDate: Date, now: Date): number {
  return Math.round((dayStartUtc(dueDate) - dayStartUtc(now)) / 86_400_000);
}

export function matchesFilter(
  card: CardWithRelations,
  filter: ResolvedFilter,
  now: Date = new Date(),
): boolean {
  if (!filter.includeArchived && card.archivedAt !== null) return false;

  // `completed` = archived (done/closed) cards, regardless of due date. NOTE:
  // this is a deliberate deferral - a dedicated `Card.dueComplete` column would
  // let us split "done" from "archived", but that migration is out of scope for
  // this pass (no schema changes), so `completed` == archived for now.
  if (filter.dueFilter === "completed") return card.archivedAt !== null;

  if (filter.q !== null) {
    const haystack = `${card.title}\n${card.description ?? ""}`.toLowerCase();
    if (!haystack.includes(filter.q)) return false;
  }

  // Multi-select filters match ANY of the selected values; `unassigned`
  // matches cards with no assignees at all.
  if (filter.labelIds.length > 0) {
    const attached = new Set(card.labels.map((link) => link.labelId));
    if (!filter.labelIds.some((id) => attached.has(id))) return false;
  }

  if (filter.assigneeIds.length > 0) {
    const assigned = new Set(card.assignees.map((entry) => entry.userId));
    const wantsUnassigned = filter.assigneeIds.includes(UNASSIGNED_ASSIGNEE);
    const matchesSelected = filter.assigneeIds.some((id) => assigned.has(id));
    const matchesUnassigned = wantsUnassigned && card.assignees.length === 0;
    if (!matchesSelected && !matchesUnassigned) return false;
  }

  if (filter.dueFilter !== null) {
    if (filter.dueFilter === "no_due_date" && card.dueDate !== null) return false;
    if (filter.dueFilter === "has_due_date" && card.dueDate === null) return false;
    if (filter.dueFilter === "overdue") {
      if (card.dueDate === null || daysUntilDue(card.dueDate, now) >= 0) return false;
    }
    if (filter.dueFilter === "due_soon") {
      if (card.dueDate === null) return false;
      const days = daysUntilDue(card.dueDate, now);
      if (days < 0 || days > DUE_SOON_MAX_DAYS) return false;
    }
  }

  return true;
}
