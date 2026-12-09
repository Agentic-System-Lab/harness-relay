import { useEffect, useId, useMemo, useState } from 'react';
import { PROJECT_PLAN_LIMITS, TASK_LIMITS, type PlannedThread } from '../../shared/types';
import { useI18n } from '../i18n';
import {
  cleanTitle,
  mentioning,
  mentionTooLong,
  planDraft,
  planGraph,
  planTasks,
  planTitleProblem,
  planTitles,
  rebaseDraft,
  samePlanned,
} from '../planEdit';
import { DependsPicker } from './TaskDepends';

/**
 * One chat of the lead member's plan being changed in its box (design 10.8, "首席成員的規劃"): its title, what it
 * handles, its first message and the plan's chats it depends on; when it is renamed and other chats name it, whether
 * their words follow. Cancel and Save (Escape cancels). `onSave` answers why it was refused, or nothing once saved:
 * the editor stays open on a refusal, with what was typed.
 *
 * It keeps the plan's version its fields come from (`base`) and saves on that version, so the server refuses a save
 * over a newer plan the editor has not shown. A newer plan reaching the page while it is open (another editor's
 * save, another page's, the board's poll) is merged into the fields the user has not changed (`rebaseDraft()`), and
 * the editor says so.
 */
export function PlanThreadEditor({
  threads,
  index,
  version,
  projectTitles,
  onSave,
  onClose,
}: {
  threads: readonly PlannedThread[];
  index: number;
  /** The plan's version on the page now. */
  version: string;
  projectTitles: readonly string[];
  onSave: (thread: PlannedThread, renameMentions: boolean, version: string) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const k = t.taskGroup.plan;
  const thread = threads[index]!;
  const graph = useMemo(() => planGraph(threads), [threads]);
  const [base, setBase] = useState(() => ({ version, draft: planDraft(threads, index) }));
  const [title, setTitle] = useState(base.draft.title);
  const [purpose, setPurpose] = useState(base.draft.purpose);
  const [message, setMessage] = useState(base.draft.message);
  const [depends, setDepends] = useState<readonly string[]>(base.draft.depends);
  const [rename, setRename] = useState(true);
  const [busy, setBusy] = useState(false);
  /** Why the last save was refused, on the version it was sent on: not shown once a newer plan is merged in. */
  const [refusal, setRefusal] = useState<{ version: string; message: string }>();
  /** What the editor says of a newer plan merged in: the chat changed, or only the plan (Save again). */
  const [note, setNote] = useState<'' | 'updated' | 'again'>('');
  const id = useId();

  // A newer plan on the page: merged in, once no save is under way (which waits for the board to load).
  useEffect(() => {
    if (busy || version === base.version || !threads[index]) return;
    const next = planDraft(threads, index);
    const { draft: merged, changed } = rebaseDraft(base.draft, next, { title, purpose, message, depends });
    setTitle(merged.title);
    setPurpose(merged.purpose);
    setMessage(merged.message);
    setDepends(merged.depends);
    if (changed) setNote('updated');
    else if (refusal?.version === base.version) setNote('again');
    setBase({ version, draft: next });
  }, [busy, version, base, threads, index, title, purpose, message, depends, refusal]);

  const name = cleanTitle(title);
  const mentions = name && name !== thread.title ? mentioning(threads, index, projectTitles) : 0;
  const follow = mentions > 0 && rename;
  const problem = planTitleProblem(threads, index, name, projectTitles);
  const tooLong = follow ? mentionTooLong(threads, index, name, projectTitles) : undefined;
  const ready = Boolean(name && message.trim() && !problem && !tooLong);
  const error = refusal && refusal.version === base.version ? refusal.message : '';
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
        const sent = base.version;
        setBusy(true);
        setRefusal(undefined);
        setNote('');
        void onSave(next, follow, sent).then((refused) => {
          setBusy(false);
          if (refused) setRefusal({ version: sent, message: refused });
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
      {note && (
        <p className="muted small" role="status">
          {note === 'updated' ? k.updatedWhileEditing : k.saveAgain}
        </p>
      )}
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
            <input
              type="checkbox"
              checked={rename}
              disabled={busy}
              aria-invalid={tooLong ? true : undefined}
              aria-describedby={tooLong ? `${id}-long` : undefined}
              onChange={(e) => setRename(e.target.checked)}
            />
          </span>
          <span>{k.renameMentions(mentions, thread.title)}</span>
        </label>
      )}
      {tooLong && (
        <p id={`${id}-long`} className="group-error small">
          {k.mentionTooLong(tooLong)}
        </p>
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
          value={[...depends]}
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
