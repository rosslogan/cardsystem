import {
  checkActionConfig,
  checkTriggerConfig,
  CreateAutomationRuleSchema,
  UpdateAutomationRuleSchema,
  type AutomationActionConfig,
  type AutomationActionType,
  type AutomationRuleListResponse,
  type AutomationRuleResponse,
  type AutomationSweepResponse,
  type AutomationTestResponse,
  type AutomationTriggerConfig,
  type AutomationTriggerType,
} from "@cardsystem/shared";
import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { auditAuthzDenied, canManageBoard, getBoardAccess } from "../access";
import { prisma } from "../db";
import { toAutomationRuleDto } from "../dto";
import { sendError, sendValidationError } from "../http";
import { requireAuth } from "../auth/middleware";
import { daysUntil, describeRuleAction, sweepDueDateAutomations } from "../automations";
import { sortByRank } from "../rank";

/**
 * Board automations.
 *
 * `GET` is readable by any board member; every mutation requires board
 * ADMIN (or workspace OWNER/ADMIN). Configs are validated against the selected
 * trigger/action types and every referenced id must belong to the board.
 */

async function validateRuleRefs(
  boardId: string,
  triggerConfig: AutomationTriggerConfig,
  actionConfig: AutomationActionConfig,
): Promise<string | null> {
  if (triggerConfig.listId) {
    const list = await prisma.list.findUnique({ where: { id: triggerConfig.listId } });
    if (!list || list.boardId !== boardId) return "trigger_list_not_on_board";
  }
  if (triggerConfig.labelId) {
    const label = await prisma.label.findUnique({ where: { id: triggerConfig.labelId } });
    if (!label || label.boardId !== boardId) return "trigger_label_not_on_board";
  }
  if (actionConfig.labelId) {
    const label = await prisma.label.findUnique({ where: { id: actionConfig.labelId } });
    if (!label || label.boardId !== boardId) return "action_label_not_on_board";
  }
  if (actionConfig.listId) {
    const list = await prisma.list.findUnique({ where: { id: actionConfig.listId } });
    if (!list || list.boardId !== boardId) return "action_list_not_on_board";
  }
  if (actionConfig.userId) {
    const board = await prisma.board.findUnique({ where: { id: boardId } });
    const [boardMember, workspaceMember] = await Promise.all([
      prisma.boardMember.findUnique({
        where: { boardId_userId: { boardId, userId: actionConfig.userId } },
      }),
      board
        ? prisma.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId: board.workspaceId, userId: actionConfig.userId } },
          })
        : Promise.resolve(null),
    ]);
    if (!boardMember && !workspaceMember) return "action_user_not_a_member";
  }
  return null;
}

