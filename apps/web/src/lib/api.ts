import {
  ApiErrorSchema,
  ArchivedBoardResponseSchema,
  AutomationRuleListResponseSchema,
  AutomationRuleResponseSchema,
  AutomationSweepResponseSchema,
  AutomationTestResponseSchema,
  AuthConfigResponseSchema,
  MoveAllCardsResponseSchema,
  SortListResponseSchema,
  AuthSuccessResponseSchema,
  BoardDetailResponseSchema,
  BoardListResponseSchema,
  BoardMemberResponseSchema,
  BoardResponseSchema,
  CardResponseSchema,
  ChecklistItemResponseSchema,
  ChecklistResponseSchema,
  CommentListResponseSchema,
  CommentResponseSchema,
  ActivityListResponseSchema,
  NotificationListResponseSchema,
  NotificationReadResponseSchema,
  MentionCandidateListResponseSchema,
  AttachmentListResponseSchema,
  AttachmentResponseSchema,
  AttachmentDeleteResponseSchema,
  HealthResponseSchema,
  LabelListResponseSchema,
  LabelResponseSchema,
  ListResponseSchema,
  LogoutResponseSchema,
  MeResponseSchema,
  OkResponseSchema,
  UserPreferencesResponseSchema,
  WorkspaceDetailResponseSchema,
  WorkspaceListResponseSchema,
  WorkspaceMemberResponseSchema,
  WorkspaceResponseSchema,
  type ArchivedBoardResponse,
  type AutomationRuleListResponse,
  type AutomationRuleResponse,
  type AutomationSweepResponse,
  type AutomationTestResponse,
  type CreateAutomationRuleInput,
  type UpdateAutomationRuleInput,
  type AuthConfigResponse,
  type AuthSuccessResponse,
  type BoardDetailResponse,
  type BoardListResponse,
  type BoardMemberResponse,
  type BoardResponse,
  type BoardThemeId,
  type BoardFilterSummary,
  type CardDto,
  type CardResponse,
  type ChecklistItemDto,
  type ChecklistItemResponse,
  type ChecklistResponse,
  type CommentListResponse,
  type CommentResponse,
  type ActivityListResponse,
  type NotificationListResponse,
  type NotificationReadResponse,
  type MentionCandidateListResponse,
  type AttachmentListResponse,
  type AttachmentResponse,
  type AttachmentDeleteResponse,
  type DueFilter,
  type HealthResponse,
  type LabelColor,
  type LabelListResponse,
  type LabelResponse,
  type ListResponse,
  type ListSortKey,
  type MeResponse,
  type MoveAllCardsResponse,
  type OkResponse,
  type SortListResponse,
  type UserPreferencesResponse,
  type WorkspaceDetailResponse,
  type WorkspaceListResponse,
  type WorkspaceMemberResponse,
  type WorkspaceResponse,
} from "@cardsystem/shared";

