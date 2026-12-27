import { useCallback, useEffect, useState } from 'react';
import { buildShortcutRunUrl } from '../../shared/shareIntake';
import type { ShareIntakeStatus, ShareIntakeTokenCreated } from '../../shared/types';
import { api } from '../api';
import { isIos } from '../alerts';
import { useI18n } from '../i18n';
import { isShareSwReady } from '../shareTarget';
import { CopyButton } from './CopyButton';
import { DownloadIcon, ShareIcon } from './icons';

/**
 * Direct file sharing setup inside Settings → Notifications → Open on another device:
 * - Android: PWA Web Share Target status & instructions (handled locally by `public/sw.js`).
 * - iOS/iPadOS: Approach 1 — universal secret-free Apple Shortcut download + one-tap `shortcuts://`
 *   pairing with a dedicated revocable upload token + active token management.
 */
export function PhoneShareSetup({ platform, onPhone }: { platform: 'ios' | 'android'; onPhone: boolean }) {
  const { t, lang } = useI18n();
  const s = t.homeScreen.share;
  const ios = platform === 'ios';
  const onIos = isIos(navigator);
  const [status, setStatus] = useState<ShareIntakeStatus>();
  const [swReady, setSwReady] = useState(false);
  const [paired, setPaired] = useState<ShareIntakeTokenCreated>();
  const [busy, setBusy] = useState(false);
  const [revokingId, setRevokingId] = useState<string>();
  const [error, setError] = useState('');

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await api.shareIntakeStatus());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void isShareSwReady().then(setSwReady);
  }, [loadStatus]);

  const pairShortcut = async () => {
    setBusy(true);
    setError('');
    try {
      const created = await api.createShareIntakeToken();
      setPaired(created);
      setStatus((prev) =>
        prev
          ? { ...prev, tokens: [created.view, ...prev.tokens] }
          : {
              tokens: [created.view],
              shortcutName: created.shortcutName,
              shortcutSigned: created.shortcutSigned,
              ...(created.shortcutUrl ? { shortcutUrl: created.shortcutUrl } : {}),
              ...(created.serverUrl ? { serverUrl: created.serverUrl } : {}),
            },
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setRevokingId(id);
    setError('');
    try {
      await api.revokeShareIntakeToken(id);
      setStatus((prev) => (prev ? { ...prev, tokens: prev.tokens.filter((tok) => tok.id !== id) } : prev));
      setPaired((prev) => (prev?.view.id === id ? undefined : prev));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRevokingId(undefined);
    }
  };

  const formatTime = (ms: number) =>
    new Date(ms).toLocaleString(lang, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  const shortcutHref = status?.shortcutUrl ?? api.iosShortcutDownloadUrl();
  const shortcutSigned = status?.shortcutSigned ?? false;
  const runShortcutHref = paired ? buildShortcutRunUrl(paired.pairingPayload, paired.shortcutName) : undefined;

  return (
    <div className="guide-share" id="settings-home-share">
      <h4>{s.heading}</h4>
      {!ios ? (
        <div className="guide-share-body">
          <p className="small muted">{s.androidSummary}</p>
          <p className={`small ${swReady ? 'guide-share-ready' : 'muted'}`} role="status">
            {swReady ? s.androidReady : s.androidNeedHttps}
          </p>
        </div>
      ) : (
        <div className="guide-share-body">
          <p className="small muted">{s.iosSummary}</p>

          <div className="guide-share-step">
            <strong>{s.iosStep1Title}</strong>
            <p className="small muted">{s.iosStep1Hint}</p>
            <div className="guide-share-actions">
              <a
                className={shortcutSigned ? 'primary small-button guide-share-btn' : 'ghost small-button guide-share-btn'}
                href={shortcutHref}
                target={status?.shortcutUrl ? '_blank' : undefined}
                rel={status?.shortcutUrl ? 'noreferrer' : undefined}
                download={!status?.shortcutUrl ? `${status?.shortcutName ?? 'Send to Harness Relay'}.shortcut` : undefined}
              >
                <DownloadIcon size={15} />
                <span>{shortcutSigned ? s.iosInstallSigned : s.iosDownloadUnsigned}</span>
              </a>
            </div>
            {!shortcutSigned && <p className="small warn-line">{s.iosUnsignedNote}</p>}
            <details className="guide-share-manual">
              <summary className="small">{s.iosManualTitle}</summary>
              <ol className="small muted">
                {s.iosManualSteps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ol>
            </details>
          </div>

          <div className="guide-share-step">
            <strong>{s.iosStep2Title}</strong>
            <p className="small muted">{s.iosStep2Hint}</p>
            <div className="guide-share-actions">
              <button type="button" className="primary small-button guide-share-btn" disabled={busy} onClick={() => void pairShortcut()}>
                <ShareIcon size={15} />
                <span>{busy ? s.pairing : s.pairButton}</span>
              </button>
            </div>

            {paired && runShortcutHref && (
              <div className="guide-share-paired" aria-live="polite">
                <p className="small">{s.pairedNotice}</p>
                <div className="guide-share-actions">
                  <a className="primary small-button guide-share-btn" href={runShortcutHref}>
                    <ShareIcon size={15} />
                    <span>{s.openInShortcuts}</span>
                  </a>
                  <CopyButton text={() => paired.pairingPayload} className="ghost small-button guide-share-btn" label={s.copyPairing} />
                </div>
                {!onIos && !onPhone && <p className="small muted">{s.openOnIphoneHint}</p>}
              </div>
            )}
          </div>

          {error && (
            <p className="error-line small" role="alert">
              {error}
            </p>
          )}

          <div className="guide-share-tokens">
            <h5>{s.tokensTitle}</h5>
            {!status || status.tokens.length === 0 ? (
              <p className="small muted">{s.tokensEmpty}</p>
            ) : (
              <ul className="guide-share-token-list">
                {status.tokens.map((tok) => (
                  <li key={tok.id} className="guide-share-token-row">
                    <div className="guide-share-token-info">
                      <span className="guide-share-token-label">{tok.label}</span>
                      <span className="small muted">{tok.lastUsedAt ? s.lastUsed(formatTime(tok.lastUsedAt)) : s.neverUsed}</span>
                    </div>
                    <button
                      type="button"
                      className="ghost small-button guide-share-revoke"
                      disabled={revokingId === tok.id}
                      onClick={() => void revoke(tok.id)}
                    >
                      {revokingId === tok.id ? s.revoking : s.revoke}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
