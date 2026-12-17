import type {
  Board,
  BoardMember,
  Checklist,
  ChecklistItem,
  Label,
  List,
  Role,
  Workspace,
  WorkspaceMember,
} from "@prisma/client";
import type { AttachmentWithUploader, CardWithRelations, CommentWithAuthor } from "./dto";
import { attachmentInclude, cardInclude, commentInclude } from "./dto";
import type { Request } from "express";
import { AUDIT_ACTIONS, writeAudit } from "./audit";
import { prisma } from "./db";

/**
 * Authorization helpers shared by the workspace and board routers.
 *
 * Model (documented and enforced here):
 *   Workspace roles: OWNER > ADMIN > MEMBER
 *     - OWNER/ADMIN: update the workspace, manage members.
 *     - MEMBER: view the workspace and its boards, create boards.
 *   Board roles: ADMIN > MEMBER > VIEWER
 *     - ADMIN: update the board, manage board members.
 *     - MEMBER/VIEWER: view the board.
 *   Board access is granted by a direct BoardMember row OR by belonging to the
 *   parent workspace.
 *   Cross-cutting: workspace OWNER/ADMIN may also manage any board in that
 *   workspace.
 */

export function canManageWorkspace(role: Role | null | undefined): boolean {
  return role === "OWNER" || role === "ADMIN";
}

export function canManageBoard(
  boardRole: Role | null | undefined,
  workspaceRole: Role | null | undefined,
): boolean {
  if (boardRole === "ADMIN") return true;
  return canManageWorkspace(workspaceRole);
}

/**
 * Capability for list/card mutations. Workspace OWNER/ADMIN always may; an
 * explicit board VIEWER is read-only; everyone else with board access may edit.
 */
export function canEditBoardContent(
  boardRole: Role | null | undefined,
  workspaceRole: Role | null | undefined,
): boolean {
  if (canManageWorkspace(workspaceRole)) return true;
  return boardRole !== "VIEWER";
}

export type ListAccess =
  | { status: "not_found" }
  | { status: "forbidden" }
  | {
      status: "ok";
      list: List;
      board: Board;
      workspaceMembership: WorkspaceMember | null;
      boardMembership: BoardMember | null;
      effectiveBoardRole: Role | null;
    };

/** Resolve a list -> board -> access chain for the caller. */
export async function getListAccess(userId: string, listId: string): Promise<ListAccess> {
  const list = await prisma.list.findUnique({ where: { id: listId } });
  if (!list) return { status: "not_found" };

  const boardAccess = await getBoardAccess(userId, list.boardId);
  if (boardAccess.status === "forbidden") return { status: "forbidden" };
  if (boardAccess.status === "not_found") return { status: "not_found" };

  return {
    status: "ok",
    list,
    board: boardAccess.board,
    workspaceMembership: boardAccess.workspaceMembership,
    boardMembership: boardAccess.boardMembership,
    effectiveBoardRole: boardAccess.effectiveBoardRole,
  };
}

export type CardAccess =
  | { status: "not_found" }
  | { status: "forbidden" }
  | {
      status: "ok";
      card: CardWithRelations;
      list: List;
      board: Board;
      workspaceMembership: WorkspaceMember | null;
      boardMembership: BoardMember | null;
      effectiveBoardRole: Role | null;
    };

/** Resolve a card -> list -> board -> access chain for the caller. */
export async function getCardAccess(userId: string, cardId: string): Promise<CardAccess> {
  const card = await prisma.card.findUnique({ where: { id: cardId }, include: cardInclude });
  if (!card) return { status: "not_found" };

  const listAccess = await getListAccess(userId, card.listId);
  if (listAccess.status === "forbidden") return { status: "forbidden" };
  if (listAccess.status === "not_found") return { status: "not_found" };

  return {
    status: "ok",
    card,
    list: listAccess.list,
    board: listAccess.board,
    workspaceMembership: listAccess.workspaceMembership,
    boardMembership: listAccess.boardMembership,
    effectiveBoardRole: listAccess.effectiveBoardRole,
  };
}

