import { useCallback, useEffect, useState } from "react";
import type { AuthConfigResponse, AuthUser, SessionInfo } from "@trello-hipaa/shared";
import { fetchAuthConfig, fetchMe, login, logout, register } from "../lib/api";
import { describeApiError } from "../lib/errors";

export type AuthStatus = "loading" | "anon" | "authed";

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  session: SessionInfo | null;
  config: AuthConfigResponse | null;
}

export interface UseAuthResult extends AuthState {
  error: string | null;
  busy: boolean;
  clearError: () => void;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, name?: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const INITIAL: AuthState = { status: "loading", user: null, session: null, config: null };

/**
 * Session state for the SPA. All calls are same-origin; the session cookie is
 * HttpOnly and never read or written by JavaScript.
 */
export function useAuth(): UseAuthResult {
  const [state, setState] = useState<AuthState>(INITIAL);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const [config, me] = await Promise.all([fetchAuthConfig(), fetchMe()]);
    setState({
      status: me ? "authed" : "anon",
      user: me?.user ?? null,
      session: me?.session ?? null,
      config,
    });
  }, []);

  useEffect(() => {
    void refresh().catch((err) => {
      setState((prev) => ({ ...prev, status: "anon" }));
      setError(describeApiError(err));
    });
  }, [refresh]);

  const clearError = useCallback(() => setError(null), []);

  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      setBusy(true);
      setError(null);
      try {
        await action();
        await refresh();
      } catch (err) {
        setError(describeApiError(err));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const doLogin = useCallback(
    (email: string, password: string) => run(() => login(email, password)),
    [run],
  );

  const doRegister = useCallback(
    (email: string, password: string, name?: string) => run(() => register(email, password, name)),
    [run],
  );

  const doLogout = useCallback(() => run(() => logout()), [run]);

  return {
    ...state,
    error,
    busy,
    clearError,
    login: doLogin,
    register: doRegister,
    logout: doLogout,
    refresh,
  };
}
