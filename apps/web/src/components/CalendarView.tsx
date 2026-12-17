import { useMemo, useState } from "react";
import type { CardDto, ListWithCards } from "@cardsystem/shared";

/**
 * Calendar view.
 *
 * Cards are plotted by their `dueDate` (UTC day) from the *filtered* board
 * snapshot, so active board filters apply to the calendar too. Undated cards
 * are listed separately and can be scheduled in one click. Rescheduling uses
 * native HTML5 drag-and-drop for chips; it is disabled (read-only) for roles
 * without write access.
 */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function startOfDayUtc(date: Date): Date {
  return new Date(`${dayKey(date)}T00:00:00.000Z`);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

/** Sunday that starts the week containing `date`. */
function startOfWeek(date: Date): Date {
  const day = startOfDayUtc(date);
  return addDays(day, -day.getUTCDay());
}

function cardDayKey(card: CardDto): string | null {
  return card.dueDate ? card.dueDate.slice(0, 10) : null;
}

export default function CalendarView({
  lists,
  canEdit,
  onOpenCard,
  onReschedule,
}: {
  lists: ListWithCards[];
  canEdit: boolean;
  onOpenCard: (cardId: string) => void;
  onReschedule: (cardId: string, dueDate: string | null) => void;
}): JSX.Element {
  const [cursor, setCursor] = useState<Date>(() => startOfDayUtc(new Date()));
  const [mode, setMode] = useState<"month" | "week">("month");
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const cards = useMemo(() => lists.flatMap((list) => list.cards), [lists]);

  const cardsByDay = useMemo(() => {
    const map = new Map<string, CardDto[]>();
    for (const card of cards) {
      const key = cardDayKey(card);
      if (!key) continue;
      const existing = map.get(key) ?? [];
      existing.push(card);
      map.set(key, existing);
    }
    return map;
  }, [cards]);

  const undated = useMemo(() => cards.filter((card) => card.dueDate === null), [cards]);

  const days = useMemo(() => {
    if (mode === "week") {
      const start = startOfWeek(cursor);
      return Array.from({ length: 7 }, (_, index) => addDays(start, index));
    }
    const first = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 1));
    const gridStart = startOfWeek(first);
    return Array.from({ length: 42 }, (_, index) => addDays(gridStart, index));
  }, [cursor, mode]);

  const todayKey = dayKey(new Date());
  const monthLabel = new Date(
    Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 1),
  ).toLocaleString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });

  function shift(direction: -1 | 1): void {
    setCursor((current) => {
      if (mode === "week") return addDays(current, direction * 7);
      return new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + direction, 1));
    });
  }

  return (
    <section className="flex flex-col gap-3" data-testid="calendar-view">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-semibold" data-testid="calendar-month">
          {monthLabel}
        </h3>
        <div className="flex items-center gap-1">
          <button type="button" data-testid="calendar-prev" onClick={() => shift(-1)} className={navClass}>
            ‹
          </button>
          <button
            type="button"
            data-testid="calendar-today"
            onClick={() => setCursor(startOfDayUtc(new Date()))}
            className={navClass}
          >
            Today
          </button>
          <button type="button" data-testid="calendar-next" onClick={() => shift(1)} className={navClass}>
            ›
          </button>
        </div>
        <div className="ml-auto flex items-center gap-1 rounded-lg bg-slate-100 p-1 text-xs">
          {(["month", "week"] as const).map((value) => (
            <button
              key={value}
              type="button"
              data-testid={`calendar-mode-${value}`}
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
              className={`rounded-md px-2 py-1 font-medium transition ${
                mode === value ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
              }`}
            >
              {value === "month" ? "Month" : "Week"}
            </button>
          ))}
        </div>
        <span className="text-xs text-slate-400" data-testid="calendar-undated-count">
          {undated.length} undated
        </span>
      </div>

      <div className="overflow-x-auto">
        <div className="min-w-[42rem]">
          <div className="grid grid-cols-7 gap-1 pb-1">
            {WEEKDAYS.map((label) => (
              <div key={label} className="px-1 text-xs font-medium uppercase text-slate-400">
                {label}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {days.map((day) => {
              const key = dayKey(day);
              const dayCards = cardsByDay.get(key) ?? [];
              const inMonth = mode === "week" || day.getUTCMonth() === cursor.getUTCMonth();
              const isToday = key === todayKey;

              return (
                <div
                  key={key}
                  data-testid="calendar-day"
                  data-day={key}
                  onDragOver={(event) => {
                    if (!canEdit || !dragging) return;
                    event.preventDefault();
                    setDropTarget(key);
                  }}
                  onDragLeave={() => setDropTarget((current) => (current === key ? null : current))}
                  onDrop={(event) => {
                    event.preventDefault();
                    const cardId = dragging;
                    setDragging(null);
                    setDropTarget(null);
                    if (!canEdit || !cardId) return;
                    onReschedule(cardId, `${key}T00:00:00.000Z`);
                  }}
                  className={`min-h-28 rounded-lg p-1 ring-1 transition ${
                    dropTarget === key ? "bg-sky-50 ring-sky-300" : "bg-white ring-slate-200"
                  } ${inMonth ? "" : "opacity-60"}`}
                >
                  <div className="mb-1 flex items-center justify-between px-1">
                    <span
                      className={`text-xs ${
                        isToday ? "rounded bg-slate-900 px-1 font-semibold text-white" : "text-slate-500"
                      }`}
                    >
                      {day.getUTCDate()}
                    </span>
                    {dayCards.length > 0 ? (
                      <span className="text-xs text-slate-400">{dayCards.length}</span>
                    ) : null}
                  </div>

                  <ul className="flex flex-col gap-1">
                    {dayCards.map((card) => {
                      const overdue = key < todayKey;
                      return (
                        <li key={card.id}>
                          <button
                            type="button"
                            data-testid="calendar-card"
                            data-card-id={card.id}
                            data-card-title={card.title}
                            draggable={canEdit}
                            onDragStart={() => setDragging(card.id)}
                            onDragEnd={() => {
                              setDragging(null);
                              setDropTarget(null);
                            }}
                            onClick={() => onOpenCard(card.id)}
                            title={card.title}
                            className={`w-full truncate rounded px-1.5 py-1 text-left text-xs ring-1 transition ${
                              overdue
                                ? "bg-red-50 text-red-700 ring-red-200"
                                : "bg-slate-50 text-slate-700 ring-slate-200"
                            } ${canEdit ? "cursor-grab" : ""}`}
                          >
                            {card.title}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
        <h4 className="mb-2 text-sm font-semibold text-slate-600">
          Undated cards ({undated.length})
        </h4>
        {undated.length === 0 ? (
          <p className="text-xs text-slate-400">Every visible card has a due date.</p>
        ) : (
          <ul className="flex flex-wrap gap-1" data-testid="calendar-undated">
            {undated.map((card) => (
              <li key={card.id} className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="calendar-undated-card"
                  data-card-id={card.id}
                  onClick={() => onOpenCard(card.id)}
                  className="rounded-full bg-slate-50 px-2 py-0.5 text-xs text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                >
                  {card.title}
                </button>
                {canEdit ? (
                  <button
                    type="button"
                    data-testid="calendar-schedule-today"
                    onClick={() => onReschedule(card.id, `${todayKey}T00:00:00.000Z`)}
                    className="text-xs text-sky-700 hover:underline"
                  >
                    today
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

const navClass =
  "rounded-lg border border-slate-300 px-2 py-1 text-sm font-medium text-slate-600 transition hover:bg-slate-50";
