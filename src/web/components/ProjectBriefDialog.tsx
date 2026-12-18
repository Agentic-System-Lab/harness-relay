import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { PROJECT_BRIEF_LIMITS, TASK_LIMITS, type ConversationGroup } from '../../shared/types';
import { api } from '../api';
import { navigate } from '../App';
import { useT } from '../i18n';
import { DialogShell } from './DialogShell';
import { LogoSpinner } from './Logo';
import '../taskBoard.css';

/**
 * Dialog opened from a project's clarification (discovery) chat when the user is ready to finalize
 * the refined project goal and lossless Markdown brief (`project-brief.md`) and optionally trigger
 * task planning. Synthesis is strictly read-only; nothing is saved until the user explicitly confirms.
 */
export function ProjectBriefDialog({
  group,
  convId,
  onClose,
  onSaved,
}: {
  group: ConversationGroup;
  convId: string;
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
  const [planAfter, setPlanAfter] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const synthesize = useCallback(() => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setPhase('synthesizing');
    setError('');
    api
      .synthesizeProjectBrief(group.id, convId, ac.signal)
      .then((draft) => {
        if (ac.signal.aborted) return;
        setGoal(draft.goal);
        setBrief(draft.brief);
        setSummary(draft.summary);
        setInitialGoal(draft.goal);
        setInitialBrief(draft.brief);
        setPhase('ready');
      })
      .catch((e: Error) => {
        if (ac.signal.aborted) return;
        setError(d.synthesizeFailed(e.message));
        setPhase('failed');
      });
  }, [group.id, convId, d]);

  useEffect(() => {
    synthesize();
    return () => abortRef.current?.abort();
  }, [synthesize]);

  const openManual = async () => {
    abortRef.current?.abort();
    setError('');
    const currentBrief = await api
      .projectBrief(group.id)
      .then((r) => r.brief)
      .catch(() => '');
    const currentGoal = group.task?.goal ?? '';
    setGoal(currentGoal);
    setBrief(currentBrief);
    setInitialGoal(currentGoal);
    setInitialBrief(currentBrief);
    setSummary('');
    setPhase('ready');
  };

  const trimmedGoal = goal.trim();
  const trimmedBrief = brief.trim();
  const goalTooLong = trimmedGoal.length > TASK_LIMITS.goalChars;
  const briefTooLong = trimmedBrief.length > PROJECT_BRIEF_LIMITS.briefChars;
  const canSave = phase === 'ready' && Boolean(trimmedGoal) && !goalTooLong && !briefTooLong && !saving;
  const dirty = phase === 'ready' && (goal !== initialGoal || brief !== initialBrief);

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError('');
    try {
      await api.setTaskGroup(group.id, true, trimmedGoal, undefined, false, undefined, undefined, {
        brief: trimmedBrief,
        skipAdjustmentReview: planAfter,
      });
      if (planAfter) {
        await api.planProject(group.id, 'review');
      }
      onSaved?.();
      onClose();
      navigate({ page: 'task', id: group.id });
    } catch (e) {
      setError(d.saveFailed((e as Error).message));
      setSaving(false);
    }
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
              {saving ? d.saving : planAfter ? d.saveAndPlan : d.saveOnly}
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
              aria-describedby={goalId + '-help'}
              aria-invalid={goalTooLong || undefined}
              disabled={saving}
              onChange={(e) => {
                setGoal(e.target.value);
                setError('');
              }}
            />
          </div>
          <div className="task-dialog-field">
            <label className="task-dialog-label" htmlFor={briefId}>
              {d.briefLabel}
            </label>
            <span className="muted small" id={briefId + '-help'}>
              {d.briefHelp}
            </span>
            <textarea
              id={briefId}
              rows={8}
              value={brief}
              maxLength={PROJECT_BRIEF_LIMITS.briefChars}
              aria-describedby={briefId + '-help'}
              aria-invalid={briefTooLong || undefined}
              disabled={saving}
              onChange={(e) => {
                setBrief(e.target.value);
                setError('');
              }}
            />
          </div>
          <label className="project-brief-plan-check" htmlFor={planId}>
            <input id={planId} type="checkbox" checked={planAfter} disabled={saving} onChange={(e) => setPlanAfter(e.target.checked)} />
            <span>{d.planAfter}</span>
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
