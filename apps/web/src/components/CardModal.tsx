import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type {
  ActivityItemDto,
  BoardMember,
  CardDto,
  LabelDto,
  MentionCandidate,
} from "@cardsystem/shared";
import {
  addCardAssignee,
  duplicateCard,
  listCardActivity,
  listMentionCandidates,
  removeCardAssignee,
  updateCard,
  type CardInput,
} from "../lib/api";
import { describeApiError } from "../lib/errors";
import type { MutationRunner } from "../lib/runner";
import CardLabels from "./CardLabels";
import CardChecklists from "./CardChecklists";
import CardComments from "./CardComments";
import CardAttachments from "./CardAttachments";
import ActivityFeed from "./ActivityFeed";

export type DueStatus = "overdue" | "due-soon" | null;

/** Overdue / due-soon classification used for board card indicators. */
export function dueStatus(card: CardDto): DueStatus {
  if (!card.dueDate) return null;
  const due = new Date(card.dueDate);
  if (Number.isNaN(due.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((due.getTime() - today.getTime()) / 86_400_000);
  if (days < 0) return "overdue";
  if (days <= 3) return "due-soon";
  return null;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Card detail modal.
 *
 * Accessibility: role="dialog" + aria-modal, Escape and backdrop close, focus
 * moves into the dialog on open and returns to the opener on close, and Tab is
 * trapped inside the dialog.
 *
 * Mutations call the API directly, reload the board on success, and roll the
 * local draft back on failure so the form never drifts from the server.
 */
export default function CardModal({
  card,
  boardId,
  labels,
  members,
  currentUserId,
  canEdit,
  canModerate,
  liveTick,
  onClose,
  onChanged,
  onError,
}: {
  card: CardDto;
  boardId: string;
  labels: LabelDto[];
  members: BoardMember[];
  currentUserId: string;
  canEdit: boolean;
  canModerate: boolean;
  liveTick: number;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}): JSX.Element {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);

  const [title, setTitle] = useState(card.title);
  const [description, setDescription] = useState(card.description ?? "");
  const [startDate, setStartDate] = useState(toDateInput(card.startDate));
  const [dueDate, setDueDate] = useState(toDateInput(card.dueDate));
  const [busy, setBusy] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityItemDto[]>([]);
  const [mentionCandidates, setMentionCandidates] = useState<MentionCandidate[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await listMentionCandidates(boardId);
        if (!cancelled) setMentionCandidates(res.candidates);
      } catch {
        // Mention suggestions are a convenience; failure is non-fatal.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [boardId]);

  const refreshActivity = useCallback(async () => {
    try {
      const res = await listCardActivity(card.id);
      setActivity(res.activity);
    } catch (err) {
      onError(describeApiError(err));
    }
  }, [card.id, onError]);

  useEffect(() => {
    void refreshActivity();
  }, [refreshActivity, liveTick]);

  // Reset drafts whenever the underlying card changes (e.g. after a reload).
  useEffect(() => {
    setTitle(card.title);
    setDescription(card.description ?? "");
    setStartDate(toDateInput(card.startDate));
    setDueDate(toDateInput(card.dueDate));
  }, [card]);

  // Focus management + Escape/backdrop behaviour.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    titleRef.current?.focus();

    function onDocumentKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => {
      document.removeEventListener("keydown", onDocumentKeyDown);
      previous?.focus?.();
    };
  }, [onClose]);

  function onDialogKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Tab") return;
    const nodes = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
    if (!nodes || nodes.length === 0) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const perform = useCallback(
    async (action: () => Promise<unknown>, rollback?: () => void): Promise<boolean> => {
      setBusy(true);
      setRowError(null);
      try {
        await action();
        await onChanged();
        return true;
      } catch (err) {
        const message = describeApiError(err);
        rollback?.();
        setRowError(message);
        onError(message);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [onChanged, onError],
  );

  function submitDetails(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || busy) return;
    const previous = {
      title,
      description,
      startDate,
      dueDate,
    };
    void perform(
      () =>
        updateCard(card.id, {
          title: trimmed,
          description: description.trim() ? description : null,
          startDate: fromDateInput(startDate),
          dueDate: fromDateInput(dueDate),
        }),
      () => {
        setTitle(previous.title);
        setDescription(previous.description);
        setStartDate(previous.startDate);
        setDueDate(previous.dueDate);
      },
    );
  }

  function clearDate(which: "start" | "due"): void {
    if (busy) return;
    if (which === "start") {
      const previous = startDate;
      setStartDate("");
      void perform(() => updateCard(card.id, { startDate: null }), () => setStartDate(previous));
    } else {
      const previous = dueDate;
      setDueDate("");
      void perform(() => updateCard(card.id, { dueDate: null }), () => setDueDate(previous));
    }
  }

  function toggleArchive(): void {
    if (busy) return;
    const archived = card.archivedAt !== null;
    void perform(() =>
      updateCard(card.id, archived ? { archivedAt: null } : ({ archived: true } as CardInput)),
    );
  }

  const assignedIds = new Set(card.assignees.map((a) => a.userId));
  const available = members.filter((m) => !assignedIds.has(m.userId));
  const status = dueStatus(card);
  const runner: MutationRunner = { busy, run: (action) => perform(action) };

  return (
    <div
      className="fixed inset-0 z-20 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 sm:p-8"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        data-testid="card-modal"
        aria-labelledby="card-modal-title"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onDialogKeyDown}
        className="w-full max-w-xl rounded-xl bg-white p-6 shadow-xl ring-1 ring-slate-200"
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h3 id="card-modal-title" className="text-base font-semibold">
              Card details
            </h3>
            <p className="text-xs text-slate-400">
              {canEdit ? "Editable" : "Read-only (VIEWER)"}
              {status === "overdue" ? " · overdue" : status === "due-soon" ? " · due soon" : ""}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {canEdit ? (
              <button
                type="button"
                data-testid="card-duplicate"
                onClick={() => void perform(() => duplicateCard(card.id))}
                disabled={busy}
                className="rounded px-2 py-1 text-xs text-slate-500 transition hover:text-slate-900 disabled:opacity-60"
              >
                Duplicate
              </button>
            ) : null}
            {canEdit ? (
              <button
                type="button"
                onClick={toggleArchive}
                disabled={busy}
                className="rounded px-2 py-1 text-xs text-slate-500 transition hover:text-red-600 disabled:opacity-60"
              >
                {card.archivedAt ? "Restore" : "Archive"}
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              data-testid="card-close"
              className="rounded px-2 py-1 text-xs text-slate-500 transition hover:text-slate-900"
              aria-label="Close card details"
            >
              Close
            </button>
          </div>
        </div>

        {rowError ? (
          <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {rowError}
          </p>
        ) : null}

        {card.archivedAt ? (
          <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
            This card is archived and hidden from the board.
          </p>
        ) : null}

        <form className="flex flex-col gap-3" onSubmit={submitDetails}>
          <label className="flex flex-col gap-1 text-sm" htmlFor="card-title">
            <span className="font-medium text-slate-600">Title</span>
            <input
              id="card-title"
              ref={titleRef}
              data-testid="card-title-input"
              className={inputClass}
              value={title}
              disabled={!canEdit || busy}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>

          <label className="flex flex-col gap-1 text-sm" htmlFor="card-description">
            <span className="font-medium text-slate-600">Description</span>
            <textarea
              id="card-description"
              data-testid="card-description-input"
              className={`${inputClass} min-h-28`}
              value={description}
              disabled={!canEdit || busy}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-sm" htmlFor="card-start">
              <span className="font-medium text-slate-600">Start date</span>
              <input
                id="card-start"
                type="date"
                className={inputClass}
                value={startDate}
                disabled={!canEdit || busy}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm" htmlFor="card-due">
              <span className="font-medium text-slate-600">Due date</span>
              <input
                id="card-due"
                type="date"
                className={inputClass}
                value={dueDate}
                disabled={!canEdit || busy}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </label>
          </div>

          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => clearDate("start")}
                disabled={busy || startDate === ""}
                className={secondaryButtonClass}
              >
                Clear start date
              </button>
              <button
                type="button"
                onClick={() => clearDate("due")}
                disabled={busy || dueDate === ""}
                className={secondaryButtonClass}
              >
                Clear due date
              </button>
            </div>
          ) : null}

          {canEdit ? (
            <div className="flex gap-2">
              <button type="submit" data-testid="card-save" className={buttonClass} disabled={busy}>
                {busy ? "Saving…" : "Save changes"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setTitle(card.title);
                  setDescription(card.description ?? "");
                  setStartDate(toDateInput(card.startDate));
                  setDueDate(toDateInput(card.dueDate));
                  setRowError(null);
                }}
                className={secondaryButtonClass}
              >
                Cancel
              </button>
            </div>
          ) : null}
        </form>

        <section className="mt-5 border-t border-slate-100 pt-4">
          <h4 className="mb-2 text-sm font-semibold text-slate-600">Assignees</h4>
          {card.assignees.length === 0 ? (
            <p className="text-xs text-slate-400">No one is assigned yet.</p>
          ) : (
            <ul className="mb-3 flex flex-wrap gap-2">
              {card.assignees.map((assignee) => (
                <li
                  key={assignee.id}
                  className="flex items-center gap-2 rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-700"
                >
                  <span className="max-w-48 truncate">{assignee.name ?? assignee.email}</span>
                  {canEdit ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void perform(() => removeCardAssignee(card.id, assignee.userId))
                      }
                      className="text-slate-400 transition hover:text-red-600 disabled:opacity-60"
                      aria-label={`Remove ${assignee.name ?? assignee.email}`}
                    >
                      ✕
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          {canEdit && available.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {available.map((member) => (
                <button
                  key={member.id}
                  type="button"
                  disabled={busy}
                  onClick={() => void perform(() => addCardAssignee(card.id, member.userId))}
                  className="rounded-full border border-slate-300 px-3 py-1 text-xs text-slate-600 transition hover:bg-slate-50 disabled:opacity-60"
                >
                  + {member.name ?? member.email}
                </button>
              ))}
            </div>
          ) : null}

          {canEdit && available.length === 0 ? (
            <p className="text-xs text-slate-400">All board members are already assigned.</p>
          ) : null}
        </section>

        <CardLabels
          card={card}
          boardId={boardId}
          boardLabels={labels}
          canEdit={canEdit}
          runner={runner}
        />

        <CardChecklists card={card} canEdit={canEdit} runner={runner} />

        <CardComments
          cardId={card.id}
          currentUserId={currentUserId}
          canEdit={canEdit}
          canModerate={canModerate}
          liveTick={liveTick}
          mentionCandidates={mentionCandidates}
          onError={onError}
          onChanged={() => void refreshActivity()}
        />

        <CardAttachments
          cardId={card.id}
          currentUserId={currentUserId}
          canEdit={canEdit}
          canModerate={canModerate}
          liveTick={liveTick}
          onError={onError}
          onChanged={() => void refreshActivity()}
        />

        <section className="mt-5 border-t border-slate-100 pt-4">
          <h4 className="mb-2 text-sm font-semibold text-slate-600">Activity</h4>
          <ActivityFeed items={activity} />
        </section>
      </div>
    </div>
  );
}

function toDateInput(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "";
}

function fromDateInput(value: string): string | null {
  return value ? new Date(`${value}T00:00:00.000Z`).toISOString() : null;
}

const inputClass =
  "w-full rounded-lg border-0 bg-slate-50 px-3 py-2 text-sm ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-slate-400 focus:outline-none disabled:opacity-70";

const buttonClass =
  "rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60";

const secondaryButtonClass =
  "rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60";
