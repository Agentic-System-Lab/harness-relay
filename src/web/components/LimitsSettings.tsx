import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_LIMITS,
  SERVER_LIMIT_SPECS,
  type LimitsSettingsPatch,
  type LimitsSettingsView,
  type ServerLimitKey,
} from '../../shared/types';
import { api } from '../api';
import { autoSaveCanStartReset, autoSaveShowsRetry, autoSaveStep, type AutoSavePhase } from '../autoSave';
import { useT } from '../i18n';
import { applyLimits } from '../limits';
import { sectionId } from '../route';
import { nameParts } from '../skills';
import {
  LIMIT_GROUPS,
  limitGroupAnchor,
  evaluateLimitsDraft,
  hasSavedLimits,
  inheritedLimit,
  limitsDraftFrom,
  mergeLimitsAfterReset,
  resetAllLimitsPatch,
  type LimitsDraft,
} from '../runtimeLimits';
import { SectionTitle } from './SectionTitle';
import { LibraryCategory } from './ToolsSettings';

/**
 * Settings → Advanced → Runtime limits: live overrides for the server's runtime limits (`SERVER_LIMIT_SPECS`), in
 * groups (`LIMIT_GROUPS`), each a folded row as the tool library's are, folded at first: its name and a few words,
 * opened on a click, its edits kept while folded. Valid changes save immediately without a Save button (serialized
 * single-flight); out-of-range or cross-conflicting values show their error without saving until fixed. Saved values
 * override startup environment variables immediately without restarting the server.
 */
