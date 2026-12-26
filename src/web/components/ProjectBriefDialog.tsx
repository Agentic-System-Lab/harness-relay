import { Suspense, lazy, useCallback, useEffect, useId, useRef, useState } from 'react';
import { briefDialogShouldAutoStart } from '../../shared/notify';
import {
  PROJECT_BRIEF_FILENAME,
  PROJECT_BRIEF_LIMITS,
  TASK_LIMITS,
  type ConversationGroup,
  type ProjectBriefSynthesis,
} from '../../shared/types';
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
 * Dialog opened from a project's clarification (discovery) chat (or deep-linked from a notification
 * via `#/c/<id>/brief`) when finalizing the refined project goal and lossless requirements brief
 * (`project-brief.md`). Synthesis runs in the background on the server and persists across closing
 * the dialog or switching screens; closing this dialog never aborts an active synthesis unless the
 * user explicitly clicks Stop. Nothing is saved to the project until the user confirms Save.
 */
export function ProjectBriefDialog({
  group,
  convId,
  synthesis: liveSynthesis,
  openedFromLink = false,
  latestMessageId,
  answeredLead = true,
  hasExecutionTasks = false,
  onClose,
  onSaved,
}: {
  group: ConversationGroup;
  convId: string;
  /** Live synthesis state from `conv.briefSynthesis` (updated over SSE). */
  synthesis?: ProjectBriefSynthesis;
  /** True when opened via notification deep-link (`#/c/<id>/brief`): avoids auto-starting a fresh run if already cleared. */
  openedFromLink?: boolean;
  /** Latest completed message id in the discovery chat, to note when newer discussion arrived after synthesis started. */
  latestMessageId?: string;
  /** True once the user has answered at least one completed lead member message in this discovery chat. */
  answeredLead?: boolean;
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

  const [phase, setPhase] = useState<'needsAnswer' | 'synthesizing' | 'ready' | 'failed'>(() => {
    if (liveSynthesis?.state === 'ready' && liveSynthesis.draft) return 'ready';
    if (liveSynthesis?.state === 'failed') return 'failed';
    if (liveSynthesis?.state === 'synthesizing') return 'synthesizing';
    return answeredLead ? 'synthesizing' : 'needsAnswer';
  });
  const [activeSynthesis, setActiveSynthesis] = useState<ProjectBriefSynthesis | undefined>(liveSynthesis);
  const [summary, setSummary] = useState(() => liveSynthesis?.draft?.summary ?? '');
  const [goal, setGoal] = useState(() => liveSynthesis?.draft?.goal ?? group.task?.goal ?? '');
  const [brief, setBrief] = useState(() => liveSynthesis?.draft?.brief ?? '');
  const [initialGoal, setInitialGoal] = useState(() => liveSynthesis?.draft?.goal ?? group.task?.goal ?? '');
  const [initialBrief, setInitialBrief] = useState(() => liveSynthesis?.draft?.brief ?? '');
  const [briefMode, setBriefMode] = useState<'preview' | 'edit'>(() => (liveSynthesis?.draft?.brief?.trim() ? 'preview' : 'edit'));
  const [removedBrief, setRemovedBrief] = useState<string | null>(null);
  const [hasTasks, setHasTasks] = useState(hasExecutionTasks);
  const [followUpAfter, setFollowUpAfter] = useState(true);
  const [error, setError] = useState(() => (liveSynthesis?.state === 'failed' ? d.synthesizeFailed(liveSynthesis.error ?? '') : ''));
  const [noDraftNotice, setNoDraftNotice] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stopping, setStopping] = useState(false);

  const reqIdRef = useRef(0);
  const mountGetIdRef = useRef(0);
  const mountedRef = useRef(true);
  const manualOverrideRef = useRef(false);
  const seenSynthesizingRef = useRef(liveSynthesis?.state === 'synthesizing');
  const stoppingRef = useRef(false);
  const appliedVersionRef = useRef<string | null>(
    liveSynthesis && (liveSynthesis.state === 'ready' || liveSynthesis.state === 'failed') ? liveSynthesis.version : null,
  );
  const briefRef = useRef<HTMLTextAreaElement | null>(null);
  const dRef = useRef(d);
  dRef.current = d;

  const applySynthesis = useCallback((s: ProjectBriefSynthesis) => {
    // Supersede any in-flight initial-mount GET so stale `{ synthesis: null }` never races with SSE.
    mountGetIdRef.current += 1;
    setActiveSynthesis(s);
    if (s.state === 'synthesizing') {
      seenSynthesizingRef.current = true;
      manualOverrideRef.current = false;
      setNoDraftNotice(false);
      setError('');
      setPhase('synthesizing');
      return;
    }
    seenSynthesizingRef.current = false;
    if (manualOverrideRef.current) return;
    if (s.state === 'ready' && s.draft) {
      if (appliedVersionRef.current === s.version) return;
      appliedVersionRef.current = s.version;
      setGoal(s.draft.goal);
      setBrief(s.draft.brief);
      setSummary(s.draft.summary);
      setInitialGoal(s.draft.goal);
      setInitialBrief(s.draft.brief);
      setBriefMode(s.draft.brief.trim() ? 'preview' : 'edit');
      setRemovedBrief(null);
      setNoDraftNotice(false);
      setError('');
      setPhase('ready');
      return;
    }
    if (s.state === 'failed') {
      if (appliedVersionRef.current === s.version) return;
      appliedVersionRef.current = s.version;
      setNoDraftNotice(false);
      setError(dRef.current.synthesizeFailed(s.error || 'Unknown error'));
      setPhase('failed');
    }
  }, []);

  const openManual = useCallback(
    async (showNotice = false) => {
      manualOverrideRef.current = true;
      seenSynthesizingRef.current = false;
      const req = ++reqIdRef.current;
      setError('');
      setRemovedBrief(null);
      setNoDraftNotice(showNotice);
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
      setBriefMode(currentBrief.trim() ? 'preview' : 'edit');
      setPhase('ready');
    },
    [group.id, group.task?.goal],
  );

  const startSynthesize = useCallback(
    (force = false) => {
      if (!answeredLead) {
        setPhase('needsAnswer');
        return;
      }
      manualOverrideRef.current = false;
      seenSynthesizingRef.current = false;
      appliedVersionRef.current = null;
      const req = ++reqIdRef.current;
      mountGetIdRef.current += 1;
      setPhase('synthesizing');
      setError('');
      setNoDraftNotice(false);
      setRemovedBrief(null);
      api
        .synthesizeProjectBrief(group.id, convId, force)
        .then((s) => {
          if (req !== reqIdRef.current || !mountedRef.current) return;
          applySynthesis(s);
          onSaved?.();
        })
        .catch((e: Error) => {
          if (req !== reqIdRef.current || !mountedRef.current) return;
          seenSynthesizingRef.current = false;
          setError(dRef.current.synthesizeFailed(e.message));
          setPhase('failed');
        });
    },
    [group.id, convId, answeredLead, applySynthesis, onSaved],
  );

  // Sync live SSE updates from `conv.briefSynthesis` (including external Stop/clear cancellation).
  useEffect(() => {
    if (!liveSynthesis) {
      if (seenSynthesizingRef.current && !stoppingRef.current) {
        seenSynthesizingRef.current = false;
        setActiveSynthesis(undefined);
        if (answeredLead) void openManual(true);
        else setPhase('needsAnswer');
      }
      return;
    }
    applySynthesis(liveSynthesis);
  }, [liveSynthesis, answeredLead, applySynthesis, openManual]);

  // If the user answers the lead member in another tab while this dialog is open on `needsAnswer`, unlock live.
  useEffect(() => {
    if (!answeredLead || phase !== 'needsAnswer' || liveSynthesis) return;
    if (briefDialogShouldAutoStart(false, openedFromLink, true)) startSynthesize(false);
    else void openManual(true);
  }, [answeredLead, phase, liveSynthesis, openedFromLink, startSynthesize, openManual]);

  // Initial mount: check persisted synthesis state and board tasks; only auto-start when appropriate.
  useEffect(() => {
    mountedRef.current = true;
    const mountReq = ++mountGetIdRef.current;
    void api
      .taskBoard(group.id)
      .then((board) => {
        if (mountedRef.current) setHasTasks(board.threads.some((th) => th.role !== 'discovery'));
      })
      .catch(() => undefined);

    if (liveSynthesis) {
      applySynthesis(liveSynthesis);
    } else {
      void api
        .getProjectBriefSynthesis(group.id, convId)
        .then(({ synthesis }) => {
          if (mountReq !== mountGetIdRef.current || !mountedRef.current) return;
          if (synthesis) {
            applySynthesis(synthesis);
          } else if (!answeredLead) {
            setPhase('needsAnswer');
          } else if (briefDialogShouldAutoStart(false, openedFromLink, answeredLead)) {
            startSynthesize(false);
          } else {
            void openManual(true);
          }
        })
        .catch(() => {
          if (mountReq !== mountGetIdRef.current || !mountedRef.current) return;
          if (!answeredLead) setPhase('needsAnswer');
          else if (briefDialogShouldAutoStart(false, openedFromLink, answeredLead)) startSynthesize(false);
          else void openManual(true);
        });
    }

    return () => {
      mountedRef.current = false;
      reqIdRef.current += 1;
      mountGetIdRef.current += 1;
    };
    // Intentionally run once per (group.id, convId) open; live SSE updates flow through the effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.id, convId]);

  // Safety-net poll while synthesizing so state still resolves promptly if SSE reconnects or another tab cancels.
  useEffect(() => {
    if (phase !== 'synthesizing') return;
    let alive = true;
    const poll = () => {
      void api
        .getProjectBriefSynthesis(group.id, convId)
        .then(({ synthesis }) => {
          if (!alive || !mountedRef.current || stoppingRef.current) return;
          if (synthesis) {
            applySynthesis(synthesis);
          } else if (seenSynthesizingRef.current) {
            seenSynthesizingRef.current = false;
            setActiveSynthesis(undefined);
            if (answeredLead) void openManual(true);
            else setPhase('needsAnswer');
          }
        })
        .catch(() => undefined);
    };
    const timer = window.setInterval(poll, 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [phase, group.id, convId, answeredLead, applySynthesis, openManual]);

  const stopSynthesis = async () => {
    stoppingRef.current = true;
    setStopping(true);
    try {
      await api.cancelProjectBriefSynthesis(group.id, convId);
      seenSynthesizingRef.current = false;
      onSaved?.();
      onClose();
    } catch (e) {
      stoppingRef.current = false;
      if (mountedRef.current) {
        setError((e as Error).message);
        setStopping(false);
      }
    }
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
  const canSave = phase === 'ready' && Boolean(trimmedGoal) && !goalTooLong && !briefTooLong && !saving && !stopping;
  const dirty = phase === 'ready' && (goal !== initialGoal || brief !== initialBrief);
  const saveAction = briefSaveAction(hasTasks, followUpAfter, answeredLead);
  const hasNewerMessages = Boolean(
    phase === 'ready' &&
    !manualOverrideRef.current &&
    activeSynthesis?.state === 'ready' &&
    activeSynthesis.sourceMessageId &&
    latestMessageId &&
    activeSynthesis.sourceMessageId !== latestMessageId,
  );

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
    const nextAction = briefSaveAction(authoritativeHasTasks, followUpAfter, answeredLead);
    if (nextAction === 'plan') {
      try {
        await api.planProject(group.id, 'review');
      } catch (e) {
        if (!mountedRef.current) return;
        setError(dRef.current.planFailed((e as Error).message));
        setSaving(false);
        return;
      }
      onSaved?.();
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
      onSaved?.();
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
      onClose={onClose}
      dirty={dirty}
      closeDisabled={saving || stopping}
      portal
      className="task-dialog project-brief-dialog"
      footer={(close) => (
        <>
          {phase === 'needsAnswer' && (
            <button type="button" className="primary relay-dialog-primary" data-autofocus onClick={close}>
              {t.common.close}
            </button>
          )}
          {phase === 'synthesizing' && (
            <>
              <button type="button" className="ghost" onClick={() => void stopSynthesis()} disabled={stopping}>
                {d.stopSynthesize}
              </button>
              <button type="button" className="primary relay-dialog-primary" onClick={close} disabled={stopping}>
                {d.continueInBackground}
              </button>
            </>
          )}
          {phase === 'failed' && (
            <>
              <button type="button" className="ghost" onClick={close}>
                {t.common.cancel}
              </button>
              {answeredLead && (
                <button type="button" className="ghost" onClick={() => void openManual(false)}>
                  {d.editManually}
                </button>
              )}
              <button type="button" className="primary relay-dialog-primary" disabled={!answeredLead} onClick={() => startSynthesize(true)}>
                {d.retrySynthesize}
              </button>
            </>
          )}
          {phase === 'ready' && (
            <>
              <button type="button" className="ghost" onClick={close} disabled={saving || stopping}>
                {t.common.cancel}
              </button>
              {activeSynthesis?.state === 'ready' && !manualOverrideRef.current && (
                <button type="button" className="ghost" onClick={() => void stopSynthesis()} disabled={saving || stopping}>
                  {d.discardDraft}
                </button>
              )}
              <button type="button" className="primary relay-dialog-primary" disabled={!canSave} onClick={() => void save()}>
                {saving ? d.saving : saveAction === 'plan' ? d.saveAndPlan : saveAction === 'adjust' ? d.saveAndReview : d.saveOnly}
              </button>
            </>
          )}
        </>
      )}
    >
      {phase === 'needsAnswer' && (
        <p className="small muted" role="status">
          {d.dialogNeedAnswer}
        </p>
      )}

      {phase === 'synthesizing' && (
        <div className="project-brief-working" role="status" aria-live="polite">
          <LogoSpinner size={18} />
          <div className="project-brief-working-copy">
            <p>{d.synthesizing}</p>
            <p className="small muted">{d.synthesizingHint}</p>
          </div>
        </div>
      )}

      {phase === 'failed' && error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}

      {phase === 'ready' && (
        <>
          {noDraftNotice && (
            <div className="project-brief-stale-note" role="status">
              <span className="small muted">{d.noDraftNotice}</span>
              <button
                type="button"
                className="ghost small-button"
                disabled={saving || stopping || !answeredLead}
                onClick={() => startSynthesize(true)}
              >
                {d.resummarize}
              </button>
            </div>
          )}
          {hasNewerMessages && (
            <div className="project-brief-stale-note" role="status">
              <span className="small muted">{d.newerMessagesNote}</span>
              <button
                type="button"
                className="ghost small-button"
                disabled={saving || stopping || !answeredLead}
                onClick={() => startSynthesize(true)}
              >
                {d.resummarize}
              </button>
            </div>
          )}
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
              checked={answeredLead && followUpAfter}
              disabled={saving || !answeredLead}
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
