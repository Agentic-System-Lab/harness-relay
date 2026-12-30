import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  CROSS_PROJECT_LIMITS,
  PROJECT_BRIEF_LIMITS,
  PROJECT_PLAN_LIMITS,
  TASK_LIMITS,
  type ProjectAdjustment,
  type TaskThread,
} from '../../shared/types';
import { applyBriefFormat, type BriefFormatKind } from '../briefFormat';
import { useI18n } from '../i18n';
import {
  addDepId,
  adjustmentDependsGraph,
  adjustmentDependsTasks,
  adjustmentDependsTitles,
  adjustmentDraft,
  adjustmentMentioning,
  adjustmentMentionTooLong,
  adjustmentTitleProblem,
  cleanAdjustmentText,
  rebaseAdjustmentDraft,
  sameAdjustmentItem,
} from '../adjustmentEdit';
import { Loading } from './Loading';
import { DependsPicker } from './TaskDepends';

const Markdown = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })));

export interface AdjustmentSavePayload {
  title?: string;
  purpose?: string;
  message?: string;
  goal?: string;
  brief?: string;
  dependsOn?: string[];
  renameMentions?: boolean;
}

/**
 * Inline editor for one proposed project adjustment (`add`, `purpose`, `message`, `goal`, or `brief`), mirroring
 * `PlanThreadEditor`. Saves against the `version` its fields came from (`base`) so stale saves are refused by the
 * server, and merges newer versions of the same proposal into untouched fields (`rebaseAdjustmentDraft()`).
 */
