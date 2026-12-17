import type { Board, BoardMember, Card, List, User, Workspace, WorkspaceMember } from "@prisma/client";
import type {
  Board as BoardDto,
  BoardMember as BoardMemberDto,
  CardDto,
  ListDto,
  Workspace as WorkspaceDto,
  WorkspaceMember as WorkspaceMemberDto,
} from "@cardsystem/shared";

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

export function toCardDto(card: Card): CardDto {
  return {
    id: card.id,
    listId: card.listId,
    title: card.title,
    description: card.description,
    startDate: isoOrNull(card.startDate),
    dueDate: isoOrNull(card.dueDate),
    rank: card.rank,
    archivedAt: isoOrNull(card.archivedAt),
    createdAt: card.createdAt.toISOString(),
    updatedAt: card.updatedAt.toISOString(),
  };
}