export type LabelAccess =
  | { status: "not_found" }
  | { status: "forbidden" }
  | {
      status: "ok";
      label: Label;
      board: Board;
      workspaceMembership: WorkspaceMember | null;
      boardMembership: BoardMember | null;
      effectiveBoardRole: Role | null;
    };

/** Resolve a label -> board -> access chain for the caller. */
export async function getLabelAccess(userId: string, labelId: string): Promise<LabelAccess> {
  const label = await prisma.label.findUnique({ where: { id: labelId } });
  if (!label) return { status: "not_found" };

  const boardAccess = await getBoardAccess(userId, label.boardId);
  if (boardAccess.status === "forbidden") return { status: "forbidden" };
  if (boardAccess.status === "not_found") return { status: "not_found" };

  return {
    status: "ok",
    label,
    board: boardAccess.board,
    workspaceMembership: boardAccess.workspaceMembership,
    boardMembership: boardAccess.boardMembership,
    effectiveBoardRole: boardAccess.effectiveBoardRole,
  };
}

export type ChecklistAccess =
  | { status: "not_found" }
  | { status: "forbidden" }
  | {
      status: "ok";
      checklist: Checklist;
      card: CardWithRelations;
      list: List;
      board: Board;
      workspaceMembership: WorkspaceMember | null;
      boardMembership: BoardMember | null;
      effectiveBoardRole: Role | null;
    };

/** Resolve a checklist -> card -> board -> access chain for the caller. */
export async function getChecklistAccess(
  userId: string,
  checklistId: string,
): Promise<ChecklistAccess> {
  const checklist = await prisma.checklist.findUnique({ where: { id: checklistId } });
  if (!checklist) return { status: "not_found" };

  const cardAccess = await getCardAccess(userId, checklist.cardId);
  if (cardAccess.status === "forbidden") return { status: "forbidden" };
  if (cardAccess.status === "not_found") return { status: "not_found" };

  return {
    status: "ok",
    checklist,
    card: cardAccess.card,
    list: cardAccess.list,
    board: cardAccess.board,
    workspaceMembership: cardAccess.workspaceMembership,
    boardMembership: cardAccess.boardMembership,
    effectiveBoardRole: cardAccess.effectiveBoardRole,
  };
}

export type ChecklistItemAccess =
  | { status: "not_found" }
  | { status: "forbidden" }
  | {
      status: "ok";
      item: ChecklistItem;
      checklist: Checklist;
      card: CardWithRelations;
      list: List;
      board: Board;
      workspaceMembership: WorkspaceMember | null;
      boardMembership: BoardMember | null;
      effectiveBoardRole: Role | null;
    };

/** Resolve a checklist item -> checklist -> card -> board -> access chain. */
export async function getChecklistItemAccess(
  userId: string,
  itemId: string,
): Promise<ChecklistItemAccess> {
  const item = await prisma.checklistItem.findUnique({ where: { id: itemId } });
  if (!item) return { status: "not_found" };

  const checklistAccess = await getChecklistAccess(userId, item.checklistId);
  if (checklistAccess.status === "forbidden") return { status: "forbidden" };
  if (checklistAccess.status === "not_found") return { status: "not_found" };

  return {
    status: "ok",
    item,
    checklist: checklistAccess.checklist,
    card: checklistAccess.card,
    list: checklistAccess.list,
    board: checklistAccess.board,
    workspaceMembership: checklistAccess.workspaceMembership,
    boardMembership: checklistAccess.boardMembership,
    effectiveBoardRole: checklistAccess.effectiveBoardRole,
  };
}

export async function getWorkspaceMembership(
  userId: string,
  workspaceId: string,
): Promise<WorkspaceMember | null> {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
  });
}

export type BoardAccess =
  | { status: "not_found" }
  | { status: "forbidden"; board: Board }
  | {
      status: "ok";
      board: Board;
      workspaceMembership: WorkspaceMember | null;
      boardMembership: BoardMember | null;
      /** Effective board role for the caller, if any. */
      effectiveBoardRole: Role | null;
    };

