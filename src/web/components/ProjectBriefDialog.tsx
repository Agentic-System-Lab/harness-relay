import { Suspense, lazy, useCallback, useEffect, useId, useRef, useState } from 'react';
import { PROJECT_BRIEF_FILENAME, PROJECT_BRIEF_LIMITS, TASK_LIMITS, type ConversationGroup } from '../../shared/types';
import { api } from '../api';
import { navigate } from '../App';
import { applyBriefFormat, briefSaveAction, type BriefFormatKind } from '../briefFormat';
import { useT } from '../i18n';
import { DialogShell } from './DialogShell';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';
import '../taskBoard.css';

const Markdown = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })));

/**
 * Dialog opened from a project's clarification (discovery) chat when the user is ready to finalize
 * the refined project goal and detailed requirements brief (`project-brief.md`) and optionally
 * trigger task planning. Shows the brief as a clean formatted document by default so users who do
 * not know Markdown never have to read raw syntax, with an optional plain-language Edit mode and
 * formatting toolbar. Synthesis is strictly read-only; nothing is saved until the user confirms.
 */
export function ProjectBriefDialog({
  group,
  convId,
  hasExecutionTasks = false,
  onClose,
  onSaved,
}: {
  group: ConversationGroup;
  convId: string;
  /** Initial hint from sidebar summaries; verified against `GET /api/groups/:id/task` when opened and before saving. */
  hasExecutionTasks?: boolean;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const t = useT();
  const d = t.taskGroup.discovery;
  const goalId = useId();
  const briefId = useId();
  const planId = useId();

  const [phase, setPhase] = useState<'synthesizing' | 'ready' | 'failed'>('synthesizing');
  const [summary, setSummary] = useState('');
  const [goal, setGoal] = useState(group.task?.goal ?? '');
  const [brief, setBrief] = useState('');
  const [initialGoal, setInitialGoal] = useState(group.task?.goal ?? '');
  const [initialBrief, setInitialBrief] = useState('');
  const [briefMode, setBriefMode] = useState<'preview' | 'edit'>('preview');
  const [removedBrief, setRemovedBrief] = useState<string | null>(null);
  const [hasTasks, setHasTasks] = useState(hasExecutionTasks);
  const [followUpAfter, setFollowUpAfter] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);
  const mountedRef = useRef(true);
  const briefRef = useRef<HTMLTextAreaElement | null>(null);
  const dRef = useRef(d);
  dRef.current = d;

  const synthesize = useCallback(() => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const req = ++reqIdRef.current;
    setPhase('synthesizing');
    setError('');
    setRemovedBrief(null);
    api
      .synthesizeProjectBrief(group.id, convId, ac.signal)
      .then((draft) => {
        if (ac.signal.aborted || req !== reqIdRef.current || !mountedRef.current) return;
        setGoal(draft.goal);
        setBrief(draft.brief);
        setSummary(draft.summary);
        setInitialGoal(draft.goal);
        setInitialBrief(draft.brief);
        setBriefMode(draft.brief.trim() ? 'preview' : 'edit');
        setPhase('ready');
      })
      .catch((e: Error) => {
        if (ac.signal.aborted || req !== reqIdRef.current || !mountedRef.current) return;
        setError(dRef.current.synthesizeFailed(e.message));
        setPhase('failed');
      });
  }, [group.id, convId]);

  useEffect(() => {
    mountedRef.current = true;
    synthesize();
    void api
      .taskBoard(group.id)
      .then((board) => {
        if (mountedRef.current) setHasTasks(board.threads.some((th) => th.role !== 'discovery'));
      })
      .catch(() => undefined);
    return () => {
      mountedRef.current = false;
      reqIdRef.current += 1;
      abortRef.current?.abort();
    };
  }, [group.id, synthesize]);

  const openManual = async () => {
    abortRef.current?.abort();
    const req = ++reqIdRef.current;
    setError('');
    setRemovedBrief(null);
    const currentBrief = await api
      .projectBrief(group.id)
      .then((r) => r.brief)
      .catch(() => '');
    if (req !== reqIdRef.current || !mountedRef.current) return;
    const currentGoal = group.task?.goal ?? '';
    setGoal(currentGoal);
    setBrief(currentBrief);
    setInitialGoal(currentGoal);
    setInitialBrief(currentBrief);
    setSummary('');
    setBriefMode('edit');
    setPhase('ready');
  };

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
    setRemovedBrief(null);
    setError('');
    requestAnimationFrame(() => {
      const box = briefRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(next.selectionStart, next.selectionEnd);
    });
  };

  const trimmedGoal = goal.trim();
  const trimmedBrief = brief.trim();
  const goalTooLong = trimmedGoal.length > TASK_LIMITS.goalChars;
  const briefTooLong = trimmedBrief.length > PROJECT_BRIEF_LIMITS.briefChars;
  const canSave = phase === 'ready' && Boolean(trimmedGoal) && !goalTooLong && !briefTooLong && !saving;
  const dirty = phase === 'ready' && (goal !== initialGoal || brief !== initialBrief);
  const saveAction = briefSaveAction(hasTasks, followUpAfter);

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError('');
    try {
      await api.setTaskGroup(group.id, true, trimmedGoal, undefined, false, undefined, undefined, {
        brief: trimmedBrief,
        skipAdjustmentReview: true,
      });
    } catch (e) {
      if (!mountedRef.current) return;
      setError(dRef.current.saveFailed((e as Error).message));
      setSaving(false);
      return;
    }
    onSaved?.();
    if (!mountedRef.current) return;
    setInitialGoal(trimmedGoal);
    setInitialBrief(trimmedBrief);
    const board = followUpAfter ? await api.taskBoard(group.id).catch(() => null) : null;
    if (!mountedRef.current) return;
    const authoritativeHasTasks = board ? board.threads.some((th) => th.role !== 'discovery') : hasTasks;
    if (board) setHasTasks(authoritativeHasTasks);
    const nextAction = briefSaveAction(authoritativeHasTasks, followUpAfter);
    if (nextAction === 'plan') {
      try {
        await api.planProject(group.id, 'review');
      } catch (e) {
        if (!mountedRef.current) return;
        setError(dRef.current.planFailed((e as Error).message));
        setSaving(false);
        return;
      }
      onClose();
      navigate({ page: 'task', id: group.id });
      return;
    }
    if (nextAction === 'adjust') {
      try {
        await api.reviewProject(
          group.id,
          board?.adjustmentPlan?.version ?? null,
          'The user updated the project goal and requirements brief from the clarification chat. Compare current tasks with the updated goal and brief.',
        );
      } catch (e) {
        if (!mountedRef.current) return;
        setError(dRef.current.reviewFailed((e as Error).message));
        setSaving(false);
        return;
      }
      onClose();
      navigate({ page: 'task', id: group.id, adjustments: true });
      return;
    }
    onClose();
    navigate({ page: 'task', id: group.id });
  };

  return (
    <DialogShell
      title={d.dialogTitle(group.name)}
      onClose={() => {
        abortRef.current?.abort();
        onClose();
      }}
      dirty={dirty}
      closeDisabled={saving}
      portal
      className="task-dialog project-brief-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" onClick={close} disabled={saving}>
            {t.common.cancel}
          </button>
          {phase === 'failed' && (
            <>
              <button type="button" className="ghost" onClick={() => void openManual()}>
                {d.editManually}
              </button>
              <button type="button" className="primary relay-dialog-primary" onClick={synthesize}>
                {d.retrySynthesize}
              </button>
            </>
          )}
          {phase === 'ready' && (
            <button type="button" className="primary relay-dialog-primary" disabled={!canSave} onClick={() => void save()}>
              {saving ? d.saving : saveAction === 'plan' ? d.saveAndPlan : saveAction === 'adjust' ? d.saveAndReview : d.saveOnly}
            </button>
          )}
        </>
      )}
    >
      {phase === 'synthesizing' && (
        <div className="project-brief-working" role="status" aria-live="polite">
          <LogoSpinner size={18} />
          <p>{d.synthesizing}</p>
        </div>
      )}

      {phase === 'failed' && error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}

      {phase === 'ready' && (
        <>
          {summary && (
            <p className="project-brief-summary small muted" role="status">
              <strong>{d.summaryLabel}:</strong> {summary}
            </p>
          )}
          <div className="task-dialog-field">
            <label className="task-dialog-label" htmlFor={goalId}>
              {d.goalLabel}
            </label>
            <span className="muted small" id={goalId + '-help'}>
              {d.goalHelp}
            </span>
            <textarea
              id={goalId}
              data-autofocus
              required
              rows={4}
              value={goal}
              maxLength={TASK_LIMITS.goalChars}
              aria-describedby={goalTooLong ? `${goalId}-help ${goalId}-error` : `${goalId}-help`}
              aria-invalid={goalTooLong || undefined}
              disabled={saving}
              onChange={(e) => {
                setGoal(e.target.value);
                setError('');
              }}
            />
            {goalTooLong && (
              <p id={goalId + '-error'} className="group-error" role="alert">
                {d.goalTooLong(TASK_LIMITS.goalChars)}
              </p>
            )}
          </div>
          <div className="task-dialog-field">
            <div className="project-brief-head">
              <label className="task-dialog-label" htmlFor={briefMode === 'edit' ? briefId : undefined}>
                {d.briefLabel}
              </label>
              <div className="project-brief-controls">
                <div className="skill-preview-modes" role="group" aria-label={d.briefViewMode}>
                  <button
                    type="button"
                    className={`ghost small-button${briefMode === 'preview' ? ' on' : ''}`}
                    aria-pressed={briefMode === 'preview'}
                    disabled={saving}
                    onClick={() => setBriefMode('preview')}
                  >
                    {d.briefPreview}
                  </button>
                  <button
                    type="button"
                    className={`ghost small-button${briefMode === 'edit' ? ' on' : ''}`}
                    aria-pressed={briefMode === 'edit'}
                    disabled={saving}
                    onClick={() => setBriefMode('edit')}
                  >
                    {d.briefEdit}
                  </button>
                </div>
                {trimmedBrief && (
                  <button
                    type="button"
                    className="ghost small-button"
                    disabled={saving}
                    onClick={() => {
                      setRemovedBrief(brief);
                      setBrief('');
                      setBriefMode('preview');
                      setError('');
                    }}
                  >
                    {d.briefRemove}
                  </button>
                )}
              </div>
            </div>
            <span className="muted small" id={briefId + '-help'}>
              {d.briefHelp}
            </span>
            {briefMode === 'preview' ? (
              trimmedBrief ? (
                <div className="project-brief-preview" role="region" aria-label={d.briefLabel} aria-describedby={briefId + '-help'}>
                  <Suspense fallback={<Loading />}>
                    <Markdown text={brief} />
                  </Suspense>
                </div>
              ) : (
                <div className="project-brief-empty" role="region" aria-label={d.briefLabel}>
                  <p className="muted small">{d.briefEmpty}</p>
                  <div className="project-brief-empty-actions">
                    {removedBrief && (
                      <button
                        type="button"
                        className="ghost small-button"
                        disabled={saving}
                        onClick={() => {
                          setBrief(removedBrief);
                          setRemovedBrief(null);
                          setBriefMode('preview');
                        }}
                      >
                        {d.briefUndoRemove}
                      </button>
                    )}
                    <button type="button" className="ghost small-button" disabled={saving} onClick={() => setBriefMode('edit')}>
                      {d.briefWrite}
                    </button>
                  </div>
                </div>
              )
            ) : (
              <div className="project-brief-edit-wrap">
                <div className="project-brief-toolbar" role="toolbar" aria-label={d.briefFormatLabel}>
                  <button type="button" className="ghost small-button" disabled={saving} onClick={() => applyFormat('heading')}>
                    {d.briefFormat.heading}
                  </button>
                  <button type="button" className="ghost small-button" disabled={saving} onClick={() => applyFormat('bold')}>
                    <strong>{d.briefFormat.bold}</strong>
                  </button>
                  <button type="button" className="ghost small-button" disabled={saving} onClick={() => applyFormat('bullet')}>
                    {d.briefFormat.bullet}
                  </button>
                  <button type="button" className="ghost small-button" disabled={saving} onClick={() => applyFormat('numbered')}>
                    {d.briefFormat.numbered}
                  </button>
                </div>
                <span className="muted small" id={briefId + '-edit-hint'}>
                  {d.briefEditHint}
                </span>
                <textarea
                  ref={briefRef}
                  id={briefId}
                  className="project-brief-editor"
                  rows={10}
                  value={brief}
                  maxLength={PROJECT_BRIEF_LIMITS.briefChars}
                  aria-describedby={
                    briefTooLong ? `${briefId}-help ${briefId}-edit-hint ${briefId}-error` : `${briefId}-help ${briefId}-edit-hint`
                  }
                  aria-invalid={briefTooLong || undefined}
                  disabled={saving}
                  onChange={(e) => {
                    setBrief(e.target.value);
                    setRemovedBrief(null);
                    setError('');
                  }}
                />
              </div>
            )}
            {briefTooLong && (
              <p id={briefId + '-error'} className="group-error" role="alert">
                {d.briefTooLong(PROJECT_BRIEF_LIMITS.briefChars)}
              </p>
            )}
          </div>
          <label className="project-brief-plan-check" htmlFor={planId}>
            <input
              id={planId}
              type="checkbox"
              checked={followUpAfter}
              disabled={saving}
              onChange={(e) => setFollowUpAfter(e.target.checked)}
            />
            <span>{hasTasks ? d.reviewAfter : d.planAfter}</span>
          </label>
          {error && (
            <p className="group-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </DialogShell>
  );
}

/** Read-only formatted viewer opened from the Project Board's requirements brief chip (with optional file download). */
export function ProjectBriefViewerDialog({
  groupId,
  groupName,
  fileId,
  onClose,
}: {
  groupId: string;
  groupName: string;
  fileId: string;
  onClose: () => void;
}) {
  const t = useT();
  const d = t.taskGroup.discovery;
  const [brief, setBrief] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setBrief(null);
    setError('');
    api
      .projectBrief(groupId)
      .then((res) => {
        if (alive) setBrief(res.brief);
      })
      .catch((e: Error) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [groupId]);

  const download = async () => {
    try {
      const blob = await api.goalAttachment(groupId, fileId);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = PROJECT_BRIEF_FILENAME;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <DialogShell
      title={d.briefViewerTitle(groupName)}
      onClose={onClose}
      portal
      className="task-dialog project-brief-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" onClick={() => void download()}>
            {d.briefDownload}
          </button>
          <button type="button" className="primary relay-dialog-primary" data-autofocus onClick={close}>
            {t.common.close}
          </button>
        </>
      )}
    >
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
      {brief === null && !error && <Loading />}
      {brief !== null &&
        (brief.trim() ? (
          <div className="project-brief-preview project-brief-preview-tall" role="region" aria-label={d.briefChip}>
            <Suspense fallback={<Loading />}>
              <Markdown text={brief} />
            </Suspense>
          </div>
        ) : (
          <p className="muted small">{d.briefEmpty}</p>
        ))}
    </DialogShell>
  );
}
