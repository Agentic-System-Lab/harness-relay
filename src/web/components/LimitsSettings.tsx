import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_LIMITS,
  SERVER_LIMIT_SPECS,
  type LimitsSettingsPatch,
  type LimitsSettingsView,
  type ServerLimitKey,
} from '../../shared/types';
import { api } from '../api';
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
  resetAllLimitsPatch,
  type LimitsDraft,
} from '../runtimeLimits';
import { SectionTitle } from './SectionTitle';
import { LibraryCategory } from './ToolsSettings';

/**
 * Settings → Advanced → Runtime limits: live overrides for the server's runtime limits (`SERVER_LIMIT_SPECS`), in
 * groups (`LIMIT_GROUPS`), each a folded row as the tool library's are, folded at first: its name and a few words,
 * opened on a click, its edits kept while folded, all saved by the card's one Save. A group holding a value out of its
 * range says so on its folded row. Saved values override startup environment variables immediately without restarting
 * the server.
 */
export function LimitsCard() {
  const t = useT();
  const rl = t.runtimeLimits;
  const [view, setView] = useState<LimitsSettingsView>();
  const [draft, setDraft] = useState<LimitsDraft>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean }>();

  useEffect(() => {
    let live = true;
    api.limitsSettings().then(
      (v) => {
        if (!live) return;
        setView(v);
        setDraft(limitsDraftFrom(v));
        applyLimits(v.effective);
      },
      (e: Error) => {
        if (live) setNote({ text: e.message, error: true });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const evaluation = useMemo(() => (view && draft ? evaluateLimitsDraft(view, draft) : undefined), [view, draft]);
  const anySaved = hasSavedLimits(view);

  const commit = async (patch: LimitsSettingsPatch, successText: string, syncKeys?: readonly ServerLimitKey[]) => {
    setBusy(true);
    setNote(undefined);
    try {
      const updated = await api.updateLimitsSettings(patch);
      setView(updated);
      applyLimits(updated.effective);
      setDraft((prev) => {
        if (!prev || !syncKeys) return limitsDraftFrom(updated);
        const next = { ...prev };
        for (const key of syncKeys) next[key] = String(updated.effective[key]);
        return next;
      });
      setNote({ text: successText });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!view || !evaluation || !evaluation.valid || !evaluation.changed) return;
    await commit(evaluation.patch, rl.saved);
  };

  const resetOne = async (key: ServerLimitKey) => {
    if (!view || !draft) return;
    const inherited = inheritedLimit(view, key);
    if (view.sources[key] === 'saved') {
      await commit({ [key]: null }, rl.resetOneDone(SERVER_LIMIT_SPECS[key].env), [key]);
      return;
    }
    setDraft({ ...draft, [key]: String(inherited) });
    setNote(undefined);
  };

  const resetAll = async () => {
    if (!view) return;
    const patch = resetAllLimitsPatch(view);
    if (Object.keys(patch).length > 0) {
      await commit(patch, rl.resetAllDone);
      return;
    }
    setDraft(limitsDraftFrom(view));
    setNote(undefined);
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
                            disabled={busy}
                            aria-describedby={describedBy}
                            aria-invalid={hasError || undefined}
                            onChange={(e) => {
                              setDraft({ ...draft, [key]: e.target.value });
                              setNote(undefined);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !busy && evaluation?.valid && evaluation.changed) void save();
                            }}
                          />
                          <span className="muted small runtime-limit-unit">{item.unit}</span>
                        </div>
                        <button
                          type="button"
                          className="ghost small-button"
                          disabled={busy || !canReset}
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
        <p className={note.error ? 'error-line small' : 'muted small'} role={note.error ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}

      <div className="button-row end">
        <button
          type="button"
          className="ghost"
          disabled={!view || busy || (!anySaved && !evaluation?.changed)}
          onClick={() => void resetAll()}
        >
          {rl.resetAll}
        </button>
        <button
          type="button"
          className="primary"
          disabled={!view || busy || !evaluation?.valid || !evaluation.changed}
          onClick={() => void save()}
        >
          {t.common.save}
        </button>
      </div>
    </section>
  );
}
