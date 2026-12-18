import type { ActivityItemDto } from "@cardsystem/shared";

/** Human-readable label for a structural activity verb. */
export function describeVerb(
  verb: ActivityItemDto["verb"],
  payload?: Record<string, unknown> | null,
): string {
  const friendly: Record<string, string> = {
    "board.updated": "updated the board",
    "list.created": "created a list",
    "list.updated": "updated a list",
    "list.archived": "archived a list",
    "list.moved": "moved a list",
    "card.created": "created a card",
    "card.updated": "updated a card",
    "card.archived": "archived a card",
    "card.restored": "restored a card",
    "card.moved": "moved a card",
    "comment.created": "added a comment",
    "comment.updated": "edited a comment",
    "comment.deleted": "deleted a comment",
    "attachment.created": "attached a file",
    "attachment.deleted": "removed a file",
  };
  const base = friendly[verb] ?? verb.replace(".", " ");

  // Card updates carry a structural `fields` list (never values), so we can say
  // *what* changed (e.g. the due date) without touching card content.
  if (verb === "card.updated" && payload && Array.isArray(payload.fields)) {
    const labels: Record<string, string> = {
      dueDate: "due date",
      startDate: "start date",
      description: "description",
      title: "title",
    };
    const changed = (payload.fields as unknown[])
      .filter((field): field is string => typeof field === "string")
      .map((field) => labels[field])
      .filter((label): label is string => Boolean(label));
    if (changed.length > 0) return `updated a card's ${changed.join(" and ")}`;
  }

  return base;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/**
 * Renders an activity stream. Payloads are structural ids only, so the feed
 * shows verbs, actors and timestamps - never card or comment content.
 */
export default function ActivityFeed({
  items,
  emptyLabel = "No activity yet.",
}: {
  items: ActivityItemDto[];
  emptyLabel?: string;
}): JSX.Element {
  if (items.length === 0) {
    return <p className="text-xs text-slate-400">{emptyLabel}</p>;
  }

  return (
    <ul className="flex flex-col gap-1.5" data-testid="activity-feed">
      {items.map((item) => (
        <li
          key={item.id}
          data-testid="activity-item"
          data-activity-verb={item.verb}
          className="flex flex-wrap items-baseline gap-1 text-xs text-slate-500"
        >
          <span className="font-medium text-slate-600">{item.actorName ?? "Someone"}</span>
          <span>{describeVerb(item.verb, item.payload)}</span>
          <span className="text-slate-400">· {formatTime(item.createdAt)}</span>
        </li>
      ))}
    </ul>
  );
}
