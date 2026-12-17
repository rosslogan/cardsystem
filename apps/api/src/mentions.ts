import type { MentionCandidate } from "@cardsystem/shared";
import { prisma } from "./db";

/**
 * Mention handles.
 *
 * A handle is derived from the member's display name (slugified) and falls back
 * to the local part of their email address, so `@alicee2e` works without ever
 * exposing the address itself. Handles are matched case-insensitively.
 */
export function handleFor(user: { id: string; name: string | null; email: string }): string {
  const source =
    user.name && user.name.trim().length > 0 ? user.name : user.email.split("@")[0] ?? user.id;
  const slug = source.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return slug.length > 0 ? slug : user.id.slice(0, 8).toLowerCase();
}

const MENTION_PATTERN = /@([a-z0-9._-]+)/gi;

/** Raw handles mentioned in `text` (lowercased, de-duplicated, order-stable). */
export function extractMentionHandles(text: string | null | undefined): string[] {
  if (!text) return [];
  const found: string[] = [];
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const handle = match[1].toLowerCase();
    if (!found.includes(handle)) found.push(handle);
  }
  return found;
}

/**
 * Mentionable members of a board: direct board members plus members of the
 * parent workspace. Unknown handles simply never match, so nothing about
 * non-members is revealed.
 */
export async function boardMentionCandidates(boardId: string): Promise<MentionCandidate[]> {
  const board = await prisma.board.findUnique({
    where: { id: boardId },
    select: { workspaceId: true },
  });
  if (!board) return [];

  const [boardMembers, workspaceMembers] = await Promise.all([
    prisma.boardMember.findMany({ where: { boardId }, include: { user: true } }),
    prisma.workspaceMember.findMany({
      where: { workspaceId: board.workspaceId },
      include: { user: true },
    }),
  ]);

  // De-duplicated by user id; the first handle wins if two members slugify the
  // same way.
  const byUserId = new Map<string, MentionCandidate>();
  for (const member of [...boardMembers, ...workspaceMembers]) {
    if (byUserId.has(member.userId)) continue;
    byUserId.set(member.userId, {
      userId: member.userId,
      name: member.user.name,
      handle: handleFor(member.user),
    });
  }

  return [...byUserId.values()].sort((a, b) =>
    a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0,
  );
}

/**
 * Resolve mentioned handles to recipient user ids.
 * Self-mentions are ignored (the actor never notifies themselves).
 */
export async function resolveMentionRecipients(
  boardId: string,
  text: string | null | undefined,
  excludeUserId?: string,
): Promise<string[]> {
  const candidates = await boardMentionCandidates(boardId);
  const byHandle = new Map(candidates.map((candidate) => [candidate.handle, candidate.userId]));

  const recipients: string[] = [];
  for (const handle of extractMentionHandles(text)) {
    const userId = byHandle.get(handle);
    if (userId && userId !== excludeUserId && !recipients.includes(userId)) {
      recipients.push(userId);
    }
  }
  return recipients;
}

/**
 * Recipients for a *newly added* mention: handles present in `nextText` but not
 * in `previousText`, so editing a description or comment does not re-notify.
 */
export async function resolveNewMentionRecipients(
  boardId: string,
  previousText: string | null | undefined,
  nextText: string | null | undefined,
  excludeUserId?: string,
): Promise<string[]> {
  const previous = new Set(extractMentionHandles(previousText));
  const candidates = await boardMentionCandidates(boardId);
  const byHandle = new Map(candidates.map((candidate) => [candidate.handle, candidate.userId]));

  const recipients: string[] = [];
  for (const handle of extractMentionHandles(nextText)) {
    if (previous.has(handle)) continue;
    const userId = byHandle.get(handle);
    if (userId && userId !== excludeUserId && !recipients.includes(userId)) {
      recipients.push(userId);
    }
  }
  return recipients;
}
