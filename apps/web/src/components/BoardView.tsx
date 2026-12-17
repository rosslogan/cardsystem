import { useEffect, useState } from "react";
import type { BoardDetailResponse } from "@trello-hipaa/shared";
import { getBoard } from "../lib/api";
import { describeApiError } from "../lib/errors";

const PLACEHOLDER_LISTS = ["Backlog", "In Progress", "Done"];

/**
 * Board placeholder view. List/Card CRUD and drag-and-drop arrive in M1.1/M1.2.
 */
export default function BoardView({
  boardId,
  onBack,
}: {
  boardId: string;
  onBack: () => void;
}): JSX.Element {
  const [detail, setDetail] = useState<BoardDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getBoard(boardId)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err) => {
        if (!cancelled) setError(describeApiError(err));
      });
    return () => {
      cancelled = true;
    };
  }, [boardId]);

  return (
    <div className="flex flex-col gap-6">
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
            {detail ? detail.board.name : "Loading board…"}
          </h2>
          {detail ? (
            <p className="text-xs text-slate-400">
              Board role: {detail.board.role ?? "workspace member"} · {detail.members.length} member
              {detail.members.length === 1 ? "" : "s"}
            </p>
          ) : null}
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {PLACEHOLDER_LISTS.map((listName) => (
          <div key={listName} className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
              {listName}
            </h3>
            <p className="rounded-lg bg-slate-50 px-3 py-6 text-center text-xs text-slate-400 ring-1 ring-dashed ring-slate-300">
              Lists and cards arrive in M1.1
            </p>
          </div>
        ))}
      </section>
    </div>
  );
}
