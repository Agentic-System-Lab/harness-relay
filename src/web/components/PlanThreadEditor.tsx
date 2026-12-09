import { useId, useMemo, useState } from 'react';
import { PROJECT_PLAN_LIMITS, TASK_LIMITS, type PlannedThread } from '../../shared/types';
import { useI18n } from '../i18n';
import { cleanTitle, mentioning, planGraph, planTasks, planTitleProblem, planTitles, samePlanned } from '../planEdit';
import { DependsPicker } from './TaskDepends';

/**
 * One chat of the lead member's plan being changed in its box (design 10.8, "首席成員的規劃"): its title, what it
 * handles, its first message and the plan's chats it depends on; when it is renamed and other chats name it, whether
 * their words follow. Cancel and Save (Escape cancels). `onSave` answers why it was refused, or nothing once saved:
 * the editor stays open on a refusal, with what was typed.
 */
export function PlanThreadEditor({
  threads,
  index,
  projectTitles,
  onSave,
  onClose,
}: {
  threads: readonly PlannedThread[];
  index: number;
  projectTitles: readonly string[];
  onSave: (thread: PlannedThread, renameMentions: boolean) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const k = t.taskGroup.plan;
  const thread = threads[index]!;
  const graph = useMemo(() => planGraph(threads), [threads]);
  const [title, setTitle] = useState(thread.title);
  const [purpose, setPurpose] = useState(thread.purpose);
  const [message, setMessage] = useState(thread.message);
  const [depends, setDepends] = useState<string[]>(() => graph.get(String(index)) ?? []);
  const [rename, setRename] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useId();
  const name = cleanTitle(title);
  const mentions = name && name !== thread.title ? mentioning(threads, index, thread.title) : 0;
  const problem = planTitleProblem(threads, index, name, projectTitles);
  const ready = Boolean(name && message.trim() && !problem);
  return (
    <form
      className="task-plan-form"
      aria-label={k.edit(thread.title)}
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || busy) return;
        const next: PlannedThread = {
          title: name,
          purpose: purpose.replace(/\s+/g, ' ').trim(),
          message: message.trim(),
          dependsOn: planTitles(threads, depends),
        };
        if (samePlanned(thread, next)) return onClose();
        setBusy(true);
        setError('');
        void onSave(next, mentions > 0 && rename).then((refused) => {
          setBusy(false);
          if (refused) setError(refused);
          else onClose();
        });
      }}
      onKeyDown={(e) => {
        if (!busy && e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <label className="task-plan-field">
        <span>{k.titleLabel}</span>
        <input
          autoFocus
          value={title}
          maxLength={PROJECT_PLAN_LIMITS.title}
          disabled={busy}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-problem` : undefined}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      {problem && (
        <p id={`${id}-problem`} className="group-error small">
          {problem === 'inPlan' ? k.titleInPlan(name) : k.titleInProject(name)}
        </p>
      )}
      {mentions > 0 && (
        <label className="task-plan-rename">
          <span className="task-plan-box">
            <input type="checkbox" checked={rename} disabled={busy} onChange={(e) => setRename(e.target.checked)} />
          </span>
          <span>{k.renameMentions(mentions, thread.title)}</span>
        </label>
      )}
      <label className="task-plan-field">
        <span>{k.purposeLabel}</span>
        <input value={purpose} maxLength={TASK_LIMITS.purposeChars} disabled={busy} onChange={(e) => setPurpose(e.target.value)} />
      </label>
      <label className="task-plan-field">
        <span>{k.firstMessage}</span>
        <textarea
          rows={6}
          value={message}
          maxLength={PROJECT_PLAN_LIMITS.message}
          disabled={busy}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>
      {threads.length > 1 && (
        <DependsPicker
          tasks={planTasks(threads)}
          value={depends}
          onChange={setDepends}
          graph={graph}
          self={String(index)}
          legend={t.taskGroup.depends.legend}
          disabled={busy}
        />
      )}
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
      <div className="task-form-actions">
        <button type="button" className="ghost small-button" onClick={onClose} disabled={busy}>
          {t.common.cancel}
        </button>
        <button type="submit" className="primary small-button" disabled={busy || !ready}>
          {t.common.save}
        </button>
      </div>
    </form>
  );
}
