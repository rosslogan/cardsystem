import { useEffect, useState } from "react";
import AuthScreen from "./components/AuthScreen";
import Dashboard from "./components/Dashboard";
import NotificationBell from "./components/NotificationBell";
import { useAuth } from "./hooks/useAuth";
import { getMyPreferences, updateMyPreferences } from "./lib/api";
import { hydrateUiPreferences, setPreferenceSync } from "./lib/colorblind";

export default function App(): JSX.Element {
  const auth = useAuth();
  const [openBoardId, setOpenBoardId] = useState<string | null>(null);
  const [openCardId, setOpenCardId] = useState<string | null>(null);

  // Server-side preferences are the source of truth when signed in: hydrate the
  // local store on auth load, and persist future toggles via PATCH.
  useEffect(() => {
    if (auth.status !== "authed") {
      setPreferenceSync(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await getMyPreferences();
        if (cancelled) return;
        hydrateUiPreferences({
          colorblindPatternMode: res.preferences.colorblindPatternMode,
          densityMode: res.preferences.densityMode,
        });
      } catch {
        // Keep the local cache when the server read fails.
      }
    })();
    setPreferenceSync((patch) => {
      void updateMyPreferences(patch).catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, [auth.status]);

  /** Deep-link target from the notification inbox. */
  function navigateTo(boardId: string, cardId: string | null): void {
    setOpenCardId(cardId);
    setOpenBoardId(boardId);
  }

  // A board takes over the viewport: a slim top bar over a full-bleed themed
  // canvas (the board paints its own backdrop), with no dashboard footer.
  if (openBoardId) {
    return (
      <main className="flex h-full min-h-0 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2">
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-semibold tracking-tight">CardSystem</span>
            <span className="hidden text-xs text-slate-400 sm:inline">
              HIPAA-conscious project management
            </span>
          </div>
          {auth.status === "authed" ? <NotificationBell onNavigate={navigateTo} /> : null}
        </header>
        <div className="flex-1 min-h-0">
          <Dashboard
            auth={auth}
            openBoardId={openBoardId}
            openCardId={openCardId}
            onOpenBoard={setOpenBoardId}
            onCloseBoard={() => {
              setOpenBoardId(null);
              setOpenCardId(null);
            }}
            onCardOpened={() => setOpenCardId(null)}
          />
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-full max-w-5xl flex-col gap-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">CardSystem</h1>
          <p className="text-sm text-slate-500">
            HIPAA-conscious project management. Local-only assets, zero-PHI logs.
          </p>
        </div>
        {auth.status === "authed" ? <NotificationBell onNavigate={navigateTo} /> : null}
      </header>

      {auth.status === "loading" ? (
        <p className="text-sm text-slate-400">Loading session…</p>
      ) : auth.status === "authed" ? (
        <Dashboard
          auth={auth}
          openBoardId={openBoardId}
          openCardId={openCardId}
          onOpenBoard={setOpenBoardId}
          onCloseBoard={() => {
            setOpenBoardId(null);
            setOpenCardId(null);
          }}
          onCardOpened={() => setOpenCardId(null)}
        />
      ) : (
        <AuthScreen auth={auth} />
      )}

      <footer className="mt-auto text-xs text-slate-400">
        Milestone M4.1 — mentions and in-app notifications.
      </footer>
    </main>
  );
}