export async function getBoardAccess(userId: string, boardId: string): Promise<BoardAccess> {
  const board = await prisma.board.findUnique({ where: { id: boardId } });
  if (!board) return { status: "not_found" };

  const [workspaceMembership, boardMembership] = await Promise.all([
    getWorkspaceMembership(userId, board.workspaceId),
    prisma.boardMember.findUnique({ where: { boardId_userId: { boardId, userId } } }),
  ]);

  if (!workspaceMembership && !boardMembership) return { status: "forbidden", board };

  return {
    status: "ok",
    board,
    workspaceMembership,
    boardMembership,
    effectiveBoardRole: boardMembership?.role ?? null,
  };
}

/**
 * Record an authorization denial. Only structural facts are stored: the denied
 * operation name and the entity type. Never names, emails, or content.
 */
export async function auditAuthzDenied(
  req: Request,
  deniedAction: string,
  entityType: string,
  entityId = "",
): Promise<void> {
  await writeAudit({
    actorId: req.user?.id ?? null,
    action: AUDIT_ACTIONS.AUTHZ_DENIED,
    entityType,
    entityId,
    ipAddress: req.ip ?? null,
    metadataJson: { deniedAction },
  });
}

export interface WorkspaceAccessOk {
  workspace: Workspace;
  membership: WorkspaceMember;
}

export type WorkspaceAccess =
  | { status: "not_found" }
  | { status: "forbidden"; workspace: Workspace }
  | { status: "ok"; workspace: Workspace; membership: WorkspaceMember };

export async function getWorkspaceAccess(
  userId: string,
  workspaceId: string,
): Promise<WorkspaceAccess> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!workspace) return { status: "not_found" };

  const membership = await getWorkspaceMembership(userId, workspaceId);
  if (!membership) return { status: "forbidden", workspace };

  return { status: "ok", workspace, membership };
}

export type CommentAccess =
  | { status: "not_found" }
  | { status: "forbidden" }
  | {
      status: "ok";
      comment: CommentWithAuthor;
      card: CardWithRelations;
      list: List;
      board: Board;
      workspaceMembership: WorkspaceMember | null;
      boardMembership: BoardMember | null;
      effectiveBoardRole: Role | null;
    };

/** Resolve a comment -> card -> board -> access chain for the caller. */
export async function getCommentAccess(
  userId: string,
  commentId: string,
): Promise<CommentAccess> {
  const comment = await prisma.comment.findUnique({
    where: { id: commentId },
    include: commentInclude,
  });
  if (!comment) return { status: "not_found" };

  const cardAccess = await getCardAccess(userId, comment.cardId);
  if (cardAccess.status === "forbidden") return { status: "forbidden" };
  if (cardAccess.status === "not_found") return { status: "not_found" };

  return {
    status: "ok",
    comment,
    card: cardAccess.card,
    list: cardAccess.list,
    board: cardAccess.board,
    workspaceMembership: cardAccess.workspaceMembership,
    boardMembership: cardAccess.boardMembership,
    effectiveBoardRole: cardAccess.effectiveBoardRole,
  };
}

export type AttachmentAccess =
  | { status: "not_found" }
  | { status: "forbidden" }
  | {
      status: "ok";
      attachment: AttachmentWithUploader;
      card: CardWithRelations;
      list: List;
      board: Board;
      workspaceMembership: WorkspaceMember | null;
      boardMembership: BoardMember | null;
      effectiveBoardRole: Role | null;
    };

/** Resolve an attachment -> card -> board -> access chain for the caller. */
export async function getAttachmentAccess(
  userId: string,
  attachmentId: string,
): Promise<AttachmentAccess> {
  const attachment = await prisma.attachment.findUnique({
    where: { id: attachmentId },
    include: attachmentInclude,
  });
  if (!attachment) return { status: "not_found" };

  const cardAccess = await getCardAccess(userId, attachment.cardId);
  if (cardAccess.status === "forbidden") return { status: "forbidden" };
  if (cardAccess.status === "not_found") return { status: "not_found" };

  return {
    status: "ok",
    attachment,
    card: cardAccess.card,
    list: cardAccess.list,
    board: cardAccess.board,
    workspaceMembership: cardAccess.workspaceMembership,
    boardMembership: cardAccess.boardMembership,
    effectiveBoardRole: cardAccess.effectiveBoardRole,
  };
}
