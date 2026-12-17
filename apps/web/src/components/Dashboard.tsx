import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Board, Workspace, WorkspaceDetailResponse, WorkspaceMember } from "@cardsystem/shared";
import type { UseAuthResult } from "../hooks/useAuth";
import {
  addWorkspaceMember,
  createBoard,
  createWorkspace,
  getWorkspace,
  listWorkspaceBoards,
  listWorkspaces,
  updateWorkspace,
} from "../lib/api";
import { describeApiError } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import BoardView from "./BoardView";

export default function Dashboard({
  auth,
  openBoardId,
  openCardId,
  onOpenBoard,
  onCloseBoard,
  onCardOpened,
}: {
  auth: UseAuthResult;
  openBoardId: string | null;
  openCardId: string | null;
  onOpenBoard: (boardId: string) => void;
  onCloseBoard: () => void;
  onCardOpened: () => void;
}): JSX.Element {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkspaceDetailResponse | null>(null);
  const [boards, setBoards] = useState<Board[]>([]);
  const [error, setError] = useState<string | null>(null);

  const reloadWorkspaces = useCallback(async () => {
    try {
      const res = await listWorkspaces();
      setWorkspaces(res.workspaces);
    } catch (err) {
      setError(describeApiError(err));
    }
  }, []);

  const reloadSelected = useCallback(async (workspaceId: string) => {
    try {
      const [workspaceDetail, boardList] = await Promise.all([
        getWorkspace(workspaceId),
        listWorkspaceBoards(workspaceId),
      ]);
      setDetail(workspaceDetail);
      setBoards(boardList.boards);
    } catch (err) {
      setError(describeApiError(err));
    }
  }, []);

  useEffect(() => {
    void reloadWorkspaces();
  }, [reloadWorkspaces]);

  useEffect(() => {
    if (selectedId) {
      void reloadSelected(selectedId);
    } else {
      setDetail(null);
      setBoards([]);
    }
  }, [selectedId, reloadSelected]);

  async function handleCreateWorkspace(name: string): Promise<void> {
    setError(null);
    try {
      const res = await createWorkspace(name);
      await reloadWorkspaces();
      setSelectedId(res.workspace.id);
    } catch (err) {
      setError(describeApiError(err));
    }
  }

  if (openBoardId) {
    return (
      <BoardView
        boardId={openBoardId}
        currentUserId={auth.user?.id ?? ""}
        initialCardId={openCardId}
        onInitialCardConsumed={onCardOpened}
        onBack={onCloseBoard}
      />
    );
  }

  const currentWorkspace = detail?.workspace ?? null;

  return (
    <div className="flex flex-col gap-6">
      <SessionHeader auth={auth} />

      {error ? (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <section className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Workspaces</h2>
          <CreateWorkspaceForm onCreate={handleCreateWorkspace} />
        </div>

        {workspaces.length === 0 ? (
          <p className="text-sm text-slate-400">No workspaces yet. Create one to get started.</p>
        ) : (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {workspaces.map((workspace) => (
              <li key={workspace.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(workspace.id)}
                  aria-pressed={workspace.id === selectedId}
                  data-testid="workspace-item"
                  data-workspace-name={workspace.name}
                  className={`w-full rounded-lg px-3 py-3 text-left text-sm ring-1 transition ${
                    workspace.id === selectedId
                      ? "bg-slate-900 text-white ring-slate-900"
                      : "bg-slate-50 ring-slate-200 hover:ring-slate-400"
                  }`}
                >
                  <span className="block font-medium">{workspace.name}</span>
                  <span
                    className={`block text-xs ${
                      workspace.id === selectedId ? "text-slate-300" : "text-slate-500"
                    }`}
                  >
                    {workspace.role}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {currentWorkspace ? (
        <WorkspacePanel
          workspace={currentWorkspace}
          members={detail?.members ?? []}
          boards={boards}
          onRename={async (name) => {
            setError(null);
            try {
              await updateWorkspace(currentWorkspace.id, name);
              await Promise.all([reloadWorkspaces(), reloadSelected(currentWorkspace.id)]);
            } catch (err) {
              setError(describeApiError(err));
            }
          }}
          onAddMember={async (input) => {
            setError(null);
            try {
              await addWorkspaceMember(currentWorkspace.id, input);
              await reloadSelected(currentWorkspace.id);
            } catch (err) {
              setError(describeApiError(err));
            }
          }}
          onCreateBoard={async (name) => {
            setError(null);
            try {
              await createBoard(currentWorkspace.id, name);
              await reloadSelected(currentWorkspace.id);
            } catch (err) {
              setError(describeApiError(err));
            }
          }}
          onOpenBoard={onOpenBoard}
        />
      ) : (
        <p className="text-sm text-slate-400">Select a workspace to view its members and boards.</p>
      )}
    </div>
  );
}

function SessionHeader({ auth }: { auth: UseAuthResult }): JSX.Element {
  return (
    <section className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">
            {auth.user?.name ? `Welcome, ${auth.user.name}` : "Welcome"}
          </h2>
          <p className="text-sm text-slate-500">{auth.user?.email}</p>
          {auth.session ? (
            <p className="mt-1 text-xs text-slate-400">
              Session expires {formatDateTime(auth.session.expiresAt)} · idle timeout{" "}
              {auth.session.idleTimeoutMinutes} min
            </p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => void auth.logout()}
          disabled={auth.busy}
          data-testid="sign-out"
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
        >
          {auth.busy ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </section>
  );
}

function WorkspacePanel({
  workspace,
  members,
  boards,
  onRename,
  onAddMember,
  onCreateBoard,
  onOpenBoard,
}: {
  workspace: Workspace;
  members: WorkspaceMember[];
  boards: Board[];
  onRename: (name: string) => Promise<void>;
  onAddMember: (input: { email: string; role: "ADMIN" | "MEMBER" }) => Promise<void>;
  onCreateBoard: (name: string) => Promise<void>;
  onOpenBoard: (boardId: string) => void;
}): JSX.Element {
  const [name, setName] = useState(workspace.name);
  const canManage = workspace.role === "OWNER" || workspace.role === "ADMIN";

  useEffect(() => {
    setName(workspace.name);
  }, [workspace.id, workspace.name]);

  return (
    <section className="flex flex-col gap-6">
      <div className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="w-full max-w-sm">
            <label className="flex flex-col gap-1 text-sm" htmlFor="workspace-name">
              <span className="font-medium text-slate-600">Workspace name</span>
              <input
                id="workspace-name"
                className={inputClass}
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={!canManage}
              />
            </label>
          </div>
          {canManage ? (
            <button type="button" className={buttonClass} onClick={() => void onRename(name.trim())}>
              Save
            </button>
          ) : (
            <p className="text-xs text-slate-400">Your role ({workspace.role}) is read-only here.</p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <h3 className="mb-3 text-base font-semibold">Members</h3>
          <ul className="mb-4 flex flex-col gap-2">
            {members.map((member) => (
              <li
                key={member.id}
                className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm ring-1 ring-slate-200"
              >
                <span className="truncate">
                  {member.name ?? "Unnamed"} <span className="text-slate-400">· {member.email}</span>
                </span>
                <span className="ml-3 shrink-0 text-xs font-medium text-slate-500">{member.role}</span>
              </li>
            ))}
          </ul>
          {canManage ? <AddMemberForm onAdd={onAddMember} /> : null}
        </div>

        <div className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-base font-semibold">Boards</h3>
            <CreateBoardForm onCreate={onCreateBoard} />
          </div>
          {boards.length === 0 ? (
            <p className="text-sm text-slate-400">No boards in this workspace yet.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {boards.map((board) => (
                <li key={board.id}>
                  <button
                    type="button"
                    onClick={() => onOpenBoard(board.id)}
                    data-testid="board-item"
                    data-board-name={board.name}
                    className="flex w-full items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-left text-sm ring-1 ring-slate-200 transition hover:ring-slate-400"
                  >
                    <span className="truncate">{board.name}</span>
                    <span className="ml-3 shrink-0 text-xs text-slate-500">
                      {board.role ?? "workspace"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

function CreateWorkspaceForm({ onCreate }: { onCreate: (name: string) => Promise<void> }): JSX.Element {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await onCreate(trimmed);
      setName("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex items-center gap-2" onSubmit={submit}>
      <input
        data-testid="workspace-create-input"
        className={`${inputClass} w-48`}
        placeholder="New workspace name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label="New workspace name"
      />
      <button type="submit" data-testid="workspace-create-submit" className={buttonClass} disabled={busy}>
        Create
      </button>
    </form>
  );
}

function CreateBoardForm({ onCreate }: { onCreate: (name: string) => Promise<void> }): JSX.Element {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await onCreate(trimmed);
      setName("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex items-center gap-2" onSubmit={submit}>
      <input
        data-testid="board-create-input"
        className={`${inputClass} w-40`}
        placeholder="New board"
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label="New board name"
      />
      <button type="submit" data-testid="board-create-submit" className={buttonClass} disabled={busy}>
        Add board
      </button>
    </form>
  );
}

function AddMemberForm({
  onAdd,
}: {
  onAdd: (input: { email: string; role: "ADMIN" | "MEMBER" }) => Promise<void>;
}): JSX.Element {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"ADMIN" | "MEMBER">("MEMBER");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await onAdd({ email: trimmed, role });
      setEmail("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={submit}>
      <input
        type="email"
        data-testid="member-email-input"
        className={`${inputClass} flex-1`}
        placeholder="member@example.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        aria-label="Member email"
        required
      />
      <select
        className={`${inputClass} w-28`}
        value={role}
        onChange={(e) => setRole(e.target.value as "ADMIN" | "MEMBER")}
        aria-label="Member role"
      >
        <option value="MEMBER">MEMBER</option>
        <option value="ADMIN">ADMIN</option>
      </select>
      <button type="submit" data-testid="member-add-submit" className={buttonClass} disabled={busy}>
        Add
      </button>
    </form>
  );
}

const inputClass =
  "rounded-lg border-0 bg-slate-50 px-3 py-2 text-sm ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-slate-400 focus:outline-none";

const buttonClass =
  "rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60";
