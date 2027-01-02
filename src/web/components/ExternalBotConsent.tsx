import { useEffect, useState } from 'react';
import type { ExternalBotConsentView, ExternalBotScope } from '../../shared/types';
import { api } from '../api';
import { navigate } from '../App';
import { useT } from '../i18n';
import { Loading } from './Loading';

/**
 * Signed-in browser OAuth 2.1 consent view (`#/external-bot-consent/<requestId>`).
 * Only reachable after Harness Relay's browser authentication gate succeeds, ensuring a remote
 * unauthenticated party can never mint an external bot token without explicit human approval.
 */
export function ExternalBotConsent({ requestId }: { requestId: string }) {
  const t = useT();
  const eb = t.externalBots;
  const c = eb.consent;
  const [pending, setPending] = useState<ExternalBotConsentView | null>(null);
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState<ExternalBotScope>('read');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api
      .externalBotPendingConsent(requestId)
      .then((v) => {
        if (!active) return;
        setPending(v);
        setScope(v.scope);
      })
      .catch(() => {
        if (!active) return;
        setPending(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [requestId]);

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError('');
    try {
      const { redirectUrl } = await api.decideExternalBotConsent(requestId, { approve, scope });
      window.location.assign(redirectUrl);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="ext-bots-consent-wrap">
      <section className="card ext-bots-consent-card" aria-labelledby="ext-bot-consent-title">
        <h1 id="ext-bot-consent-title" className="ext-bots-consent-title">
          {c.title}
        </h1>
        {loading ? (
          <div className="ext-bots-consent-loading">
            <Loading />
            <p className="muted small">{c.loading}</p>
          </div>
        ) : !pending ? (
          <>
            <p className="muted">{c.missing}</p>
            <div className="button-row">
              <button type="button" className="primary" onClick={() => navigate({ page: 'home' })}>
                {c.backHome}
              </button>
            </div>
          </>
        ) : (
          <>
            <p>{c.requestFrom(pending.clientName)}</p>
            <p className="muted small ext-bots-consent-origin">{c.redirectTo(pending.redirectOrigin)}</p>

            <div className="ext-bots-section">
              <h2 className="ext-bots-subhead">{c.scopeHeading}</h2>
              <label className="check-row">
                <input
                  type="radio"
                  name="ext-bot-scope"
                  value="read"
                  checked={scope === 'read'}
                  disabled={busy}
                  onChange={() => setScope('read')}
                />
                <span>{eb.scopeRead}</span>
              </label>
              <label className="check-row">
                <input
                  type="radio"
                  name="ext-bot-scope"
                  value="write"
                  checked={scope === 'write'}
                  disabled={busy}
                  onChange={() => setScope('write')}
                />
                <span>{eb.scopeWrite}</span>
              </label>
              <p className={pending.maxPermission === 'full' ? 'small danger-text' : 'muted small'}>
                {c.maxPermLine(pending.maxPermission)}
              </p>
            </div>

            <div className="ext-bots-section">
              <h2 className="ext-bots-subhead">{c.boundariesHeading}</h2>
              <ul className="ext-bots-boundaries small">
                {c.boundaries.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>

            {error && <p className="error-line">{error}</p>}

            <div className="button-row ext-bots-consent-actions">
              <button type="button" className="primary" disabled={busy} onClick={() => void decide(true)}>
                {c.allow}
              </button>
              <button type="button" className="ghost" disabled={busy} onClick={() => void decide(false)}>
                {c.deny}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
