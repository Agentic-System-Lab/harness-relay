import { useEffect, useRef, useState } from 'react';
import { SUGGESTION_LIMITS, type SuggestionSettings, type SuggestionState, type SuggestionsView } from '../../shared/types';
import { api } from '../api';
import { autoSaveCanActOnSaved, autoSaveCanSyncExternalRefresh, autoSaveShowsRetry, autoSaveStep, type AutoSavePhase } from '../autoSave';
import { useI18n } from '../i18n';
import { suggestionSettingsPatch } from '../leadCard';
import { hashFor } from '../route';
import {
  outsidePlaces,
  SUGGESTIONS_CHANGED,
  firstSuggestionFilter,
  passStatus,
  suggestionCounts,
  suggestionsIn,
  suggestionsManaged,
} from '../suggestions';
import { Loading } from './Loading';
import { SuggestionCard } from './SuggestionCard';

/** How often the view is read again while the lead agent looks through the chats. */
const LOOK_POLL_MS = 3000;

/**
 * Settings → Members → Lead member → Suggestions to explore: its switches (the outside sessions it may read, by
 * folder), the lead agent's passes and Look now, and every suggestion by state, to explore, decline or
 * forget. On by default; turned off with none kept, only its explanation and the switch that turns it on again.
 * Every switch saves immediately on change.
 */
