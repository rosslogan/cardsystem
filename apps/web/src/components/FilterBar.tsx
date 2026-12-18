import { UNASSIGNED_ASSIGNEE, type BoardFilterSummary, type BoardMember, type DueFilter, type LabelDto } from "@cardsystem/shared";
import { labelColorClass, labelPatternClass } from "../lib/labelColors";
import { useColorblindMode } from "../lib/colorblind";

export interface BoardFilterValue {
  q: string;
  labelIds: string[];
  assigneeIds: string[];
  dueFilter: DueFilter | null;
}

export const EMPTY_BOARD_FILTER: BoardFilterValue = {
  q: "",
  labelIds: [],
  assigneeIds: [],
  dueFilter: null,
};

export function isFilterActive(value: BoardFilterValue): boolean {
  return (
    value.q.trim().length > 0 ||
    value.labelIds.length > 0 ||
    value.assigneeIds.length > 0 ||
    value.dueFilter !== null
  );
}

/** Count of active filter facets (each facet counts once), for the badge. */
export function activeFilterCount(value: BoardFilterValue): number {
  return (
    (value.q.trim().length > 0 ? 1 : 0) +
    value.labelIds.length +
    value.assigneeIds.length +
    (value.dueFilter !== null ? 1 : 0)
  );
}

const DUE_OPTIONS: Array<{ value: DueFilter; label: string }> = [
  { value: "overdue", label: "Overdue" },
  { value: "due_soon", label: "Due soon" },
  { value: "has_due_date", label: "Has due date" },
  { value: "no_due_date", label: "No due date" },
  { value: "completed", label: "Completed" },
];

function toggle(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id];
}

/** Board filter bar: keyword, labels, assignees and due-date status. */
export default function FilterBar({
  value,
  onChange,
  onClear,
  labels,
  members,
  summary,
}: {
  value: BoardFilterValue;
  onChange: (next: BoardFilterValue) => void;
  onClear: () => void;
  labels: LabelDto[];
  members: BoardMember[];
  summary: BoardFilterSummary | null;
}): JSX.Element {
  const active = isFilterActive(value);
  const activeCount = activeFilterCount(value);
  const colorblind = useColorblindMode();

  return (
    <section
      data-testid="board-filter-bar"
      className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-slate-200"
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          data-testid="board-search-input"
          className={`${inputClass} w-56`}
          placeholder="Search cards"
          value={value.q}
          onChange={(event) => onChange({ ...value, q: event.target.value })}
          aria-label="Search cards"
        />
        <select
          className={`${inputClass} w-40`}
          value={value.dueFilter ?? ""}
          onChange={(event) =>
            onChange({ ...value, dueFilter: (event.target.value || null) as DueFilter | null })
          }
          aria-label="Due date filter"
        >
          <option value="">Any due date</option>
          {DUE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={onClear}
          disabled={!active}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-40"
        >
          Clear filters
        </button>
        {activeCount > 0 ? (
          <span
            data-testid="filter-active-count"
            className="rounded-full bg-slate-900 px-2 py-0.5 text-xs font-semibold text-white"
            aria-label={`${activeCount} active filters`}
          >
            {activeCount}
          </span>
        ) : null}

        <span className="ml-auto text-xs text-slate-500" role="status">
          {summary
            ? `Showing ${summary.matchedCards} of ${summary.totalCards} cards`
            : "Loading cards…"}
        </span>
      </div>

      {/* Deferral note: `completed` maps to archived cards until a dedicated
          Card.dueComplete field lands (tracked as a future migration). */}
      <p className="mt-1 text-[11px] text-slate-400">
        “Completed” currently matches archived cards; a dedicated due-complete field is deferred.
      </p>

      {labels.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium text-slate-400">Labels</span>
          {labels.map((label) => {
            const selected = value.labelIds.includes(label.id);
            return (
              <button
                key={label.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onChange({ ...value, labelIds: toggle(value.labelIds, label.id) })}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition ${
                  selected
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 text-slate-600 hover:bg-slate-50"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`${
                    colorblind
                      ? `h-3 w-3 rounded-sm ring-1 ring-slate-900/30 ${labelPatternClass(label.color)}`
                      : "h-2.5 w-2.5 rounded-full"
                  } ${labelColorClass(label.color)}`}
                />
                {label.name}
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-xs font-medium text-slate-400">Assignees</span>
        <button
          type="button"
          data-testid="filter-assignee-unassigned"
          aria-pressed={value.assigneeIds.includes(UNASSIGNED_ASSIGNEE)}
          onClick={() =>
            onChange({ ...value, assigneeIds: toggle(value.assigneeIds, UNASSIGNED_ASSIGNEE) })
          }
          className={`rounded-full border px-2 py-0.5 text-xs italic transition ${
            value.assigneeIds.includes(UNASSIGNED_ASSIGNEE)
              ? "border-slate-900 bg-slate-900 text-white"
              : "border-slate-300 text-slate-600 hover:bg-slate-50"
          }`}
        >
          Unassigned
        </button>
        {members.map((member) => {
          const selected = value.assigneeIds.includes(member.userId);
          return (
            <button
              key={member.id}
              type="button"
              aria-pressed={selected}
              onClick={() =>
                onChange({ ...value, assigneeIds: toggle(value.assigneeIds, member.userId) })
              }
              className={`rounded-full border px-2 py-0.5 text-xs transition ${
                selected
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 text-slate-600 hover:bg-slate-50"
              }`}
            >
              {member.name ?? member.email}
            </button>
          );
        })}
      </div>

      {active ? (
        <p className="mt-2 text-xs text-slate-400">
          Filters are active. Drag-and-drop still reorders relative to the visible cards.
        </p>
      ) : null}
    </section>
  );
}

const inputClass =
  "rounded-lg border-0 bg-slate-50 px-3 py-2 text-sm ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-slate-400 focus:outline-none";
