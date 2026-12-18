import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import {
  BOARD_BROADCAST_EVENTS,
  CARD_DETAIL_EVENTS,
  SOCKET_EVENTS,
  type ActivityItemDto,
  type ArchivedBoardResponse,
  type BoardJoinAck,
  type BoardPresencePayload,
  type ListSortKey,
  type PresenceViewer,
  type SocketErrorPayload,
} from "@cardsystem/shared";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { BoardDetailResponse, CardDto, ListWithCards } from "@cardsystem/shared";
import {
  archiveList,
  copyList,
  createCard,
  createList,
  deleteCardPermanent,
  deleteListPermanent,
  getBoard,
  listArchived,
  listBoardActivity,
  moveAllCards,
  moveCard,
  moveList,
  sortListCards,
  updateBoardTheme,
  updateCard,
  updateList,
} from "../lib/api";
import { describeApiError } from "../lib/errors";
import { createBoardSocket } from "../lib/socket";
import { labelColorClass, labelPatternClass } from "../lib/labelColors";
import { setColorblindMode, setDensityMode, useColorblindMode, useDensityMode } from "../lib/colorblind";
import {
  BOARD_THEMES,
  DEFAULT_BOARD_THEME,
  resolveBoardTheme,
  type BoardTheme,
} from "../lib/boardThemes";
import CardModal, { dueStatus } from "./CardModal";
import { progress } from "./CardChecklists";
import ActivityFeed from "./ActivityFeed";
import AutomationsPanel from "./AutomationsPanel";
import FilterBar, { EMPTY_BOARD_FILTER, type BoardFilterValue } from "./FilterBar";
import CalendarView from "./CalendarView";
import TimelineView, { type TimelinePatch } from "./TimelineView";

/**
 * Collision detection for the board.
 *
 * `closestCorners` alone resolves to the tall list column droppable when a card
 * is dropped near the top of a column (the column's corners are nearest), so a
 * card-to-card drop would be read as a drop on the column. Prefer whatever is
 * directly under the pointer - the card first, then the column - and fall back
 * to nearest-by-corners for keyboard drags (which have no pointer).
 */
const boardCollisionDetection: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  if (within.length > 0) {
    const card = within.find((collision) => String(collision.id).startsWith("card:"));
    return card ? [card] : within;
  }
  return closestCorners(args);
};

type DragData =
  | { type: "list"; listId: string }
  | { type: "card"; cardId: string; listId: string };

/** Types derived from the sortable hook so we avoid depending on internals. */
type SortableAttributes = ReturnType<typeof useSortable>["attributes"];
type SortableListeners = ReturnType<typeof useSortable>["listeners"];

type ActiveDrag =
  | { type: "list"; listId: string; label: string }
  | { type: "card"; cardId: string; listId: string; label: string };

interface CardMoveIntent {
  cardId: string;
  fromListId: string;
  targetListId: string;
  overCardId: string | null;
  movingDown: boolean;
}

/**
 * Board view: horizontal columns of lists, each holding cards.
 *
 * Reordering uses @dnd-kit with optimistic updates; the API computes a new
 * fractional rank for the moved row only. Drag is disabled for VIEWER role, and
 * any failed mutation rolls the UI back to the last known-good snapshot.
 */
