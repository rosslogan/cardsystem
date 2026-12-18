import { Router, type Request, type Response } from "express";
import type { AppConfig } from "../config";
import { AUDIT_ACTIONS, writeAudit } from "../audit";
import { auditAuthzDenied, getBoardAccess } from "../access";
import { prisma } from "../db";
import { sendError } from "../http";
import { requireAuth } from "../auth/middleware";
import { cardInclude, toCardDto } from "../dto";
import { sortByRank } from "../rank";

/**
 * Board export (JSON / CSV).
 *
 * Board-readable: any member with board access may export. The snapshot is the
 * visible board (non-archived lists and cards) with labels, checklists, dates
 * and assignees. It deliberately contains **no** password hashes, session
 * tokens, or other secrets. The audit row records only the board id and format.
 */
export function createBoardExportRouter(config: AppConfig): Router {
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
      await auditAuthzDenied(req, "board.export", "Board", boardId);
      sendError(res, 403, "forbidden");
      return;
    }

    const format = req.query.format === "csv" ? "csv" : "json";

    const lists = sortByRank(
      await prisma.list.findMany({
        where: { boardId, archivedAt: null },
        include: { cards: { include: cardInclude } },
      }),
    );

    const rows = lists.map((list) => ({
      id: list.id,
      name: list.name,
      cards: sortByRank(list.cards.filter((card) => card.archivedAt === null)).map((card) => {
        const dto = toCardDto(card);
        return {
          id: dto.id,
          title: dto.title,
          description: dto.description,
          startDate: dto.startDate,
          dueDate: dto.dueDate,
          labels: dto.labels.map((label) => ({ name: label.name, color: label.color })),
          assignees: dto.assignees.map((assignee) => ({
            name: assignee.name,
            email: assignee.email,
          })),
          checklists: dto.checklists.map((checklist) => ({
            title: checklist.title,
            items: checklist.items.map((item) => ({ content: item.content, isDone: item.isDone })),
            done: checklist.items.filter((item) => item.isDone).length,
            total: checklist.items.length,
          })),
        };
      }),
    }));

    await writeAudit({
      actorId: userId,
      action: AUDIT_ACTIONS.BOARD_EXPORT,
      entityType: "Board",
      entityId: boardId,
      ipAddress: req.ip ?? null,
      metadataJson: { boardId, format },
    });

    if (format === "csv") {
      const csv = buildCsv(rows);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="board-${boardId}.csv"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.status(200).send(csv);
      return;
    }

    const snapshot = {
      board: { id: access.board.id, name: access.board.name, theme: access.board.theme },
      exportedAt: new Date().toISOString(),
      lists: rows,
    };
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="board-${boardId}.json"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(200).send(JSON.stringify(snapshot, null, 2));
  });

  return router;
}

interface ExportList {
  name: string;
  cards: Array<{
    title: string;
    description: string | null;
    startDate: string | null;
    dueDate: string | null;
    labels: Array<{ name: string }>;
    assignees: Array<{ name: string | null; email: string }>;
    checklists: Array<{ done: number; total: number }>;
  }>;
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function buildCsv(lists: ExportList[]): string {
  const header = ["list", "card", "description", "start_date", "due_date", "labels", "assignees", "checklist"];
  const lines = [header.join(",")];
  for (const list of lists) {
    for (const card of list.cards) {
      lines.push(
        [
          csvCell(list.name),
          csvCell(card.title),
          csvCell(card.description ?? ""),
          csvCell(card.startDate ?? ""),
          csvCell(card.dueDate ?? ""),
          csvCell(card.labels.map((label) => label.name).join("; ")),
          csvCell(card.assignees.map((a) => a.name ?? a.email).join("; ")),
          csvCell(card.checklists.map((c) => `${c.done}/${c.total}`).join("; ")),
        ].join(","),
      );
    }
  }
  return `${lines.join("\r\n")}\r\n`;
}
