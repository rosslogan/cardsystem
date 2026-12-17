import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { CommentDto } from "@cardsystem/shared";
import { createComment, deleteComment, listComments, updateComment } from "../lib/api";
import { describeApiError } from "../lib/errors";

/**
 * Card comments with create/edit/delete. Comments are refetched whenever
 * `liveTick` changes, so remote changes reconcile without a page reload.
 */
export default function CardComments({
  cardId,
  currentUserId,
  canEdit,
  canModerate,
  liveTick,
  onError,
  onChanged,
}: {
  cardId: string;
  currentUserId: string;
  canEdit: boolean;
  canModerate: boolean;
  liveTick: number;
  onError: (message: string) => void;
  onChanged: () => void;
}): JSX.Element {
  const [comments, setComments] = useState<CommentDto[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");

  const refresh = useCallback(async () => {
    try {
      const res = await listComments(cardId);
      setComments(res.comments);
    } catch (err) {
      onError(describeApiError(err));
    }
  }, [cardId, onError]);

  useEffect(() => {
    void refresh();
  }, [refresh, liveTick]);

  async function perform(action: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    try {
      await action();
      await refresh();
      onChanged();
    } catch (err) {
      onError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  }

  function submitNew(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const body = draft.trim();
    if (!body) return;
    void perform(async () => {
      await createComment(cardId, body);
      setDraft("");
    });
  }

  function submitEdit(event: FormEvent<HTMLFormElement>, commentId: string): void {
    event.preventDefault();
    const body = editDraft.trim();
    if (!body) return;
    void perform(async () => {
      await updateComment(commentId, body);
      setEditingId(null);
    });
  }

  return (
    <section className="mt-5 border-t border-slate-100 pt-4">
      <h4 className="mb-2 text-sm font-semibold text-slate-600">
        Comments{comments.length > 0 ? ` (${comments.length})` : ""}
      </h4>

      {comments.length === 0 ? (
        <p className="mb-2 text-xs text-slate-400">No comments yet.</p>
      ) : (
        <ul className="mb-3 flex flex-col gap-2" data-testid="comment-list">
          {comments.map((comment) => {
            const canManage = canEdit && (comment.authorId === currentUserId || canModerate);
            return (
              <li
                key={comment.id}
                data-testid="comment-item"
                className="rounded-lg bg-slate-50 px-3 py-2 text-sm ring-1 ring-slate-200"
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-600">
                    {comment.authorName ?? "Someone"}
                    {comment.editedAt ? <span className="text-slate-400"> · edited</span> : null}
                  </span>
                  {canManage ? (
                    <span className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setEditingId(comment.id);
                          setEditDraft(comment.body);
                        }}
                        className="rounded px-1 text-xs text-slate-400 transition hover:text-slate-900 disabled:opacity-60"
                        aria-label="Edit comment"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void perform(() => deleteComment(comment.id))}
                        className="rounded px-1 text-xs text-slate-400 transition hover:text-red-600 disabled:opacity-60"
                        aria-label="Delete comment"
                      >
                        Delete
                      </button>
                    </span>
                  ) : null}
                </div>

                {editingId === comment.id ? (
                  <form onSubmit={(event) => submitEdit(event, comment.id)} className="flex flex-col gap-2">
                    <textarea
                      className={`${inputClass} min-h-16`}
                      value={editDraft}
                      onChange={(event) => setEditDraft(event.target.value)}
                      aria-label="Edit comment body"
                    />
                    <span className="flex gap-2">
                      <button type="submit" className={buttonClass} disabled={busy}>
                        Save
                      </button>
                      <button
                        type="button"
                        className={secondaryButtonClass}
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </span>
                  </form>
                ) : (
                  <p className="whitespace-pre-wrap break-words text-slate-700">{comment.body}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canEdit ? (
        <form className="flex flex-col gap-2" onSubmit={submitNew}>
          <textarea
            data-testid="comment-input"
            className={`${inputClass} min-h-16`}
            placeholder="Write a comment"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-label="New comment"
          />
          <button type="submit" data-testid="comment-submit" className={buttonClass} disabled={busy}>
            Comment
          </button>
        </form>
      ) : (
        <p className="text-xs text-slate-400">Read-only: your role cannot comment.</p>
      )}
    </section>
  );
}

const inputClass =
  "w-full rounded-lg border-0 bg-white px-3 py-2 text-sm ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-slate-400 focus:outline-none disabled:opacity-70";

const buttonClass =
  "rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60";

const secondaryButtonClass =
  "rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60";
