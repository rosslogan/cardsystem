import type {
  Board,
  BoardMember,
  Card,
  CardAssignee,
  CardLabel,
  Checklist,
  ChecklistItem,
  Label,
  List,
  User,
  Workspace,
  WorkspaceMember,
} from "@prisma/client";
import { Prisma } from "@prisma/client";
import type {
  Board as BoardDto,
  BoardMember as BoardMemberDto,
  CardAssigneeDto,
  CardDto,
  ChecklistDto,
  ChecklistItemDto,
  LabelDto,
  ListDto,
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
    createdAt: board.createdAt.toISOString(),
    updatedAt: board.updatedAt.toISOString(),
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
};

/** Prisma include used everywhere a card DTO is produced. `as const` + `satisfies`
 * keeps the literal shape (so nested relations are inferred) while
 * type-checking against Prisma's include contract. */
export const cardInclude = {
  assignees: { include: { user: true } },
  labels: { include: { label: true } },
  checklists: { include: { items: true } },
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
