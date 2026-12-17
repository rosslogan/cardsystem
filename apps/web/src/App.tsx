import { useCallback, useEffect, useState } from "react";
import { fetchHealth } from "./lib/api";

type HealthState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; db: "up" | "down" }
  | { kind: "error" };

const MOCK_COLUMNS = [
  { name: "Backlog", cards: ["Intake form review", "Consent template"] },
  { name: "In Progress", cards: ["Access review"] },
  { name: "Done", cards: ["Workspace created"] },
];

export default function App(): JSX.Element {
  const [health, setHealth] = useState<HealthState>({ kind: "idle" });

  const check = useCallback(async (signal?: AbortSignal) => {
    setHealth({ kind: "loading" });
    try {
      const data = await fetchHealth(signal);
      setHealth({ kind: "ok", db: data.db });
    } catch {
      if (signal?.aborted) return;
      setHealth({ kind: "error" });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void check(controller.signal);
    return () => controller.abort();
  }, [check]);

  return (
    <main className="mx-auto flex min-h-full max-w-5xl flex-col gap-8 p-8">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Trello-HIPAA</h1>
          <p className="text-sm text-slate-500">
            HIPAA-conscious project management. Local-only assets, zero-PHI logs.
          </p>
        </div>
        <HealthBadge state={health} />
      </header>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {MOCK_COLUMNS.map((column) => (
          <div key={column.name} className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
              {column.name}
            </h2>
            <ul className="flex flex-col gap-2">
              {column.cards.map((card) => (
                <li key={card} className="rounded-lg bg-slate-50 px-3 py-2 text-sm ring-1 ring-slate-200">
                  {card}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      <footer className="mt-auto text-xs text-slate-400">
        Milestone M0.0 — monorepo &amp; Docker bootstrap. Board interactions arrive in later milestones.
      </footer>
    </main>
  );
}

function HealthBadge({ state }: { state: HealthState }): JSX.Element {
  const { label, className } = describe(state);
  return (
    <span
      className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-medium ${className}`}
      role="status"
    >
      {label}
    </span>
  );
}

function describe(state: HealthState): { label: string; className: string } {
  switch (state.kind) {
    case "loading":
      return { label: "Checking API…", className: "bg-slate-100 text-slate-600" };
    case "ok":
      return {
        label: `API ok · db ${state.db}`,
        className: state.db === "up" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700",
      };
    case "error":
      return { label: "API unreachable", className: "bg-red-100 text-red-700" };
    default:
      return { label: "API status unknown", className: "bg-slate-100 text-slate-600" };
  }
}
