import { useEffect, useState } from "react";
import type { HealthResponse } from "@trello-hipaa/shared";
import type { UseAuthResult } from "../hooks/useAuth";
import { fetchHealth } from "../lib/api";

const MOCK_COLUMNS = [
  { name: "Backlog", cards: ["Intake form review", "Consent template"] },
  { name: "In Progress", cards: ["Access review"] },
  { name: "Done", cards: ["Workspace created"] },
];

export default function HomeScreen({ auth }: { auth: UseAuthResult }): JSX.Element {
  const [health, setHealth] = useState<HealthResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchHealth()
      .then((data) => {
        if (!cancelled) setHealth(data);
      })
      .catch(() => {
        if (!cancelled) setHealth(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const session = auth.session;

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold">
              {auth.user?.name ? `Welcome, ${auth.user.name}` : "Welcome"}
            </h2>
            <p className="text-sm text-slate-500">{auth.user?.email}</p>
            <p className="mt-1 text-xs text-slate-400">
              Signed in via {auth.user?.authProvider ?? "unknown"}
              {session ? ` · session expires ${formatDateTime(session.expiresAt)}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <HealthBadge health={health} />
            <button
              type="button"
              onClick={() => void auth.logout()}
              disabled={auth.busy}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
            >
              {auth.busy ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </div>

        {auth.error ? (
          <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {auth.error}
          </p>
        ) : null}

        {session ? (
          <dl className="mt-5 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
            <Meta label="Session id" value={shortId(session.id)} />
            <Meta label="Idle timeout" value={`${session.idleTimeoutMinutes} min`} />
            <Meta label="Last seen" value={formatDateTime(session.lastSeenAt)} />
          </dl>
        ) : null}
      </section>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {MOCK_COLUMNS.map((column) => (
          <div key={column.name} className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
            <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
              {column.name}
            </h3>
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
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200">
      <dt className="text-xs uppercase tracking-wide text-slate-400">{label}</dt>
      <dd className="text-slate-700">{value}</dd>
    </div>
  );
}

function HealthBadge({ health }: { health: HealthResponse | null }): JSX.Element {
  if (!health) {
    return (
      <span className="inline-flex items-center rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">
        API status unknown
      </span>
    );
  }
  const ok = health.status === "ok" && health.db === "up";
  return (
    <span
      className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-medium ${
        ok ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"
      }`}
    >
      API ok · db {health.db}
    </span>
  );
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-3)}` : id;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}