export function SuggestionsSection({ onSaved }: { onSaved?: () => void }) {
  const { t, lang } = useI18n();
  const m = t.suggestions;
  const [view, setView] = useState<SuggestionsView>();
  const [desired, setDesired] = useState<SuggestionSettings>();
  const [savePhase, setSavePhase] = useState<AutoSavePhase>('idle');
  const [saveError, setSaveError] = useState('');
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<SuggestionState>();
  const [busy, setBusy] = useState(false);

  const mountedRef = useRef(true);
  const viewRef = useRef<SuggestionsView | undefined>(undefined);
  const desiredRef = useRef<SuggestionSettings | undefined>(undefined);
  const phaseRef = useRef<AutoSavePhase>('idle');
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyServerView = (next: SuggestionsView) => {
    const prevConfirmed = viewRef.current?.settings;
    const hasPending = Boolean(prevConfirmed && desiredRef.current && suggestionSettingsPatch(prevConfirmed, desiredRef.current).changed);
    viewRef.current = next;
    setView(next);
    if (!desiredRef.current || autoSaveCanSyncExternalRefresh(phaseRef.current, hasPending)) {
      desiredRef.current = next.settings;
      setDesired(next.settings);
    }
  };

  const run = async (call: () => Promise<SuggestionsView>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      const next = await call();
      if (mountedRef.current) applyServerView(next);
      return true;
    } catch (e) {
      if (mountedRef.current) setError(m.failed((e as Error).message));
      return false;
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const dispatchSettingsSave = (patchToSend: Partial<SuggestionSettings>) => {
    void api.suggestionSettings(patchToSend).then(
      (updated) => {
        if (!mountedRef.current) return;
        viewRef.current = updated;
        setView(updated);
        const cur = desiredRef.current ?? updated.settings;
        const evalNext = suggestionSettingsPatch(updated.settings, cur);
        const step = autoSaveStep(phaseRef.current, {
          kind: 'response-ok',
          stillChanged: evalNext.changed,
          valid: true,
        });
        phaseRef.current = step.phase;
        setSavePhase(step.phase);
        if (step.clearError) setSaveError('');
        if (step.syncDraftFromServer) {
          desiredRef.current = updated.settings;
          setDesired(updated.settings);
        }
        if (step.showSaved) onSavedRef.current?.();
        if (step.dispatch) dispatchSettingsSave(evalNext.patch);
      },
      (err: Error) => {
        if (!mountedRef.current) return;
        const confirmed = viewRef.current?.settings;
        const cur = desiredRef.current;
        const evalNext = confirmed && cur ? suggestionSettingsPatch(confirmed, cur) : { patch: {}, changed: false };
        const step = autoSaveStep(phaseRef.current, {
          kind: 'response-err',
          stillChanged: evalNext.changed,
          valid: true,
        });
        phaseRef.current = step.phase;
        setSavePhase(step.phase);
        if (step.clearError) setSaveError('');
        if (step.showError) setSaveError(m.failed(err.message));
        if (step.dispatch) dispatchSettingsSave(evalNext.patch);
      },
    );
  };

  const setting = (patch: Partial<SuggestionSettings>) => {
    const confirmed = viewRef.current?.settings;
    if (!confirmed) return;
    const base = desiredRef.current ?? confirmed;
    const next: SuggestionSettings = { ...base, ...patch };
    desiredRef.current = next;
    setDesired(next);
    const evalNext = suggestionSettingsPatch(confirmed, next);
    const step = autoSaveStep(phaseRef.current, { kind: 'edit', valid: true, changed: evalNext.changed });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setSaveError('');
    if (step.dispatch) dispatchSettingsSave(evalNext.patch);
  };

  const retrySave = () => {
    const confirmed = viewRef.current?.settings;
    const cur = desiredRef.current;
    if (!confirmed || !cur) return;
    const evalNext = suggestionSettingsPatch(confirmed, cur);
    const step = autoSaveStep(phaseRef.current, { kind: 'retry', valid: true, changed: evalNext.changed });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setSaveError('');
    if (step.dispatch) dispatchSettingsSave(evalNext.patch);
  };

  useEffect(() => {
    void run(() => api.suggestions());
    // Answered in the inbox, over this page: the list as it is now.
    const reload = () =>
      void api.suggestions().then(
        (next) => {
          if (mountedRef.current) applyServerView(next);
        },
        () => undefined,
      );
    window.addEventListener(SUGGESTIONS_CHANGED, reload);
    return () => window.removeEventListener(SUGGESTIONS_CHANGED, reload);
  }, []);

  // While the lead agent looks, what it suggests shows up once it is done.
  useEffect(() => {
    if (!view?.looking) return;
    const timer = setInterval(() => {
      api
        .suggestions()
        .then((next) => {
          if (mountedRef.current) applyServerView(next);
        })
        .catch(() => undefined);
    }, LOOK_POLL_MS);
    return () => clearInterval(timer);
  }, [view?.looking]);

  if (!view) return error ? <p className="error-line">{error}</p> : <Loading />;

  const counts = suggestionCounts(view.suggestions);
  const state = filter ?? firstSuggestionFilter(counts);
  const shown = suggestionsIn(view.suggestions, state);
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const settings = desired ?? view.settings;
  const managed = suggestionsManaged({ ...view, settings });
  const pendingEval = suggestionSettingsPatch(view.settings, settings);
  const canActOnSaved = autoSaveCanActOnSaved(savePhase, pendingEval.changed);
  const waiting = counts.waiting >= SUGGESTION_LIMITS.maxWaiting;
  const places = outsidePlaces(view.outsideFolders);

  return (
    <div className="suggestions-section">
      <p className="muted small">{m.hint}</p>
      <label className="check-row">
        <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(e) => setting({ enabled: e.target.checked })} />
        <span>{m.enabled}</span>
      </label>
      {saveError && (
        <div className="autosave-error-row" role="alert">
          <p className="error-line small">{saveError}</p>
          {autoSaveShowsRetry(savePhase) && (
            <button type="button" className="ghost small-button" onClick={retrySave}>
              {t.common.retry}
            </button>
          )}
        </div>
      )}
      {managed && (
        <>
          <fieldset className="memory-options" disabled={!settings.enabled || busy}>
            <label className="check-row">
              <input type="checkbox" checked={settings.autoExplore} onChange={(e) => setting({ autoExplore: e.target.checked })} />
              <span>{m.autoExplore}</span>
            </label>
            <p className="muted small">{m.autoExploreHint}</p>
            <label className="check-row">
              <input type="checkbox" checked={settings.outside} onChange={(e) => setting({ outside: e.target.checked })} />
              <span>{m.outside}</span>
            </label>
            <div className="muted small suggestions-outside">
              <p>{m.outsideHint}</p>
              {places.found.length > 0 && (
                <ul>
                  {places.found.map((f) => (
                    <li key={f.path}>
                      {m.outsideFolder(f.cli)}
                      <code>{f.path}</code>
                    </li>
                  ))}
                </ul>
              )}
              {places.missing.length > 0 && <p>{m.notFound(places.missing.join(t.common.listSeparator))}</p>}
            </div>
            <p className="muted small">
              {m.schedule(SUGGESTION_LIMITS.everyHours, SUGGESTION_LIMITS.minNewMessages, SUGGESTION_LIMITS.maxWaiting)}
            </p>
            <div className="button-row memory-tidy">
              <span className="muted small" role="status">
                {passStatus(t, view, when)}
              </span>
              <button
                type="button"
                className="ghost small-button"
                disabled={view.looking || waiting || !view.settings.enabled || !canActOnSaved}
                onClick={() => void run(() => api.lookForSuggestions())}
              >
                {m.lookNow}
              </button>
            </div>
          </fieldset>

          <div className="memory-list-head">
            <div className="segmented" role="tablist" aria-label={m.title}>
              {(['waiting', 'explored', 'declined'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  role="tab"
                  aria-selected={state === s}
                  className={state === s ? 'on' : ''}
                  onClick={() => setFilter(s)}
                >
                  {m.filters[s](counts[s])}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      {error && <p className="error-line">{error}</p>}
      {managed && (
        <>
          {shown.length ? (
            <div className="suggestion-list">
              {shown.map((s) => (
                <SuggestionCard
                  key={s.id}
                  s={s}
                  chats={view.chats}
                  place="settings"
                  busy={busy}
                  onExplore={async (id) => {
                    setBusy(true);
                    setError('');
                    try {
                      const { conversationId, view: next } = await api.exploreSuggestion(id);
                      setView(next);
                      location.hash = hashFor({ page: 'chat', id: conversationId });
                    } catch (e) {
                      setError(m.failed((e as Error).message));
                    } finally {
                      setBusy(false);
                    }
                  }}
                  onDecline={(id, reason) => void run(() => api.declineSuggestion(id, reason))}
                  onForget={(id) => void run(() => api.forgetSuggestion(id))}
                />
              ))}
            </div>
          ) : (
            <p className="muted small">{m.empty[state]}</p>
          )}
          {state !== 'waiting' && shown.length > 0 && <p className="muted small">{m.answersHint}</p>}
        </>
      )}
    </div>
  );
}
