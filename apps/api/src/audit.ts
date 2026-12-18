import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { logger, describeError } from "./logger";
/**
 * Append-only audit trail.
 *
 * Rows are only ever inserted. This module exposes no update or delete path,
 * and nothing else in the codebase should write to `auditLog` directly.
 *
 * `metadataJson` must contain non-identifying, structural facts only
 * (e.g. `{ authProvider: "local" }`). Never put emails, names, tokens,
 * passwords, or card content here.
 */
export interface AuditEntry {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  ipAddress?: string | null;
  metadataJson?: Record<string, unknown> | null;
}

export async function writeAudit(entry: AuditEntry): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: entry.actorId ?? null,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        ipAddress: entry.ipAddress ?? null,
        metadataJson: (entry.metadataJson ?? undefined) as
          | Prisma.InputJsonValue
          | undefined,
      },
    });
  } catch (err) {
    // Audit logging must never break the request path; surface it loudly.
    logger.warn("audit_write_failed", { action: entry.action, ...describeError(err) });
  }
}

export const AUDIT_ACTIONS = {
  AUTH_REGISTER: "AUTH_REGISTER",
  AUTH_LOGIN_SUCCESS: "AUTH_LOGIN_SUCCESS",
  AUTH_LOGIN_FAILURE: "AUTH_LOGIN_FAILURE",
  AUTH_LOGOUT: "AUTH_LOGOUT",
  AUTH_SSO_LOGIN_SUCCESS: "AUTH_SSO_LOGIN_SUCCESS",
  AUTH_SSO_LOGIN_FAILURE: "AUTH_SSO_LOGIN_FAILURE",
  SSO_ROLE_MAPPED: "SSO_ROLE_MAPPED",
  WORKSPACE_CREATE: "WORKSPACE_CREATE",
  WORKSPACE_UPDATE: "WORKSPACE_UPDATE",
  WORKSPACE_MEMBER_ADD: "WORKSPACE_MEMBER_ADD",
  WORKSPACE_MEMBER_ROLE_UPDATE: "WORKSPACE_MEMBER_ROLE_UPDATE",
  BOARD_CREATE: "BOARD_CREATE",
  BOARD_UPDATE: "BOARD_UPDATE",
  BOARD_MEMBER_ADD: "BOARD_MEMBER_ADD",
  BOARD_MEMBER_ROLE_UPDATE: "BOARD_MEMBER_ROLE_UPDATE",
  BOARD_MEMBER_REMOVE: "BOARD_MEMBER_REMOVE",
  WORKSPACE_MEMBER_REMOVE: "WORKSPACE_MEMBER_REMOVE",
  LIST_CREATE: "LIST_CREATE",
  LIST_UPDATE: "LIST_UPDATE",
  LIST_ARCHIVE: "LIST_ARCHIVE",
  LIST_MOVE: "LIST_MOVE",
  CARD_CREATE: "CARD_CREATE",
  CARD_UPDATE: "CARD_UPDATE",
  CARD_ARCHIVE: "CARD_ARCHIVE",
  CARD_MOVE: "CARD_MOVE",
  CARD_ASSIGNEE_ADD: "CARD_ASSIGNEE_ADD",
  CARD_ASSIGNEE_REMOVE: "CARD_ASSIGNEE_REMOVE",
  COMMENT_CREATE: "COMMENT_CREATE",
  COMMENT_UPDATE: "COMMENT_UPDATE",
  COMMENT_DELETE: "COMMENT_DELETE",
  ATTACHMENT_CREATE: "ATTACHMENT_CREATE",
  ATTACHMENT_DELETE: "ATTACHMENT_DELETE",
  NOTIFICATION_CREATE: "NOTIFICATION_CREATE",
  MENTION_NOTIFY: "MENTION_NOTIFY",
  LABEL_CREATE: "LABEL_CREATE",
  LABEL_UPDATE: "LABEL_UPDATE",
  LABEL_DELETE: "LABEL_DELETE",
  CARD_LABEL_ADD: "CARD_LABEL_ADD",
  CARD_LABEL_REMOVE: "CARD_LABEL_REMOVE",
  CHECKLIST_CREATE: "CHECKLIST_CREATE",
  CHECKLIST_UPDATE: "CHECKLIST_UPDATE",
  CHECKLIST_DELETE: "CHECKLIST_DELETE",
  CHECKLIST_ITEM_CREATE: "CHECKLIST_ITEM_CREATE",
  CHECKLIST_ITEM_UPDATE: "CHECKLIST_ITEM_UPDATE",
  CHECKLIST_ITEM_MOVE: "CHECKLIST_ITEM_MOVE",
  CHECKLIST_ITEM_DELETE: "CHECKLIST_ITEM_DELETE",
  CARD_DELETE: "CARD_DELETE",
  LIST_DELETE: "LIST_DELETE",
  BOARD_DELETE: "BOARD_DELETE",
  AUTOMATION_CREATE: "AUTOMATION_CREATE",
  AUTOMATION_UPDATE: "AUTOMATION_UPDATE",
  AUTOMATION_DELETE: "AUTOMATION_DELETE",
  AUTOMATION_EXECUTED: "AUTOMATION_EXECUTED",
  BOARD_EXPORT: "BOARD_EXPORT",
  PREFERENCE_UPDATE: "PREFERENCE_UPDATE",
  BOARD_THEME_UPDATE: "BOARD_THEME_UPDATE",
  AUTHZ_DENIED: "AUTHZ_DENIED",
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];
