import { z } from "zod";

/**
 * Shared, framework-agnostic contracts for trello-hipaa.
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

const cuidLike = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+$/i, "expected an opaque identifier");

/** ISO-8601 timestamp string. */
export const TimestampSchema = z.string().datetime({ offset: true });
export type Timestamp = z.infer<typeof TimestampSchema>;

export const CreateWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(120),
});
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceSchema>;

export const CreateBoardSchema = z.object({
  workspaceId: cuidLike,
  name: z.string().trim().min(1).max(200),
});
export type CreateBoardInput = z.infer<typeof CreateBoardSchema>;

export const CreateListSchema = z.object({
  boardId: cuidLike,
  name: z.string().trim().min(1).max(200),
});
export type CreateListInput = z.infer<typeof CreateListSchema>;

/**
 * Card payload. `title`/`description` are user content and MUST never be
 * written to application logs.
 */
export const CreateCardSchema = z.object({
  listId: cuidLike,
  title: z.string().trim().min(1).max(500),
  description: z.string().max(20_000).optional(),
  startDate: TimestampSchema.nullish(),
  dueDate: TimestampSchema.nullish(),
});
export type CreateCardInput = z.infer<typeof CreateCardSchema>;

export const MoveCardSchema = z.object({
  cardId: cuidLike,
  targetListId: cuidLike,
  // Rank of the neighbour the card should be placed after (null = first).
  afterRank: RankSchema.nullable(),
});
export type MoveCardInput = z.infer<typeof MoveCardSchema>;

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

export const CreateLabelSchema = z.object({
  boardId: cuidLike,
  name: z.string().trim().min(1).max(60),
  color: LabelColorSchema,
});
export type CreateLabelInput = z.infer<typeof CreateLabelSchema>;

/** Email-ish login identifier (kept deliberately permissive, never logged). */
export const EmailSchema = z.string().trim().toLowerCase().email().max(254);
export type Email = z.infer<typeof EmailSchema>;

export const LoginSchema = z.object({
  email: EmailSchema,
  password: z.string().min(8).max(200),
});
export type LoginInput = z.infer<typeof LoginSchema>;
