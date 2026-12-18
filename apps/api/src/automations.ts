import {
  SOCKET_EVENTS,
  type AutomationActionConfig,
  type AutomationTriggerConfig,
} from "@cardsystem/shared";
import type { AutomationRule } from "@prisma/client";
import { AUDIT_ACTIONS, writeAudit } from "./audit";
import { prisma } from "./db";
import { cardInclude, commentInclude, toCardDto, toCommentDto } from "./dto";
import { logger, describeError } from "./logger";
import { rankAtEnd, sortByRank } from "./rank";
import { emitToBoard } from "./realtime";

/**
 * Bounded automation runner.
 *
 * Deterministic by construction: it only runs rules that already exist on the
 * board, matches them against a concretely delivered event, and never schedules
 * background work (due-date triggers are driven by an explicit sweep call).
 *
 * Loop prevention: every execution carries a `depth` (hard cap 2) and a
 * `visited` set of `ruleId:cardId` keys, so a chained rule can never re-run for
 * the same card and chains stop after at most two hops.
 */

export const MAX_AUTOMATION_DEPTH = 2;
const SYSTEM_AUTOMATION = "system:automation";

export interface AutomationContext {
  depth: number;
  visited: Set<string>;
  /** Optional system actor (by email) used to attribute POST_SYSTEM_COMMENT. */
  systemActorEmail?: string;
}

export function newAutomationContext(systemActorEmail?: string): AutomationContext {
  return { depth: 0, visited: new Set<string>(), systemActorEmail };
}

export type TriggerEvent =
  | { type: "CARD_MOVED_TO_LIST"; boardId: string; cardId: string; toListId: string; actorId: string | null }
  | { type: "LABEL_ADDED"; boardId: string; cardId: string; labelId: string; actorId: string | null }
  | { type: "CHECKLIST_COMPLETED"; boardId: string; cardId: string; actorId: string | null }
  | { type: "DUE_DATE_OVERDUE"; boardId: string; cardId: string; actorId: string | null }
  | { type: "DUE_DATE_APPROACHING"; boardId: string; cardId: string; actorId: string | null };

interface ActionOutcome {
  followUp?: TriggerEvent;
}

function triggerConfig(rule: AutomationRule): AutomationTriggerConfig {
  return (rule.triggerConfigJson ?? {}) as AutomationTriggerConfig;
}

function actionConfig(rule: AutomationRule): AutomationActionConfig {
  return (rule.actionConfigJson ?? {}) as AutomationActionConfig;
}

function triggerMatches(rule: AutomationRule, event: TriggerEvent): boolean {
  const config = triggerConfig(rule);
  switch (event.type) {
    case "CARD_MOVED_TO_LIST":
      return config.listId === event.toListId;
    case "LABEL_ADDED":
      return config.labelId === event.labelId;
    case "CHECKLIST_COMPLETED":
      return true;
    case "DUE_DATE_OVERDUE":
    case "DUE_DATE_APPROACHING":
      return true;
    default:
      return false;
  }
}

async function refreshedCard(cardId: string) {
  return prisma.card.findUniqueOrThrow({ where: { id: cardId }, include: cardInclude });
}

async function applyAddLabel(rule: AutomationRule, cardId: string): Promise<ActionOutcome | null> {
  const { labelId } = actionConfig(rule);
  if (!labelId) return null;
  const label = await prisma.label.findUnique({ where: { id: labelId } });
  if (!label || label.boardId !== rule.boardId) return null;
  const existing = await prisma.cardLabel.findUnique({
    where: { cardId_labelId: { cardId, labelId: label.id } },
  });
  if (existing) return null;
  await prisma.cardLabel.create({ data: { cardId, labelId: label.id } });
  emitToBoard(rule.boardId, SOCKET_EVENTS.cardLabelUpdated, {
    boardId: rule.boardId,
    card: toCardDto(await refreshedCard(cardId)),
  });
  return {
    followUp: { type: "LABEL_ADDED", boardId: rule.boardId, cardId, labelId: label.id, actorId: null },
  };
}

async function applyRemoveLabel(rule: AutomationRule, cardId: string): Promise<ActionOutcome | null> {
  const { labelId } = actionConfig(rule);
  if (!labelId) return null;
  const existing = await prisma.cardLabel.findUnique({
    where: { cardId_labelId: { cardId, labelId } },
  });
  if (!existing) return null;
  await prisma.cardLabel.delete({ where: { id: existing.id } });
  emitToBoard(rule.boardId, SOCKET_EVENTS.cardLabelUpdated, {
    boardId: rule.boardId,
    card: toCardDto(await refreshedCard(cardId)),
  });
  return {};
}