/**
 * Same-origin API client. The browser never calls a third-party origin.
 * Responses are validated against the shared Zod contracts.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
}
type Parser<T> = { parse: (value: unknown) => T };

async function requestJson<T>(
  path: string,
  schema: Parser<T>,
  options: RequestOptions = {},
): Promise<T> {
  const hasBody = options.body !== undefined;
  const res = await fetch(path, {
    method: options.method ?? "GET",
    headers: hasBody
      ? { accept: "application/json", "content-type": "application/json" }
      : { accept: "application/json" },
    credentials: "same-origin",
    body: hasBody ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const parsed = ApiErrorSchema.safeParse(json);
    throw new ApiError(res.status, parsed.success ? parsed.data.error : "request_failed");
  }

  return schema.parse(json);
}

export function fetchHealth(): Promise<HealthResponse> {
  return requestJson("/api/health", HealthResponseSchema);
}

export function fetchAuthConfig(): Promise<AuthConfigResponse> {
  return requestJson("/api/auth/config", AuthConfigResponseSchema);
}

/** Returns null when unauthenticated rather than throwing. */
export async function fetchMe(): Promise<MeResponse | null> {
  try {
    return await requestJson("/api/auth/me", MeResponseSchema);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export function login(email: string, password: string): Promise<AuthSuccessResponse> {
  return requestJson("/api/auth/login", AuthSuccessResponseSchema, {
    method: "POST",
    body: { email, password },
  });
}

export function register(
  email: string,
  password: string,
  name?: string,
): Promise<AuthSuccessResponse> {
  return requestJson("/api/auth/register", AuthSuccessResponseSchema, {
    method: "POST",
    body: name ? { email, password, name } : { email, password },
  });
}

export function logout(): Promise<{ ok: true }> {
  return requestJson("/api/auth/logout", LogoutResponseSchema, { method: "POST" });
}

// ---------------------------------------------------------------------------
// Workspaces & boards (M1.0)
// ---------------------------------------------------------------------------

export function listWorkspaces(): Promise<WorkspaceListResponse> {
  return requestJson("/api/workspaces", WorkspaceListResponseSchema);
}

export function createWorkspace(name: string): Promise<WorkspaceResponse> {
  return requestJson("/api/workspaces", WorkspaceResponseSchema, {
    method: "POST",
    body: { name },
  });
}

export function getWorkspace(workspaceId: string): Promise<WorkspaceDetailResponse> {
  return requestJson(`/api/workspaces/${workspaceId}`, WorkspaceDetailResponseSchema);
}

export function updateWorkspace(workspaceId: string, name: string): Promise<WorkspaceResponse> {
  return requestJson(`/api/workspaces/${workspaceId}`, WorkspaceResponseSchema, {
    method: "PATCH",
    body: { name },
  });
}

export function addWorkspaceMember(
  workspaceId: string,
  input: { email?: string; userId?: string; role: "ADMIN" | "MEMBER" },
): Promise<WorkspaceMemberResponse> {
  return requestJson(`/api/workspaces/${workspaceId}/members`, WorkspaceMemberResponseSchema, {
    method: "POST",
    body: input,
  });
}

export function listWorkspaceBoards(workspaceId: string): Promise<BoardListResponse> {
  return requestJson(`/api/workspaces/${workspaceId}/boards`, BoardListResponseSchema);
}

export function createBoard(workspaceId: string, name: string): Promise<BoardResponse> {
  return requestJson("/api/boards", BoardResponseSchema, {
    method: "POST",
    body: { workspaceId, name },
  });
}

export function getBoard(
  boardId: string,
  filter: {
    q?: string;
    labelIds?: string[];
    assigneeIds?: string[];
    dueFilter?: DueFilter | null;
    includeArchived?: boolean;
  } = {},
): Promise<BoardDetailResponse> {
  const params = new URLSearchParams();
  if (filter.q) params.set("q", filter.q);
  if (filter.labelIds && filter.labelIds.length > 0) params.set("labelIds", filter.labelIds.join(","));
  if (filter.assigneeIds && filter.assigneeIds.length > 0) {
    params.set("assigneeIds", filter.assigneeIds.join(","));
  }
  if (filter.dueFilter) params.set("dueFilter", filter.dueFilter);
  if (filter.includeArchived) params.set("includeArchived", "true");
  const query = params.toString();
  return requestJson(`/api/boards/${boardId}${query ? `?${query}` : ""}`, BoardDetailResponseSchema);
}

export function updateBoard(boardId: string, name: string): Promise<BoardResponse> {
  return requestJson(`/api/boards/${boardId}`, BoardResponseSchema, {
    method: "PATCH",
    body: { name },
  });
}

/** Board appearance: a preset theme id plus an optional custom accent. */
export function updateBoardTheme(
  boardId: string,
  input: { theme: BoardThemeId; customAccentHex?: string | null },
): Promise<BoardResponse> {
  return requestJson(`/api/boards/${boardId}/theme`, BoardResponseSchema, {
    method: "PATCH",
    body: input,
  });
}

/** Archived lists and cards on a board (Archived drawer). */
export function listArchived(boardId: string): Promise<ArchivedBoardResponse> {
  return requestJson(`/api/boards/${boardId}/archived`, ArchivedBoardResponseSchema);
}

/** Permanently delete an archived card (board ADMIN). */
export function deleteCardPermanent(cardId: string): Promise<OkResponse> {
  return requestJson(`/api/cards/${cardId}/permanent`, OkResponseSchema, { method: "DELETE" });
}

/** Permanently delete an archived list and its cards (board ADMIN). */
export function deleteListPermanent(listId: string): Promise<OkResponse> {
  return requestJson(`/api/lists/${listId}/permanent`, OkResponseSchema, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// List actions & duplication (M3.2)
// ---------------------------------------------------------------------------

/** Duplicate a card, optionally into another list on the same board. */
export function duplicateCard(cardId: string, targetListId?: string): Promise<CardResponse> {
  return requestJson(`/api/cards/${cardId}/duplicate`, CardResponseSchema, {
    method: "POST",
    body: targetListId ? { targetListId } : {},
  });
}

/** Copy a list (and its non-archived cards) within the same board. */
export function copyList(listId: string, name?: string): Promise<ListResponse> {
  return requestJson(`/api/lists/${listId}/copy`, ListResponseSchema, {
    method: "POST",
    body: name ? { name } : {},
  });
}

/** Sort a list's cards by a deterministic key. */
export function sortListCards(listId: string, by: ListSortKey): Promise<SortListResponse> {
  return requestJson(`/api/lists/${listId}/sort`, SortListResponseSchema, {
    method: "POST",
    body: { by },
  });
}

/** Move every card from one list to another on the same board. */
export function moveAllCards(listId: string, targetListId: string): Promise<MoveAllCardsResponse> {
  return requestJson(`/api/lists/${listId}/move-all-cards`, MoveAllCardsResponseSchema, {
    method: "POST",
    body: { targetListId },
  });
}

// ---------------------------------------------------------------------------
// Automations (M4.1)
// ---------------------------------------------------------------------------

export function listAutomations(boardId: string): Promise<AutomationRuleListResponse> {
  return requestJson(`/api/boards/${boardId}/automations`, AutomationRuleListResponseSchema);
}

export function createAutomation(
  boardId: string,
  input: CreateAutomationRuleInput,
): Promise<AutomationRuleResponse> {
  return requestJson(`/api/boards/${boardId}/automations`, AutomationRuleResponseSchema, {
    method: "POST",
    body: input,
  });
}

export function updateAutomation(
  id: string,
  input: UpdateAutomationRuleInput,
): Promise<AutomationRuleResponse> {
  return requestJson(`/api/automations/${id}`, AutomationRuleResponseSchema, {
    method: "PATCH",
    body: input,
  });
}

export function deleteAutomation(id: string): Promise<OkResponse> {
  return requestJson(`/api/automations/${id}`, OkResponseSchema, { method: "DELETE" });
}

export function testAutomation(id: string): Promise<AutomationTestResponse> {
  return requestJson(`/api/automations/${id}/test`, AutomationTestResponseSchema, {
    method: "POST",
  });
}

export function sweepAutomations(boardId: string): Promise<AutomationSweepResponse> {
  return requestJson(`/api/boards/${boardId}/automations/sweep`, AutomationSweepResponseSchema, {
    method: "POST",
  });
}

// ---------------------------------------------------------------------------
// Per-user preferences (Track 1)
// ---------------------------------------------------------------------------

export function getMyPreferences(): Promise<UserPreferencesResponse> {
  return requestJson("/api/me/preferences", UserPreferencesResponseSchema);
}

export function updateMyPreferences(input: {
  colorblindPatternMode?: boolean;
  densityMode?: "compact" | "comfortable";
  uiOverrides?: Record<string, string | number | boolean> | null;
}): Promise<UserPreferencesResponse> {
  return requestJson("/api/me/preferences", UserPreferencesResponseSchema, {
    method: "PATCH",
    body: input,
  });
}

export function addBoardMember(
  boardId: string,
  input: { email?: string; userId?: string; role: "ADMIN" | "MEMBER" | "VIEWER" },
): Promise<BoardMemberResponse> {
  return requestJson(`/api/boards/${boardId}/members`, BoardMemberResponseSchema, {
    method: "POST",
    body: input,
  });
}

// ---------------------------------------------------------------------------
// Lists & cards (M1.1)
// ---------------------------------------------------------------------------

export function createList(boardId: string, name: string): Promise<ListResponse> {
  return requestJson(`/api/boards/${boardId}/lists`, ListResponseSchema, {
    method: "POST",
    body: { name },
  });
}

export function updateList(
  listId: string,
  input: { name?: string; archived?: boolean },
): Promise<ListResponse> {
  return requestJson(`/api/lists/${listId}`, ListResponseSchema, { method: "PATCH", body: input });
}

export function archiveList(listId: string): Promise<ListResponse> {
  return requestJson(`/api/lists/${listId}`, ListResponseSchema, { method: "DELETE" });
}

export function moveList(
  listId: string,
  input: { beforeListId?: string | null; afterListId?: string | null },
): Promise<ListResponse> {
  return requestJson(`/api/lists/${listId}/move`, ListResponseSchema, {
    method: "PATCH",
    body: input,
  });
}

export interface CardInput {
  title?: string;
  description?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  archived?: boolean;
  /** Explicit archive timestamp, or null to restore. */
  archivedAt?: string | null;
}

export function createCard(
  listId: string,
  input: { title: string; description?: string },
): Promise<CardResponse> {
  return requestJson(`/api/lists/${listId}/cards`, CardResponseSchema, {
    method: "POST",
    body: input,
  });
}

export function updateCard(cardId: string, input: CardInput): Promise<CardResponse> {
  return requestJson(`/api/cards/${cardId}`, CardResponseSchema, { method: "PATCH", body: input });
}

export function archiveCard(cardId: string): Promise<CardResponse> {
  return requestJson(`/api/cards/${cardId}`, CardResponseSchema, { method: "DELETE" });
}

export function getCard(cardId: string): Promise<CardResponse> {
  return requestJson(`/api/cards/${cardId}`, CardResponseSchema);
}

export function addCardAssignee(cardId: string, userId: string): Promise<CardResponse> {
  return requestJson(`/api/cards/${cardId}/assignees`, CardResponseSchema, {
    method: "POST",
    body: { userId },
  });
}

export function removeCardAssignee(cardId: string, userId: string): Promise<CardResponse> {
  return requestJson(`/api/cards/${cardId}/assignees/${userId}`, CardResponseSchema, {
    method: "DELETE",
  });
}

export function moveCard(
  cardId: string,
  input: { targetListId?: string; beforeCardId?: string | null; afterCardId?: string | null },
): Promise<CardResponse> {
  return requestJson(`/api/cards/${cardId}/move`, CardResponseSchema, {
    method: "PATCH",
    body: input,
  });
}

export type { CardDto, BoardFilterSummary };
// ---------------------------------------------------------------------------
// Labels & checklists (M2.1)
// ---------------------------------------------------------------------------

export function listBoardLabels(boardId: string): Promise<LabelListResponse> {
  return requestJson(`/api/boards/${boardId}/labels`, LabelListResponseSchema);
}

export function createLabel(
  boardId: string,
  input: { name: string; color: LabelColor },
): Promise<LabelResponse> {
  return requestJson(`/api/boards/${boardId}/labels`, LabelResponseSchema, {
    method: "POST",
    body: input,
  });
}

export function updateLabel(
  labelId: string,
  input: { name?: string; color?: LabelColor },
): Promise<LabelResponse> {
  return requestJson(`/api/labels/${labelId}`, LabelResponseSchema, {
    method: "PATCH",
    body: input,
  });
}

export function deleteLabel(labelId: string): Promise<OkResponse> {
  return requestJson(`/api/labels/${labelId}`, OkResponseSchema, { method: "DELETE" });
}

export function attachCardLabel(cardId: string, labelId: string): Promise<CardResponse> {
  return requestJson(`/api/cards/${cardId}/labels`, CardResponseSchema, {
    method: "POST",
    body: { labelId },
  });
}

export function detachCardLabel(cardId: string, labelId: string): Promise<CardResponse> {
  return requestJson(`/api/cards/${cardId}/labels/${labelId}`, CardResponseSchema, {
    method: "DELETE",
  });
}

export function createChecklist(cardId: string, title: string): Promise<ChecklistResponse> {
  return requestJson(`/api/cards/${cardId}/checklists`, ChecklistResponseSchema, {
    method: "POST",
    body: { title },
  });
}

export function updateChecklist(checklistId: string, title: string): Promise<ChecklistResponse> {
  return requestJson(`/api/checklists/${checklistId}`, ChecklistResponseSchema, {
    method: "PATCH",
    body: { title },
  });
}

export function deleteChecklist(checklistId: string): Promise<OkResponse> {
  return requestJson(`/api/checklists/${checklistId}`, OkResponseSchema, { method: "DELETE" });
}

export function createChecklistItem(
  checklistId: string,
  input: { content: string; afterItemId?: string },
): Promise<ChecklistItemResponse> {
  return requestJson(`/api/checklists/${checklistId}/items`, ChecklistItemResponseSchema, {
    method: "POST",
    body: input,
  });
}

export function updateChecklistItem(
  itemId: string,
  input: {
    content?: string;
    isDone?: boolean;
    beforeItemId?: string | null;
    afterItemId?: string | null;
  },
): Promise<ChecklistItemResponse> {
  return requestJson(`/api/checklist-items/${itemId}`, ChecklistItemResponseSchema, {
    method: "PATCH",
    body: input,
  });
}

export function deleteChecklistItem(itemId: string): Promise<OkResponse> {
  return requestJson(`/api/checklist-items/${itemId}`, OkResponseSchema, { method: "DELETE" });
}

// ---------------------------------------------------------------------------
// Comments & activity (M4.0)
// ---------------------------------------------------------------------------

export function listComments(cardId: string): Promise<CommentListResponse> {
  return requestJson(`/api/cards/${cardId}/comments`, CommentListResponseSchema);
}

export function createComment(cardId: string, body: string): Promise<CommentResponse> {
  return requestJson(`/api/cards/${cardId}/comments`, CommentResponseSchema, {
    method: "POST",
    body: { body },
  });
}

export function updateComment(commentId: string, body: string): Promise<CommentResponse> {
  return requestJson(`/api/comments/${commentId}`, CommentResponseSchema, {
    method: "PATCH",
    body: { body },
  });
}

export function deleteComment(commentId: string): Promise<OkResponse> {
  return requestJson(`/api/comments/${commentId}`, OkResponseSchema, { method: "DELETE" });
}

export function listCardActivity(cardId: string): Promise<ActivityListResponse> {
  return requestJson(`/api/cards/${cardId}/activity`, ActivityListResponseSchema);
}

export function listBoardActivity(boardId: string): Promise<ActivityListResponse> {
  return requestJson(`/api/boards/${boardId}/activity`, ActivityListResponseSchema);
}

// ---------------------------------------------------------------------------
// Mentions & notifications (M4.1)
// ---------------------------------------------------------------------------

export function listMentionCandidates(boardId: string): Promise<MentionCandidateListResponse> {
  return requestJson(`/api/boards/${boardId}/mentions`, MentionCandidateListResponseSchema);
}

export function listNotifications(
  options: { unreadOnly?: boolean; limit?: number } = {},
): Promise<NotificationListResponse> {
  const params = new URLSearchParams();
  if (options.unreadOnly) params.set("unreadOnly", "true");
  if (options.limit) params.set("limit", String(options.limit));
  const query = params.toString();
  return requestJson(`/api/notifications${query ? `?${query}` : ""}`, NotificationListResponseSchema);
}

export function markNotificationRead(notificationId: string): Promise<NotificationReadResponse> {
  return requestJson(`/api/notifications/${notificationId}/read`, NotificationReadResponseSchema, {
    method: "PATCH",
  });
}

export function markAllNotificationsRead(): Promise<NotificationReadResponse> {
  return requestJson("/api/notifications/read-all", NotificationReadResponseSchema, {
    method: "POST",
  });
}

// ---------------------------------------------------------------------------
// Attachments (M4.2)
// ---------------------------------------------------------------------------

export function listAttachments(cardId: string): Promise<AttachmentListResponse> {
  return requestJson(`/api/cards/${cardId}/attachments`, AttachmentListResponseSchema);
}

/** Same-origin download link; the session cookie authorizes it. */
export function attachmentDownloadUrl(attachmentId: string): string {
  return `/api/attachments/${attachmentId}/download`;
}

/**
 * Multipart upload. Uses fetch directly because the JSON helper would set a
 * `content-type` header that breaks multipart parsing.
 */
export async function uploadAttachment(cardId: string, file: File): Promise<AttachmentResponse> {
  const form = new FormData();
  form.append("file", file);

  const res = await fetch(`/api/cards/${cardId}/attachments`, {
    method: "POST",
    body: form,
    credentials: "same-origin",
  });

  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const parsed = ApiErrorSchema.safeParse(json);
    throw new ApiError(res.status, parsed.success ? parsed.data.error : "upload_failed");
  }
  return AttachmentResponseSchema.parse(json);
}

export function deleteAttachment(attachmentId: string): Promise<AttachmentDeleteResponse> {
  return requestJson(`/api/attachments/${attachmentId}`, AttachmentDeleteResponseSchema, {
    method: "DELETE",
  });
}

export type { ChecklistItemDto };
