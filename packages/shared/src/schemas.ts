import { z } from "zod";

/**
 * Shared, framework-agnostic contracts for cardsystem.
 *
 * These schemas are the single source of truth for request payloads across the
 * API (validation) and the web client (form validation + typed fetches).
 * Nothing in this package may import PHI-bearing content into logs.
 */

/** Board/workspace roles, ordered from most to least privileged. */
export const RoleSchema = z.enum(["OWNER", "ADMIN", "MEMBER", "VIEWER"]);
export type Role = z.infer<typeof RoleSchema>;

/** Identity provider backing a user account. */
export const AuthProviderSchema = z.enum(["local", "entra"]);
export type AuthProvider = z.infer<typeof AuthProviderSchema>;

/** Attachment storage backends. */
export const StorageProviderSchema = z.enum(["local", "s3"]);
export type StorageProvider = z.infer<typeof StorageProviderSchema>;

/** Health payload returned by `GET /api/health`. */
export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  db: z.enum(["up", "down"]),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

/** List/Card ordering: fractional-index-style opaque string rank. */
export const RankSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9]+$/, "rank must be base62-like");
export type Rank = z.infer<typeof RankSchema>;

/** ISO-8601 timestamp string. */
export const TimestampSchema = z.string().datetime({ offset: true });
export type Timestamp = z.infer<typeof TimestampSchema>;

export const LabelColorSchema = z.enum([
  "green",
  "yellow",
  "orange",
  "red",
  "purple",
  "blue",
  "sky",
  "lime",
  "pink",
  "black",
  "grey",
]);
export type LabelColor = z.infer<typeof LabelColorSchema>;

/** Email-ish login identifier (kept deliberately permissive, never logged). */
export const EmailSchema = z.string().trim().toLowerCase().email().max(254);
export type Email = z.infer<typeof EmailSchema>;

export const LoginSchema = z.object({
  email: EmailSchema,
  password: z.string().min(8).max(200),
});
export type LoginInput = z.infer<typeof LoginSchema>;

// ---------------------------------------------------------------------------
// Auth / session contracts (M0.1)
// ---------------------------------------------------------------------------

/** Password policy. Never logged. */
export const PasswordSchema = z.string().min(8).max(200);

export const RegisterSchema = z.object({
  email: EmailSchema,
  password: PasswordSchema,
  name: z.string().trim().min(1).max(120).optional(),
});
export type RegisterInput = z.infer<typeof RegisterSchema>;