async function applyAssignMember(rule: AutomationRule, cardId: string): Promise<ActionOutcome | null> {
  const { userId } = actionConfig(rule);
  if (!userId) return null;
  const board = await prisma.board.findUnique({ where: { id: rule.boardId } });
  if (!board) return null;
  const [boardMember, workspaceMember] = await Promise.all([
    prisma.boardMember.findUnique({ where: { boardId_userId: { boardId: rule.boardId, userId } } }),
    prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: board.workspaceId, userId } },
    }),
  ]);
  if (!boardMember && !workspaceMember) return null;
  const existing = await prisma.cardAssignee.findUnique({
    where: { cardId_userId: { cardId, userId } },
  });
  if (existing) return null;
  await prisma.cardAssignee.create({ data: { cardId, userId } });
  emitToBoard(rule.boardId, SOCKET_EVENTS.cardAssigneeUpdated, {
    boardId: rule.boardId,
    card: toCardDto(await refreshedCard(cardId)),
  });
  return {};
}

async function applyMoveCard(rule: AutomationRule, cardId: string): Promise<ActionOutcome | null> {
  const { listId } = actionConfig(rule);
  if (!listId) return null;
  const target = await prisma.list.findUnique({ where: { id: listId } });
  if (!target || target.boardId !== rule.boardId) return null;
  const card = await prisma.card.findUnique({ where: { id: cardId } });
  if (!card || card.listId === target.id) return null;
  const siblings = sortByRank(
    await prisma.card.findMany({
      where: { listId: target.id, archivedAt: null, id: { not: cardId } },
    }),
  );
  const rank = rankAtEnd(siblings.length > 0 ? siblings[siblings.length - 1].rank : null);
  await prisma.card.update({ where: { id: cardId }, data: { listId: target.id, rank } });
  emitToBoard(rule.boardId, SOCKET_EVENTS.cardMoved, {
    boardId: rule.boardId,
    card: toCardDto(await refreshedCard(cardId)),
  });
  return {
    followUp: { type: "CARD_MOVED_TO_LIST", boardId: rule.boardId, cardId, toListId: target.id, actorId: null },
  };
}

async function applyArchive(rule: AutomationRule, cardId: string): Promise<ActionOutcome | null> {
  const card = await prisma.card.findUnique({ where: { id: cardId } });
  if (!card || card.archivedAt !== null) return null;
  await prisma.card.update({ where: { id: cardId }, data: { archivedAt: new Date() } });
  emitToBoard(rule.boardId, SOCKET_EVENTS.cardArchived, {
    boardId: rule.boardId,
    card: toCardDto(await refreshedCard(cardId)),
  });
  return {};
}

async function applySystemComment(
  rule: AutomationRule,
  cardId: string,
  context: AutomationContext,
): Promise<ActionOutcome | null> {
  const { commentTemplate } = actionConfig(rule);
  if (!commentTemplate) return null;
  // Attribute to the configured system actor when one exists, otherwise fall
  // back to the rule creator. Never an anonymous row; body is the fixed,
  // non-PHI template supplied in the config.
  let authorId = rule.createdById;
  if (context.systemActorEmail) {
    const systemUser = await prisma.user.findUnique({ where: { email: context.systemActorEmail } });
    if (systemUser) authorId = systemUser.id;
  }
  if (!authorId) return null;
  const comment = await prisma.comment.create({
    data: { cardId, authorId, body: commentTemplate },
    include: commentInclude,
  });
  emitToBoard(rule.boardId, SOCKET_EVENTS.commentCreated, {
    boardId: rule.boardId,
    cardId,
    commentId: comment.id,
    comment: toCommentDto(comment),
  });
  return {};
}

async function applyAction(
  rule: AutomationRule,
  cardId: string,
  context: AutomationContext,
): Promise<ActionOutcome | null> {
  switch (rule.actionType) {
    case "ADD_LABEL":
      return applyAddLabel(rule, cardId);
    case "REMOVE_LABEL":
      return applyRemoveLabel(rule, cardId);
    case "ASSIGN_MEMBER":
      return applyAssignMember(rule, cardId);
    case "MOVE_CARD_TO_LIST":
      return applyMoveCard(rule, cardId);
    case "ARCHIVE_CARD":
      return applyArchive(rule, cardId);
    case "POST_SYSTEM_COMMENT":
      return applySystemComment(rule, cardId, context);
    default:
      return null;
  }
}

/**
 * Run every enabled rule on the board that matches the delivered event.
 * Returns the number of actions actually executed (audited).
 */
export async function runAutomationTriggers(
  event: TriggerEvent,
  context: AutomationContext,
): Promise<number> {
  if (context.depth > MAX_AUTOMATION_DEPTH) return 0;

  const rules = await prisma.automationRule.findMany({
    where: { boardId: event.boardId, enabled: true, triggerType: event.type },
  });

  let executed = 0;
  for (const rule of rules) {
    if (!triggerMatches(rule, event)) continue;
    const key = `${rule.id}:${event.cardId}`;
    if (context.visited.has(key)) continue;
    if (context.depth >= MAX_AUTOMATION_DEPTH) continue;
    executed += await executeRule(rule, event, context);
  }
  return executed;
}