/** Mounted at /api/boards/:boardId/automations. */
export function createBoardAutomationsRouter(config: AppConfig): Router {
  const router = Router({ mergeParams: true });
  router.use(requireAuth(config));

  router.get("/", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const boardId = (req.params as { boardId: string }).boardId;
    const access = await getBoardAccess(userId, boardId);

    if (access.status === "not_found") {
      sendError(res, 404, "board_not_found");
      return;
    }
    if (access.status === "forbidden") {
      await auditAuthzDenied(req, "automation.list", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const rules = await prisma.automationRule.findMany({
      where: { boardId },
      orderBy: { createdAt: "asc" },
    });
    const body: AutomationRuleListResponse = { automations: rules.map(toAutomationRuleDto) };
    res.status(200).json(body);
  });

  router.post("/", async (req: Request, res: Response) => {
    const parsed = CreateAutomationRuleSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const userId = req.user!.id;
    const boardId = (req.params as { boardId: string }).boardId;
    const access = await getBoardAccess(userId, boardId);

    if (access.status === "not_found") {
      sendError(res, 404, "board_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canManageBoard(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "automation.create", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const refProblem = await validateRuleRefs(
      boardId,
      parsed.data.triggerConfig,
      parsed.data.actionConfig,
    );
    if (refProblem) {
      sendError(res, 400, refProblem);
      return;
    }

    const rule = await prisma.automationRule.create({
      data: {
        boardId,
        name: parsed.data.name,
        enabled: parsed.data.enabled ?? true,
        triggerType: parsed.data.triggerType,
        triggerConfigJson: parsed.data.triggerConfig,
        actionType: parsed.data.actionType,
        actionConfigJson: parsed.data.actionConfig,
        createdById: userId,
      },
    });

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.AUTOMATION_CREATE,
      entityType: "AutomationRule",
      entityId: rule.id,
      ipAddress: req.ip ?? null,
      metadataJson: {
        boardId,
        triggerType: parsed.data.triggerType,
        actionType: parsed.data.actionType,
      },
    });

    const body: AutomationRuleResponse = { automation: toAutomationRuleDto(rule) };
    res.status(201).json(body);
  });

  // Deterministic due-date sweep (no cron in the stack; caller-driven).
  router.post("/sweep", async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const boardId = (req.params as { boardId: string }).boardId;
    const access = await getBoardAccess(userId, boardId);

    if (access.status === "not_found") {
      sendError(res, 404, "board_not_found");
      return;
    }
    if (
      access.status === "forbidden" ||
      !canManageBoard(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "automation.sweep", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const result = await sweepDueDateAutomations(boardId, new Date(), config.AUTOMATION_SYSTEM_ACTOR_EMAIL);
    const body: AutomationSweepResponse = result;
    res.status(200).json(body);
  });

  return router;
}

/** Mounted at /api/automations. */
export function createAutomationsRouter(config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth(config));

  // Load a rule and confirm the caller may manage its board.
  async function loadManaged(
    req: Request,
    res: Response,
  ): Promise<{ rule: Awaited<ReturnType<typeof prisma.automationRule.findUnique>> } | null> {
    const userId = req.user!.id;
    const rule = await prisma.automationRule.findUnique({ where: { id: req.params.id } });
    if (!rule) {
      sendError(res, 404, "automation_not_found");
      return null;
    }
    const access = await getBoardAccess(userId, rule.boardId);
    if (
      access.status !== "ok" ||
      !canManageBoard(access.effectiveBoardRole, access.workspaceMembership?.role)
    ) {
      await auditAuthzDenied(req, "automation.manage", "AutomationRule", rule.id);
      sendError(res, 403, "forbidden");
      return null;
    }
    return { rule };
  }

  router.patch("/:id", async (req: Request, res: Response) => {
    const parsed = UpdateAutomationRuleSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, parsed.error.issues);
      return;
    }

    const loaded = await loadManaged(req, res);
    if (!loaded || !loaded.rule) return;
    const rule = loaded.rule;

    const triggerType = rule.triggerType as AutomationTriggerType;
    const actionType = rule.actionType as AutomationActionType;
    const nextTrigger = parsed.data.triggerConfig ?? (rule.triggerConfigJson as AutomationTriggerConfig);
    const nextAction = parsed.data.actionConfig ?? (rule.actionConfigJson as AutomationActionConfig);

    if (checkTriggerConfig(triggerType, nextTrigger)) {
      sendError(res, 400, "invalid_trigger_config");
      return;
    }
    if (checkActionConfig(actionType, nextAction)) {
      sendError(res, 400, "invalid_action_config");
      return;
    }
    const refProblem = await validateRuleRefs(rule.boardId, nextTrigger, nextAction);
    if (refProblem) {
      sendError(res, 400, refProblem);
      return;
    }

    const updated = await prisma.automationRule.update({
      where: { id: rule.id },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
        ...(parsed.data.triggerConfig !== undefined
          ? { triggerConfigJson: parsed.data.triggerConfig }
          : {}),
        ...(parsed.data.actionConfig !== undefined
          ? { actionConfigJson: parsed.data.actionConfig }
          : {}),
      },
    });

    await writeAudit({
      actorId: req.user!.id,
      action: AUDIT_ACTIONS.AUTOMATION_UPDATE,
      entityType: "AutomationRule",
      entityId: rule.id,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId: rule.boardId, triggerType, actionType },
    });

    const body: AutomationRuleResponse = { automation: toAutomationRuleDto(updated) };
    res.status(200).json(body);
  });

  router.delete("/:id", async (req: Request, res: Response) => {
    const loaded = await loadManaged(req, res);
    if (!loaded || !loaded.rule) return;
    const rule = loaded.rule;

    await prisma.automationRule.delete({ where: { id: rule.id } });
    await writeAudit({
      actorId: req.user!.id,
      action: AUDIT_ACTIONS.AUTOMATION_DELETE,
      entityType: "AutomationRule",
      entityId: rule.id,
      ipAddress: req.ip ?? null,
      metadataJson: {
        boardId: rule.boardId,
        triggerType: rule.triggerType,
        actionType: rule.actionType,
      },
    });

    res.status(200).json({ ok: true });
  });

  // Dry run: never mutates; reports how many cards currently match and what the
  // action would do.
  router.post("/:id/test", async (req: Request, res: Response) => {
    const loaded = await loadManaged(req, res);
    if (!loaded || !loaded.rule) return;
    const rule = loaded.rule;

    const triggerType = rule.triggerType as AutomationTriggerType;
    const description = describeRuleAction(rule);
    const planned: AutomationTestResponse["planned"] = [];
    let matchedCards = 0;

    if (triggerType === "DUE_DATE_OVERDUE" || triggerType === "DUE_DATE_APPROACHING") {
      const window = (rule.triggerConfigJson as AutomationTriggerConfig).dueWithinDays ?? 3;
      const now = new Date();
      const cards = sortByRank(
        await prisma.card.findMany({ where: { archivedAt: null, list: { boardId: rule.boardId } } }),
      );
      for (const card of cards) {
        if (!card.dueDate) continue;
        const days = daysUntil(card.dueDate, now);
        const hit = triggerType === "DUE_DATE_OVERDUE" ? days < 0 : days >= 0 && days <= window;
        if (hit) {
          matchedCards += 1;
          if (planned.length < 10) {
            planned.push({ cardId: card.id, actionType: rule.actionType as AutomationActionType, description });
          }
        }
      }
    } else {
      planned.push({
        cardId: null,
        actionType: rule.actionType as AutomationActionType,
        description: `${description} (fires when ${triggerType} occurs)`,
      });
    }

    const body: AutomationTestResponse = { matchedCards, planned };
    res.status(200).json(body);
  });

  return router;
}
