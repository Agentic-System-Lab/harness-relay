import { useEffect, useId, useRef, useState } from 'react';
import { closesLoop, type DependsGraph } from '../../shared/taskDepends';
import type { TaskThreadRole } from '../../shared/types';
import { useI18n } from '../i18n';
import { useLimits } from '../limits';

/**
 * Which of the project's other tasks a task depends on (design 10.8, "依賴的任務"): a checkbox for each, in the
 * project's order. A task that depends on this one already (directly or not) cannot be picked, and says why;
 * nor can more than the live `projectMaxDependsOn` limit (`RELAY_PROJECT_MAX_DEPENDS_ON`). `self`: the task whose
 * dependencies these are, once it exists.
 */
export function DependsPicker({
  tasks,
  value,
  onChange,
  graph = new Map(),
  self,
  legend,
  help = true,
  disabled,
}: {
  tasks: readonly { id: string; title: string; role?: TaskThreadRole; taskRole?: TaskThreadRole }[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  graph?: DependsGraph;
  self?: string;
  legend: string;
  help?: boolean;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const { projectMaxDependsOn } = useLimits();
  const k = t.taskGroup.depends;
  const helpId = useId();
  const fullId = useId();
  const atLimit = value.length >= projectMaxDependsOn;
  const others = tasks.filter((task) => task.id !== self && task.role !== 'discovery' && task.taskRole !== 'discovery');
  // Its own dependencies are being replaced: only a path from another task back to it would close a loop.
  const rest = new Map(graph);
  if (self) rest.delete(self);
  return (
    <fieldset className="task-depends-picker" aria-describedby={help ? helpId : undefined} disabled={disabled}>
      <legend>{legend}</legend>
      {help && (
        <p id={helpId} className="muted small">
          {k.help}
        </p>
      )}
      {others.length ? (
        <div className="task-depends-options">
          {others.map((task) => {
            const on = value.includes(task.id);
            const loop = !on && self !== undefined && closesLoop(rest, self, task.id);
            const full = !on && atLimit;
            return (
              <label key={task.id} className={`task-depends-option${loop || full ? ' blocked' : ''}`}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={loop || full}
                  aria-describedby={full ? fullId : undefined}
                  onChange={(e) =>
                    onChange(
                      e.target.checked
                        ? others.filter((o) => o.id === task.id || value.includes(o.id)).map((o) => o.id)
                        : value.filter((id) => id !== task.id),
                    )
                  }
                />
                <span className="task-depends-title">{task.title}</span>
                {loop && <span className="muted small">{k.loop}</span>}
              </label>
            );
          })}
          {atLimit && others.length > value.length && (
            <p id={fullId} className="muted small task-depends-full">
              {k.full(projectMaxDependsOn)}
            </p>
          )}
        </div>
      ) : (
        <p className="muted small">{k.noOthers}</p>
      )}
    </fieldset>
  );
}

/**
 * A task's dependencies being changed: the picker, then Cancel and Save (Escape cancels). `onClose`'s `focused`:
 * whether the focus was still in the form (or nowhere), so that closing it gives the focus back only then.
 */
export function DependsEditor({
  title,
  self,
  tasks,
  graph,
  current,
  onSave,
  onClose,
}: {
  title: string;
  self: string;
  tasks: readonly { id: string; title: string; role?: TaskThreadRole; taskRole?: TaskThreadRole }[];
  graph: DependsGraph;
  current: readonly string[];
  onSave: (dependsOn: string[]) => Promise<boolean>;
  onClose: (saved: boolean, focused: boolean) => void;
}) {
  const { t } = useI18n();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const el = form.current;
    if (!el) return;
    const target = el.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? el;
    target.focus({ preventScroll: true });
  }, []);
  const close = (saved: boolean) => {
    const at = document.activeElement;
    onClose(saved, !at || at === document.body || !!form.current?.contains(at));
  };
  const selectable = new Set(
    tasks.filter((task) => task.id !== self && task.role !== 'discovery' && task.taskRole !== 'discovery').map((task) => task.id),
  );
  const [draft, setDraft] = useState<string[]>(() => current.filter((id) => selectable.has(id)));
  const [busy, setBusy] = useState(false);
  const same = draft.length === current.length && draft.every((id) => current.includes(id));
  return (
    <form
      ref={form}
      className="task-depends-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (same) return close(false);
        setBusy(true);
        void onSave(draft).then((saved) => {
          setBusy(false);
          if (saved) close(true);
        });
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopPropagation();
          if (!busy) close(false);
        }
      }}
    >
      <DependsPicker
        tasks={tasks}
        value={draft}
        onChange={setDraft}
        graph={graph}
        self={self}
        legend={t.taskGroup.depends.editLabel(title)}
        disabled={busy}
      />
      <div className="task-form-actions">
        <button type="button" className="ghost small-button" disabled={busy} onClick={() => close(false)}>
          {t.common.cancel}
        </button>
        <button type="submit" className="primary small-button" disabled={busy}>
          {t.common.save}
        </button>
      </div>
    </form>
  );
}
