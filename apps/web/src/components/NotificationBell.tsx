import { useCallback, useEffect, useState } from "react";
import { SOCKET_EVENTS, type NotificationDto, type NotificationEventPayload } from "@cardsystem/shared";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../lib/api";
import { describeApiError } from "../lib/errors";
import { createBoardSocket } from "../lib/socket";

/**
 * In-app notification bell with an inbox drawer.
 *
 * Notifications arrive over the same session-authenticated Socket.IO
 * connection; the list and unread badge update live.
 */
export default function NotificationBell({
  onNavigate,
}: {
  onNavigate: (boardId: string, cardId: string | null) => void;
}): JSX.Element {
  const [items, setItems] = useState<NotificationDto[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await listNotifications({ limit: 25 });
      setItems(res.notifications);
      setUnread(res.unreadCount);
    } catch (err) {
      setError(describeApiError(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const socket = createBoardSocket();

    const onCreated = (payload: NotificationEventPayload): void => {
      setItems((previous) => [payload.notification, ...previous].slice(0, 50));
      setUnread(payload.unreadCount);
    };

    socket.on(SOCKET_EVENTS.notificationCreated, onCreated);
    return () => {
      socket.off(SOCKET_EVENTS.notificationCreated, onCreated);
      socket.disconnect();
    };
  }, []);

  async function markRead(notification: NotificationDto): Promise<void> {
    if (notification.readAt) return;
    try {
      const res = await markNotificationRead(notification.id);
      setUnread(res.unreadCount);
      setItems((previous) =>
        previous.map((item) =>
          item.id === notification.id ? { ...item, readAt: new Date().toISOString() } : item,
        ),
      );
    } catch (err) {
      setError(describeApiError(err));
    }
  }

  async function markAll(): Promise<void> {
    try {
      const res = await markAllNotificationsRead();
      setUnread(res.unreadCount);
      setItems((previous) =>
        previous.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() })),
      );
    } catch (err) {
      setError(describeApiError(err));
    }
  }

  return (
    <div className="relative">
      <button
        type="button"
        data-testid="notification-bell"
        aria-label={unread > 0 ? `Notifications (${unread} unread)` : "Notifications"}
        onClick={() => {
          setOpen((value) => !value);
          if (!open) void refresh();
        }}
        className="relative inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
      >
        <span aria-hidden="true">🔔</span>
        <span>Inbox</span>
        {unread > 0 ? (
          <span
            data-testid="notification-badge"
            className="ml-1 inline-flex min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-xs font-semibold text-white"
          >
            {unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          data-testid="notification-drawer"
          className="absolute right-0 z-30 mt-2 flex w-80 flex-col gap-2 rounded-xl bg-white p-3 shadow-xl ring-1 ring-slate-200"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Notifications</h3>
            <button
              type="button"
              data-testid="notification-read-all"
              onClick={() => void markAll()}
              disabled={unread === 0}
              className="rounded px-1 text-xs text-slate-500 transition hover:text-slate-900 disabled:opacity-40"
            >
              Mark all read
            </button>
          </div>

          {error ? <p className="text-xs text-red-600">{error}</p> : null}

          {items.length === 0 ? (
            <p className="text-xs text-slate-400">No notifications yet.</p>
          ) : (
            <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto" data-testid="notification-list">
              {items.map((item) => (
                <li
                  key={item.id}
                  data-testid="notification-item"
                  data-unread={item.readAt ? "false" : "true"}
                  className={`rounded-lg px-2 py-1.5 text-xs ring-1 ${
                    item.readAt ? "bg-white ring-slate-200" : "bg-sky-50 ring-sky-200"
                  }`}
                >
                  <p className="text-slate-700">
                    <span className="font-medium">{item.actorName ?? "Someone"}</span> mentioned you
                  </p>
                  <span className="mt-1 flex gap-2">
                    {item.boardId ? (
                      <button
                        type="button"
                        data-testid="notification-open"
                        onClick={() => {
                          void markRead(item);
                          onNavigate(item.boardId!, item.cardId);
                          setOpen(false);
                        }}
                        className="text-sky-700 hover:underline"
                      >
                        Open
                      </button>
                    ) : null}
                    {!item.readAt ? (
                      <button
                        type="button"
                        onClick={() => void markRead(item)}
                        className="text-slate-500 hover:underline"
                      >
                        Mark read
                      </button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
