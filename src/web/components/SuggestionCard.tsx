import { useId, useState } from 'react';
import { SUGGESTION_LIMITS, type Suggestion } from '../../shared/types';
import { useT } from '../i18n';
import { hashFor } from '../route';
import { cardActions, sourceLabels, stateLabel } from '../suggestions';

interface Props {
  s: Suggestion;
  /** The exploration chats still there, by id, with their titles now. */
  chats: Readonly<Record<string, string>>;
  /** In the inbox: what waits for the user, without Forget. In Settings (the lead member's card): every suggestion. */
  place: 'inbox' | 'settings';
  busy: boolean;
  onExplore: (id: string) => void;
  onDecline: (id: string, reason: string) => void;
  /** Its chat was opened (the inbox closes). */
  onOpened?: () => void;
  onForget?: (id: string) => void;
}

/**
 * One suggestion to explore (src/web/suggestions.ts): its topic, why it was suggested and where it came from,
 * with Explore and Not interested while it waits (Not interested asks for a reason first, which may stay
 * empty), its chat once explored, and in Settings Forget once answered.
 */
export function SuggestionCard({ s, chats, place, busy, onExplore, onDecline, onOpened, onForget }: Props) {
  const t = useT();
  const m = t.suggestions;
  const id = useId();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const can = cardActions(s, chats);
  const from = sourceLabels(t, s.sources, chats);
  // Only where the list does not say it already: explored without asking (Settings' tabs and the inbox's place say the rest).
  const showState = s.state === 'explored' && Boolean(s.auto);

  return (
    <article className={`suggestion-card suggestion-${s.state}`} aria-labelledby={`${id}-topic`}>
      <div className="suggestion-head">
        <h4 id={`${id}-topic`} className="suggestion-topic">
          {s.topic}
        </h4>
        {showState && <span className="suggestion-state">{stateLabel(t, s)}</span>}
      </div>
      <p className="suggestion-why">{s.why}</p>
      {from.length > 0 && <p className="suggestion-from muted small">{m.from(from.join(t.common.listSeparator))}</p>}
      {s.reason && <p className="suggestion-reason muted small">{m.reason(s.reason)}</p>}
      {declining ? (
        <div className="suggestion-decline">
          <label htmlFor={`${id}-reason`} className="small">
            {m.reasonLabel}
          </label>
          <textarea
            id={`${id}-reason`}
            rows={2}
            value={reason}
            maxLength={SUGGESTION_LIMITS.reasonChars}
            placeholder={m.reasonPlaceholder}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="button-row">
            <button
              type="button"
              className="ghost small-button"
              disabled={busy}
              onClick={() => {
                setDeclining(false);
                setReason('');
              }}
            >
              {m.cancel}
            </button>
            <button type="button" className="primary small-button" disabled={busy} onClick={() => onDecline(s.id, reason.trim())}>
              {m.confirmDecline}
            </button>
          </div>
        </div>
      ) : (
        <div className="suggestion-actions">
          {can.open && (
            <a className="primary small-button button-link" href={hashFor({ page: 'chat', id: s.conversationId! })} onClick={onOpened}>
              {m.openChat}
            </a>
          )}
          {can.gone && <span className="muted small">{m.chatGone}</span>}
          {can.explore && (
            <button type="button" className="primary small-button" disabled={busy} onClick={() => onExplore(s.id)}>
              {m.explore}
            </button>
          )}
          {can.decline && (
            <button type="button" className="ghost small-button" disabled={busy} onClick={() => setDeclining(true)}>
              {m.notInterested}
            </button>
          )}
          {place === 'settings' && can.forget && onForget && (
            <button
              type="button"
              className="ghost small-button"
              disabled={busy}
              onClick={() => {
                if (confirm(m.forgetConfirm)) onForget(s.id);
              }}
            >
              {m.forget}
            </button>
          )}
        </div>
      )}
    </article>
  );
}
