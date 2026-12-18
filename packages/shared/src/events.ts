import { z } from "zod";
import {
  AttachmentDtoSchema,
  BoardSchema,
  CardDtoSchema,
  CommentDtoSchema,
  ActivityItemDtoSchema,
  IdSchema,
  LabelDtoSchema,
  ListDtoSchema,
  NotificationDtoSchema,
} from "./schemas";

/**
 * Socket.IO contract shared by the API and the web client.
 *
 * Rooms are named `board:<boardId>`. Clients join a room only after the server
 * has verified board read access, and the server broadcasts strictly after the
 * corresponding PostgreSQL mutation has committed.
 */

export const SOCKET_EVENTS = {
  /** client -> server */
  boardJoin: "board:join",
  boardLeave: "board:leave",
  /** server -> client */
  boardError: "board:error",
  boardUpdated: "board.updated",
  boardPresenceUpdated: "board.presence.updated",
  boardRemoved: "board.removed",
  listCreated: "list.created",
  listUpdated: "list.updated",
  listArchived: "list.archived",
  listDeleted: "list.deleted",
  listMoved: "list.moved",
  cardCreated: "card.created",
  cardUpdated: "card.updated",
  cardArchived: "card.archived",
  cardDeleted: "card.deleted",
  cardMoved: "card.moved",
  cardAssigneeUpdated: "card.assignee.updated",
  cardLabelUpdated: "card.label.updated",
  checklistUpdated: "checklist.updated",
  commentCreated: "comment.created",
  commentUpdated: "comment.updated",
  commentDeleted: "comment.deleted",
  activityCreated: "activity.created",
  notificationCreated: "notification.created",
  attachmentCreated: "attachment.created",
  attachmentDeleted: "attachment.deleted",
  labelCreated: "label.created",
  labelUpdated: "label.updated",
  labelDeleted: "label.deleted",
} as const;

export type SocketEventName = (typeof SOCKET_EVENTS)[keyof typeof SOCKET_EVENTS];

/** Events a client may subscribe to for board reconciliation. */
export const BOARD_BROADCAST_EVENTS = [
  SOCKET_EVENTS.boardUpdated,
  SOCKET_EVENTS.listCreated,
  SOCKET_EVENTS.listUpdated,
  SOCKET_EVENTS.listArchived,
  SOCKET_EVENTS.listDeleted,
  SOCKET_EVENTS.listMoved,
  SOCKET_EVENTS.cardCreated,
  SOCKET_EVENTS.cardUpdated,
  SOCKET_EVENTS.cardArchived,
  SOCKET_EVENTS.cardDeleted,
  SOCKET_EVENTS.cardMoved,
  SOCKET_EVENTS.cardAssigneeUpdated,
  SOCKET_EVENTS.cardLabelUpdated,
  SOCKET_EVENTS.checklistUpdated,
  SOCKET_EVENTS.labelCreated,
  SOCKET_EVENTS.labelUpdated,
  SOCKET_EVENTS.labelDeleted,
] as const;

/**
 * Events that change a card's detail payload (comments/activity) without
 * changing the board snapshot. Clients bump a refresh tick on these instead of
 * refetching the whole board.
 */
export const CARD_DETAIL_EVENTS = [
  SOCKET_EVENTS.commentCreated,
  SOCKET_EVENTS.commentUpdated,
  SOCKET_EVENTS.commentDeleted,
  SOCKET_EVENTS.activityCreated,
  SOCKET_EVENTS.attachmentCreated,
  SOCKET_EVENTS.attachmentDeleted,
] as const;

export const boardRoomId = (boardId: string): string => `board:${boardId}`;

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export const BoardJoinSchema = z.object({ boardId: IdSchema });
export type BoardJoinInput = z.infer<typeof BoardJoinSchema>;

export const BoardLeaveSchema = z.object({ boardId: IdSchema });
export type BoardLeaveInput = z.infer<typeof BoardLeaveSchema>;

/** A user currently viewing a board. Display name + role only (no email). */
export const PresenceViewerSchema = z.object({
  userId: IdSchema,
  name: z.string().nullable(),
  role: z.enum(["OWNER", "ADMIN", "MEMBER", "VIEWER"]).nullable(),
});
export type PresenceViewer = z.infer<typeof PresenceViewerSchema>;

export const BoardJoinAckSchema = z.object({
  ok: z.boolean(),
  boardId: IdSchema.optional(),
  error: z.string().optional(),
  /** Current viewers of the board, returned on a successful join. */
  presence: z.array(PresenceViewerSchema).optional(),
});
export type BoardJoinAck = z.infer<typeof BoardJoinAckSchema>;

