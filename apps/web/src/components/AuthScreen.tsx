import { useState, type FormEvent, type ReactNode } from "react";
import type { UseAuthResult } from "../hooks/useAuth";

type Mode = "login" | "register";

export default function AuthScreen({ auth }: { auth: UseAuthResult }): JSX.Element {
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");

  const registrationAllowed = auth.config?.allowPublicRegistration ?? false;

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (mode === "login") {
      await auth.login(email.trim(), password);
    } else {
      await auth.register(email.trim(), password, name.trim() ? name.trim() : undefined);
    }
  }

  function switchMode(next: Mode): void {
    setMode(next);
    auth.clearError();
  }

  return (
    <section className="mx-auto w-full max-w-md rounded-xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
      {registrationAllowed ? (
        <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 text-sm">
          <ModeButton active={mode === "login"} onClick={() => switchMode("login")} testId="auth-mode-login">
            Sign in
          </ModeButton>
          <ModeButton
            active={mode === "register"}
            onClick={() => switchMode("register")}
            testId="auth-mode-register"
          >
            Create account
          </ModeButton>
        </div>
      ) : null}

      <h2 className="mb-1 text-lg font-semibold">
        {mode === "login" ? "Sign in" : "Create your account"}
      </h2>
      <p className="mb-4 text-sm text-slate-500">
        {mode === "login"
          ? "Use your workspace credentials. Sessions time out when idle."
          : "Registration is enabled on this deployment."}
      </p>

      <form className="flex flex-col gap-3" onSubmit={onSubmit}>
        {mode === "register" ? (
          <Field label="Name" htmlFor="name">
            <input
              id="name"
              data-testid="auth-name"
              className={inputClass}
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
        ) : null}

        <Field label="Email" htmlFor="email">
          <input
            id="email"
            type="email"
            required
            data-testid="auth-email"
            className={inputClass}
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>

        <Field label="Password" htmlFor="password">
          <input
            id="password"
            type="password"
            required
            minLength={8}
            data-testid="auth-password"
            className={inputClass}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>

        {auth.error ? (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {auth.error}
          </p>
        ) : null}

        <button
          type="submit"
          data-testid="auth-submit"
          disabled={auth.busy}
          className="mt-1 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {auth.busy ? "Working…" : mode === "login" ? "Sign in" : "Create account"}
        </button>
      </form>

      {!registrationAllowed ? (
        <p className="mt-4 text-xs text-slate-400">
          Public registration is disabled. Contact an administrator for access.
        </p>
      ) : null}
    </section>
  );
}

const inputClass =
  "w-full rounded-lg border-0 bg-slate-50 px-3 py-2 text-sm ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-slate-400 focus:outline-none";

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <label className="flex flex-col gap-1 text-sm" htmlFor={htmlFor}>
      <span className="font-medium text-slate-600">{label}</span>
      {children}
    </label>
  );
}

function ModeButton({
  active,
  onClick,
  testId,
  children,
}: {
  active: boolean;
  onClick: () => void;
  testId: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      aria-pressed={active}
      className={`rounded-md px-3 py-1.5 font-medium transition ${
        active ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"
      }`}
    >
      {children}
    </button>
  );
}
