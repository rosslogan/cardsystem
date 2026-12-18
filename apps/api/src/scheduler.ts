import type { AppConfig } from "./config";
import { prisma } from "./db";
import { logger } from "./logger";
import { sweepDueDateAutomations } from "./automations";

/**
 * Opt-in, in-process automation sweeper.
 *
 * There is (intentionally) no external cron in the stack. When
 * `AUTOMATION_SWEEP_ENABLED=true`, this runs the existing due-date sweep on a
 * fixed interval. A single in-flight mutex guarantees overlapping ticks cannot
 * double-fire: once a tick is running, the next one is a no-op.
 *
 * Zero-PHI: only structural counts are logged, never rule/board content.
 */
export interface AutomationSweeper {
  runTick(): Promise<{ ran: boolean; executed: number }>;
  start(): void;
  stop(): void;
}

export function createAutomationSweeper(config: AppConfig): AutomationSweeper {
  let inFlight = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function runTick(): Promise<{ ran: boolean; executed: number }> {
    // Overlap guard: a tick still running makes the next tick a no-op.
    if (inFlight) return { ran: false, executed: 0 };
    inFlight = true;
    try {
      const rules = await prisma.automationRule.findMany({
        where: {
          enabled: true,
          triggerType: { in: ["DUE_DATE_OVERDUE", "DUE_DATE_APPROACHING"] },
        },
        select: { boardId: true },
      });
      const boardIds = [...new Set(rules.map((rule) => rule.boardId))];
      let executed = 0;
      for (const boardId of boardIds) {
        const result = await sweepDueDateAutomations(
          boardId,
          new Date(),
          config.AUTOMATION_SYSTEM_ACTOR_EMAIL,
        );
        executed += result.executed;
      }
      return { ran: true, executed };
    } catch {
      logger.warn("automation_sweep_failed", { component: "automation-sweeper" });
      return { ran: true, executed: 0 };
    } finally {
      inFlight = false;
    }
  }

  function start(): void {
    if (timer !== null || !config.AUTOMATION_SWEEP_ENABLED) return;
    timer = setInterval(() => void runTick(), config.AUTOMATION_SWEEP_INTERVAL_MS);
    // Never hold the process open solely for the sweeper.
    timer.unref?.();
    logger.info("automation_sweeper_started", { intervalMs: config.AUTOMATION_SWEEP_INTERVAL_MS });
  }

  function stop(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { runTick, start, stop };
}
