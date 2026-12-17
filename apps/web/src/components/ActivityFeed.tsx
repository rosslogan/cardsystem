import type { ActivityItemDto } from "@cardsystem/shared";

/** Human-readable label for a structural activity verb. */
export function describeVerb(verb: ActivityItemDto["verb"]): string {
  const [entity, action] = verb.split(".");
  const noun = entity === "card" ? "card" : entity === "list" ? "list" : entity === "comment" ? "comment" : "board";
  const past: Record<string, string> = {
    created: "created",
    updated: "updated",
    archived: "archived",
    restored: "restored",
    moved: "moved",
    deleted: "deleted",
  };
  return `${past[action] ?? action} a ${noun}`;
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
          <span>{describeVerb(item.verb)}</span>
          <span className="text-slate-400">· {formatTime(item.createdAt)}</span>
        </li>
      ))}
    </ul>
  );
}
