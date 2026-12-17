import { useEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { CardDto, ListWithCards } from "@cardsystem/shared";

/**
 * Horizontal timeline (Gantt-style) view.
 *
 * Cards are plotted across `startDate`..`dueDate` from the *filtered* board
 * snapshot. A card with only one date renders as a single-day span, and cards
 * with no dates are surfaced in the unscheduled panel. Bars can be dragged to
 * shift the whole span or dragged by their edges to resize it, when the caller
 * has write access; every change is applied optimistically by the parent and
 * rolled back there if the API rejects it.
 */

const DAY_MS = 86_400_000;

const ZOOM = {
  month: { visibleDays: 30, dayWidth: 26, label: "Month" },
  week: { visibleDays: 14, dayWidth: 56, label: "Week" },
  day: { visibleDays: 7, dayWidth: 112, label: "Day" },
} as const;

type Zoom = keyof typeof ZOOM;

export interface TimelinePatch {
  startDate?: string | null;
  dueDate?: string | null;
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function dayStartUtc(date: Date): Date {
  return new Date(`${dayKey(date)}T00:00:00.000Z`);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

function isoOfDay(key: string): string {
  return `${key}T00:00:00.000Z`;
}

function shiftIso(iso: string, days: number): string {
  return isoOfDay(dayKey(addDays(new Date(iso), days)));
}

function spanOf(card: CardDto): { start: string; end: string } | null {
  const start = card.startDate ?? card.dueDate;
  const end = card.dueDate ?? card.startDate;
  if (!start || !end) return null;
  return start <= end ? { start, end } : { start: end, end: start };
}

interface DragState {
  cardId: string;
  mode: "move" | "start" | "due";
  originX: number;
  originStart: string | null;
  originDue: string | null;
  previewStart: string | null;
  previewDue: string | null;
  moved: boolean;
}

export default function TimelineView({
  lists,
  canEdit,
  onOpenCard,
  onReschedule,
}: {
  lists: ListWithCards[];
  canEdit: boolean;
  onOpenCard: (cardId: string) => void;
  onReschedule: (cardId: string, patch: TimelinePatch) => void;
}): JSX.Element {
  const [zoom, setZoom] = useState<Zoom>("week");
  const [windowStart, setWindowStart] = useState<Date>(() => dayStartUtc(new Date()));
  const [drag, setDrag] = useState<DragState | null>(null);

  const { visibleDays, dayWidth } = ZOOM[zoom];
  const days = useMemo(
    () => Array.from({ length: visibleDays }, (_, index) => addDays(windowStart, index)),
    [windowStart, visibleDays],
  );

  const cards = useMemo(() => lists.flatMap((list) => list.cards), [lists]);
  const unscheduled = useMemo(
    () => cards.filter((card) => !card.startDate && !card.dueDate),
    [cards],
  );
  const scheduled = useMemo(
    () =>
      cards
        .filter((card) => card.startDate || card.dueDate)
        .sort((a, b) => {
          const aStart = a.startDate ?? a.dueDate ?? "";
          const bStart = b.startDate ?? b.dueDate ?? "";
          return aStart < bStart ? -1 : aStart > bStart ? 1 : 0;
        }),
    [cards],
  );

  const todayKey = dayKey(new Date());
  const windowEnd = addDays(windowStart, visibleDays - 1);
  const windowLabel = `${dayKey(windowStart)} → ${dayKey(windowEnd)}`;

  function dayOffset(iso: string): number {
    return Math.round((dayStartUtc(new Date(iso)).getTime() - windowStart.getTime()) / DAY_MS);
  }

  function shiftWindow(direction: -1 | 1): void {
    setWindowStart((current) => addDays(current, direction * visibleDays));
  }

  // Pointer-driven shift/resize; listeners live on window so the drag survives
  // leaving the bar.
  useEffect(() => {
    if (!drag) return;

    function onMove(event: PointerEvent): void {
      const deltaDays = Math.round((event.clientX - drag!.originX) / dayWidth);
      if (deltaDays === 0 && !drag!.moved) return;

      const base = {
        previewStart: drag!.originStart,
        previewDue: drag!.originDue,
        moved: true,
      };

      if (drag!.mode === "move") {
        setDrag({
          ...drag!,
          ...base,
          previewStart: drag!.originStart ? shiftIso(drag!.originStart, deltaDays) : null,
          previewDue: drag!.originDue ? shiftIso(drag!.originDue, deltaDays) : null,
        });
        return;
      }

      if (drag!.mode === "start" && drag!.originStart) {
        const candidate = shiftIso(drag!.originStart, deltaDays);
        if (drag!.originDue && candidate > drag!.originDue) return;
        setDrag({ ...drag!, ...base, previewStart: candidate });
        return;
      }

      if (drag!.mode === "due" && drag!.originDue) {
        const candidate = shiftIso(drag!.originDue, deltaDays);
        if (drag!.originStart && candidate < drag!.originStart) return;
        setDrag({ ...drag!, ...base, previewDue: candidate });
      }
    }

    function onUp(): void {
      const current = drag;
      setDrag(null);
      if (!current || !current.moved) return;

      if (current.mode === "move") {
        onReschedule(current.cardId, {
          ...(current.originStart ? { startDate: current.previewStart } : {}),
          ...(current.originDue ? { dueDate: current.previewDue } : {}),
        });
        return;
      }
      if (current.mode === "start") {
        onReschedule(current.cardId, { startDate: current.previewStart });
        return;
      }
      onReschedule(current.cardId, { dueDate: current.previewDue });
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [drag, dayWidth, onReschedule]);

  function beginDrag(
    event: ReactPointerEvent<HTMLElement>,
    card: CardDto,
    mode: DragState["mode"],
  ): void {
    if (!canEdit) return;
    event.preventDefault();
    setDrag({
      cardId: card.id,
      mode,
      originX: event.clientX,
      originStart: card.startDate,
      originDue: card.dueDate,
      previewStart: card.startDate,
      previewDue: card.dueDate,
      moved: false,
    });
  }

  const chartWidth = visibleDays * dayWidth;

  return (
    <section className="flex flex-col gap-3" data-testid="timeline-view">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-slate-600" data-testid="timeline-window">
          {windowLabel}
        </h3>
        <div className="flex items-center gap-1">
          <button type="button" data-testid="timeline-prev" onClick={() => shiftWindow(-1)} className={navClass}>
            ‹
          </button>
          <button
            type="button"
            data-testid="timeline-today"
            onClick={() => setWindowStart(dayStartUtc(new Date()))}
            className={navClass}
          >
            Today
          </button>
          <button type="button" data-testid="timeline-next" onClick={() => shiftWindow(1)} className={navClass}>
            ›
          </button>
        </div>
        <div className="ml-auto flex items-center gap-1 rounded-lg bg-slate-100 p-1 text-xs">
          {(Object.keys(ZOOM) as Zoom[]).map((value) => (
            <button
              key={value}
              type="button"
              data-testid={`timeline-zoom-${value}`}
              aria-pressed={zoom === value}
              onClick={() => setZoom(value)}
              className={`rounded-md px-2 py-1 font-medium transition ${
                zoom === value ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
              }`}
            >
              {ZOOM[value].label}
            </button>
          ))}
        </div>
        <span className="text-xs text-slate-400" data-testid="timeline-unscheduled-count">
          {unscheduled.length} unscheduled
        </span>
      </div>

      <div className="overflow-x-auto rounded-xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
        <div style={{ width: chartWidth + 160 }}>
          <div className="flex">
            <div className="w-40 shrink-0" />
            <div className="relative flex" style={{ width: chartWidth }}>
              {days.map((day) => {
                const key = dayKey(day);
                return (
                  <div
                    key={key}
                    data-testid="timeline-day"
                    data-day={key}
                    onDoubleClick={() => canEdit && undefined}
                    className={`border-l border-slate-100 px-1 pb-1 text-[10px] ${
                      key === todayKey ? "bg-sky-50 font-semibold text-sky-800" : "text-slate-400"
                    }`}
                    style={{ width: dayWidth }}
                  >
                    {zoom === "day" ? key.slice(5) : day.getUTCDate()}
                  </div>
                );
              })}
            </div>
          </div>

          {scheduled.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              No scheduled cards in this window.
            </p>
          ) : (
            <ul className="flex flex-col">
              {scheduled.map((card) => {
                const base = spanOf(card);
                if (!base) return null;
                const current =
                  drag && drag.cardId === card.id
                    ? {
                        start: drag.previewStart ?? drag.previewDue ?? base.start,
                        end: drag.previewDue ?? drag.previewStart ?? base.end,
                      }
                    : base;

                const startOffset = dayOffset(current.start);
                const endOffset = dayOffset(current.end);
                const left = startOffset * dayWidth;
                const width = Math.max(dayWidth, (endOffset - startOffset + 1) * dayWidth - 4);
                const overdue = dayKey(new Date(current.end)) < todayKey;

                return (
                  <li key={card.id} className="flex items-center border-t border-slate-100">
                    <button
                      type="button"
                      data-testid="timeline-row-label"
                      onClick={() => onOpenCard(card.id)}
                      className="w-40 shrink-0 truncate px-1 py-2 text-left text-xs text-slate-700 hover:text-slate-900"
                      title={card.title}
                    >
                      {card.title}
                    </button>
                    <div className="relative h-9" style={{ width: chartWidth }}>
                      <div
                        data-testid="timeline-bar"
                        data-card-id={card.id}
                        data-card-title={card.title}
                        onPointerDown={(event) => beginDrag(event, card, "move")}
                        onClick={() => {
                          if (!drag) onOpenCard(card.id);
                        }}
                        className={`absolute top-2 flex h-5 items-center rounded-full px-2 text-[10px] ring-1 ${
                          overdue
                            ? "bg-red-100 text-red-700 ring-red-300"
                            : "bg-sky-100 text-sky-800 ring-sky-300"
                        } ${canEdit ? "cursor-grab" : "cursor-pointer"}`}
                        style={{ left, width }}
                        title={`${card.title} (${current.start.slice(0, 10)} → ${current.end.slice(0, 10)})`}
                      >
                        {canEdit ? (
                          <span
                            data-testid="timeline-resize-start"
                            onPointerDown={(event) => {
                              event.stopPropagation();
                              beginDrag(event, card, "start");
                            }}
                            className="absolute -left-1 top-0 h-5 w-2 cursor-ew-resize rounded-l-full bg-sky-400/60"
                          />
                        ) : null}
                        <span className="truncate">{zoom === "day" ? card.title : ""}</span>
                        {canEdit ? (
                          <span
                            data-testid="timeline-resize-due"
                            onPointerDown={(event) => {
                              event.stopPropagation();
                              beginDrag(event, card, "due");
                            }}
                            className="absolute -right-1 top-0 h-5 w-2 cursor-ew-resize rounded-r-full bg-sky-400/60"
                          />
                        ) : null}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <div className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
        <h4 className="mb-2 text-sm font-semibold text-slate-600">
          Unscheduled cards ({unscheduled.length})
        </h4>
        {unscheduled.length === 0 ? (
          <p className="text-xs text-slate-400">Every visible card has a date.</p>
        ) : (
          <ul className="flex flex-wrap gap-1" data-testid="timeline-unscheduled">
            {unscheduled.map((card) => (
              <li key={card.id} className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="timeline-unscheduled-card"
                  data-card-id={card.id}
                  onClick={() => onOpenCard(card.id)}
                  className="rounded-full bg-slate-50 px-2 py-0.5 text-xs text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100"
                >
                  {card.title}
                </button>
                {canEdit ? (
                  <button
                    type="button"
                    data-testid="timeline-schedule-today"
                    onClick={() => onReschedule(card.id, { dueDate: isoOfDay(todayKey) })}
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