export function AdjustmentItemEditor({
  items,
  item,
  version,
  threads,
  onSave,
  onClose,
}: {
  items: readonly ProjectAdjustment[];
  item: Exclude<ProjectAdjustment, { kind: 'reopen' }>;
  version: string;
  threads: readonly Pick<TaskThread, 'id' | 'title' | 'role'>[];
  onSave: (edit: AdjustmentSavePayload, version: string) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const k = t.taskGroup.adjustments;
  const d = t.taskGroup.discovery;
  const depTasks = useMemo(() => adjustmentDependsTasks(items, threads), [items, threads]);
  const depGraph = useMemo(() => adjustmentDependsGraph(items, threads), [items, threads]);
  const [base, setBase] = useState(() => ({ version, draft: adjustmentDraft(items, item.id, threads) }));
  const [title, setTitle] = useState(base.draft.title);
  const [purpose, setPurpose] = useState(base.draft.purpose);
  const [message, setMessage] = useState(base.draft.message);
  const [goal, setGoal] = useState(base.draft.goal);
  const [brief, setBrief] = useState(base.draft.brief);
  const [briefMode, setBriefMode] = useState<'edit' | 'preview'>('edit');
  const [depends, setDepends] = useState<readonly string[]>(base.draft.depends);
  const [rename, setRename] = useState(true);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ version: string; message: string }>();
  const [note, setNote] = useState<'' | 'updated' | 'again'>('');
  const briefRef = useRef<HTMLTextAreaElement | null>(null);
  const id = useId();

  useEffect(() => {
    if (busy || version === base.version) return;
    if (!items.some((it) => it.id === item.id)) return;
    const next = adjustmentDraft(items, item.id, threads);
    const { draft: merged, changed } = rebaseAdjustmentDraft(base.draft, next, { title, purpose, message, goal, brief, depends });
    setTitle(merged.title);
    setPurpose(merged.purpose);
    setMessage(merged.message);
    setGoal(merged.goal);
    setBrief(merged.brief);
    setDepends(merged.depends);
    if (changed) setNote('updated');
    else if (refusal?.version === base.version) setNote('again');
    setBase({ version, draft: next });
  }, [busy, version, base, items, item.id, threads, title, purpose, message, goal, brief, depends, refusal]);

  const applyFormat = (kind: BriefFormatKind) => {
    const el = briefRef.current;
    const start = el?.selectionStart ?? brief.length;
    const end = el?.selectionEnd ?? brief.length;
    const placeholder =
      kind === 'heading'
        ? d.briefFormat.headingPlaceholder
        : kind === 'bold'
          ? d.briefFormat.boldPlaceholder
          : kind === 'bullet'
            ? d.briefFormat.bulletPlaceholder
            : d.briefFormat.numberedPlaceholder;
    const next = applyBriefFormat(brief, start, end, kind, placeholder);
    setBrief(next.text);
    requestAnimationFrame(() => {
      const box = briefRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(next.selectionStart, next.selectionEnd);
    });
  };

  const cleanTitle = cleanAdjustmentText(title);
  const cleanPurpose = cleanAdjustmentText(purpose);
  const cleanMessage = message.trim();
  const cleanGoal = goal.trim();
  const cleanBrief = brief.trim();
  const goalTooLong = cleanGoal.length > TASK_LIMITS.goalChars;
  const briefTooLong = cleanBrief.length > PROJECT_BRIEF_LIMITS.briefChars;
  const mentions = item.kind === 'add' && cleanTitle && cleanTitle !== item.title ? adjustmentMentioning(items, item.id, threads) : 0;
  const follow = mentions > 0 && rename;
  const problem = item.kind === 'add' ? adjustmentTitleProblem(items, item.id, cleanTitle, threads) : undefined;
  const tooLong = item.kind === 'add' && follow ? adjustmentMentionTooLong(items, item.id, cleanTitle, threads) : undefined;

  const ready =
    item.kind === 'add'
      ? Boolean(cleanTitle && cleanMessage && !problem && !tooLong)
      : item.kind === 'purpose'
        ? Boolean(cleanPurpose)
        : item.kind === 'goal'
          ? Boolean(cleanGoal && !goalTooLong)
          : item.kind === 'brief'
            ? Boolean(cleanBrief && !briefTooLong)
            : Boolean(cleanMessage);
  const error = refusal && refusal.version === base.version ? refusal.message : '';
  const visibleDepends = useMemo(() => {
    const valid = new Set(depTasks.map((task) => task.id));
    return depends.filter((depId) => valid.has(depId));
  }, [depends, depTasks]);
  const hasOtherTasks = item.kind === 'add' && depTasks.some((task) => task.id !== addDepId(item.id));
  const formLabel = item.kind === 'goal' ? k.editGoal : item.kind === 'brief' ? k.editBrief : k.edit(item.title);

  return (
    <form
      className="task-plan-form project-adjustment-form"
      aria-label={formLabel}
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || busy) return;
        const payload: AdjustmentSavePayload =
          item.kind === 'add'
            ? {
                title: cleanTitle,
                purpose: cleanPurpose,
                message: cleanMessage,
                dependsOn: adjustmentDependsTitles(items, threads, depends),
                renameMentions: follow,
              }
            : item.kind === 'purpose'
              ? { purpose: cleanPurpose }
              : item.kind === 'goal'
                ? { goal: cleanGoal }
                : item.kind === 'brief'
                  ? { brief: cleanBrief }
                  : { message: cleanMessage };
        if (sameAdjustmentItem(item, payload)) return onClose();
        const sent = base.version;
        setBusy(true);
        setRefusal(undefined);
        setNote('');
        void onSave(payload, sent).then((refused) => {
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
      <div className="project-adjustment-editor-head">
        <span className="project-adjustment-kind">{k.action[item.kind]}</span>
        {item.kind !== 'add' && <strong>{item.title}</strong>}
      </div>
      {note && (
        <p className="muted small" role="status">
          {note === 'updated' ? k.updatedWhileEditing : k.saveAgain}
        </p>
      )}
      {item.kind === 'purpose' && (
        <p className="project-adjustment-editor-meta small">
          <span className="muted">{k.previous}</span> {item.previous || t.taskGroup.noPurpose}
        </p>
      )}
      {item.kind === 'goal' && (
        <p className="project-adjustment-editor-meta small">
          <span className="muted">{k.previousGoal}</span> {item.previous}
        </p>
      )}
      <p className="project-adjustment-editor-meta small">
        <span className="muted">{k.reason}</span> {item.reason}
      </p>

      {item.kind === 'add' && (
        <>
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
              {problem === 'inPlan' ? k.titleInPlan(cleanTitle) : k.titleInProject(cleanTitle)}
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
              <span>{k.renameMentions(mentions, item.title)}</span>
            </label>
          )}
          {tooLong && (
            <p id={`${id}-long`} className="group-error small">
              {k.mentionTooLong(tooLong)}
            </p>
          )}
          <label className="task-plan-field">
            <span>{t.taskGroup.plan.purposeLabel}</span>
            <textarea
              rows={3}
              value={purpose}
              maxLength={TASK_LIMITS.purposeChars}
              disabled={busy}
              onChange={(e) => setPurpose(e.target.value)}
            />
          </label>
          <label className="task-plan-field">
            <span>{t.taskGroup.plan.firstMessage}</span>
            <textarea
              rows={6}
              value={message}
              maxLength={PROJECT_PLAN_LIMITS.message}
              disabled={busy}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          {hasOtherTasks && (
            <DependsPicker
              tasks={depTasks}
              value={visibleDepends}
              onChange={setDepends}
              graph={depGraph}
              self={addDepId(item.id)}
              legend={t.taskGroup.depends.legend}
              disabled={busy}
            />
          )}
        </>
      )}

      {item.kind === 'purpose' && (
        <label className="task-plan-field">
          <span>{k.purposeLabel}</span>
          <textarea
            autoFocus
            rows={3}
            value={purpose}
            maxLength={TASK_LIMITS.purposeChars}
            disabled={busy}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </label>
      )}

      {(item.kind === 'message' || item.kind === 'relay') && (
        <label className="task-plan-field">
          <span>{k.messageLabel}</span>
          <textarea
            autoFocus
            rows={6}
            value={message}
            maxLength={item.kind === 'relay' ? CROSS_PROJECT_LIMITS.messageChars : TASK_LIMITS.messageChars}
            disabled={busy}
            onChange={(e) => setMessage(e.target.value)}
          />
        </label>
      )}

      {item.kind === 'goal' && (
        <div className="task-plan-field">
          <label className="task-plan-field">
            <span>{k.goalLabel}</span>
            <textarea
              autoFocus
              rows={4}
              value={goal}
              maxLength={TASK_LIMITS.goalChars}
              aria-invalid={goalTooLong || undefined}
              aria-describedby={goalTooLong ? `${id}-goal-long` : undefined}
              disabled={busy}
              onChange={(e) => setGoal(e.target.value)}
            />
          </label>
          {goalTooLong && (
            <p id={`${id}-goal-long`} className="group-error small">
              {d.goalTooLong(TASK_LIMITS.goalChars)}
            </p>
          )}
        </div>
      )}

      {item.kind === 'brief' && (
        <div className="task-plan-field">
          <div className="project-brief-head">
            <label htmlFor={briefMode === 'edit' ? `${id}-brief` : undefined}>{k.briefLabel}</label>
            <div className="project-brief-controls">
              <div className="skill-preview-modes" role="group" aria-label={d.briefViewMode}>
                <button
                  type="button"
                  className={`ghost small-button${briefMode === 'preview' ? ' on' : ''}`}
                  aria-pressed={briefMode === 'preview'}
                  disabled={busy}
                  onClick={() => setBriefMode('preview')}
                >
                  {d.briefPreview}
                </button>
                <button
                  type="button"
                  className={`ghost small-button${briefMode === 'edit' ? ' on' : ''}`}
                  aria-pressed={briefMode === 'edit'}
                  disabled={busy}
                  onClick={() => setBriefMode('edit')}
                >
                  {d.briefEdit}
                </button>
              </div>
            </div>
          </div>
          {briefMode === 'preview' ? (
            <div className="project-brief-preview" role="region" aria-label={k.briefLabel}>
              <Suspense fallback={<Loading />}>
                <Markdown text={brief} />
              </Suspense>
            </div>
          ) : (
            <div className="project-brief-edit-wrap">
              <div className="project-brief-toolbar" role="toolbar" aria-label={d.briefFormatLabel}>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => applyFormat('heading')}>
                  {d.briefFormat.heading}
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => applyFormat('bold')}>
                  <strong>{d.briefFormat.bold}</strong>
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => applyFormat('bullet')}>
                  {d.briefFormat.bullet}
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => applyFormat('numbered')}>
                  {d.briefFormat.numbered}
                </button>
              </div>
              <span className="muted small" id={`${id}-brief-hint`}>
                {d.briefEditHint}
              </span>
              <textarea
                ref={briefRef}
                id={`${id}-brief`}
                autoFocus
                className="project-brief-editor"
                rows={10}
                value={brief}
                maxLength={PROJECT_BRIEF_LIMITS.briefChars}
                aria-invalid={briefTooLong || undefined}
                aria-describedby={briefTooLong ? `${id}-brief-hint ${id}-brief-long` : `${id}-brief-hint`}
                disabled={busy}
                onChange={(e) => setBrief(e.target.value)}
              />
            </div>
          )}
          {briefTooLong && (
            <p id={`${id}-brief-long`} className="group-error small">
              {d.briefTooLong(PROJECT_BRIEF_LIMITS.briefChars)}
            </p>
          )}
        </div>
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