export function LimitsCard() {
  const t = useT();
  const rl = t.runtimeLimits;
  const [view, setView] = useState<LimitsSettingsView>();
  const [draft, setDraft] = useState<LimitsDraft>();
  const [savePhase, setSavePhase] = useState<AutoSavePhase>('idle');
  const [resetting, setResetting] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean }>();

  const mountedRef = useRef(true);
  const viewRef = useRef<LimitsSettingsView | undefined>(undefined);
  const draftRef = useRef<LimitsDraft | undefined>(undefined);
  const phaseRef = useRef<AutoSavePhase>('idle');
  const inFlightRef = useRef<Promise<void>>(Promise.resolve());
  const resettingRef = useRef(false);
  const editSeqRef = useRef(0);
  const keyEditSeqRef = useRef<Partial<Record<ServerLimitKey, number>>>({});
  const failedResetRef = useRef<{ kind: 'one'; key: ServerLimitKey } | { kind: 'all' } | undefined>(undefined);
  const rlRef = useRef(rl);
  rlRef.current = rl;

  useEffect(() => {
    mountedRef.current = true;
    let live = true;
    api.limitsSettings().then(
      (v) => {
        if (!live) return;
        const initialDraft = limitsDraftFrom(v);
        viewRef.current = v;
        draftRef.current = initialDraft;
        setView(v);
        setDraft(initialDraft);
        applyLimits(v.effective);
      },
      (e: Error) => {
        if (live) setNote({ text: e.message, error: true });
      },
    );
    return () => {
      live = false;
      mountedRef.current = false;
    };
  }, []);

  const evaluation = useMemo(() => (view && draft ? evaluateLimitsDraft(view, draft) : undefined), [view, draft]);
  const anySaved = hasSavedLimits(view);

  const waitForIdleFlight = async (): Promise<boolean> => {
    while (!autoSaveCanStartReset(phaseRef.current)) {
      const pending = inFlightRef.current;
      await pending;
      if (!mountedRef.current) return false;
      if (inFlightRef.current === pending && !autoSaveCanStartReset(phaseRef.current)) break;
    }
    return mountedRef.current;
  };

  const dispatchAutoSave = (patch: LimitsSettingsPatch) => {
    const req = api.updateLimitsSettings(patch).then(
      (updated) => {
        if (!mountedRef.current) return;
        viewRef.current = updated;
        setView(updated);
        applyLimits(updated.effective);
        const curDraft = draftRef.current ?? limitsDraftFrom(updated);
        const evalNext = evaluateLimitsDraft(updated, curDraft);
        const step = autoSaveStep(phaseRef.current, {
          kind: 'response-ok',
          stillChanged: evalNext.changed,
          valid: evalNext.valid,
        });
        phaseRef.current = step.phase;
        setSavePhase(step.phase);
        if (step.syncDraftFromServer) {
          const synced = limitsDraftFrom(updated);
          draftRef.current = synced;
          setDraft(synced);
        }
        if (step.showSaved) {
          setNote({ text: rlRef.current.saved });
        } else if (step.clearError) {
          setNote((prev) => (prev?.error ? undefined : prev));
        }
        if (step.dispatch) dispatchAutoSave(evalNext.patch);
      },
      (e: Error) => {
        if (!mountedRef.current) return;
        const curView = viewRef.current;
        const curDraft = draftRef.current;
        const evalNext = curView && curDraft ? evaluateLimitsDraft(curView, curDraft) : undefined;
        const step = autoSaveStep(phaseRef.current, {
          kind: 'response-err',
          stillChanged: Boolean(evalNext?.changed),
          valid: Boolean(evalNext?.valid),
        });
        phaseRef.current = step.phase;
        setSavePhase(step.phase);
        if (step.clearError) setNote(undefined);
        if (step.showError) setNote({ text: e.message, error: true });
        if (step.dispatch && evalNext) dispatchAutoSave(evalNext.patch);
      },
    );
    inFlightRef.current = req;
  };

  const handleFieldChange = (key: ServerLimitKey, raw: string) => {
    const curView = viewRef.current;
    const curDraft = draftRef.current;
    if (!curView || !curDraft) return;
    failedResetRef.current = undefined;
    editSeqRef.current += 1;
    keyEditSeqRef.current[key] = editSeqRef.current;
    const nextDraft: LimitsDraft = { ...curDraft, [key]: raw };
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    const evalNext = evaluateLimitsDraft(curView, nextDraft);
    if (!evalNext.valid) setNote(undefined);
    const step = autoSaveStep(phaseRef.current, {
      kind: 'edit',
      valid: evalNext.valid,
      changed: evalNext.changed,
    });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setNote((prev) => (prev?.error ? undefined : prev));
    if (step.dispatch) dispatchAutoSave(evalNext.patch);
  };

  const retrySave = () => {
    if (failedResetRef.current) {
      const pendingReset = failedResetRef.current;
      failedResetRef.current = undefined;
      if (pendingReset.kind === 'one') void resetOne(pendingReset.key);
      else void resetAll();
      return;
    }
    const curView = viewRef.current;
    const curDraft = draftRef.current;
    if (!curView || !curDraft) return;
    const evalNext = evaluateLimitsDraft(curView, curDraft);
    const step = autoSaveStep(phaseRef.current, {
      kind: 'retry',
      valid: evalNext.valid,
      changed: evalNext.changed,
    });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setNote(undefined);
    if (step.dispatch) dispatchAutoSave(evalNext.patch);
  };

  const resetOne = async (key: ServerLimitKey) => {
    if (!viewRef.current || !draftRef.current || resettingRef.current) return;
    resettingRef.current = true;
    setResetting(true);
    failedResetRef.current = undefined;
    try {
      // Drain all in-flight and queued auto-saves before starting a reset (single-flight).
      if (!(await waitForIdleFlight())) return;
      if (!viewRef.current || !draftRef.current) return;
      const curView = viewRef.current;
      const resetStartSeq = editSeqRef.current;
      const inherited = inheritedLimit(curView, key);
      if (curView.sources[key] === 'saved') {
        phaseRef.current = 'saving';
        setSavePhase('saving');
        setNote(undefined);
        const req = api.updateLimitsSettings({ [key]: null }).then(
          (updated) => {
            if (!mountedRef.current) return;
            viewRef.current = updated;
            setView(updated);
            applyLimits(updated.effective);
            const merged = mergeLimitsAfterReset(
              updated,
              draftRef.current ?? limitsDraftFrom(updated),
              keyEditSeqRef.current,
              resetStartSeq,
              key,
            );
            draftRef.current = merged;
            setDraft(merged);
            const evalAfter = evaluateLimitsDraft(updated, merged);
            const step = autoSaveStep(phaseRef.current, {
              kind: 'response-ok',
              stillChanged: evalAfter.changed,
              valid: evalAfter.valid,
            });
            phaseRef.current = step.phase;
            setSavePhase(step.phase);
            if (step.syncDraftFromServer) {
              const synced = limitsDraftFrom(updated);
              draftRef.current = synced;
              setDraft(synced);
            }
            if (step.showSaved) {
              setNote({ text: rlRef.current.resetOneDone(SERVER_LIMIT_SPECS[key].env) });
            } else if (step.clearError) {
              setNote((prev) => (prev?.error ? undefined : prev));
            }
            if (step.dispatch) dispatchAutoSave(evalAfter.patch);
          },
          (e: Error) => {
            if (!mountedRef.current) return;
            if (phaseRef.current === 'saving') {
              const step = autoSaveStep('saving', { kind: 'response-err', stillChanged: true, valid: true });
              failedResetRef.current = { kind: 'one', key };
              phaseRef.current = step.phase;
              setSavePhase(step.phase);
              if (step.showError) setNote({ text: e.message, error: true });
              return;
            }
            const curV = viewRef.current;
            const curD = draftRef.current;
            const evalAfter = curV && curD ? evaluateLimitsDraft(curV, curD) : undefined;
            const step = autoSaveStep(phaseRef.current, {
              kind: 'response-err',
              stillChanged: Boolean(evalAfter?.changed),
              valid: Boolean(evalAfter?.valid),
            });
            phaseRef.current = step.phase;
            setSavePhase(step.phase);
            if (step.clearError) setNote(undefined);
            if (step.showError) setNote({ text: e.message, error: true });
            if (step.dispatch && evalAfter) dispatchAutoSave(evalAfter.patch);
          },
        );
        inFlightRef.current = req;
        await req;
        return;
      }
      const nextDraft: LimitsDraft = { ...draftRef.current, [key]: String(inherited) };
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      setNote(undefined);
      const evalAfter = evaluateLimitsDraft(curView, nextDraft);
      const step = autoSaveStep(phaseRef.current, {
        kind: 'edit',
        valid: evalAfter.valid,
        changed: evalAfter.changed,
      });
      phaseRef.current = step.phase;
      setSavePhase(step.phase);
      if (step.dispatch) dispatchAutoSave(evalAfter.patch);
    } finally {
      resettingRef.current = false;
      if (mountedRef.current) setResetting(false);
    }
  };

  const resetAll = async () => {
    if (!viewRef.current || resettingRef.current) return;
    resettingRef.current = true;
    setResetting(true);
    failedResetRef.current = undefined;
    try {
      // Drain all in-flight and queued auto-saves before starting a reset (single-flight).
      if (!(await waitForIdleFlight())) return;
      if (!viewRef.current) return;
      const curView = viewRef.current;
      const resetStartSeq = editSeqRef.current;
      const patch = resetAllLimitsPatch(curView);
      if (Object.keys(patch).length > 0) {
        phaseRef.current = 'saving';
        setSavePhase('saving');
        setNote(undefined);
        const req = api.updateLimitsSettings(patch).then(
          (updated) => {
            if (!mountedRef.current) return;
            viewRef.current = updated;
            setView(updated);
            applyLimits(updated.effective);
            const merged = mergeLimitsAfterReset(
              updated,
              draftRef.current ?? limitsDraftFrom(updated),
              keyEditSeqRef.current,
              resetStartSeq,
            );
            draftRef.current = merged;
            setDraft(merged);
            const evalAfter = evaluateLimitsDraft(updated, merged);
            const step = autoSaveStep(phaseRef.current, {
              kind: 'response-ok',
              stillChanged: evalAfter.changed,
              valid: evalAfter.valid,
            });
            phaseRef.current = step.phase;
            setSavePhase(step.phase);
            if (step.syncDraftFromServer) {
              const synced = limitsDraftFrom(updated);
              draftRef.current = synced;
              setDraft(synced);
            }
            if (step.showSaved) {
              setNote({ text: rlRef.current.resetAllDone });
            } else if (step.clearError) {
              setNote((prev) => (prev?.error ? undefined : prev));
            }
            if (step.dispatch) dispatchAutoSave(evalAfter.patch);
          },
          (e: Error) => {
            if (!mountedRef.current) return;
            if (phaseRef.current === 'saving') {
              const step = autoSaveStep('saving', { kind: 'response-err', stillChanged: true, valid: true });
              failedResetRef.current = { kind: 'all' };
              phaseRef.current = step.phase;
              setSavePhase(step.phase);
              if (step.showError) setNote({ text: e.message, error: true });
              return;
            }
            const curV = viewRef.current;
            const curD = draftRef.current;
            const evalAfter = curV && curD ? evaluateLimitsDraft(curV, curD) : undefined;
            const step = autoSaveStep(phaseRef.current, {
              kind: 'response-err',
              stillChanged: Boolean(evalAfter?.changed),
              valid: Boolean(evalAfter?.valid),
            });
            phaseRef.current = step.phase;
            setSavePhase(step.phase);
            if (step.clearError) setNote(undefined);
            if (step.showError) setNote({ text: e.message, error: true });
            if (step.dispatch && evalAfter) dispatchAutoSave(evalAfter.patch);
          },
        );
        inFlightRef.current = req;
        await req;
        return;
      }
      const synced = limitsDraftFrom(curView);
      draftRef.current = synced;
      setDraft(synced);
      phaseRef.current = 'idle';
      setSavePhase('idle');
      setNote(undefined);
    } finally {
      resettingRef.current = false;
      if (mountedRef.current) setResetting(false);
    }
  };

  const crossErrorText = evaluation?.crossError
    ? evaluation.crossError.kind === 'jobsPerChatExceedsRunning'
      ? rl.errors.jobsPerChatExceedsRunning(evaluation.crossError.perChat, evaluation.crossError.running)
      : rl.errors.autoTeamExceedsTeam(evaluation.crossError.autoMax, evaluation.crossError.teamMax)
    : undefined;

  return (
    <section className="card runtime-limits-card" id={sectionId('limits')} aria-label={rl.title}>
      <SectionTitle section="limits">{rl.title}</SectionTitle>
      <p className="muted small">{rl.hint}</p>

      {view && draft && (
        <div className="library-categories runtime-limits-groups">
          {LIMIT_GROUPS.map((group) => (
            <LibraryCategory
              key={group.id}
              id={limitGroupAnchor(group.id)}
              className="runtime-limits-group"
              title={rl.groups[group.id]}
              hint={
                group.keys.some((key) => evaluation?.fieldErrors[key])
                  ? `${rl.groupHints[group.id]} · ${rl.groupNeedsFix}`
                  : rl.groupHints[group.id]
              }
            >
              <ul className="runtime-limits-list">
                {group.keys.map((key) => {
                  const spec = SERVER_LIMIT_SPECS[key];
                  const item = rl.items[key];
                  const source = view.sources[key];
                  const envVal = view.env[key];
                  const inherited = inheritedLimit(view, key);
                  const value = draft[key];
                  const hasError = Boolean(evaluation?.fieldErrors[key]);
                  const canReset = source === 'saved' || value.trim() !== String(inherited);
                  const capped =
                    key === 'maxAutoTeamAgents' &&
                    evaluation &&
                    !evaluation.crossError &&
                    !evaluation.fieldErrors.maxAutoTeamAgents &&
                    !evaluation.fieldErrors.maxTeamAgents &&
                    evaluation.nextEffective.maxAutoTeamAgents > evaluation.nextEffective.maxTeamAgents &&
                    view.saved.maxAutoTeamAgents === undefined &&
                    draft.maxAutoTeamAgents.trim() === String(view.effective.maxAutoTeamAgents);
                  const inputId = `runtime-limit-${key}`;
                  const descId = `${inputId}-desc`;
                  const metaId = `${inputId}-meta`;
                  const errId = `${inputId}-err`;
                  const capId = `${inputId}-cap`;
                  const describedBy = [descId, metaId, ...(hasError ? [errId] : []), ...(capped ? [capId] : [])].join(' ');
                  return (
                    <li key={key} className="runtime-limit-row" data-limit-key={key}>
                      <div className="runtime-limit-info">
                        <div className="runtime-limit-head">
                          <label htmlFor={inputId} className="runtime-limit-label">
                            {item.label}
                          </label>
                          <code className="runtime-limit-env">
                            {/* A name too long for the row (320 wide, in a folded group) wraps after a `_`. */}
                            {nameParts(spec.env).map((part, i) => (
                              <Fragment key={i}>
                                {i > 0 && <wbr />}
                                {part}
                              </Fragment>
                            ))}
                          </code>
                          <span className={`runtime-limit-source is-${source}`}>{rl.sources[source]}</span>
                        </div>
                        <p id={descId} className="muted small runtime-limit-desc">
                          {item.description}
                        </p>
                        <p id={metaId} className="muted small runtime-limit-meta">
                          {envVal !== undefined
                            ? rl.rangeWithEnv(spec.min, spec.max, envVal, DEFAULT_LIMITS[key])
                            : rl.rangeDefault(spec.min, spec.max, DEFAULT_LIMITS[key])}
                        </p>
                        {hasError && (
                          <p id={errId} className="error-line small" role="alert">
                            {rl.errors.range(spec.min, spec.max)}
                          </p>
                        )}
                        {capped && (
                          <p id={capId} className="muted small">
                            {rl.cappedAtTeam(evaluation.nextEffective.maxTeamAgents)}
                          </p>
                        )}
                      </div>
                      <div className="runtime-limit-control">
                        <div className="runtime-limit-input-wrap">
                          <input
                            id={inputId}
                            type="number"
                            inputMode="numeric"
                            min={spec.min}
                            max={spec.max}
                            step={1}
                            value={value}
                            aria-describedby={describedBy}
                            aria-invalid={hasError || undefined}
                            onChange={(e) => handleFieldChange(key, e.target.value)}
                          />
                          <span className="muted small runtime-limit-unit">{item.unit}</span>
                        </div>
                        <button
                          type="button"
                          className="ghost small-button"
                          disabled={resetting || !canReset}
                          aria-label={rl.resetOneLabel(item.label)}
                          onClick={() => void resetOne(key)}
                        >
                          {rl.resetOne}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </LibraryCategory>
          ))}
        </div>
      )}

      {crossErrorText && (
        <p className="error-line small" role="alert">
          {crossErrorText}
        </p>
      )}
      {note && (
        <div className={note.error ? 'autosave-error-row' : undefined} role={note.error ? 'alert' : undefined}>
          <p className={note.error ? 'error-line small' : 'muted small'} role={note.error ? undefined : 'status'}>
            {note.text}
          </p>
          {note.error && autoSaveShowsRetry(savePhase) && (
            <button type="button" className="ghost small-button" onClick={retrySave}>
              {t.common.retry}
            </button>
          )}
        </div>
      )}

      <div className="button-row end">
        <button
          type="button"
          className="ghost"
          disabled={!view || resetting || (!anySaved && !evaluation?.changed)}
          onClick={() => void resetAll()}
        >
          {rl.resetAll}
        </button>
      </div>
    </section>
  );
}
