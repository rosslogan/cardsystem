import type { Card, List, Role, User } from "@prisma/client";
import { SESSION_COOKIE_NAME } from "../../src/auth/cookies";
import { hashPassword } from "../../src/auth/password";
import { createSession } from "../../src/auth/sessions";
import { prisma } from "../../src/db";

/**
 * Test seeding helpers.
 *
 * The bcrypt hash is computed once per worker and reused: password strength is
 * irrelevant to these RBAC tests and bcrypt(cost 12) is deliberately slow.
 */
let cachedHash: string | null = null;

async function testPasswordHash(): Promise<string> {
  if (!cachedHash) {
    cachedHash = await hashPassword("correct-horse-battery");
  }
  return cachedHash;
}

export interface TestActor {
  user: User;
  token: string;
  /** Ready-to-use Cookie header value for supertest `.set("Cookie", ...)`. */
  cookie: string;
}

export async function createActor(email: string, name = "Test Actor"): Promise<TestActor> {
  const user = await prisma.user.create({
    data: { email, name, passwordHash: await testPasswordHash(), authProvider: "local" },
  });
  const session = await createSession(user.id, {
    idleTimeoutMinutes: 30,
    absoluteTtlMinutes: 720,
  });
  return { user, token: session.token, cookie: `${SESSION_COOKIE_NAME}=${session.token}` };
}

export interface TestWorkspace {
  id: string;
}

export async function seedWorkspace(ownerId: string, name = "Test Workspace"): Promise<TestWorkspace> {
  const workspace = await prisma.workspace.create({ data: { name } });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: ownerId, role: "OWNER" },
  });
  return { id: workspace.id };
}

export async function seedWorkspaceMember(
  workspaceId: string,
  userId: string,
  role: Role,
): Promise<void> {
  await prisma.workspaceMember.create({ data: { workspaceId, userId, role } });
}

export interface TestBoard {
  id: string;
}

export async function seedBoard(
  workspaceId: string,
  name = "Test Board",
  creatorId?: string,
): Promise<TestBoard> {
  const board = await prisma.board.create({ data: { workspaceId, name } });
  if (creatorId) {
    await prisma.boardMember.create({ data: { boardId: board.id, userId: creatorId, role: "ADMIN" } });
  }
  return { id: board.id };
}

export const UNKNOWN_ID = "clzzzzzzzzzzzzzzzzzzzzzzzz";

/** Seed a list with an explicit rank (bypasses the API rank generator). */
export async function seedList(boardId: string, name: string, rank: string): Promise<List> {
  return prisma.list.create({ data: { boardId, name, rank } });
}

/** Seed a card with an explicit rank. */
export async function seedCard(listId: string, title: string, rank: string): Promise<Card> {
  return prisma.card.create({ data: { listId, title, rank } });
}
