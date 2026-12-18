import { useState, type FormEvent } from "react";
import type { CardDto, LabelColor, LabelDto } from "@cardsystem/shared";
import { attachCardLabel, createLabel, deleteLabel, detachCardLabel, updateLabel } from "../lib/api";
import { LABEL_COLOR_OPTIONS, labelColorClass, labelPatternClass } from "../lib/labelColors";
import { useColorblindMode } from "../lib/colorblind";
import type { MutationRunner } from "../lib/runner";

const chipClass =
  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition disabled:opacity-60";

export default function CardLabels({
  card,
  boardId,
  boardLabels,
  canEdit,
  runner,
}: {
  card: CardDto;
  boardId: string;
  boardLabels: LabelDto[];
  canEdit: boolean;
  runner: MutationRunner;
}): JSX.Element {
  const [managing, setManaging] = useState(false);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<LabelColor>("green");
  const colorblind = useColorblindMode();

  const attachedIds = new Set(card.labels.map((label) => label.id));
  const available = boardLabels.filter((label) => !attachedIds.has(label.id));

  function createNew(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const name = newName.trim();
    if (!name) return;
    void runner.run(() => createLabel(boardId, { name, color: newColor }));
  }

  return (
    <section className="mt-5 border-t border-slate-100 pt-4">
      <h4 className="mb-2 text-sm font-semibold text-slate-600">Labels</h4>

      {card.labels.length === 0 ? (
        <p className="text-xs text-slate-400">No labels on this card.</p>
      ) : (
        <ul className="mb-2 flex flex-wrap gap-2">
          {card.labels.map((label) => (
            <li key={label.id}>
              <button
                type="button"
                disabled={!canEdit || runner.busy}
                onClick={() => void runner.run(() => detachCardLabel(card.id, label.id))}
                className={`${chipClass} border-slate-200 bg-slate-50 text-slate-700 hover:border-red-300`}
                title={canEdit ? "Remove label" : "Read-only"}
              >
                <span
                  aria-hidden="true"
                  className={`${
                    colorblind
                      ? `h-3 w-3 rounded-sm ring-1 ring-slate-900/30 ${labelPatternClass(label.color)}`
                      : "h-2.5 w-2.5 rounded-full"
                  } ${labelColorClass(label.color)}`}
                />
                {label.name}
                {canEdit ? <span className="text-slate-400">✕</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}

      {canEdit ? (
        <>
          {available.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {available.map((label) => (
                <button
                  key={label.id}
                  type="button"
                  disabled={runner.busy}
                  onClick={() => void runner.run(() => attachCardLabel(card.id, label.id))}
                  className={`${chipClass} border-dashed border-slate-300 text-slate-500 hover:bg-slate-50`}
                >
                  <span
                    aria-hidden="true"
                    className={`${
                      colorblind
                        ? `h-3 w-3 rounded-sm ring-1 ring-slate-900/30 ${labelPatternClass(label.color)}`
                        : "h-2.5 w-2.5 rounded-full"
                    } ${labelColorClass(label.color)}`}
                  />
                  +
                  {label.name}
                </button>
              ))}
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => setManaging((value) => !value)}
            className="mt-3 text-xs font-medium text-slate-500 hover:text-slate-900"
          >
            {managing ? "Hide label manager" : "Manage board labels"}
          </button>

          {managing ? (
            <div className="mt-2 flex flex-col gap-2 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
              <form className="flex flex-wrap items-center gap-2" onSubmit={createNew}>
                <input
                  className={`${inputClass} flex-1`}
                  placeholder="New label name"
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  aria-label="New label name"
                />
                <select
                  className={`${inputClass} w-28`}
                  value={newColor}
                  onChange={(event) => setNewColor(event.target.value as LabelColor)}
                  aria-label="New label color"
                >
                  {LABEL_COLOR_OPTIONS.map((color) => (
                    <option key={color} value={color}>
                      {color}
                    </option>
                  ))}
                </select>
                <button type="submit" className={buttonClass} disabled={runner.busy}>
                  Create
                </button>
              </form>

              <ul className="flex flex-col gap-2">
                {boardLabels.map((label) => (
                  <li key={label.id} className="flex items-center gap-2">
                    <span
                      className={`${
                        colorblind
                          ? `h-3.5 w-3.5 shrink-0 rounded-sm ring-1 ring-slate-900/30 ${labelPatternClass(label.color)}`
                          : "h-3 w-3 shrink-0 rounded-full"
                      } ${labelColorClass(label.color)}`}
                    />
                    <input
                      className={`${inputClass} flex-1`}
                      defaultValue={label.name}
                      aria-label={`Rename ${label.name}`}
                      onBlur={(event) => {
                        const name = event.target.value.trim();
                        if (name && name !== label.name) {
                          void runner.run(() => updateLabel(label.id, { name }));
                        }
                      }}
                    />
                    <select
                      className={`${inputClass} w-24`}
                      value={label.color}
                      aria-label={`Colour for ${label.name}`}
                      onChange={(event) => {
                        const color = event.target.value as LabelColor;
                        void runner.run(() => updateLabel(label.id, { color }));
                      }}
                    >
                      {LABEL_COLOR_OPTIONS.map((color) => (
                        <option key={color} value={color}>
                          {color}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={runner.busy}
                      onClick={() => void runner.run(() => deleteLabel(label.id))}
                      className="rounded px-2 py-1 text-xs text-slate-400 transition hover:text-red-600 disabled:opacity-60"
                      aria-label={`Delete ${label.name}`}
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

const inputClass =
  "rounded-lg border-0 bg-white px-3 py-2 text-sm ring-1 ring-inset ring-slate-200 focus:ring-2 focus:ring-slate-400 focus:outline-none disabled:opacity-70";

const buttonClass =
  "rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60";
