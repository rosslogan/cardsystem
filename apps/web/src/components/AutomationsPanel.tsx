import { useEffect, useMemo, useState } from "react";
import {
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_TRIGGER_TYPES,
  checkActionConfig,
  checkTriggerConfig,
  type AutomationActionConfig,
  type AutomationActionType,
  type AutomationRuleDto,
  type AutomationTestResponse,
  type AutomationTriggerConfig,
  type AutomationTriggerType,
  type BoardMember,
  type LabelDto,
  type ListDto,
} from "@cardsystem/shared";
import {
  createAutomation,
  deleteAutomation,
  listAutomations,
  sweepAutomations,
  testAutomation,
  updateAutomation,
} from "../lib/api";
import { describeApiError } from "../lib/errors";

/**
 * Board automations drawer. Board members can view rules; board ADMINs (the
 * caller passes `canManage`) can create, toggle, dry-run and delete them.
 *
 * Trigger/action configs use only board lists, labels and members, so a rule can
 * never reference another board's entities.
 */
export default function AutomationsPanel({
  boardId,
  lists,
  labels,
  members,
  canManage,
  onError,
}: {
  boardId: string;
  lists: ListDto[];
  labels: LabelDto[];
  members: BoardMember[];
  canManage: boolean;
  onError: (message: string) => void;
}): JSX.Element {
  const [rules, setRules] = useState<AutomationRuleDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<AutomationTestResponse | null>(null);
  const [sweepMessage, setSweepMessage] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [triggerType, setTriggerType] = useState<AutomationTriggerType>("CARD_MOVED_TO_LIST");
  const [triggerListId, setTriggerListId] = useState("");
  const [triggerLabelId, setTriggerLabelId] = useState("");
  const [dueWithinDays, setDueWithinDays] = useState("3");
  const [actionType, setActionType] = useState<AutomationActionType>("ADD_LABEL");
  const [actionLabelId, setActionLabelId] = useState("");
  const [actionUserId, setActionUserId] = useState("");
  const [actionListId, setActionListId] = useState("");
  const [commentTemplate, setCommentTemplate] = useState("");

  async function refresh(): Promise<void> {
    try {
      const res = await listAutomations(boardId);
      setRules(res.automations);
    } catch (err) {
      onError(describeApiError(err));
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId]);

  const triggerConfig = useMemo<AutomationTriggerConfig>(() => {
    const config: AutomationTriggerConfig = {};
    if (triggerType === "CARD_MOVED_TO_LIST" && triggerListId) config.listId = triggerListId;
    if (triggerType === "LABEL_ADDED" && triggerLabelId) config.labelId = triggerLabelId;
    if (triggerType === "DUE_DATE_APPROACHING") {
      const parsed = Number.parseInt(dueWithinDays, 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 30) config.dueWithinDays = parsed;
    }
    return config;
  }, [triggerType, triggerListId, triggerLabelId, dueWithinDays]);

  const actionConfig = useMemo<AutomationActionConfig>(() => {
    const config: AutomationActionConfig = {};
    if ((actionType === "ADD_LABEL" || actionType === "REMOVE_LABEL") && actionLabelId) {
      config.labelId = actionLabelId;
    }
    if (actionType === "ASSIGN_MEMBER" && actionUserId) config.userId = actionUserId;
    if (actionType === "MOVE_CARD_TO_LIST" && actionListId) config.listId = actionListId;
    if (actionType === "POST_SYSTEM_COMMENT" && commentTemplate.trim()) {
      config.commentTemplate = commentTemplate.trim();
    }
    return config;
  }, [actionType, actionLabelId, actionUserId, actionListId, commentTemplate]);

  const triggerProblem = checkTriggerConfig(triggerType, triggerConfig);
  const actionProblem = checkActionConfig(actionType, actionConfig);
  const canSubmit = canManage && name.trim().length > 0 && !triggerProblem && !actionProblem && !busy;

  async function run(action: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (err) {
      onError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canSubmit) return;
    void run(async () => {
      await createAutomation(boardId, {
        name: name.trim(),
        triggerType,
        triggerConfig,
        actionType,
        actionConfig,
      });
      setName("");
      setCommentTemplate("");
    });
  }

  return (
    <section
      data-testid="automations-panel"
      className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200"
    >
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-800">Automations</h3>
        {canManage ? (
          <button
            type="button"
            data-testid="automations-sweep"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const res = await sweepAutomations(boardId);
                setSweepMessage(`Swept ${res.evaluated} cards, ran ${res.executed} action(s).`);
              })
            }
            className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-60"
          >
            Run due-date sweep
          </button>
        ) : null}
      </div>

      {sweepMessage ? (
        <p data-testid="automations-sweep-result" className="mb-2 text-xs text-slate-500">
          {sweepMessage}
        </p>
      ) : null}

      {rules.length === 0 ? (
        <p className="mb-3 text-xs text-slate-400">No automation rules yet.</p>
      ) : (
        <ul className="mb-4 flex flex-col gap-1.5" data-testid="automation-list">
          {rules.map((rule) => (
            <li
              key={rule.id}
              data-testid="automation-row"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-sm ring-1 ring-slate-200"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium text-slate-700">{rule.name}</span>
                <span className="block text-xs text-slate-500">
                  {rule.triggerType} → {rule.actionType}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <label className="flex items-center gap-1 text-xs text-slate-500">
                  <input
                    type="checkbox"
                    data-testid="automation-enabled"
                    checked={rule.enabled}
                    disabled={!canManage || busy}
                    onChange={(event) =>
                      void run(() => updateAutomation(rule.id, { enabled: event.target.checked }))
                    }
                  />
                  on
                </label>
                {canManage ? (
                  <>
                    <button
                      type="button"
                      data-testid="automation-test"
                      disabled={busy}
                      onClick={() =>
                        void (async () => {
                          try {
                            setTestResult(await testAutomation(rule.id));
                          } catch (err) {
                            onError(describeApiError(err));
                          }
                        })()
                      }
                      className="rounded px-2 py-0.5 text-xs font-medium text-slate-600 transition hover:text-slate-900 disabled:opacity-40"
                    >
                      Test
                    </button>
                    <button
                      type="button"
                      data-testid="automation-delete"
                      disabled={busy}
                      onClick={() => void run(() => deleteAutomation(rule.id))}
                      className="rounded px-2 py-0.5 text-xs font-medium text-red-600 transition hover:text-red-800 disabled:opacity-40"
                    >
                      Delete
                    </button>
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}

      {testResult ? (
        <div data-testid="automation-test-result" className="mb-3 rounded-lg bg-slate-50 p-2 text-xs text-slate-600 ring-1 ring-slate-200">
          <p className="font-medium text-slate-700">
            Dry run: {testResult.matchedCards} matching card(s)
          </p>
          <ul className="mt-1 flex flex-col gap-0.5">
            {testResult.planned.map((entry, index) => (
              <li key={`${entry.cardId ?? "any"}-${index}`}>{entry.description}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {canManage ? (
        <form className="flex flex-col gap-2 border-t border-slate-100 pt-3" onSubmit={submit}>
          <input
            data-testid="automation-name"
            className={inputClass}
            placeholder="Rule name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label="Automation rule name"
          />

          <div className="flex flex-wrap items-center gap-2">
            <select
              data-testid="automation-trigger-type"
              className={`${inputClass} flex-1`}
              value={triggerType}
              onChange={(event) => setTriggerType(event.target.value as AutomationTriggerType)}
              aria-label="Trigger type"
            >
              {AUTOMATION_TRIGGER_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
            {triggerType === "CARD_MOVED_TO_LIST" ? (
              <select
                data-testid="automation-trigger-list"
                className={`${inputClass} flex-1`}
                value={triggerListId}
                onChange={(event) => setTriggerListId(event.target.value)}
                aria-label="Trigger list"
              >
                <option value="">Target list…</option>
                {lists.map((list) => (
                  <option key={list.id} value={list.id}>
                    {list.name}
                  </option>
                ))}
              </select>
            ) : null}
            {triggerType === "LABEL_ADDED" ? (
              <select
                data-testid="automation-trigger-label"
                className={`${inputClass} flex-1`}
                value={triggerLabelId}
                onChange={(event) => setTriggerLabelId(event.target.value)}
                aria-label="Trigger label"
              >
                <option value="">Label…</option>
                {labels.map((label) => (
                  <option key={label.id} value={label.id}>
                    {label.name}
                  </option>
                ))}
              </select>
            ) : null}
            {triggerType === "DUE_DATE_APPROACHING" ? (
              <input
                data-testid="automation-trigger-days"
                className={`${inputClass} w-24`}
                type="number"
                min={1}
                max={30}
                value={dueWithinDays}
                onChange={(event) => setDueWithinDays(event.target.value)}
                aria-label="Due within days"
              />
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              data-testid="automation-action-type"
              className={`${inputClass} flex-1`}
              value={actionType}
              onChange={(event) => setActionType(event.target.value as AutomationActionType)}
              aria-label="Action type"
            >
              {AUTOMATION_ACTION_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
            {actionType === "ADD_LABEL" || actionType === "REMOVE_LABEL" ? (
              <select
                data-testid="automation-action-label"
                className={`${inputClass} flex-1`}
                value={actionLabelId}
                onChange={(event) => setActionLabelId(event.target.value)}
                aria-label="Action label"
              >
                <option value="">Label…</option>
                {labels.map((label) => (
                  <option key={label.id} value={label.id}>
                    {label.name}
                  </option>
                ))}
              </select>
            ) : null}
            {actionType === "ASSIGN_MEMBER" ? (
              <select
                data-testid="automation-action-member"
                className={`${inputClass} flex-1`}
                value={actionUserId}
                onChange={(event) => setActionUserId(event.target.value)}
                aria-label="Action member"
              >
                <option value="">Member…</option>
                {members.map((member) => (
                  <option key={member.id} value={member.userId}>
                    {member.name ?? member.email}
                  </option>
                ))}
              </select>
            ) : null}
            {actionType === "MOVE_CARD_TO_LIST" ? (
              <select
                data-testid="automation-action-list"
                className={`${inputClass} flex-1`}
                value={actionListId}
                onChange={(event) => setActionListId(event.target.value)}
                aria-label="Action list"
              >
                <option value="">List…</option>
                {lists.map((list) => (
                  <option key={list.id} value={list.id}>
                    {list.name}
                  </option>
                ))}
              </select>
            ) : null}
            {actionType === "POST_SYSTEM_COMMENT" ? (
              <input
                data-testid="automation-action-comment"
                className={`${inputClass} flex-1`}
                placeholder="Fixed comment text"
                value={commentTemplate}
                onChange={(event) => setCommentTemplate(event.target.value)}
                aria-label="Comment template"
              />
            ) : null}
          </div>

          {triggerProblem || actionProblem ? (
            <p className="text-xs text-amber-700">{triggerProblem ?? actionProblem}</p>
          ) : null}

          <button type="submit" data-testid="automation-create" className={buttonClass} disabled={!canSubmit}>
            Add rule
          </button>
          <p className="text-[11px] text-slate-400">
            System comments are attributed to the configured automation actor when one exists,
            otherwise to the rule creator.
          </p>
        </form>
      ) : (
        <p className="border-t border-slate-100 pt-3 text-xs text-slate-400">
          Read-only: only board admins can edit automations.
        </p>
      )}
    </section>
  );
}

const inputClass =
  "rounded-lg border-0 bg-slate-50 px-3 py-2 text-sm ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-slate-400 focus:outline-none";

const buttonClass =
  "rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60";
