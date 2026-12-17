import { useState, type FormEvent } from "react";
import type { CardDto, ChecklistDto, ChecklistItemDto } from "@cardsystem/shared";
import {
  createChecklist,
  createChecklistItem,
  deleteChecklist,
  deleteChecklistItem,
  updateChecklist,
  updateChecklistItem,
} from "../lib/api";
import type { MutationRunner } from "../lib/runner";

export default function CardChecklists({
  card,
  canEdit,
  runner,
}: {
  card: CardDto;
  canEdit: boolean;
  runner: MutationRunner;
}): JSX.Element {
  const [title, setTitle] = useState("");

  function addChecklist(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    void runner.run(async () => {
      await createChecklist(card.id, trimmed);
      setTitle("");
    });
  }

  return (
    <section className="mt-5 border-t border-slate-100 pt-4">
      <h4 className="mb-2 text-sm font-semibold text-slate-600">Checklists</h4>

      {card.checklists.length === 0 ? (
        <p className="mb-2 text-xs text-slate-400">No checklists yet.</p>
      ) : (
        <div className="mb-2 flex flex-col gap-3">
          {card.checklists.map((checklist) => (
            <ChecklistBlock
              key={checklist.id}
              checklist={checklist}
              canEdit={canEdit}
              runner={runner}
            />
          ))}
        </div>
      )}

      {canEdit ? (
        <form className="flex flex-wrap items-center gap-2" onSubmit={addChecklist}>
          <input
            className={`${inputClass} flex-1`}
            placeholder="New checklist title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            aria-label="New checklist title"
          />
          <button type="submit" className={buttonClass} disabled={runner.busy}>
            Add checklist
          </button>
        </form>
      ) : null}
    </section>
  );
}

function ChecklistBlock({
  checklist,
  canEdit,
  runner,
}: {
  checklist: ChecklistDto;
  canEdit: boolean;
  runner: MutationRunner;
}): JSX.Element {
  const [draftTitle, setDraftTitle] = useState(checklist.title);
  const [itemContent, setItemContent] = useState("");

  const { done, total, percent } = progress(checklist.items);

  function rename(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = draftTitle.trim();
    if (trimmed && trimmed !== checklist.title) {
      void runner.run(() => updateChecklist(checklist.id, trimmed));
    }
  }

  function addItem(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const content = itemContent.trim();
    if (!content) return;
    void runner.run(async () => {
      await createChecklistItem(checklist.id, { content });
      setItemContent("");
    });
  }

  function move(item: ChecklistItemDto, direction: "up" | "down"): void {
    const index = checklist.items.findIndex((entry) => entry.id === item.id);
    if (index === -1) return;
    if (direction === "up" && index > 0) {
      void runner.run(() =>
        updateChecklistItem(item.id, { beforeItemId: checklist.items[index - 1].id }),
      );
    }
    if (direction === "down" && index < checklist.items.length - 1) {
      void runner.run(() =>
        updateChecklistItem(item.id, { afterItemId: checklist.items[index + 1].id }),
      );
    }
  }

  return (
    <div className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
      <div className="mb-2 flex items-center justify-between gap-2">
        <form className="min-w-0 flex-1" onSubmit={rename}>
          <input
            className="w-full truncate border-0 bg-transparent p-0 text-sm font-semibold text-slate-700 focus:outline-none"
            value={draftTitle}
            disabled={!canEdit || runner.busy}
            onChange={(event) => setDraftTitle(event.target.value)}
            onBlur={(event) => {
              const trimmed = event.target.value.trim();
              if (trimmed && trimmed !== checklist.title) {
                void runner.run(() => updateChecklist(checklist.id, trimmed));
              }
            }}
            aria-label="Checklist title"
          />
        </form>
        <span className="shrink-0 text-xs text-slate-500">
          {done}/{total}
        </span>
        {canEdit ? (
          <button
            type="button"
            disabled={runner.busy}
            onClick={() => void runner.run(() => deleteChecklist(checklist.id))}
            className="shrink-0 rounded px-1 text-xs text-slate-400 transition hover:text-red-600 disabled:opacity-60"
            aria-label={`Delete checklist ${checklist.title}`}
          >
            ✕
          </button>
        ) : null}
      </div>

      <div className="mb-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
        <div className="h-full rounded-full bg-emerald-500" style={{ width: `${percent}%` }} />
      </div>

      <ul className="mb-2 flex flex-col gap-1">
        {checklist.items.map((item, index) => (
          <li key={item.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={item.isDone}
              disabled={!canEdit || runner.busy}
              onChange={() =>
                void runner.run(() => updateChecklistItem(item.id, { isDone: !item.isDone }))
              }
              aria-label={`Toggle ${item.content}`}
              className="h-4 w-4 shrink-0 rounded border-slate-300"
            />
            <span className={`flex-1 break-words ${item.isDone ? "text-slate-400 line-through" : ""}`}>
              {item.content}
            </span>
            {canEdit ? (
              <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={runner.busy || index === 0}
                  onClick={() => move(item, "up")}
                  className="rounded px-1 text-xs text-slate-400 transition hover:text-slate-900 disabled:opacity-30"
                  aria-label={`Move ${item.content} up`}
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={runner.busy || index === checklist.items.length - 1}
                  onClick={() => move(item, "down")}
                  className="rounded px-1 text-xs text-slate-400 transition hover:text-slate-900 disabled:opacity-30"
                  aria-label={`Move ${item.content} down`}
                >
                  ↓
                </button>
                <button
                  type="button"
                  disabled={runner.busy}
                  onClick={() => void runner.run(() => deleteChecklistItem(item.id))}
                  className="rounded px-1 text-xs text-slate-400 transition hover:text-red-600 disabled:opacity-60"
                  aria-label={`Delete ${item.content}`}
                >
                  ✕
                </button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>

      {canEdit ? (
        <form className="flex items-center gap-2" onSubmit={addItem}>
          <input
            className={`${inputClass} flex-1`}
            placeholder="Add an item"
            value={itemContent}
            onChange={(event) => setItemContent(event.target.value)}
            aria-label="Add checklist item"
          />
          <button type="submit" className={buttonClass} disabled={runner.busy}>
            Add
          </button>
        </form>
      ) : null}
    </div>
  );
}

/** Completion progress across a checklist's items. */
export function progress(items: ChecklistItemDto[]): {
  done: number;
  total: number;
  percent: number;
} {
  const total = items.length;
  const done = items.filter((item) => item.isDone).length;
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  return { done, total, percent };
}

const inputClass =
  "rounded-lg border-0 bg-white px-3 py-2 text-sm ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-slate-400 focus:outline-none disabled:opacity-70";

const buttonClass =
  "rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60";
