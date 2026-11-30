import { useEffect, useState } from 'react';
import { SUGGESTION_LIMITS, type SuggestionSettings, type SuggestionState, type SuggestionsView } from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { changes, draftWith } from '../leadCard';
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
 * Its switches are the lead card's draft (`settingsDraft`, saved by the card's one Save, which hands back the view it
 * saved as `saved`); Look now and the answers act at once.
 */
export function SuggestionsSection({
  settingsDraft,
  onDraft,
  saved,
}: {
  settingsDraft: Partial<SuggestionSettings>;
  onDraft: (draft: Partial<SuggestionSettings>) => void;
  saved?: SuggestionsView;
}) {
  const { t, lang } = useI18n();
  const m = t.suggestions;
  const [view, setView] = useState<SuggestionsView>();
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<SuggestionState>();
  const [busy, setBusy] = useState(false);

  const run = async (call: () => Promise<SuggestionsView>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      setView(await call());
      return true;
    } catch (e) {
      setError(m.failed((e as Error).message));
      return false;
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void run(() => api.suggestions());
    // Answered in the inbox, over this page: the list as it is now.
    const reload = () => void api.suggestions().then(setView, () => undefined);
    window.addEventListener(SUGGESTIONS_CHANGED, reload);
    return () => window.removeEventListener(SUGGESTIONS_CHANGED, reload);
  }, []);

  // What the card's Save saved.
  useEffect(() => {
    if (saved) setView(saved);
  }, [saved]);

  // While the lead agent looks, what it suggests shows up once it is done.
  useEffect(() => {
    if (!view?.looking) return;
    const timer = setInterval(() => {
      api
        .suggestions()
        .then(setView)
        .catch(() => undefined);
    }, LOOK_POLL_MS);
    return () => clearInterval(timer);
  }, [view?.looking]);

  if (!view) return error ? <p className="error-line">{error}</p> : <Loading />;

  const counts = suggestionCounts(view.suggestions);
  const state = filter ?? firstSuggestionFilter(counts);
  const shown = suggestionsIn(view.suggestions, state);
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  // As the user set them, saved or not; what acts at once (Look now) follows what is saved.
  const settings = { ...view.settings, ...settingsDraft };
  const managed = suggestionsManaged({ ...view, settings });
  const setting = (patch: Partial<SuggestionSettings>) => onDraft(draftWith(view.settings, settingsDraft, patch));
  // Look now reads as saved (outside sessions included): not while a switch here waits for the card's Save.
  const unsaved = changes(settingsDraft);
  const waiting = counts.waiting >= SUGGESTION_LIMITS.maxWaiting;
  const places = outsidePlaces(view.outsideFolders);

  return (
    <div className="suggestions-section">
      <p className="muted small">{m.hint}</p>
      <label className="check-row">
        <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(e) => setting({ enabled: e.target.checked })} />
        <span>{m.enabled}</span>
      </label>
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
                {unsaved ? t.settings.saveFirst : passStatus(t, view, when)}
              </span>
              <button
                type="button"
                className="ghost small-button"
                disabled={view.looking || waiting || !view.settings.enabled || unsaved}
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
