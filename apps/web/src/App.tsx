import AuthScreen from "./components/AuthScreen";
import Dashboard from "./components/Dashboard";
import { useAuth } from "./hooks/useAuth";

export default function App(): JSX.Element {
  const auth = useAuth();

  return (
    <main className="mx-auto flex min-h-full max-w-5xl flex-col gap-8 p-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Trello-HIPAA</h1>
        <p className="text-sm text-slate-500">
          HIPAA-conscious project management. Local-only assets, zero-PHI logs.
        </p>
      </header>

      {auth.status === "loading" ? (
        <p className="text-sm text-slate-400">Loading session…</p>
      ) : auth.status === "authed" ? (
        <Dashboard auth={auth} />
      ) : (
        <AuthScreen auth={auth} />
      )}

      <footer className="mt-auto text-xs text-slate-400">
        Milestone M1.0 — workspaces, boards, RBAC and append-only audit.
      </footer>
    </main>
  );
}
