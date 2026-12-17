import { SOCKET_EVENTS, type NotificationDto, type NotificationKind } from "@cardsystem/shared";
import { prisma } from "./db";
import { AUDIT_ACTIONS, writeAudit } from "./audit";
import { notificationInclude, toNotificationDto } from "./dto";
import { emitToUser } from "./realtime";
import { logger, describeError } from "./logger";
import { resolveMentionRecipients, resolveNewMentionRecipients } from "./mentions";

/**
 * Mention notifications.
 *
 * Rows and their audit entries carry structural ids only - no comment text,
 * card titles or email addresses are copied into the notification store or the
 * compliance AuditLog.
 */
export interface MentionNotificationInput {
  boardId: string;
  cardId?: string | null;
  commentId?: string | null;
  actorId: string;
  recipientIds: string[];
  kind?: NotificationKind;
  ipAddress?: string | null;
}

export async function createMentionNotifications(
  input: MentionNotificationInput,
): Promise<NotificationDto[]> {
  const created: NotificationDto[] = [];

  for (const userId of input.recipientIds) {
    try {
      const row = await prisma.notification.create({
        data: {
          userId,
          actorId: input.actorId,
          boardId: input.boardId,
          cardId: input.cardId ?? null,
          commentId: input.commentId ?? null,
          kind: input.kind ?? "MENTION",
        },
        include: notificationInclude,
      });

      const dto = toNotificationDto(row);
      created.push(dto);

      await writeAudit({
        actorId: input.actorId,
        action: AUDIT_ACTIONS.MENTION_NOTIFY,
        entityType: "Notification",
        entityId: row.id,
        ipAddress: input.ipAddress ?? null,
        metadataJson: {
          boardId: input.boardId,
          cardId: input.cardId ?? null,
          commentId: input.commentId ?? null,
          recipientUserId: userId,
        },
      });

      const unreadCount = await prisma.notification.count({
        where: { userId, readAt: null },
      });
      emitToUser(userId, SOCKET_EVENTS.notificationCreated, { notification: dto, unreadCount });
    } catch (err) {
      // Notification failures must never break the mutation that triggered them.
      logger.warn("notification_create_failed", describeError(err));
    }
  }

  return created;
}

/** Notify members mentioned in a brand-new body of text (comment or card). */
export async function notifyMentionsInText(input: {
  boardId: string;
  cardId?: string | null;
  commentId?: string | null;
  actorId: string;
  text: string | null | undefined;
  ipAddress?: string | null;
}): Promise<NotificationDto[]> {
  const recipientIds = await resolveMentionRecipients(input.boardId, input.text, input.actorId);
  if (recipientIds.length === 0) return [];
  return createMentionNotifications({ ...input, recipientIds });
}

/** Notify only members whose handle was newly added by an edit. */
export async function notifyNewMentions(input: {
  boardId: string;
  cardId?: string | null;
  commentId?: string | null;
  actorId: string;
  previousText: string | null | undefined;
  nextText: string | null | undefined;
  ipAddress?: string | null;
}): Promise<NotificationDto[]> {
  const recipientIds = await resolveNewMentionRecipients(
    input.boardId,
    input.previousText,
    input.nextText,
    input.actorId,
  );
  if (recipientIds.length === 0) return [];
  return createMentionNotifications({
    boardId: input.boardId,
    cardId: input.cardId,
    commentId: input.commentId,
    actorId: input.actorId,
    recipientIds,
    ipAddress: input.ipAddress,
  });
}
