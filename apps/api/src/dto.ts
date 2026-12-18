import type {
  ActivityLog,
  Attachment,
  AutomationRule,
  Board,
  BoardMember,
  Card,
  CardAssignee,
  CardLabel,
  Checklist,
  ChecklistItem,
  Comment,
  Label,
  List,
  Notification,
  User,
  UserPreference,
  Workspace,
  WorkspaceMember,
} from "@prisma/client";
import { Prisma } from "@prisma/client";
import type {
  ActivityItemDto,
  AttachmentDto,
  AutomationRuleDto,
  Board as BoardDto,
  BoardMember as BoardMemberDto,
  CardAssigneeDto,
  CardDto,
  ChecklistDto,
  ChecklistItemDto,
  CommentDto,
  LabelDto,
  ListDto,
  NotificationDto,
  UserPreferenceDto,
  Workspace as WorkspaceDto,
  WorkspaceMember as WorkspaceMemberDto,
} from "@cardsystem/shared";
import { sortByRank } from "./rank";

/** Prisma rows -> API DTOs (shared Zod types). Dates become ISO strings. */

export function toWorkspaceDto(workspace: Workspace, role: string): WorkspaceDto {
  return {
    id: workspace.id,
    name: workspace.name,
    role: role as WorkspaceDto["role"],
    createdAt: workspace.createdAt.toISOString(),
    updatedAt: workspace.updatedAt.toISOString(),
  };
}

export function toWorkspaceMemberDto(
  member: WorkspaceMember & { user: User },
): WorkspaceMemberDto {
  return {
    id: member.id,
    userId: member.userId,
    email: member.user.email,
    name: member.user.name,
    role: member.role as WorkspaceMemberDto["role"],
    createdAt: member.createdAt.toISOString(),
  };
}

export function toBoardDto(board: Board, role: string | null): BoardDto {
  return {
    id: board.id,
    workspaceId: board.workspaceId,
    name: board.name,
    role: role as BoardDto["role"],
    theme: board.theme as BoardDto["theme"],
    customAccentHex: board.customAccentHex,
    createdAt: board.createdAt.toISOString(),
    updatedAt: board.updatedAt.toISOString(),
  };
}

/** User preference row -> API DTO (opaque JSON overrides pass through). */
export function toUserPreferenceDto(pref: UserPreference): UserPreferenceDto {
  const overrides =
    pref.uiOverridesJson &&
    typeof pref.uiOverridesJson === "object" &&
    !Array.isArray(pref.uiOverridesJson)
      ? (pref.uiOverridesJson as Record<string, string | number | boolean>)
      : null;
  return {
    colorblindPatternMode: pref.colorblindPatternMode,
    densityMode: pref.densityMode as UserPreferenceDto["densityMode"],
    uiOverrides: overrides,
  };
}

/** Automation rule row -> API DTO (JSON configs pass through unchanged). */
export function toAutomationRuleDto(rule: AutomationRule): AutomationRuleDto {
  return {
    id: rule.id,
    boardId: rule.boardId,
    name: rule.name,
    enabled: rule.enabled,
    triggerType: rule.triggerType as AutomationRuleDto["triggerType"],
    triggerConfig: (rule.triggerConfigJson ?? {}) as AutomationRuleDto["triggerConfig"],
    actionType: rule.actionType as AutomationRuleDto["actionType"],
    actionConfig: (rule.actionConfigJson ?? {}) as AutomationRuleDto["actionConfig"],
    createdById: rule.createdById,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  };
}

export function toBoardMemberDto(member: BoardMember & { user: User }): BoardMemberDto {
  return {
    id: member.id,
    userId: member.userId,
    email: member.user.email,
    name: member.user.name,
    role: member.role as BoardMemberDto["role"],
    createdAt: member.createdAt.toISOString(),
  };
}