/** Fire-and-log wrapper for route hooks: automation never breaks the request. */
export async function safeRunAutomationTriggers(
  event: TriggerEvent,
  systemActorEmail?: string,
): Promise<void> {
  try {
    await runAutomationTriggers(event, newAutomationContext(systemActorEmail));
  } catch (err) {
    logger.warn("automation_run_failed", { triggerType: event.type, ...describeError(err) });
  }
}

async function executeRule(
  rule: AutomationRule,
  event: TriggerEvent,
  context: AutomationContext,
): Promise<number> {
  let outcome: ActionOutcome | null;
  try {
    outcome = await applyAction(rule, event.cardId, context);
  } catch (err) {
    logger.warn("automation_action_failed", { ruleId: rule.id, ...describeError(err) });
    return 0;
  }
  if (outcome === null) return 0;

  await writeAudit({
    actorId: null,
    action: AUDIT_ACTIONS.AUTOMATION_EXECUTED,
    entityType: "Card",
    entityId: event.cardId,
    ipAddress: null,
    // Zero-PHI: ids, the trigger/action types and the hop depth only.
    metadataJson: {
      source: SYSTEM_AUTOMATION,
      ruleId: rule.id,
      cardId: event.cardId,
      triggerType: event.type,
      actionType: rule.actionType,
      depth: context.depth,
    },
  });

  if (outcome.followUp) {
    const nextVisited = new Set(context.visited);
    nextVisited.add(`${rule.id}:${event.cardId}`);
    await runAutomationTriggers(outcome.followUp, {
      depth: context.depth + 1,
      visited: nextVisited,
      systemActorEmail: context.systemActorEmail,
    });
  }
  return 1;
}

function dayStartUtc(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** Whole days from `now` to `dueDate` using UTC day boundaries. */
export function daysUntil(dueDate: Date, now: Date): number {
  return Math.round((dayStartUtc(dueDate) - dayStartUtc(now)) / 86_400_000);
}

/**
 * Explicit, deterministic sweep for the due-date triggers. There is no cron in
 * the stack; callers invoke this on demand (or from a scheduler they own), which
 * keeps the behaviour testable.
 */
export async function sweepDueDateAutomations(
  boardId: string,
  now: Date = new Date(),
  systemActorEmail?: string,
): Promise<{ evaluated: number; executed: number }> {
  const rules = await prisma.automationRule.findMany({
    where: {
      boardId,
      enabled: true,
      triggerType: { in: ["DUE_DATE_OVERDUE", "DUE_DATE_APPROACHING"] },
    },
  });
  if (rules.length === 0) return { evaluated: 0, executed: 0 };

  const approachingWindows = rules
    .filter((rule) => rule.triggerType === "DUE_DATE_APPROACHING")
    .map((rule) => triggerConfig(rule).dueWithinDays ?? 3);
  const hasOverdue = rules.some((rule) => rule.triggerType === "DUE_DATE_OVERDUE");

  const cards = await prisma.card.findMany({
    where: { archivedAt: null, list: { boardId } },
  });

  let evaluated = 0;
  let executed = 0;
  for (const card of sortByRank(cards)) {
    if (!card.dueDate) continue;
    evaluated += 1;
    const days = daysUntil(card.dueDate, now);
    if (days < 0) {
      if (hasOverdue) {
        executed += await runAutomationTriggers(
          { type: "DUE_DATE_OVERDUE", boardId, cardId: card.id, actorId: null },
          newAutomationContext(systemActorEmail),
        );
      }
    } else if (approachingWindows.some((window) => days <= window)) {
      executed += await runAutomationTriggers(
        { type: "DUE_DATE_APPROACHING", boardId, cardId: card.id, actorId: null },
        newAutomationContext(systemActorEmail),
      );
    }
  }
  return { evaluated, executed };
}

/** Human-readable description of the action a rule performs (dry-run output). */
export function describeRuleAction(rule: AutomationRule): string {
  const config = actionConfig(rule);
  switch (rule.actionType) {
    case "ADD_LABEL":
      return `Add label ${config.labelId ?? "?"}`;
    case "REMOVE_LABEL":
      return `Remove label ${config.labelId ?? "?"}`;
    case "ASSIGN_MEMBER":
      return `Assign member ${config.userId ?? "?"}`;
    case "MOVE_CARD_TO_LIST":
      return `Move card to list ${config.listId ?? "?"}`;
    case "ARCHIVE_CARD":
      return "Archive the card";
    case "POST_SYSTEM_COMMENT":
      return "Post a system comment";
    default:
      return rule.actionType;
  }
}