/** Server -> client error event (membership/auth/validation failures). */
export const SocketErrorPayloadSchema = z.object({
  code: z.enum([
    "unauthenticated",
    "session_expired",
    "invalid_payload",
    "board_not_found",
    "forbidden",
  ]),
  message: z.string(),
});
export type SocketErrorPayload = z.infer<typeof SocketErrorPayloadSchema>;

export const BoardUpdatedPayloadSchema = z.object({ board: BoardSchema });
export type BoardUpdatedPayload = z.infer<typeof BoardUpdatedPayloadSchema>;

export const BoardPresencePayloadSchema = z.object({
  boardId: IdSchema,
  viewers: z.array(PresenceViewerSchema),
});
export type BoardPresencePayload = z.infer<typeof BoardPresencePayloadSchema>;

/** Sent to a user whose access to a board was revoked, or when it is deleted. */
export const BoardRemovedPayloadSchema = z.object({
  boardId: IdSchema,
  reason: z.enum(["member_removed", "access_revoked", "deleted"]),
});
export type BoardRemovedPayload = z.infer<typeof BoardRemovedPayloadSchema>;

export const ListEventPayloadSchema = z.object({ boardId: IdSchema, list: ListDtoSchema });
export type ListEventPayload = z.infer<typeof ListEventPayloadSchema>;

/** List permanently deleted (cascades its cards); carries ids only. */
export const ListDeletedPayloadSchema = z.object({ boardId: IdSchema, listId: IdSchema });
export type ListDeletedPayload = z.infer<typeof ListDeletedPayloadSchema>;

/** Card permanently deleted; carries ids only (no content). */
export const CardDeletedPayloadSchema = z.object({
  boardId: IdSchema,
  cardId: IdSchema,
  listId: IdSchema,
});
export type CardDeletedPayload = z.infer<typeof CardDeletedPayloadSchema>;

export const CardEventPayloadSchema = z.object({ boardId: IdSchema, card: CardDtoSchema });
export type CardEventPayload = z.infer<typeof CardEventPayloadSchema>;

export const LabelEventPayloadSchema = z.object({
  boardId: IdSchema,
  labelId: IdSchema,
  label: LabelDtoSchema.nullable(),
});
export type LabelEventPayload = z.infer<typeof LabelEventPayloadSchema>;

/** Comment created/updated/deleted (null comment for a delete). */
export const CommentEventPayloadSchema = z.object({
  boardId: IdSchema,
  cardId: IdSchema,
  commentId: IdSchema,
  comment: CommentDtoSchema.nullable(),
});
export type CommentEventPayload = z.infer<typeof CommentEventPayloadSchema>;

export const ActivityEventPayloadSchema = z.object({
  boardId: IdSchema,
  activity: ActivityItemDtoSchema,
});
export type ActivityEventPayload = z.infer<typeof ActivityEventPayloadSchema>;

/** Attachments: metadata only, the bytes are never sent over the socket. */
export const AttachmentEventPayloadSchema = z.object({
  boardId: IdSchema,
  cardId: IdSchema,
  attachmentId: IdSchema,
  attachment: AttachmentDtoSchema.nullable(),
});
export type AttachmentEventPayload = z.infer<typeof AttachmentEventPayloadSchema>;

/** Delivered to the recipient's own sockets when a notification is created. */
export const NotificationEventPayloadSchema = z.object({
  notification: NotificationDtoSchema,
  unreadCount: z.number().int().nonnegative(),
});
export type NotificationEventPayload = z.infer<typeof NotificationEventPayloadSchema>;