export default function BoardView({
  boardId,
  currentUserId,
  initialCardId = null,
  onInitialCardConsumed,
  onBack,
}: {
  boardId: string;
  currentUserId: string;
  initialCardId?: string | null;
  onInitialCardConsumed?: () => void;
  onBack: () => void;
}): JSX.Element {
  const [data, setData] = useState<BoardDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openCardId, setOpenCardId] = useState<string | null>(null);
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);
  const [mutating, setMutating] = useState(false);
  const [live, setLive] = useState(false);
  const [viewers, setViewers] = useState<PresenceViewer[]>([]);
  const [liveTick, setLiveTick] = useState(0);
  const [showActivity, setShowActivity] = useState(false);
  const [boardActivity, setBoardActivity] = useState<ActivityItemDto[]>([]);
  const [view, setView] = useState<"board" | "calendar" | "timeline">("board");
  const colorblind = useColorblindMode();
  const densityMode = useDensityMode();
  const roomy = densityMode === "comfortable";
  // Board theme: seeded from the board snapshot, edited locally for instant
  // preview, then persisted via PATCH /api/boards/:id/theme.
  const [themeId, setThemeId] = useState<string>(DEFAULT_BOARD_THEME);
  const [customAccent, setCustomAccent] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setThemeId(data.board.theme);
    setCustomAccent(data.board.customAccentHex ?? null);
  }, [data]);

  const theme: BoardTheme = resolveBoardTheme(themeId, customAccent);

  // Archived drawer: archived lists + cards, restorable (edit) or purged (admin).
  const [showArchived, setShowArchived] = useState(false);
  const [archived, setArchived] = useState<ArchivedBoardResponse | null>(null);
  const [openListMenuId, setOpenListMenuId] = useState<string | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showAutomations, setShowAutomations] = useState(false);
  const [showBoardMenu, setShowBoardMenu] = useState(false);

  const reloadArchived = useCallback(async () => {
    try {
      setArchived(await listArchived(boardId));
    } catch (err) {
      setError(describeApiError(err));
    }
  }, [boardId]);

  useEffect(() => {
    if (showArchived) void reloadArchived();
  }, [showArchived, reloadArchived, liveTick]);

  // Filter state is debounced so typing in the search box does not fire a
  // request per keystroke, while select/chip changes settle almost instantly.
  const [filter, setFilter] = useState<BoardFilterValue>(EMPTY_BOARD_FILTER);
  const [appliedFilter, setAppliedFilter] = useState<BoardFilterValue>(EMPTY_BOARD_FILTER);

  useEffect(() => {
    const timer = setTimeout(() => setAppliedFilter(filter), 250);
    return () => clearTimeout(timer);
  }, [filter]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const reload = useCallback(async () => {
    try {
      setData(
        await getBoard(boardId, {
          q: appliedFilter.q.trim() || undefined,
          labelIds: appliedFilter.labelIds,
          assigneeIds: appliedFilter.assigneeIds,
          dueFilter: appliedFilter.dueFilter,
        }),
      );
    } catch (err) {
      setError(describeApiError(err));
    }
  }, [boardId, appliedFilter]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Live board updates: join the board room, reconcile on broadcasts.
  const mutatingRef = useRef(false);
  const reloadRef = useRef(reload);
  const onBackRef = useRef(onBack);
  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);
  useEffect(() => {
    mutatingRef.current = mutating;
  }, [mutating]);
  useEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);

  useEffect(() => {
    const socket = createBoardSocket();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let connectedBefore = false;

    // Coalesce bursts and never clobber an in-flight local optimistic update.
    const scheduleReload = (): void => {
      if (mutatingRef.current || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        if (!mutatingRef.current) void reloadRef.current();
      }, 150);
    };

    socket.on("connect", () => {
      setLive(true);
      // On a reconnect, re-join and pull a fresh snapshot so events missed
      // while disconnected are reconciled (no manual page reload needed).
      if (connectedBefore) void reloadRef.current();
      connectedBefore = true;
      socket.emit(SOCKET_EVENTS.boardJoin, { boardId }, (ack: BoardJoinAck) => {
        if (ack?.ok) setViewers(ack.presence ?? []);
        else setError("Live updates are unavailable for this board.");
      });
    });
    socket.on("disconnect", () => {
      setLive(false);
      setViewers([]);
    });
    socket.on(SOCKET_EVENTS.boardError, (payload: SocketErrorPayload) => {
      if (payload.code === "forbidden" || payload.code === "board_not_found") {
        setError(payload.message);
      }
      if (payload.code === "session_expired" || payload.code === "unauthenticated") {
        setLive(false);
        setViewers([]);
      }
    });
    socket.on(SOCKET_EVENTS.boardPresenceUpdated, (payload: BoardPresencePayload) => {
      setViewers(payload.viewers);
    });
    socket.on(SOCKET_EVENTS.boardRemoved, () => {
      setError("Your access to this board was removed.");
      setLive(false);
      setViewers([]);
      onBackRef.current();
    });

    // Comment/activity events change card detail (and the activity feed) but
    // not the board snapshot, so they bump a refresh tick instead of reloading.
    const bumpTick = (): void => setLiveTick((value) => value + 1);
    for (const event of CARD_DETAIL_EVENTS) socket.on(event, bumpTick);

    for (const event of BOARD_BROADCAST_EVENTS) socket.on(event, scheduleReload);

    return () => {
      if (timer !== null) clearTimeout(timer);
      for (const event of BOARD_BROADCAST_EVENTS) socket.off(event, scheduleReload);
      for (const event of CARD_DETAIL_EVENTS) socket.off(event, bumpTick);
      socket.emit(SOCKET_EVENTS.boardLeave, { boardId });
      socket.disconnect();
    };
  }, [boardId]);

  /** Optimistic mutation: apply locally, call the API, roll back on failure. */
  const mutate = useCallback(
    async (optimistic: BoardDetailResponse, action: () => Promise<unknown>) => {
      const previous = data;
      setData(optimistic);
      setMutating(true);
      setError(null);
      try {
        await action();
        await reload();
      } catch (err) {
        setData(previous ?? null);
        setError(describeApiError(err));
      } finally {
        setMutating(false);
      }
    },
    [data, reload],
  );

  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      setError(null);
      setMutating(true);
      try {
        await action();
        await reload();
      } catch (err) {
        setError(describeApiError(err));
      } finally {
        setMutating(false);
      }
    },
    [reload],
  );

  // Apply an archived-item action, then refresh both the board and the drawer.
  const applyArchived = useCallback(
    async (action: () => Promise<unknown>) => {
      await run(action);
      await reloadArchived();
    },
    [run, reloadArchived],
  );

  const canEdit = data !== null && data.board.role !== "VIEWER";
  const canModerate = data !== null && data.board.role === "ADMIN";
  // Theme editing matches the API's board authz: a board ADMIN, or a workspace
  // OWNER/ADMIN, without requiring a direct board ADMIN membership.
  const canManageTheme =
    canModerate ||
    data?.callerWorkspaceRole === "OWNER" ||
    data?.callerWorkspaceRole === "ADMIN";
  const canDrag = canEdit && !mutating;

  // Close the list actions menu when clicking outside of it.
  useEffect(() => {
    if (!openListMenuId) return;
    function onPointerDown(event: MouseEvent): void {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest('[data-testid="list-menu"]') ||
        target?.closest('[data-testid="list-menu-toggle"]')
      ) {
        return;
      }
      setOpenListMenuId(null);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [openListMenuId]);

  // Global board keyboard shortcuts. They never fire while the user is typing
  // in an input, textarea, select or contenteditable element.
  useEffect(() => {
    function isTypingTarget(target: EventTarget | null): boolean {
      const element = target as HTMLElement | null;
      if (!element) return false;
      const tag = element.tagName?.toLowerCase();
      return (
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        element.isContentEditable === true
      );
    }

    function focusSearch(): void {
      const input = document.querySelector<HTMLInputElement>('[data-testid="board-search-input"]');
      input?.focus();
      input?.select();
    }

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        const element = event.target as HTMLElement | null;
        if (element?.dataset?.testid === "board-search-input") {
          setFilter((current) => ({ ...current, q: "" }));
          return;
        }
        if (openCardId) {
          setOpenCardId(null);
          return;
        }
        if (showShortcuts) {
          setShowShortcuts(false);
          return;
        }
        if (openListMenuId) {
          setOpenListMenuId(null);
          return;
        }
        if (showBoardMenu) {
          setShowBoardMenu(false);
          return;
        }
        if (showAutomations) {
          setShowAutomations(false);
          return;
        }
        if (showArchived) {
          setShowArchived(false);
        }
        return;
      }

      if (isTypingTarget(event.target)) return;

      if (event.key === "/" || event.key === "f") {
        event.preventDefault();
        focusSearch();
        return;
      }
      if (event.key === "n" && canEdit) {
        const input = document.querySelector<HTMLInputElement>('[data-testid^="add-card-input-"]');
        if (input) {
          event.preventDefault();
          input.focus();
        }
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setShowShortcuts((value) => !value);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openCardId, openListMenuId, showArchived, showAutomations, showBoardMenu, showShortcuts, canEdit]);

  /**
   * Calendar/timeline reschedule: optimistically move the card's span, then
   * persist via the existing PATCH endpoint (which audits, logs activity and
   * broadcasts) and roll back automatically if it fails.
   */
  const rescheduleCard = useCallback(
    async (cardId: string, patch: TimelinePatch) => {
      if (!data) return;
      const optimistic: BoardDetailResponse = {
        ...data,
        lists: data.lists.map((list) => ({
          ...list,
          cards: list.cards.map((card) =>
            card.id === cardId
              ? {
                  ...card,
                  ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
                  ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
                }
              : card,
          ),
        })),
      };
      await mutate(optimistic, () => updateCard(cardId, patch));
    },
    [data, mutate],
  );

  // Board activity feed: fetched while the panel is open and on live ticks.
  useEffect(() => {
    if (!showActivity) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await listBoardActivity(boardId);
        if (!cancelled) setBoardActivity(res.activity);
      } catch (err) {
        if (!cancelled) setError(describeApiError(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showActivity, liveTick, boardId]);

  function onDragStart(event: DragStartEvent): void {
    const dragData = event.active.data.current as DragData | undefined;
    if (!dragData || !data) return;

    if (dragData.type === "list") {
      const list = data.lists.find((l) => l.id === dragData.listId);
      if (list) setActiveDrag({ type: "list", listId: list.id, label: list.name });
    } else {
      const list = data.lists.find((l) => l.id === dragData.listId);
      const card = list?.cards.find((c) => c.id === dragData.cardId);
      if (list && card) {
        setActiveDrag({ type: "card", cardId: card.id, listId: list.id, label: card.title });
      }
    }
  }

  async function onDragEnd(event: DragEndEvent): Promise<void> {
    setActiveDrag(null);
    const dragData = event.active.data.current as DragData | undefined;
    const overData = event.over?.data.current as DragData | undefined;
    if (!data || !dragData || !overData) return;

    if (dragData.type === "list") {
      if (overData.listId === dragData.listId) return;
      const fromIndex = data.lists.findIndex((l) => l.id === dragData.listId);
      const toIndex = data.lists.findIndex((l) => l.id === overData.listId);
      if (fromIndex === -1 || toIndex === -1) return;
      const movingDown = fromIndex < toIndex;

      const next = applyListMove(data, dragData.listId, overData.listId, movingDown);
      await mutate(next, () =>
        moveList(
          dragData.listId,
          movingDown ? { afterListId: overData.listId } : { beforeListId: overData.listId },
        ),
      );
      return;
    }

    // Card drag.
    const targetListId = overData.listId;
    if (!targetListId) return;
    const overCardId = overData.type === "card" ? overData.cardId : null;
    if (overCardId === dragData.cardId) return;

    const originList = data.lists.find((l) => l.id === dragData.listId);
    const originIndex = originList?.cards.findIndex((c) => c.id === dragData.cardId) ?? -1;
    const overIndexInOrigin =
      overCardId && originList ? originList.cards.findIndex((c) => c.id === overCardId) : -1;
    const movingDown =
      targetListId === dragData.listId &&
      originIndex !== -1 &&
      overIndexInOrigin !== -1 &&
      originIndex < overIndexInOrigin;

    const intent: CardMoveIntent = {
      cardId: dragData.cardId,
      fromListId: dragData.listId,
      targetListId,
      overCardId,
      movingDown,
    };

    const next = applyCardMove(data, intent);
    await mutate(next, () =>
      moveCard(intent.cardId, {
        targetListId: intent.targetListId,
        ...(intent.overCardId === null
          ? {}
          : intent.movingDown
            ? { afterCardId: intent.overCardId }
            : { beforeCardId: intent.overCardId }),
      }),
    );
  }

  const openCard =
    data?.lists.flatMap((list) => list.cards).find((card) => card.id === openCardId) ?? null;

  // Deep link from a notification: open the requested card once it is loaded.
  useEffect(() => {
    if (!initialCardId || !data) return;
    const present = data.lists.some((list) => list.cards.some((card) => card.id === initialCardId));
    if (!present) return;
    setOpenCardId(initialCardId);
    onInitialCardConsumed?.();
  }, [initialCardId, data, onInitialCardConsumed]);

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={
        {
          backgroundImage: `linear-gradient(135deg, ${theme.backdrop[0]}, ${theme.backdrop[1]}, ${theme.backdrop[2]})`,
          "--board-scroll-track": theme.scrollTrack,
          "--board-scroll-thumb": theme.scrollThumb,
          "--board-scroll-thumb-hover": theme.scrollThumbHover,
        } as CSSProperties
      }
    >
      {/* Row 1: navigation, title, view switch and the board menu. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pt-2 text-white">
        <button
          type="button"
          onClick={onBack}
          data-testid="back-to-dashboard"
          className="rounded px-1 text-sm font-medium text-white/80 transition hover:text-white"
        >
          ← Boards
        </button>
        <h2 className="text-base font-semibold" data-testid="board-name">
          {data ? data.board.name : "Loading board…"}
        </h2>
        {data ? (
          <span className="text-xs text-white/70" data-testid="board-connection">
            Role: {data.board.role ?? "workspace member"}
            {!canEdit ? " · read-only" : ""}
            {live ? " · live" : " · offline"}
          </span>
        ) : null}

        <div className="ml-auto flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-white/90 p-0.5 text-xs">
            {(["board", "calendar", "timeline"] as const).map((value) => (
              <button
                key={value}
                type="button"
                data-testid={`board-view-${value}`}
                aria-pressed={view === value}
                onClick={() => setView(value)}
                className={`rounded-md px-2.5 py-1 font-medium capitalize transition ${
                  view === value ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
                }`}
              >
                {value}
              </button>
            ))}
          </div>
          <div className="relative">
            <button
              type="button"
              data-testid="board-menu-toggle"
              aria-haspopup="menu"
              aria-expanded={showBoardMenu}
              onClick={() => setShowBoardMenu((value) => !value)}
              title="Board controls"
              className="rounded-lg border border-white/30 bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20"
            >
              ⋯ Menu
            </button>
            {showBoardMenu ? (
              <div
                data-testid="board-menu"
                role="menu"
                className="absolute right-0 z-30 mt-1 flex w-72 flex-col gap-2 rounded-lg bg-white p-3 text-sm text-slate-700 shadow-xl ring-1 ring-slate-200"
              >
                <button
                  type="button"
                  data-testid="colorblind-toggle"
                  aria-pressed={colorblind}
                  onClick={() => setColorblindMode(!colorblind)}
                  title="Overlay distinct patterns and text labels so label meaning never relies on colour alone"
                  className={`flex items-center gap-1.5 rounded-lg border-2 px-2.5 py-1.5 text-xs font-semibold transition ${
                    colorblind
                      ? "border-indigo-700 bg-indigo-600 text-white shadow-sm"
                      : "border-slate-400 bg-white text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-3 w-3 rounded-sm ${
                      colorblind ? "cb-pat-diag bg-indigo-300" : "border border-slate-400"
                    }`}
                  />
                  {colorblind ? "Pattern mode: on" : "Pattern mode: off"}
                </button>
                <button
                  type="button"
                  data-testid="density-toggle"
                  aria-pressed={roomy}
                  onClick={() => setDensityMode(roomy ? "compact" : "comfortable")}
                  title="Toggle compact and comfortable spacing"
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
                >
                  {roomy ? "Comfortable" : "Compact"}
                </button>
                <button
                  type="button"
                  data-testid="archived-toggle"
                  aria-pressed={showArchived}
                  onClick={() => setShowArchived((value) => !value)}
                  title="Show archived cards and lists"
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    showArchived
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-300 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  Archived
                </button>
                <button
                  type="button"
                  data-testid="automations-toggle"
                  aria-pressed={showAutomations}
                  onClick={() => setShowAutomations((value) => !value)}
                  title="Board automations"
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    showAutomations
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-300 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  Automations
                </button>
                <button
                  type="button"
                  data-testid="shortcuts-toggle"
                  aria-pressed={showShortcuts}
                  onClick={() => setShowShortcuts((value) => !value)}
                  title="Keyboard shortcuts"
                  aria-label="Keyboard shortcuts"
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
                >
                  Keyboard shortcuts (?)
                </button>
                <div className="flex gap-2">
                  <a
                    data-testid="board-export-json"
                    href={`/api/boards/${boardId}/export?format=json`}
                    download
                    className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-center text-xs font-medium text-slate-600 transition hover:bg-slate-50"
                  >
                    Export JSON
                  </a>
                  <a
                    data-testid="board-export-csv"
                    href={`/api/boards/${boardId}/export?format=csv`}
                    download
                    className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-center text-xs font-medium text-slate-600 transition hover:bg-slate-50"
                  >
                    Export CSV
                  </a>
                </div>
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-600">
                  <label htmlFor="board-theme-select" className="font-medium">
                    Theme
                  </label>
                  <select
                    id="board-theme-select"
                    data-testid="board-theme-select"
                    aria-label="Board theme"
                    value={themeId}
                    disabled={!canManageTheme}
                    onChange={(event) => {
                      const next = event.target.value;
                      setThemeId(next);
                      void run(() =>
                        updateBoardTheme(boardId, {
                          theme: next as BoardTheme["id"],
                          customAccentHex: customAccent,
                        }),
                      );
                    }}
                    className="rounded border-0 bg-transparent text-xs focus:outline-none disabled:opacity-60"
                  >
                    {BOARD_THEMES.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                  <span
                    aria-hidden="true"
                    className="h-3.5 w-3.5 rounded-full border border-slate-300"
                    style={{ backgroundColor: theme.accent }}
                  />
                  <label htmlFor="board-theme-accent" className="sr-only">
                    Custom accent colour
                  </label>
                  <input
                    id="board-theme-accent"
                    data-testid="board-theme-accent"
                    type="color"
                    aria-label="Custom accent colour"
                    value={customAccent ?? theme.accent}
                    disabled={!canManageTheme}
                    onChange={(event) => {
                      const hex = event.target.value;
                      setCustomAccent(hex);
                      void run(() =>
                        updateBoardTheme(boardId, {
                          theme: themeId as BoardTheme["id"],
                          customAccentHex: hex,
                        }),
                      );
                    }}
                    className="h-5 w-5 cursor-pointer rounded border border-slate-300 bg-transparent p-0 disabled:opacity-60"
                  />
                  {customAccent ? (
                    <button
                      type="button"
                      disabled={!canManageTheme}
                      onClick={() => {
                        setCustomAccent(null);
                        void run(() =>
                          updateBoardTheme(boardId, {
                            theme: themeId as BoardTheme["id"],
                            customAccentHex: null,
                          }),
                        );
                      }}
                      className="rounded px-1 text-slate-400 transition hover:text-slate-900 disabled:opacity-40"
                      aria-label="Reset accent to theme default"
                      title="Reset accent"
                    >
                      ✕
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Row 2: presence, activity and the collapsible filter bar. */}
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5" data-testid="board-presence">
        <span className="text-xs font-medium text-white/70">
          {viewers.length === 1 ? "1 viewer" : `${viewers.length} viewers`}
        </span>
        {viewers.map((viewer) => (
          <span
            key={viewer.userId}
            data-testid="presence-pill"
            className="inline-flex items-center gap-1 rounded-full bg-white/85 px-2 py-0.5 text-xs text-slate-700 ring-1 ring-white/40"
            title={viewer.role ?? undefined}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {viewer.name ?? "Someone"}
            {viewer.role ? <span className="text-slate-400">· {viewer.role}</span> : null}
          </span>
        ))}
        <button
          type="button"
          data-testid="activity-toggle"
          onClick={() => setShowActivity((value) => !value)}
          className="ml-auto rounded-lg border border-white/30 bg-white/10 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-white/20"
        >
          {showActivity ? "Hide activity" : "Activity"}
        </button>
      </div>


      {error ? (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <FilterBar
        value={filter}
        onChange={setFilter}
        onClear={() => setFilter(EMPTY_BOARD_FILTER)}
        labels={data?.labels ?? []}
        members={data?.members ?? []}
        summary={data?.summary ?? null}
      />

      {showArchived ? (
        <aside
          data-testid="archived-panel"
          className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200"
        >
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-800">Archived items</h3>
            <button
              type="button"
              data-testid="archived-close"
              onClick={() => setShowArchived(false)}
              className="rounded px-2 py-1 text-xs text-slate-500 transition hover:text-slate-900"
            >
              Close
            </button>
          </div>

          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Lists
          </h4>
          {archived && archived.lists.length > 0 ? (
            <ul className="mb-4 flex flex-col gap-1.5" data-testid="archived-lists">
              {archived.lists.map((list) => (
                <li
                  key={list.id}
                  data-testid="archived-list-row"
                  className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-sm ring-1 ring-slate-200"
                >
                  <span className="truncate text-slate-700">{list.name}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid="archived-restore-list"
                      disabled={!canEdit}
                      onClick={() =>
                        void applyArchived(() => updateList(list.id, { archived: false }))
                      }
                      className="rounded px-2 py-0.5 text-xs font-medium text-slate-600 transition hover:text-slate-900 disabled:opacity-40"
                    >
                      Restore
                    </button>
                    {canModerate ? (
                      <button
                        type="button"
                        data-testid="archived-delete-list"
                        onClick={() => void applyArchived(() => deleteListPermanent(list.id))}
                        className="rounded px-2 py-0.5 text-xs font-medium text-red-600 transition hover:text-red-800"
                      >
                        Delete
                      </button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mb-4 text-xs text-slate-400">No archived lists.</p>
          )}

          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Cards
          </h4>
          {archived && archived.cards.length > 0 ? (
            <ul className="flex flex-col gap-1.5" data-testid="archived-cards">
              {archived.cards.map((card) => (
                <li
                  key={card.id}
                  data-testid="archived-card-row"
                  className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-sm ring-1 ring-slate-200"
                >
                  <span className="truncate text-slate-700">{card.title}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid="archived-restore-card"
                      disabled={!canEdit}
                      onClick={() =>
                        void applyArchived(() => updateCard(card.id, { archivedAt: null }))
                      }
                      className="rounded px-2 py-0.5 text-xs font-medium text-slate-600 transition hover:text-slate-900 disabled:opacity-40"
                    >
                      Restore
                    </button>
                    {canModerate ? (
                      <button
                        type="button"
                        data-testid="archived-delete-card"
                        onClick={() => void applyArchived(() => deleteCardPermanent(card.id))}
                        className="rounded px-2 py-0.5 text-xs font-medium text-red-600 transition hover:text-red-800"
                      >
                        Delete
                      </button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-400">No archived cards.</p>
          )}
        </aside>
      ) : null}

      {showAutomations ? (
        <AutomationsPanel
          boardId={boardId}
          lists={data?.lists ?? []}
          labels={data?.labels ?? []}
          members={data?.members ?? []}
          canManage={canModerate}
          onError={setError}
        />
      ) : null}

      {view === "calendar" ? (
        <CalendarView
          lists={data?.lists ?? []}
          canEdit={canEdit}
          onOpenCard={setOpenCardId}
          onReschedule={(cardId, dueDate) => void rescheduleCard(cardId, { dueDate })}
        />
      ) : null}

      {view === "timeline" ? (
        <TimelineView
          lists={data?.lists ?? []}
          canEdit={canEdit}
          onOpenCard={setOpenCardId}
          onReschedule={(cardId, patch) => void rescheduleCard(cardId, patch)}
        />
      ) : null}

      {view === "board" ? (
        <DndContext
          sensors={sensors}
        collisionDetection={boardCollisionDetection}
        onDragStart={onDragStart}
        onDragEnd={(event) => void onDragEnd(event)}
        onDragCancel={() => setActiveDrag(null)}
      >
        <div
          className={`board-scroll-x flex min-h-0 flex-1 items-start overflow-x-auto ${
            roomy ? "gap-4 p-4" : "gap-2.5 p-2.5"
          }`}
        >
          <SortableContext
            items={(data?.lists ?? []).map((list) => `list:${list.id}`)}
            strategy={horizontalListSortingStrategy}
          >
            {(data?.lists ?? []).map((list) => (
              <SortableListColumn
                key={list.id}
                list={list}
                theme={theme}
                roomy={roomy}
                disabled={!canDrag}
                canEdit={canEdit}
                otherLists={(data?.lists ?? [])
                  .filter((entry) => entry.id !== list.id)
                  .map((entry) => ({ id: entry.id, name: entry.name }))}
                menuOpen={openListMenuId === list.id}
                onToggleMenu={() =>
                  setOpenListMenuId((current) => (current === list.id ? null : list.id))
                }
                onCopyList={() => {
                  setOpenListMenuId(null);
                  void run(() => copyList(list.id));
                }}
                onSortList={(by) => {
                  setOpenListMenuId(null);
                  void run(() => sortListCards(list.id, by));
                }}
                onMoveAllCards={(targetListId) => {
                  setOpenListMenuId(null);
                  void run(() => moveAllCards(list.id, targetListId));
                }}
                onRename={(name) => run(() => updateList(list.id, { name }))}
                onArchive={() => run(() => archiveList(list.id))}
                onCreateCard={(title) => run(() => createCard(list.id, { title }))}
                onOpenCard={setOpenCardId}
              />
            ))}
          </SortableContext>
          <AddListForm onCreate={(name) => run(() => createList(boardId, name))} />
        </div>

        <DragOverlay dropAnimation={null}>
          {activeDrag ? (
            <div className="rounded-lg bg-white px-2.5 py-1.5 text-sm shadow-lg ring-2 ring-indigo-500">
              {activeDrag.label}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
      ) : null}

      {showShortcuts ? (
        <aside
          data-testid="shortcuts-popover"
          className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200"
        >
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-800">Keyboard shortcuts</h3>
            <button
              type="button"
              data-testid="shortcuts-close"
              onClick={() => setShowShortcuts(false)}
              className="rounded px-2 py-1 text-xs text-slate-500 transition hover:text-slate-900"
            >
              Close
            </button>
          </div>
          <ul className="flex flex-col gap-1 text-xs text-slate-600">
            <li className="flex items-center gap-2">
              <kbd className="rounded border border-slate-300 bg-slate-100 px-1 font-mono text-[11px]">
                /
              </kbd>
              focus search
            </li>
            <li className="flex items-center gap-2">
              <kbd className="rounded border border-slate-300 bg-slate-100 px-1 font-mono text-[11px]">
                f
              </kbd>
              focus the filter bar
            </li>
            <li className="flex items-center gap-2">
              <kbd className="rounded border border-slate-300 bg-slate-100 px-1 font-mono text-[11px]">
                n
              </kbd>
              quick-add a card on the first list
            </li>
            <li className="flex items-center gap-2">
              <kbd className="rounded border border-slate-300 bg-slate-100 px-1 font-mono text-[11px]">
                Esc
              </kbd>
              close modal / drawer / menu (clears search when focused)
            </li>
            <li className="flex items-center gap-2">
              <kbd className="rounded border border-slate-300 bg-slate-100 px-1 font-mono text-[11px]">
                ?
              </kbd>
              toggle this help
            </li>
          </ul>
        </aside>
      ) : null}

      {openCard ? (
        <CardModal
          card={openCard}
          boardId={boardId}
          labels={data?.labels ?? []}
          members={data?.members ?? []}
          currentUserId={currentUserId}
          canEdit={canEdit}
          canModerate={canModerate}
          liveTick={liveTick}
          onClose={() => setOpenCardId(null)}
          onChanged={reload}
          onError={setError}
        />
      ) : null}

      {showActivity ? (
        <aside
          data-testid="board-activity-panel"
          className="fixed inset-y-0 right-0 z-10 flex w-full max-w-sm flex-col gap-3 overflow-y-auto bg-white p-5 shadow-xl ring-1 ring-slate-200"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">Board activity</h3>
            <button
              type="button"
              data-testid="activity-close"
              onClick={() => setShowActivity(false)}
              className="rounded px-2 py-1 text-xs text-slate-500 transition hover:text-slate-900"
            >
              Close
            </button>
          </div>
          <ActivityFeed items={boardActivity} />
        </aside>
      ) : null}
    </div>
  );
}

function applyListMove(
  state: BoardDetailResponse,
  listId: string,
  overListId: string,
  movingDown: boolean,
): BoardDetailResponse {
  const lists = [...state.lists];
  const from = lists.findIndex((l) => l.id === listId);
  if (from === -1) return state;
  const [moved] = lists.splice(from, 1);
  const over = lists.findIndex((l) => l.id === overListId);
  if (over === -1) return state;
  lists.splice(movingDown ? over + 1 : over, 0, moved);
  return { ...state, lists };
}

function applyCardMove(state: BoardDetailResponse, intent: CardMoveIntent): BoardDetailResponse {
  const lists = state.lists.map((l) => ({ ...l, cards: [...l.cards] }));
  const origin = lists.find((l) => l.id === intent.fromListId);
  const target = lists.find((l) => l.id === intent.targetListId);
  if (!origin || !target) return state;

  const fromIndex = origin.cards.findIndex((c) => c.id === intent.cardId);
  if (fromIndex === -1) return state;
  const [card] = origin.cards.splice(fromIndex, 1);

  if (intent.overCardId === null) {
    target.cards.push(card);
  } else {
    const overIndex = target.cards.findIndex((c) => c.id === intent.overCardId);
    if (overIndex === -1) {
      target.cards.push(card);
    } else {
      target.cards.splice(intent.movingDown ? overIndex + 1 : overIndex, 0, card);
    }
  }

  return { ...state, lists };
}

function SortableListColumn(props: {
  list: ListWithCards;
  theme: BoardTheme;
  roomy: boolean;
  disabled: boolean;
  canEdit: boolean;
  otherLists: Array<{ id: string; name: string }>;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCopyList: () => void;
  onSortList: (by: ListSortKey) => void;
  onMoveAllCards: (targetListId: string) => void;
  onRename: (name: string) => void;
  onArchive: () => void;
  onCreateCard: (title: string) => void;
  onOpenCard: (cardId: string) => void;
}): JSX.Element {
  const { list, theme, roomy, disabled, canEdit } = props;
  // NOTE: the column itself is the droppable (sortable, data.type === "list").
  // Do NOT add a separate droppable over the card list: dnd-kit would resolve
  // `over` to it instead of the card droppables, and its data carries no
  // DragData, which silently breaks same-list reordering, cross-list moves and
  // drops into empty lists. `isOver` drives the drag-over highlight instead.
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, isOver } = useSortable({
    id: `list:${list.id}`,
    data: { type: "list", listId: list.id } satisfies DragData,
    disabled,
  });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };

  return (
    <section
      ref={setNodeRef}
      style={style}
      data-testid="list-column"
      data-list-name={list.name}
      className={`flex w-64 shrink-0 flex-col rounded-xl ${
        roomy ? "gap-2.5 p-3.5" : "gap-1.5 p-2.5"
      } ${theme.listSurface} ${theme.listRing}`}
    >
      <ListHeader
        list={list}
        disabled={disabled}
        canEdit={canEdit}
        otherLists={props.otherLists}
        menuOpen={props.menuOpen}
        onToggleMenu={props.onToggleMenu}
        onCopyList={props.onCopyList}
        onSortList={props.onSortList}
        onMoveAllCards={props.onMoveAllCards}
        handleAttributes={attributes}
        handleListeners={listeners}
        onRename={props.onRename}
        onArchive={props.onArchive}
      />

      <SortableContext
        items={list.cards.map((card) => `card:${card.id}`)}
        strategy={verticalListSortingStrategy}
      >
        <ul
          className={`board-column-scroll flex max-h-[70vh] min-h-8 flex-col overflow-y-auto rounded-lg pr-0.5 ${
            roomy ? "gap-2.5" : "gap-1.5"
          } ${isOver ? "ring-2 ring-indigo-400" : ""}`}
        >
          {list.cards.map((card) => (
            <SortableCardItem
              key={card.id}
              card={card}
              listId={list.id}
              theme={theme}
              roomy={roomy}
              disabled={disabled}
              onOpen={props.onOpenCard}
            />
          ))}
        </ul>
      </SortableContext>

      <AddCardForm disabled={disabled} onAdd={props.onCreateCard} listName={list.name} />
    </section>
  );
}

function ListHeader({
  list,
  disabled,
  canEdit,
  otherLists,
  menuOpen,
  onToggleMenu,
  onCopyList,
  onSortList,
  onMoveAllCards,
  handleAttributes,
  handleListeners,
  onRename,
  onArchive,
}: {
  list: ListWithCards;
  disabled: boolean;
  canEdit: boolean;
  otherLists: Array<{ id: string; name: string }>;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCopyList: () => void;
  onSortList: (by: ListSortKey) => void;
  onMoveAllCards: (targetListId: string) => void;
  handleAttributes: SortableAttributes;
  handleListeners: SortableListeners;
  onRename: (name: string) => void;
  onArchive: () => void;
}): JSX.Element {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(list.name);

  useEffect(() => {
    setDraft(list.name);
  }, [list.name]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = draft.trim();
    setEditing(false);
    if (trimmed && trimmed !== list.name) onRename(trimmed);
  }

  if (editing) {
    return (
      <form onSubmit={submit}>
        <input
          autoFocus
          className={inputClass}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setEditing(false)}
          aria-label="List name"
        />
      </form>
    );
  }

  return (
    <div className="flex items-center justify-between gap-1">
      <button
        type="button"
        className="shrink-0 cursor-grab rounded px-1 text-slate-500 transition hover:text-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
        title="Drag to reorder list"
        aria-label={`Reorder list ${list.name}`}
        disabled={disabled}
        {...handleAttributes}
        {...handleListeners}
      >
        ⠿
      </button>
      <button
        type="button"
        onClick={() => canEdit && setEditing(true)}
        className="min-w-0 flex-1 truncate text-left text-sm font-semibold text-slate-800 hover:text-slate-950"
        title="Rename list"
      >
        {list.name}
      </button>
      {canEdit ? (
        <button
          type="button"
          onClick={onArchive}
          className="shrink-0 rounded px-1 text-xs text-slate-500 transition hover:text-red-600"
          title="Archive list"
          aria-label={`Archive list ${list.name}`}
        >
          ✕
        </button>
      ) : null}
      {canEdit ? (
        <div className="relative">
          <button
            type="button"
            data-testid="list-menu-toggle"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={onToggleMenu}
            title="List actions"
            aria-label={`List actions for ${list.name}`}
            className="shrink-0 rounded px-1 text-slate-500 transition hover:text-slate-900"
          >
            ⋯
          </button>
          {menuOpen ? (
            <div
              role="menu"
              data-testid="list-menu"
              className="absolute right-0 z-20 mt-1 w-56 rounded-lg bg-white p-2 text-sm shadow-xl ring-1 ring-slate-200"
            >
              <button
                type="button"
                role="menuitem"
                data-testid="list-menu-copy"
                onClick={onCopyList}
                className={menuItemClass}
              >
                Copy list
              </button>
              <div className="my-1 border-t border-slate-100" />
              <p className="px-2 py-1 text-xs font-medium text-slate-400">Sort cards</p>
              <button
                type="button"
                role="menuitem"
                data-testid="list-menu-sort-due-asc"
                onClick={() => onSortList("dueDateAsc")}
                className={menuItemClass}
              >
                Due date ↑
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="list-menu-sort-due-desc"
                onClick={() => onSortList("dueDateDesc")}
                className={menuItemClass}
              >
                Due date ↓
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="list-menu-sort-title"
                onClick={() => onSortList("titleAsc")}
                className={menuItemClass}
              >
                Title A→Z
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="list-menu-sort-created"
                onClick={() => onSortList("createdAtDesc")}
                className={menuItemClass}
              >
                Newest first
              </button>
              <div className="my-1 border-t border-slate-100" />
              <label className="flex flex-col gap-1 px-2 py-1 text-xs text-slate-500">
                Move all cards to
                <select
                  data-testid="list-menu-move-all"
                  aria-label="Move all cards to list"
                  value=""
                  onChange={(event) => {
                    if (event.target.value) onMoveAllCards(event.target.value);
                  }}
                  className="rounded border-0 bg-slate-100 px-1 py-0.5 text-xs"
                >
                  <option value="">Choose a list…</option>
                  {otherLists.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SortableCardItem({
  card,
  listId,
  theme,
  roomy,
  disabled,
  onOpen,
}: {
  card: CardDto;
  listId: string;
  theme: BoardTheme;
  roomy: boolean;
  disabled: boolean;
  onOpen: (cardId: string) => void;
}): JSX.Element {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `card:${card.id}`,
    data: { type: "card", cardId: card.id, listId } satisfies DragData,
    disabled,
  });
  const colorblind = useColorblindMode();

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };

  const status = dueStatus(card);
  const dueChip =
    status === "overdue"
      ? "bg-red-100 text-red-800 ring-red-300"
      : status === "due-soon"
        ? "bg-amber-100 text-amber-900 ring-amber-300"
        : "bg-slate-100 text-slate-700 ring-slate-300";

  const checklistProgress = progress(card.checklists.flatMap((checklist) => checklist.items));

  return (
    <li ref={setNodeRef} style={style} {...attributes}>
      <button
        type="button"
        onClick={() => onOpen(card.id)}
        data-testid="card"
        data-card-title={card.title}
        {...listeners}
        className={`w-full cursor-grab rounded-lg text-left text-sm shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:cursor-grabbing ${
          roomy ? "px-3 py-2.5" : "px-2.5 py-1.5"
        } ${theme.cardSurface} ${theme.cardRing}`}
      >
        {card.labels.length > 0 ? (
          <span className="mb-1 flex flex-wrap items-center gap-1">
            {card.labels.map((label) =>
              colorblind ? (
                <span
                  key={label.id}
                  data-testid="card-label-chip"
                  title={label.name}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold leading-none text-slate-800 shadow-sm"
                >
                  <span
                    aria-hidden="true"
                    className={`h-3 w-3 shrink-0 rounded-sm ring-1 ring-slate-900/30 ${labelColorClass(label.color)} ${labelPatternClass(label.color)}`}
                  />
                  <span className="max-w-[6rem] truncate">{label.name}</span>
                </span>
              ) : (
                <span
                  key={label.id}
                  title={label.name}
                  className={`h-2.5 w-6 rounded-full ${labelColorClass(label.color)}`}
                />
              ),
            )}
          </span>
        ) : null}
        <span className="block break-words">{card.title}</span>
        {card.assignees.length > 0 ? (
          <span className="mt-1 block truncate text-xs text-slate-500">
            {card.assignees.map((a) => a.name ?? a.email).join(", ")}
          </span>
        ) : null}
        {checklistProgress.total > 0 ? (
          <span className="mt-1 flex items-center gap-1 text-xs font-medium text-slate-600">
            <span aria-hidden="true">☑</span>
            <span className="inline-block h-1.5 w-16 overflow-hidden rounded-full bg-slate-200 align-middle">
              <span
                className="block h-full rounded-full bg-emerald-600"
                style={{ width: `${checklistProgress.percent}%` }}
              />
            </span>
            {checklistProgress.done}/{checklistProgress.total}
          </span>
        ) : null}
        {card.dueDate ? (
          <span
            className={`mt-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold ring-1 ${dueChip}`}
          >
            <span aria-hidden="true">
              {status === "overdue" ? "⚠" : status === "due-soon" ? "◔" : "•"}
            </span>
            due {card.dueDate.slice(0, 10)}
            {status === "overdue" ? <span>· overdue</span> : status === "due-soon" ? <span>· due soon</span> : null}
          </span>
        ) : null}
        {card.commentCount > 0 || card.attachmentCount > 0 ? (
          <span className="mt-1 flex items-center gap-2 text-[11px] font-medium text-slate-600">
            {card.commentCount > 0 ? (
              <span data-testid="card-comment-count" className="inline-flex items-center gap-1">
                <span aria-hidden="true">💬</span>
                {card.commentCount}
              </span>
            ) : null}
            {card.attachmentCount > 0 ? (
              <span data-testid="card-attachment-count" className="inline-flex items-center gap-1">
                <span aria-hidden="true">📎</span>
                {card.attachmentCount}
              </span>
            ) : null}
          </span>
        ) : null}
      </button>
    </li>
  );
}

function AddCardForm({
  disabled,
  onAdd,
  listName,
}: {
  disabled: boolean;
  onAdd: (title: string) => void;
  listName: string;
}): JSX.Element {
  const [title, setTitle] = useState("");

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    onAdd(trimmed);
    setTitle("");
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <input
        data-testid={`add-card-input-${listName}`}
        className={inputClass}
        placeholder="Add a card"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        aria-label={`Add card to ${listName}`}
      />
      <button type="submit" data-testid="add-card-submit" className={buttonClass} disabled={disabled}>
        Add card
      </button>
    </form>
  );
}

function AddListForm({ onCreate }: { onCreate: (name: string) => void }): JSX.Element {
  const [name, setName] = useState("");

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    onCreate(trimmed);
    setName("");
  }

  return (
    <form
      onSubmit={submit}
      className="flex w-64 shrink-0 flex-col gap-1.5 rounded-xl bg-white p-2.5 ring-1 ring-dashed ring-slate-300"
    >
      <input
        data-testid="add-list-input"
        className={inputClass}
        placeholder="New list name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label="New list name"
      />
      <button type="submit" data-testid="add-list-submit" className={buttonClass}>
        Add list
      </button>
    </form>
  );
}

const inputClass =
  "w-full rounded-lg border-0 bg-slate-50 px-3 py-2 text-sm ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-slate-400 focus:outline-none";

const buttonClass =
  "rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60";

const menuItemClass =
  "block w-full rounded px-2 py-1 text-left text-slate-600 transition hover:bg-slate-50";