function isoOrNull(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export function toListDto(list: List): ListDto {
  return {
    id: list.id,
    boardId: list.boardId,
    name: list.name,
    rank: list.rank,
    archivedAt: isoOrNull(list.archivedAt),
    createdAt: list.createdAt.toISOString(),
    updatedAt: list.updatedAt.toISOString(),
  };
}

/** A card row together with its assignees, labels and checklists. */
export type CardWithRelations = Card & {
  assignees: Array<CardAssignee & { user: User }>;
  labels: Array<CardLabel & { label: Label }>;
  checklists: Array<Checklist & { items: ChecklistItem[] }>;
  /** Comment/attachment totals for the board card badges. */
  _count: { comments: number; attachments: number };
};

/** Prisma include used everywhere a card DTO is produced. `as const` + `satisfies`
 * keeps the literal shape (so nested relations are inferred) while
 * type-checking against Prisma's include contract. */
export const cardInclude = {
  assignees: { include: { user: true } },
  labels: { include: { label: true } },
  checklists: { include: { items: true } },
  _count: { select: { comments: true, attachments: true } },
} as const satisfies Prisma.CardInclude;

export function toCardDto(card: CardWithRelations): CardDto {
  return {
    id: card.id,
    listId: card.listId,
    title: card.title,
    description: card.description,
    startDate: isoOrNull(card.startDate),
    dueDate: isoOrNull(card.dueDate),
    rank: card.rank,
    archivedAt: isoOrNull(card.archivedAt),
    assignees: card.assignees
      .map(toCardAssigneeDto)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)),
    labels: card.labels
      .map((link) => toLabelDto(link.label))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    checklists: sortByRank(card.checklists).map(toChecklistDto),
    commentCount: card._count.comments,
    attachmentCount: card._count.attachments,
    createdAt: card.createdAt.toISOString(),
    updatedAt: card.updatedAt.toISOString(),
  };
}

export function toLabelDto(label: Label): LabelDto {
  return {
    id: label.id,
    boardId: label.boardId,
    name: label.name,
    color: label.color as LabelDto["color"],
  };
}

export function toChecklistItemDto(item: ChecklistItem): ChecklistItemDto {
  return {
    id: item.id,
    checklistId: item.checklistId,
    content: item.content,
    isDone: item.isDone,
    rank: item.rank,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toChecklistDto(checklist: Checklist & { items: ChecklistItem[] }): ChecklistDto {
  return {
    id: checklist.id,
    cardId: checklist.cardId,
    title: checklist.title,
    rank: checklist.rank,
    items: sortByRank(checklist.items).map(toChecklistItemDto),
    createdAt: checklist.createdAt.toISOString(),
    updatedAt: checklist.updatedAt.toISOString(),
  };
}

export function toCardAssigneeDto(assignee: CardAssignee & { user: User }): CardAssigneeDto {
  return {
    id: assignee.id,
    userId: assignee.userId,
    name: assignee.user.name,
    email: assignee.user.email,
    createdAt: assignee.createdAt.toISOString(),
  };
}

/** Comment row with the author's display name (never the email). */
export type CommentWithAuthor = Comment & { author: { name: string | null } };

export const commentInclude = {
  author: { select: { name: true } },
} as const satisfies Prisma.CommentInclude;

export function toCommentDto(comment: CommentWithAuthor): CommentDto {
  return {
    id: comment.id,
    cardId: comment.cardId,
    authorId: comment.authorId,
    authorName: comment.author.name,
    body: comment.body,
    editedAt: isoOrNull(comment.editedAt),
    createdAt: comment.createdAt.toISOString(),
    updatedAt: comment.updatedAt.toISOString(),
  };
}

export type ActivityWithActor = ActivityLog & { actor: { name: string | null } | null };

export const activityInclude = {
  actor: { select: { name: true } },
} as const satisfies Prisma.ActivityLogInclude;

export function toActivityDto(row: ActivityWithActor): ActivityItemDto {
  const payload =
    row.payloadJson && typeof row.payloadJson === "object" && !Array.isArray(row.payloadJson)
      ? (row.payloadJson as Record<string, unknown>)
      : null;
  return {
    id: row.id,
    boardId: row.boardId,
    cardId: row.cardId,
    verb: row.verb as ActivityItemDto["verb"],
    payload,
    actorId: row.actorId,
    actorName: row.actor?.name ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export type NotificationWithActor = Notification & { actor: { name: string | null } | null };
export const notificationInclude = {
  actor: { select: { name: true } },
} as const satisfies Prisma.NotificationInclude;

export function toNotificationDto(row: NotificationWithActor): NotificationDto {
  return {
    id: row.id,
    kind: row.kind as NotificationDto["kind"],
    actorId: row.actorId,
    actorName: row.actor?.name ?? null,
    boardId: row.boardId,
    cardId: row.cardId,
    commentId: row.commentId,
    readAt: isoOrNull(row.readAt),
    createdAt: row.createdAt.toISOString(),
  };
}

export type AttachmentWithUploader = Attachment & { uploader: { name: string | null } };

export const attachmentInclude = {
  uploader: { select: { name: true } },
} as const satisfies Prisma.AttachmentInclude;

export function toAttachmentDto(row: AttachmentWithUploader): AttachmentDto {
  return {
    id: row.id,
    cardId: row.cardId,
    uploaderId: row.uploaderId,
    uploaderName: row.uploader.name,
    fileName: row.fileName,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    checksumSha256: row.checksumSha256,
    createdAt: row.createdAt.toISOString(),
  };
}