/** Payload type for each broadcast event name. */
export interface SocketEventPayloadMap {
  [SOCKET_EVENTS.boardUpdated]: BoardUpdatedPayload;
  [SOCKET_EVENTS.boardPresenceUpdated]: BoardPresencePayload;
  [SOCKET_EVENTS.boardRemoved]: BoardRemovedPayload;
  [SOCKET_EVENTS.listCreated]: ListEventPayload;
  [SOCKET_EVENTS.listUpdated]: ListEventPayload;
  [SOCKET_EVENTS.listArchived]: ListEventPayload;
  [SOCKET_EVENTS.listDeleted]: ListDeletedPayload;
  [SOCKET_EVENTS.listMoved]: ListEventPayload;
  [SOCKET_EVENTS.cardCreated]: CardEventPayload;
  [SOCKET_EVENTS.cardUpdated]: CardEventPayload;
  [SOCKET_EVENTS.cardArchived]: CardEventPayload;
  [SOCKET_EVENTS.cardDeleted]: CardDeletedPayload;
  [SOCKET_EVENTS.cardMoved]: CardEventPayload;
  [SOCKET_EVENTS.cardAssigneeUpdated]: CardEventPayload;
  [SOCKET_EVENTS.cardLabelUpdated]: CardEventPayload;
  [SOCKET_EVENTS.checklistUpdated]: CardEventPayload;
  [SOCKET_EVENTS.commentCreated]: CommentEventPayload;
  [SOCKET_EVENTS.commentUpdated]: CommentEventPayload;
  [SOCKET_EVENTS.commentDeleted]: CommentEventPayload;
  [SOCKET_EVENTS.activityCreated]: ActivityEventPayload;
  [SOCKET_EVENTS.notificationCreated]: NotificationEventPayload;
  [SOCKET_EVENTS.attachmentCreated]: AttachmentEventPayload;
  [SOCKET_EVENTS.attachmentDeleted]: AttachmentEventPayload;
  [SOCKET_EVENTS.labelCreated]: LabelEventPayload;
  [SOCKET_EVENTS.labelUpdated]: LabelEventPayload;
  [SOCKET_EVENTS.labelDeleted]: LabelEventPayload;
}

/** Payload schema for each broadcast event name (for client-side validation). */
export const SOCKET_EVENT_PAYLOAD_SCHEMAS: Record<SocketEventName, z.ZodTypeAny> = {
  [SOCKET_EVENTS.boardJoin]: BoardJoinSchema,
  [SOCKET_EVENTS.boardLeave]: BoardLeaveSchema,
  [SOCKET_EVENTS.boardError]: SocketErrorPayloadSchema,
  [SOCKET_EVENTS.boardUpdated]: BoardUpdatedPayloadSchema,
  [SOCKET_EVENTS.boardPresenceUpdated]: BoardPresencePayloadSchema,
  [SOCKET_EVENTS.boardRemoved]: BoardRemovedPayloadSchema,
  [SOCKET_EVENTS.listCreated]: ListEventPayloadSchema,
  [SOCKET_EVENTS.listUpdated]: ListEventPayloadSchema,
  [SOCKET_EVENTS.listArchived]: ListEventPayloadSchema,
  [SOCKET_EVENTS.listDeleted]: ListDeletedPayloadSchema,
  [SOCKET_EVENTS.listMoved]: ListEventPayloadSchema,
  [SOCKET_EVENTS.cardCreated]: CardEventPayloadSchema,
  [SOCKET_EVENTS.cardUpdated]: CardEventPayloadSchema,
  [SOCKET_EVENTS.cardArchived]: CardEventPayloadSchema,
  [SOCKET_EVENTS.cardDeleted]: CardDeletedPayloadSchema,
  [SOCKET_EVENTS.cardMoved]: CardEventPayloadSchema,
  [SOCKET_EVENTS.cardAssigneeUpdated]: CardEventPayloadSchema,
  [SOCKET_EVENTS.cardLabelUpdated]: CardEventPayloadSchema,
  [SOCKET_EVENTS.checklistUpdated]: CardEventPayloadSchema,
  [SOCKET_EVENTS.commentCreated]: CommentEventPayloadSchema,
  [SOCKET_EVENTS.commentUpdated]: CommentEventPayloadSchema,
  [SOCKET_EVENTS.commentDeleted]: CommentEventPayloadSchema,
  [SOCKET_EVENTS.activityCreated]: ActivityEventPayloadSchema,
  [SOCKET_EVENTS.notificationCreated]: NotificationEventPayloadSchema,
  [SOCKET_EVENTS.attachmentCreated]: AttachmentEventPayloadSchema,
  [SOCKET_EVENTS.attachmentDeleted]: AttachmentEventPayloadSchema,
  [SOCKET_EVENTS.labelCreated]: LabelEventPayloadSchema,
  [SOCKET_EVENTS.labelUpdated]: LabelEventPayloadSchema,
  [SOCKET_EVENTS.labelDeleted]: LabelEventPayloadSchema,
};

/** Broadcast event names (everything except join/leave and the error event). */
export type BoardBroadcastEventName = keyof SocketEventPayloadMap;

/** Any event with a typed payload, including user-targeted events. */
export type SocketPayloadEventName = keyof SocketEventPayloadMap;
