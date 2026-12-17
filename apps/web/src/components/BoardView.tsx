import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { BoardDetailResponse, CardDto, ListWithCards } from "@cardsystem/shared";
import {
  archiveCard,
  archiveList,
  createCard,
  createList,
  getBoard,
  updateCard,
  updateList,
} from "../lib/api";
import { describeApiError } from "../lib/errors";

/**
 * Board view: horizontal columns of lists, each holding cards.
 * List/card CRUD is live; drag-and-drop reordering arrives in M1.2.
 */
export default function BoardView({
  boardId,
  onBack,
}: {
  boardId: string;
  onBack: () => void;
}): JSX.Element {
  const [data, setData] = useState<BoardDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openCardId, setOpenCardId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setData(await getBoard(boardId));
    } catch (err) {
      setError(describeApiError(err));
    }
  }, [boardId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      setError(null);
      try {
        await action();
        await reload();
      } catch (err) {
        setError(describeApiError(err));
      }
    },
    [reload],
  );

  const openCard =
    data?.lists.flatMap((list) => list.cards).find((card) => card.id === openCardId) ?? null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="text-sm font-medium text-slate-500 transition hover:text-slate-900"
          >
            ← Back to dashboard
          </button>
          <h2 className="mt-1 text-xl font-semibold">
            {data ? data.board.name : "Loading board…"}
          </h2>
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <div className="flex items-start gap-4 overflow-x-auto pb-4">
        {(data?.lists ?? []).map((list) => (
          <ListColumn
            key={list.id}
            list={list}
            onRename={(name) => run(() => updateList(list.id, { name }))}
            onArchive={() => run(() => archiveList(list.id))}
            onCreateCard={(title) => run(() => createCard(list.id, { title }))}
            onOpenCard={setOpenCardId}
          />
        ))}
        <AddListForm onCreate={(name) => run(() => createList(boardId, name))} />
      </div>

      {openCard ? (
        <CardPanel
          card={openCard}
          onClose={() => setOpenCardId(null)}
          onSave={(input) => run(() => updateCard(openCard.id, input))}
          onArchive={() =>
            run(async () => {
              await archiveCard(openCard.id);
              setOpenCardId(null);
            })
          }
        />
      ) : null}
    </div>
  );
}

function ListColumn({
  list,
  onRename,
  onArchive,
  onCreateCard,
  onOpenCard,
}: {
  list: ListWithCards;
  onRename: (name: string) => void;
  onArchive: () => void;
  onCreateCard: (title: string) => void;
  onOpenCard: (cardId: string) => void;
}): JSX.Element {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(list.name);
  const [cardTitle, setCardTitle] = useState("");

  useEffect(() => {
    setDraft(list.name);
  }, [list.name]);

  function submitRename(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = draft.trim();
    setEditing(false);
    if (trimmed && trimmed !== list.name) onRename(trimmed);
  }

  function submitCard(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = cardTitle.trim();
    if (!trimmed) return;
    onCreateCard(trimmed);
    setCardTitle("");
  }

  return (
    <section className="flex w-72 shrink-0 flex-col gap-2 rounded-xl bg-slate-100 p-3 ring-1 ring-slate-200">
      {editing ? (
        <form onSubmit={submitRename}>
          <input
            autoFocus
            className={inputClass}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => setEditing(false)}
            aria-label="List name"
          />
        </form>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="truncate text-left text-sm font-semibold text-slate-700 hover:text-slate-900"
            title="Rename list"
          >
            {list.name}
          </button>
          <button
            type="button"
            onClick={onArchive}
            className="shrink-0 rounded px-1 text-xs text-slate-400 transition hover:text-red-600"
            title="Archive list"
            aria-label={`Archive list ${list.name}`}
          >
            ✕
          </button>
        </div>
      )}

      <ul className="flex flex-col gap-2">
        {list.cards.map((card) => (
          <li key={card.id}>
            <button
              type="button"
              onClick={() => onOpenCard(card.id)}
              className="w-full rounded-lg bg-white px-3 py-2 text-left text-sm shadow-sm ring-1 ring-slate-200 transition hover:ring-slate-400"
            >
              <span className="block truncate">{card.title}</span>
              {card.dueDate ? (
                <span className="mt-1 block text-xs text-slate-400">
                  due {card.dueDate.slice(0, 10)}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>

      <form onSubmit={submitCard} className="flex flex-col gap-2">
        <input
          className={inputClass}
          placeholder="Add a card"
          value={cardTitle}
          onChange={(e) => setCardTitle(e.target.value)}
          aria-label={`Add card to ${list.name}`}
        />
        <button type="submit" className={buttonClass}>
          Add card
        </button>
      </form>
    </section>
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
      className="flex w-72 shrink-0 flex-col gap-2 rounded-xl bg-white p-3 ring-1 ring-dashed ring-slate-300"
    >
      <input
        className={inputClass}
        placeholder="New list name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label="New list name"
      />
      <button type="submit" className={buttonClass}>
        Add list
      </button>
    </form>
  );
}

function CardPanel({
  card,
  onClose,
  onSave,
  onArchive,
}: {
  card: CardDto;
  onClose: () => void;
  onSave: (input: {
    title?: string;
    description?: string | null;
    startDate?: string | null;
    dueDate?: string | null;
  }) => void;
  onArchive: () => void;
}): JSX.Element {
  const [title, setTitle] = useState(card.title);
  const [description, setDescription] = useState(card.description ?? "");
  const [startDate, setStartDate] = useState(toDateInput(card.startDate));
  const [dueDate, setDueDate] = useState(toDateInput(card.dueDate));

  useEffect(() => {
    setTitle(card.title);
    setDescription(card.description ?? "");
    setStartDate(toDateInput(card.startDate));
    setDueDate(toDateInput(card.dueDate));
  }, [card]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    onSave({
      title: trimmed,
      description: description.trim() ? description : null,
      startDate: fromDateInput(startDate),
      dueDate: fromDateInput(dueDate),
    });
  }

  return (
    <aside className="fixed inset-y-0 right-0 z-10 flex w-full max-w-md flex-col gap-4 overflow-y-auto bg-white p-6 shadow-xl ring-1 ring-slate-200">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold">Card details</h3>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onArchive}
            className="rounded px-2 py-1 text-xs text-slate-500 transition hover:text-red-600"
          >
            Archive
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-2 py-1 text-xs text-slate-500 transition hover:text-slate-900"
          >
            Close
          </button>
        </div>
      </div>

      <form className="flex flex-col gap-3" onSubmit={submit}>
        <label className="flex flex-col gap-1 text-sm" htmlFor="card-title">
          <span className="font-medium text-slate-600">Title</span>
          <input
            id="card-title"
            className={inputClass}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label className="flex flex-col gap-1 text-sm" htmlFor="card-description">
          <span className="font-medium text-slate-600">Description</span>
          <textarea
            id="card-description"
            className={`${inputClass} min-h-24`}
            value={description}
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
              onChange={(e) => setDueDate(e.target.value)}
            />
          </label>
        </div>

        <button type="submit" className={buttonClass}>
          Save changes
        </button>
      </form>
    </aside>
  );
}

function toDateInput(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "";
}

function fromDateInput(value: string): string | null {
  return value ? new Date(`${value}T00:00:00.000Z`).toISOString() : null;
}

const inputClass =
  "w-full rounded-lg border-0 bg-slate-50 px-3 py-2 text-sm ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-slate-400 focus:outline-none";

const buttonClass =
  "rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60";
