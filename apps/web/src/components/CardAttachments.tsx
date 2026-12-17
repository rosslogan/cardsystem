import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import type { AttachmentDto, AttachmentPolicy } from "@cardsystem/shared";
import { attachmentDownloadUrl, deleteAttachment, listAttachments, uploadAttachment } from "../lib/api";
import { describeApiError } from "../lib/errors";

/** Human readable byte size (no external formatting library). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Card attachments: list, upload, download and delete.
 *
 * Uploads are hidden for read-only roles, and the list refreshes whenever
 * `liveTick` changes so remote uploads/deletes appear without a reload.
 */
export default function CardAttachments({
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
  const [items, setItems] = useState<AttachmentDto[]>([]);
  const [policy, setPolicy] = useState<AttachmentPolicy | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await listAttachments(cardId);
      setItems(res.attachments);
      setPolicy(res.policy);
    } catch (err) {
      onError(describeApiError(err));
    }
  }, [cardId, onError]);

  useEffect(() => {
    void refresh();
  }, [refresh, liveTick]);

  async function onFileChosen(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    if (policy) {
      if (file.size > policy.maxBytes) {
        onError(`File is larger than ${formatBytes(policy.maxBytes)}.`);
        return;
      }
      if (policy.allowedMimeTypes.length > 0 && !policy.allowedMimeTypes.includes(file.type)) {
        onError(`File type ${file.type || "unknown"} is not allowed.`);
        return;
      }
    }

    setBusy(true);
    try {
      await uploadAttachment(cardId, file);
      await refresh();
      onChanged();
    } catch (err) {
      onError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(attachment: AttachmentDto): Promise<void> {
    setBusy(true);
    try {
      await deleteAttachment(attachment.id);
      await refresh();
      onChanged();
    } catch (err) {
      onError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-5 border-t border-slate-100 pt-4">
      <h4 className="mb-2 text-sm font-semibold text-slate-600">
        Attachments{items.length > 0 ? ` (${items.length})` : ""}
      </h4>

      {items.length === 0 ? (
        <p className="mb-2 text-xs text-slate-400">No attachments yet.</p>
      ) : (
        <ul className="mb-3 flex flex-col gap-1.5" data-testid="attachment-list">
          {items.map((attachment) => {
            const canRemove = canEdit && (attachment.uploaderId === currentUserId || canModerate);
            return (
              <li
                key={attachment.id}
                data-testid="attachment-item"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm ring-1 ring-slate-200"
              >
                <span className="min-w-0 flex-1 truncate">
                  <a
                    href={attachmentDownloadUrl(attachment.id)}
                    data-testid="attachment-download"
                    className="text-slate-700 underline decoration-slate-300 hover:text-slate-900"
                  >
                    {attachment.fileName}
                  </a>
                  <span className="ml-2 text-xs text-slate-400">
                    {formatBytes(attachment.byteSize)} · {attachment.uploaderName ?? "someone"}
                  </span>
                </span>
                {canRemove ? (
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="attachment-delete"
                    onClick={() => void remove(attachment)}
                    className="shrink-0 rounded px-1 text-xs text-slate-400 transition hover:text-red-600 disabled:opacity-60"
                    aria-label={`Delete ${attachment.fileName}`}
                  >
                    Delete
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {canEdit ? (
        <div className="flex flex-col gap-1">
          <input
            type="file"
            data-testid="attachment-input"
            disabled={busy}
            onChange={(event) => void onFileChosen(event)}
            className="text-xs text-slate-600 file:mr-2 file:rounded-lg file:border-0 file:bg-slate-900 file:px-3 file:py-2 file:text-xs file:font-medium file:text-white"
          />
          {policy ? (
            <span className="text-xs text-slate-400">
              Max {formatBytes(policy.maxBytes)} per file · stored via {policy.storageProvider}
            </span>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-slate-400">Read-only: your role cannot upload files.</p>
      )}
    </section>
  );
}
