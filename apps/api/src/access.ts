import type { Board, BoardMember, Role, Workspace, WorkspaceMember } from "@prisma/client";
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