/** Safe, public projection of a user. Contains no secrets. */
export const AuthUserSchema = z.object({
  id: z.string().min(1),
  email: EmailSchema,
  name: z.string().nullable(),
  authProvider: z.string().min(1),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;

/** Session metadata exposed to the client (no token, no hash). */
export const SessionInfoSchema = z.object({
  id: z.string().min(1),
  expiresAt: TimestampSchema,
  lastSeenAt: TimestampSchema,
  idleTimeoutMinutes: z.number().int().positive(),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

export const SsoProviderSchema = z.enum(["entra"]);
export type SsoProvider = z.infer<typeof SsoProviderSchema>;

export const AuthConfigResponseSchema = z.object({
  allowPublicRegistration: z.boolean(),
  idleTimeoutMinutes: z.number().int().positive(),
  /** True when an SSO provider is configured; the client shows a button. */
  ssoEnabled: z.boolean(),
  ssoProvider: SsoProviderSchema.nullable(),
  /** Same-origin URL that starts the OIDC authorization-code flow. */
  ssoLoginUrl: z.string().nullable(),
  /** False when the deployment locked local credentials out. */
  localLoginEnabled: z.boolean(),
});
export type AuthConfigResponse = z.infer<typeof AuthConfigResponseSchema>;

export const AuthSuccessResponseSchema = z.object({ user: AuthUserSchema });
export type AuthSuccessResponse = z.infer<typeof AuthSuccessResponseSchema>;

export const MeResponseSchema = z.object({
  user: AuthUserSchema,
  session: SessionInfoSchema,
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const LogoutResponseSchema = z.object({ ok: z.literal(true) });
export type LogoutResponse = z.infer<typeof LogoutResponseSchema>;

export const ApiErrorSchema = z.object({
  error: z.string(),
  message: z.string().optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

// ---------------------------------------------------------------------------
// Workspaces, boards & RBAC contracts (M1.0)
// ---------------------------------------------------------------------------

/** Opaque entity identifier (Prisma cuid). */
export const IdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "invalid identifier");
export type Id = z.infer<typeof IdSchema>;

/** A 6-digit hex colour, e.g. "#1d4ed8". */
export const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a 6-digit hex colour");
export type HexColor = z.infer<typeof HexColorSchema>;

/** Curated high-contrast board theme presets (see apps/web `boardThemes.ts`). */
export const BoardThemeIdSchema = z.enum([
  "deep-ocean",
  "slate-indigo",
  "forest",
  "plum",
  "warm-charcoal",
  "high-contrast-mono",
  "teal-dusk",
  "amber-slate",
]);
export type BoardThemeId = z.infer<typeof BoardThemeIdSchema>;

/** UI density: `compact` (default) packs more on screen than `comfortable`. */
export const DensityModeSchema = z.enum(["compact", "comfortable"]);
export type DensityMode = z.infer<typeof DensityModeSchema>;

/** Bounded personal UI overrides (small string/number/boolean flags). */
export const UiOverridesSchema = z.record(
  z.string().max(40),
  z.union([z.string().max(80), z.number(), z.boolean()]),
);
export type UiOverrides = z.infer<typeof UiOverridesSchema>;

/** Per-user UI preferences DTO (server-side source of truth when signed in). */
export const UserPreferenceDtoSchema = z.object({
  colorblindPatternMode: z.boolean(),
  densityMode: DensityModeSchema,
  uiOverrides: UiOverridesSchema.nullable(),
});
export type UserPreferenceDto = z.infer<typeof UserPreferenceDtoSchema>;

export const UserPreferencesResponseSchema = z.object({ preferences: UserPreferenceDtoSchema });
export type UserPreferencesResponse = z.infer<typeof UserPreferencesResponseSchema>;

/** PATCH body: at least one preference, validated and bounded. */
export const UpdateUserPreferencesSchema = z
  .object({
    colorblindPatternMode: z.boolean().optional(),
    densityMode: DensityModeSchema.optional(),
    uiOverrides: UiOverridesSchema.nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "at least one preference is required",
  });
export type UpdateUserPreferencesInput = z.infer<typeof UpdateUserPreferencesSchema>;

/**
 * Workspace roles. The creator is OWNER; OWNER/ADMIN may manage members and
 * update the workspace; MEMBER may view and create boards.
 */
export const WorkspaceRoleSchema = z.enum(["OWNER", "ADMIN", "MEMBER"]);
export type WorkspaceRole = z.infer<typeof WorkspaceRoleSchema>;

/**
 * Board roles. ADMIN manages the board and its members; MEMBER works on the
 * board; VIEWER has read-only access.
 */
export const BoardRoleSchema = z.enum(["ADMIN", "MEMBER", "VIEWER"]);
export type BoardRole = z.infer<typeof BoardRoleSchema>;

const EntityNameSchema = z.string().trim().min(1).max(200);

/** A workspace as seen by the requesting user, including their role. */
export const WorkspaceSchema = z.object({
  id: IdSchema,
  name: z.string(),
  role: WorkspaceRoleSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Workspace = z.infer<typeof WorkspaceSchema>;

export const WorkspaceMemberSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  email: EmailSchema,
  name: z.string().nullable(),
  role: WorkspaceRoleSchema,
  createdAt: TimestampSchema,
});
export type WorkspaceMember = z.infer<typeof WorkspaceMemberSchema>;

export const CreateWorkspaceSchema = z.object({ name: EntityNameSchema });
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceSchema>;

export const UpdateWorkspaceSchema = z.object({ name: EntityNameSchema });
export type UpdateWorkspaceInput = z.infer<typeof UpdateWorkspaceSchema>;

export const AddWorkspaceMemberSchema = z
  .object({
    userId: IdSchema.optional(),
    email: EmailSchema.optional(),
    role: z.enum(["ADMIN", "MEMBER"]),
  })
  .refine((v) => Boolean(v.userId) !== Boolean(v.email), {
    message: "provide exactly one of userId or email",
    path: ["userId"],
  });
export type AddWorkspaceMemberInput = z.infer<typeof AddWorkspaceMemberSchema>;

/** A board as seen by the requesting user. `role` is null when access is via
 * the parent workspace rather than a direct board membership. */
export const BoardSchema = z.object({
  id: IdSchema,
  workspaceId: IdSchema,
  name: z.string(),
  role: BoardRoleSchema.nullable(),
  /** Curated visual theme preset id. */
  theme: BoardThemeIdSchema,
  /** Optional bounded custom accent colour overriding the preset, or null. */
  customAccentHex: HexColorSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Board = z.infer<typeof BoardSchema>;

export const BoardMemberSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  email: EmailSchema,
  name: z.string().nullable(),
  role: BoardRoleSchema,
  createdAt: TimestampSchema,
});
export type BoardMember = z.infer<typeof BoardMemberSchema>;

export const CreateBoardSchema = z.object({
  workspaceId: IdSchema,
  name: EntityNameSchema,
});
export type CreateBoardInput = z.infer<typeof CreateBoardSchema>;

export const UpdateBoardSchema = z.object({ name: EntityNameSchema });
export type UpdateBoardInput = z.infer<typeof UpdateBoardSchema>;

/** Board appearance update: a preset id plus an optional custom accent. */
export const UpdateBoardThemeSchema = z
  .object({
    theme: BoardThemeIdSchema,
    customAccentHex: HexColorSchema.nullable().optional(),
  })
  .strict();
export type UpdateBoardThemeInput = z.infer<typeof UpdateBoardThemeSchema>;

export const AddBoardMemberSchema = z
  .object({
    userId: IdSchema.optional(),
    email: EmailSchema.optional(),
    role: BoardRoleSchema,
  })
  .refine((v) => Boolean(v.userId) !== Boolean(v.email), {
    message: "provide exactly one of userId or email",
    path: ["userId"],
  });
export type AddBoardMemberInput = z.infer<typeof AddBoardMemberSchema>;

// Response envelopes

export const WorkspaceListResponseSchema = z.object({
  workspaces: z.array(WorkspaceSchema),
});
export type WorkspaceListResponse = z.infer<typeof WorkspaceListResponseSchema>;

export const WorkspaceResponseSchema = z.object({ workspace: WorkspaceSchema });
export type WorkspaceResponse = z.infer<typeof WorkspaceResponseSchema>;

export const WorkspaceDetailResponseSchema = z.object({
  workspace: WorkspaceSchema,
  members: z.array(WorkspaceMemberSchema),
});
export type WorkspaceDetailResponse = z.infer<typeof WorkspaceDetailResponseSchema>;

export const WorkspaceMemberResponseSchema = z.object({
  member: WorkspaceMemberSchema,
  created: z.boolean(),
});
export type WorkspaceMemberResponse = z.infer<typeof WorkspaceMemberResponseSchema>;

export const BoardListResponseSchema = z.object({ boards: z.array(BoardSchema) });
export type BoardListResponse = z.infer<typeof BoardListResponseSchema>;

export const BoardResponseSchema = z.object({ board: BoardSchema });
export type BoardResponse = z.infer<typeof BoardResponseSchema>;

export const BoardMemberResponseSchema = z.object({
  member: BoardMemberSchema,
  created: z.boolean(),
});
export type BoardMemberResponse = z.infer<typeof BoardMemberResponseSchema>;

// ---------------------------------------------------------------------------
// Lists & cards (M1.1) - fractional indexing
// ---------------------------------------------------------------------------

/** Opaque, lexicographically sortable base62 rank string. */
export const RankValueSchema = z.string().min(1).max(128);
export type RankValue = z.infer<typeof RankValueSchema>;

export const ListDtoSchema = z.object({
  id: IdSchema,
  boardId: IdSchema,
  name: z.string(),
  rank: RankValueSchema,
  archivedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ListDto = z.infer<typeof ListDtoSchema>;

/** A user assigned to a card. Identity fields are returned only to callers
 * with board/workspace access and are never written to logs. */
export const CardAssigneeDtoSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  name: z.string().nullable(),
  email: EmailSchema,
  createdAt: TimestampSchema,
});
export type CardAssigneeDto = z.infer<typeof CardAssigneeDtoSchema>;

// ---------------------------------------------------------------------------
// Labels & checklists (M2.1)
// ---------------------------------------------------------------------------

/** A board-scoped label. `name` is user content and is never written to logs. */
export const LabelDtoSchema = z.object({
  id: IdSchema,
  boardId: IdSchema,
  name: z.string(),
  color: LabelColorSchema,
});
export type LabelDto = z.infer<typeof LabelDtoSchema>;

export const LabelResponseSchema = z.object({ label: LabelDtoSchema });
export type LabelResponse = z.infer<typeof LabelResponseSchema>;

export const LabelListResponseSchema = z.object({ labels: z.array(LabelDtoSchema) });
export type LabelListResponse = z.infer<typeof LabelListResponseSchema>;

export const CreateLabelSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: LabelColorSchema,
});
export type CreateLabelInput = z.infer<typeof CreateLabelSchema>;

export const UpdateLabelSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    color: LabelColorSchema.optional(),
  })
  .refine((v) => v.name !== undefined || v.color !== undefined, {
    message: "provide at least one of name or color",
  });
export type UpdateLabelInput = z.infer<typeof UpdateLabelSchema>;

/** Attach/detach an existing board label on a card. */
export const CardLabelToggleSchema = z.object({ labelId: IdSchema });
export type CardLabelToggleInput = z.infer<typeof CardLabelToggleSchema>;

/** A single checklist item. `content` is user content and is never logged. */
export const ChecklistItemDtoSchema = z.object({
  id: IdSchema,
  checklistId: IdSchema,
  content: z.string(),
  isDone: z.boolean(),
  rank: RankValueSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ChecklistItemDto = z.infer<typeof ChecklistItemDtoSchema>;

export const ChecklistDtoSchema = z.object({
  id: IdSchema,
  cardId: IdSchema,
  title: z.string(),
  rank: RankValueSchema,
  items: z.array(ChecklistItemDtoSchema),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ChecklistDto = z.infer<typeof ChecklistDtoSchema>;

export const CreateChecklistSchema = z.object({
  title: z.string().trim().min(1).max(200),
});
export type CreateChecklistInput = z.infer<typeof CreateChecklistSchema>;

export const UpdateChecklistSchema = z.object({
  title: z.string().trim().min(1).max(200),
});
export type UpdateChecklistInput = z.infer<typeof UpdateChecklistSchema>;

export const CreateChecklistItemSchema = z.object({
  content: z.string().trim().min(1).max(500),
  /** Insert after this sibling item; omitted = append at the end. */
  afterItemId: IdSchema.optional(),
});
export type CreateChecklistItemInput = z.infer<typeof CreateChecklistItemSchema>;

export const UpdateChecklistItemSchema = z
  .object({
    content: z.string().trim().min(1).max(500).optional(),
    isDone: z.boolean().optional(),
    beforeItemId: IdSchema.nullish(),
    afterItemId: IdSchema.nullish(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined), {
    message: "provide at least one field to update",
  });
export type UpdateChecklistItemInput = z.infer<typeof UpdateChecklistItemSchema>;

export const ChecklistResponseSchema = z.object({ checklist: ChecklistDtoSchema });
export type ChecklistResponse = z.infer<typeof ChecklistResponseSchema>;

export const ChecklistItemResponseSchema = z.object({ item: ChecklistItemDtoSchema });
export type ChecklistItemResponse = z.infer<typeof ChecklistItemResponseSchema>;

export const OkResponseSchema = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof OkResponseSchema>;

// ---------------------------------------------------------------------------
// Board search & filtering (M2.2)
// ---------------------------------------------------------------------------

/** Due-date buckets offered by the board filter bar. */
export const DueFilterSchema = z.enum([
  "overdue",
  "due_soon",
  "no_due_date",
  "has_due_date",
  "completed",
]);
export type DueFilter = z.infer<typeof DueFilterSchema>;

/** Assignee-filter sentinel matching cards with no assignees. */
export const UNASSIGNED_ASSIGNEE = "unassigned";

const csvIds = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((value) => {
    if (value === undefined) return [] as string[];
    const parts = Array.isArray(value) ? value : value.split(",");
    return parts.map((part) => part.trim()).filter((part) => part.length > 0);
  });

/**
 * Query-string filter accepted by `GET /api/boards/:boardId`.
 * Every field is optional: with none supplied the route returns the full
 * active snapshot, exactly as before.
 */
export const BoardFilterSchema = z.object({
  /** Free-text match against card title/description. Never logged. */
  q: z.string().trim().max(200).optional(),
  labelIds: csvIds,
  assigneeIds: csvIds,
  dueFilter: DueFilterSchema.optional(),
  includeArchived: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((value) => value === true || value === "true"),
});
export type BoardFilter = z.infer<typeof BoardFilterSchema>;

const ID_LIST_MAX = 50;
const IdListSchema = z.array(IdSchema).max(ID_LIST_MAX);

/** Normalised filter state used by the client and echoed in responses. */
export const BoardFilterStateSchema = z.object({
  q: z.string().max(200),
  labelIds: IdListSchema,
  assigneeIds: IdListSchema,
  dueFilter: DueFilterSchema.nullable(),
  includeArchived: z.boolean(),
});
export type BoardFilterState = z.infer<typeof BoardFilterStateSchema>;

/** Match counts for the board filter bar. */
export const BoardFilterSummarySchema = z.object({
  /** Cards returned after filtering. */
  matchedCards: z.number().int().nonnegative(),
  /** Cards in scope before text/label/assignee/due filtering. */
  totalCards: z.number().int().nonnegative(),
  /** True when at least one filter narrowed the result. */
  active: z.boolean(),
});
export type BoardFilterSummary = z.infer<typeof BoardFilterSummarySchema>;

/** Card payload. `title`/`description` are user content and MUST never be
 * written to application logs. */
export const CardDtoSchema = z.object({
  id: IdSchema,
  listId: IdSchema,
  title: z.string(),
  description: z.string().nullable(),
  startDate: TimestampSchema.nullable(),
  dueDate: TimestampSchema.nullable(),
  rank: RankValueSchema,
  archivedAt: TimestampSchema.nullable(),
  assignees: z.array(CardAssigneeDtoSchema),
  labels: z.array(LabelDtoSchema),
  checklists: z.array(ChecklistDtoSchema),
  /** Number of comments on the card (count only - never the bodies). */
  commentCount: z.number().int().nonnegative(),
  /** Number of attachments on the card. */
  attachmentCount: z.number().int().nonnegative(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type CardDto = z.infer<typeof CardDtoSchema>;

/** A list together with its non-archived cards, both rank-ordered. */
export const ListWithCardsSchema = ListDtoSchema.extend({
  cards: z.array(CardDtoSchema),
});
export type ListWithCards = z.infer<typeof ListWithCardsSchema>;

export const CreateListSchema = z.object({
  name: z.string().trim().min(1).max(200),
  /** Insert after this list; omitted = append at the end of the board. */
  afterListId: IdSchema.optional(),
});
export type CreateListInput = z.infer<typeof CreateListSchema>;

export const UpdateListSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    archived: z.boolean().optional(),
  })
  .refine((v) => v.name !== undefined || v.archived !== undefined, {
    message: "provide at least one of name or archived",
  });
export type UpdateListInput = z.infer<typeof UpdateListSchema>;

export const CreateCardSchema = z.object({
  title: z.string().trim().min(1).max(500),
  description: z.string().max(20_000).nullable().optional(),
  startDate: TimestampSchema.nullish(),
  dueDate: TimestampSchema.nullish(),
  /** Insert after this card; omitted = append at the end of the list. */
  afterCardId: IdSchema.optional(),
});
export type CreateCardInput = z.infer<typeof CreateCardSchema>;

export const UpdateCardSchema = z  .object({
    title: z.string().trim().min(1).max(500).optional(),
    description: z.string().max(20_000).nullable().optional(),
    startDate: TimestampSchema.nullable().optional(),
    dueDate: TimestampSchema.nullable().optional(),
    /** true archives, false restores. */
    archived: z.boolean().optional(),
    /** Explicit archive timestamp, or null to restore/clear. */
    archivedAt: TimestampSchema.nullable().optional(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined), {
    message: "provide at least one field to update",
  });
export type UpdateCardInput = z.infer<typeof UpdateCardSchema>;

/** Assign a user (by id) to a card. */export const AssignCardUserSchema = z.object({ userId: IdSchema });
export type AssignCardUserInput = z.infer<typeof AssignCardUserSchema>;

// ---------------------------------------------------------------------------
// Calendar scheduling (M5.0)
// ---------------------------------------------------------------------------

/**
 * Calendar reschedule payload: PATCH /api/cards/:cardId accepts this shape to
 * move a card to another due date, or to clear it (`dueDate: null`), which
 * returns it to the undated set.
 */
export const RescheduleCardSchema = z.object({
  dueDate: TimestampSchema.nullable(),
});
export type RescheduleCardInput = z.infer<typeof RescheduleCardSchema>;

/**
 * Timeline range update: PATCH /api/cards/:cardId accepts this shape to move or
 * resize a card's span. Either date may be set or cleared; when both are
 * present the API rejects an inverted range with `invalid_date_range`.
 */
export const RescheduleCardRangeSchema = z.object({
  startDate: TimestampSchema.nullable(),
  dueDate: TimestampSchema.nullable(),
});
export type RescheduleCardRangeInput = z.infer<typeof RescheduleCardRangeSchema>;


export const ListResponseSchema = z.object({ list: ListDtoSchema });
export type ListResponse = z.infer<typeof ListResponseSchema>;

export const CardResponseSchema = z.object({ card: CardDtoSchema });
export type CardResponse = z.infer<typeof CardResponseSchema>;

/** Full board snapshot: board, members, and rank-ordered lists with cards. */
export const BoardDetailResponseSchema = z.object({
  board: BoardSchema,
  members: z.array(BoardMemberSchema),
  lists: z.array(ListWithCardsSchema),
  labels: z.array(LabelDtoSchema),
  summary: BoardFilterSummarySchema,
  /** The caller's workspace role, so the client can mirror board-manage authz. */
  callerWorkspaceRole: WorkspaceRoleSchema.nullable(),
});
export type BoardDetailResponse = z.infer<typeof BoardDetailResponseSchema>;

/** Archived lists and archived cards on a board (for the Archived drawer). */
export const ArchivedBoardResponseSchema = z.object({
  lists: z.array(ListDtoSchema),
  cards: z.array(CardDtoSchema),
});
export type ArchivedBoardResponse = z.infer<typeof ArchivedBoardResponseSchema>;

// ---------------------------------------------------------------------------
// Reordering / moves (M1.2)
// ---------------------------------------------------------------------------

/**
 * Insertion position expressed as neighbours.
 *
 * Resolution order: `after*` when supplied, otherwise `before*`, otherwise the
 * item is moved to the end. Only the moved row's `rank` is written - no other
 * row is renumbered.
 */
export const MoveListSchema = z.object({
  beforeListId: IdSchema.nullish(),
  afterListId: IdSchema.nullish(),
});
export type MoveListInput = z.infer<typeof MoveListSchema>;

/** Move a card within its list or into another list on the same board. */
export const MoveCardSchema = z.object({
  /** Defaults to the card's current list (same-list reorder). */
  targetListId: IdSchema.optional(),
  beforeCardId: IdSchema.nullish(),
  afterCardId: IdSchema.nullish(),
});
export type MoveCardInput = z.infer<typeof MoveCardSchema>;

// ---------------------------------------------------------------------------
// List actions & duplication (M3.2)
// ---------------------------------------------------------------------------

/** Duplicate a card, optionally into another list on the same board. */
export const DuplicateCardSchema = z.object({ targetListId: IdSchema.optional() }).strict();
export type DuplicateCardInput = z.infer<typeof DuplicateCardSchema>;

/** Copy a list (and its non-archived cards) within the same board. */
export const CopyListSchema = z
  .object({ name: z.string().trim().min(1).max(200).optional() })
  .strict();
export type CopyListInput = z.infer<typeof CopyListSchema>;

/** Deterministic sort keys for a list's cards. */
export const ListSortKeySchema = z.enum([
  "dueDateAsc",
  "dueDateDesc",
  "titleAsc",
  "createdAtDesc",
]);
export type ListSortKey = z.infer<typeof ListSortKeySchema>;

export const SortListCardsSchema = z.object({ by: ListSortKeySchema }).strict();
export type SortListCardsInput = z.infer<typeof SortListCardsSchema>;

export const MoveAllCardsSchema = z.object({ targetListId: IdSchema }).strict();
export type MoveAllCardsInput = z.infer<typeof MoveAllCardsSchema>;

/** Result of a list sort: the list plus its newly ordered cards. */
export const SortListResponseSchema = z.object({
  list: ListDtoSchema,
  cards: z.array(CardDtoSchema),
});
export type SortListResponse = z.infer<typeof SortListResponseSchema>;

/** Result of moving every card out of a list. */
export const MoveAllCardsResponseSchema = z.object({
  moved: z.number().int().nonnegative(),
  targetListId: IdSchema,
});
export type MoveAllCardsResponse = z.infer<typeof MoveAllCardsResponseSchema>;

// ---------------------------------------------------------------------------
// Bounded trigger -> action automations (M4.1)
// ---------------------------------------------------------------------------

export const AUTOMATION_TRIGGER_TYPES = [
  "CARD_MOVED_TO_LIST",
  "LABEL_ADDED",
  "CHECKLIST_COMPLETED",
  "DUE_DATE_OVERDUE",
  "DUE_DATE_APPROACHING",
] as const;
export const AutomationTriggerTypeSchema = z.enum(AUTOMATION_TRIGGER_TYPES);
export type AutomationTriggerType = z.infer<typeof AutomationTriggerTypeSchema>;

export const AUTOMATION_ACTION_TYPES = [
  "ADD_LABEL",
  "REMOVE_LABEL",
  "ASSIGN_MEMBER",
  "MOVE_CARD_TO_LIST",
  "ARCHIVE_CARD",
  "POST_SYSTEM_COMMENT",
] as const;
export const AutomationActionTypeSchema = z.enum(AUTOMATION_ACTION_TYPES);
export type AutomationActionType = z.infer<typeof AutomationActionTypeSchema>;

/** Trigger config: structural ids / numbers only (never content). */
export const AutomationTriggerConfigSchema = z
  .object({
    listId: IdSchema.optional(),
    labelId: IdSchema.optional(),
    dueWithinDays: z.number().int().min(1).max(30).optional(),
  })
  .strict();
export type AutomationTriggerConfig = z.infer<typeof AutomationTriggerConfigSchema>;

/** Action config: structural ids plus an optional fixed comment template. */
export const AutomationActionConfigSchema = z
  .object({
    labelId: IdSchema.optional(),
    userId: IdSchema.optional(),
    listId: IdSchema.optional(),
    commentTemplate: z.string().trim().min(1).max(280).optional(),
  })
  .strict();
export type AutomationActionConfig = z.infer<typeof AutomationActionConfigSchema>;

/** Cross-field config check shared by the API and the web client. */
export function checkTriggerConfig(
  type: AutomationTriggerType,
  config: AutomationTriggerConfig,
): string | null {
  if (type === "CARD_MOVED_TO_LIST" && !config.listId) return "listId is required";
  if (type === "LABEL_ADDED" && !config.labelId) return "labelId is required";
  if (type === "DUE_DATE_APPROACHING" && config.dueWithinDays === undefined) {
    return "dueWithinDays is required";
  }
  return null;
}

export function checkActionConfig(
  type: AutomationActionType,
  config: AutomationActionConfig,
): string | null {
  if ((type === "ADD_LABEL" || type === "REMOVE_LABEL") && !config.labelId) {
    return "labelId is required";
  }
  if (type === "ASSIGN_MEMBER" && !config.userId) return "userId is required";
  if (type === "MOVE_CARD_TO_LIST" && !config.listId) return "listId is required";
  if (type === "POST_SYSTEM_COMMENT" && !config.commentTemplate) {
    return "commentTemplate is required";
  }
  return null;
}

export const AutomationRuleDtoSchema = z.object({
  id: IdSchema,
  boardId: IdSchema,
  name: z.string(),
  enabled: z.boolean(),
  triggerType: AutomationTriggerTypeSchema,
  triggerConfig: AutomationTriggerConfigSchema,
  actionType: AutomationActionTypeSchema,
  actionConfig: AutomationActionConfigSchema,
  createdById: IdSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type AutomationRuleDto = z.infer<typeof AutomationRuleDtoSchema>;

export const AutomationRuleListResponseSchema = z.object({
  automations: z.array(AutomationRuleDtoSchema),
});
export type AutomationRuleListResponse = z.infer<typeof AutomationRuleListResponseSchema>;

export const AutomationRuleResponseSchema = z.object({ automation: AutomationRuleDtoSchema });
export type AutomationRuleResponse = z.infer<typeof AutomationRuleResponseSchema>;

export const CreateAutomationRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    enabled: z.boolean().optional(),
    triggerType: AutomationTriggerTypeSchema,
    triggerConfig: AutomationTriggerConfigSchema,
    actionType: AutomationActionTypeSchema,
    actionConfig: AutomationActionConfigSchema,
  })
  .superRefine((value, ctx) => {
    const triggerIssue = checkTriggerConfig(value.triggerType, value.triggerConfig);
    if (triggerIssue) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["triggerConfig"], message: triggerIssue });
    const actionIssue = checkActionConfig(value.actionType, value.actionConfig);
    if (actionIssue) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["actionConfig"], message: actionIssue });
  });
export type CreateAutomationRuleInput = z.infer<typeof CreateAutomationRuleSchema>;

export const UpdateAutomationRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    triggerConfig: AutomationTriggerConfigSchema.optional(),
    actionConfig: AutomationActionConfigSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "at least one field is required",
  });
export type UpdateAutomationRuleInput = z.infer<typeof UpdateAutomationRuleSchema>;

/** Dry-run result: how many cards matched and what the rule would do. */
export const AutomationTestResponseSchema = z.object({
  matchedCards: z.number().int().nonnegative(),
  planned: z.array(
    z.object({
      cardId: IdSchema.nullable(),
      actionType: AutomationActionTypeSchema,
      description: z.string(),
    }),
  ),
});
export type AutomationTestResponse = z.infer<typeof AutomationTestResponseSchema>;

/** Result of a deterministic due-date sweep. */
export const AutomationSweepResponseSchema = z.object({
  evaluated: z.number().int().nonnegative(),
  executed: z.number().int().nonnegative(),
});
export type AutomationSweepResponse = z.infer<typeof AutomationSweepResponseSchema>;

// ---------------------------------------------------------------------------
// Comments & activity streams (M4.0)
// ---------------------------------------------------------------------------

/**
 * A card comment. `body` is user content and MUST never be written to
 * application logs. `authorName` is a display name for board members only -
 * no email address is exposed.
 */
export const CommentDtoSchema = z.object({
  id: IdSchema,
  cardId: IdSchema,
  authorId: IdSchema,
  authorName: z.string().nullable(),
  body: z.string(),
  editedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type CommentDto = z.infer<typeof CommentDtoSchema>;

const CommentBodySchema = z.string().trim().min(1).max(10_000);

export const CreateCommentSchema = z.object({ body: CommentBodySchema });
export type CreateCommentInput = z.infer<typeof CreateCommentSchema>;

export const UpdateCommentSchema = z.object({ body: CommentBodySchema });
export type UpdateCommentInput = z.infer<typeof UpdateCommentSchema>;

export const CommentResponseSchema = z.object({ comment: CommentDtoSchema });
export type CommentResponse = z.infer<typeof CommentResponseSchema>;

export const CommentListResponseSchema = z.object({ comments: z.array(CommentDtoSchema) });
export type CommentListResponse = z.infer<typeof CommentListResponseSchema>;

/** Structural verbs recorded in the activity stream (never user content). */
export const ACTIVITY_VERBS = [
  "board.updated",
  "list.created",
  "list.updated",
  "list.archived",
  "list.moved",
  "card.created",
  "card.updated",
  "card.archived",
  "card.restored",
  "card.moved",
  "comment.created",
  "comment.updated",
  "comment.deleted",
  "attachment.created",
  "attachment.deleted",
] as const;

export const ActivityVerbSchema = z.enum(ACTIVITY_VERBS);
export type ActivityVerb = z.infer<typeof ActivityVerbSchema>;

/**
 * One activity stream entry. `payload` carries structural identifiers only
 * (ids, booleans) - never titles, descriptions or comment bodies.
 */
export const ActivityItemDtoSchema = z.object({
  id: IdSchema,
  boardId: IdSchema,
  cardId: IdSchema.nullable(),
  verb: ActivityVerbSchema,
  payload: z.record(z.unknown()).nullable(),
  actorId: IdSchema.nullable(),
  actorName: z.string().nullable(),
  createdAt: TimestampSchema,
});
export type ActivityItemDto = z.infer<typeof ActivityItemDtoSchema>;

export const ActivityListResponseSchema = z.object({ activity: z.array(ActivityItemDtoSchema) });
export type ActivityListResponse = z.infer<typeof ActivityListResponseSchema>;

// ---------------------------------------------------------------------------
// Mentions & notifications (M4.1)
// ---------------------------------------------------------------------------

export const NotificationKindSchema = z.enum(["MENTION"]);
export type NotificationKind = z.infer<typeof NotificationKindSchema>;

/**
 * An in-app notification. Structural ids plus the actor's display name only -
 * no comment text, card titles or email addresses are stored or returned.
 */
export const NotificationDtoSchema = z.object({
  id: IdSchema,
  kind: NotificationKindSchema,
  actorId: IdSchema.nullable(),
  actorName: z.string().nullable(),
  boardId: IdSchema.nullable(),
  cardId: IdSchema.nullable(),
  commentId: IdSchema.nullable(),
  readAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
});
export type NotificationDto = z.infer<typeof NotificationDtoSchema>;

export const NotificationListResponseSchema = z.object({
  notifications: z.array(NotificationDtoSchema),
  unreadCount: z.number().int().nonnegative(),
});
export type NotificationListResponse = z.infer<typeof NotificationListResponseSchema>;

export const NotificationReadResponseSchema = z.object({
  ok: z.literal(true),
  unreadCount: z.number().int().nonnegative(),
});
export type NotificationReadResponse = z.infer<typeof NotificationReadResponseSchema>;

/** A board member a user can mention, with the handle to type after `@`. */
export const MentionCandidateSchema = z.object({
  userId: IdSchema,
  name: z.string().nullable(),
  handle: z.string().min(1),
});
export type MentionCandidate = z.infer<typeof MentionCandidateSchema>;

export const MentionCandidateListResponseSchema = z.object({
  candidates: z.array(MentionCandidateSchema),
});
export type MentionCandidateListResponse = z.infer<typeof MentionCandidateListResponseSchema>;

// ---------------------------------------------------------------------------
// Attachments (M4.2)
// ---------------------------------------------------------------------------

/** An attachment's metadata. File bytes live behind the StorageProvider. */
export const AttachmentDtoSchema = z.object({
  id: IdSchema,
  cardId: IdSchema,
  uploaderId: IdSchema,
  uploaderName: z.string().nullable(),
  fileName: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int().nonnegative(),
  checksumSha256: z.string().nullable(),
  createdAt: TimestampSchema,
});
export type AttachmentDto = z.infer<typeof AttachmentDtoSchema>;

/** Upload policy advertised to the client so it can pre-validate. */
export const AttachmentPolicySchema = z.object({
  storageProvider: z.enum(["local", "s3"]),
  maxBytes: z.number().int().positive(),
  allowedMimeTypes: z.array(z.string()),
});
export type AttachmentPolicy = z.infer<typeof AttachmentPolicySchema>;

export const AttachmentListResponseSchema = z.object({
  attachments: z.array(AttachmentDtoSchema),
  policy: AttachmentPolicySchema,
});
export type AttachmentListResponse = z.infer<typeof AttachmentListResponseSchema>;

export const AttachmentResponseSchema = z.object({ attachment: AttachmentDtoSchema });
export type AttachmentResponse = z.infer<typeof AttachmentResponseSchema>;

export const AttachmentDeleteResponseSchema = z.object({ ok: z.literal(true) });
export type AttachmentDeleteResponse = z.infer<typeof AttachmentDeleteResponseSchema>;


// ---------------------------------------------------------------------------
// Entra group -> workspace role mapping (M6.0)
// ---------------------------------------------------------------------------

/**
 * One mapping rule: members of the Entra group `groupId` become a member of
 * `workspaceId` with `role` after signing in through SSO.
 */
export const EntraGroupRoleRuleSchema = z.object({
  groupId: z.string().min(1),
  workspaceId: IdSchema,
  role: WorkspaceRoleSchema,
});
export type EntraGroupRoleRule = z.infer<typeof EntraGroupRoleRuleSchema>;

export const EntraGroupRoleMapSchema = z.array(EntraGroupRoleRuleSchema);
export type EntraGroupRoleMap = z.infer<typeof EntraGroupRoleMapSchema>;
