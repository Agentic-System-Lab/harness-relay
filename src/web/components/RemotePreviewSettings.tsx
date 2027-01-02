import { Fragment, useEffect, useState } from 'react';
import { isValidPreviewTlsPort, normalizeDuckDnsDomain, validatePreviewDomain } from '../../shared/previewDomain';
import {
  PREVIEW_HTTPS_PORT_DEFAULT,
  type PreviewAutoCheckResult,
  type PreviewAutoProvider,
  type PreviewDomainSettingsView,
} from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { sectionId } from '../route';
import { siteDocUrl } from '../siteDocs';
import { ExternalIcon } from './icons';
import { SectionTitle } from './SectionTitle';

/** Breaks an env variable name on underscores so narrow mobile viewports wrap cleanly without overflow. */
const nameParts = (name: string): string[] => name.split(/(?<=_)/);

const formatExpiryDate = (ms: number | undefined): string => {
  if (!ms || !Number.isFinite(ms)) return '';
  try {
    return new Date(ms).toISOString().slice(0, 10);
  } catch {
    return '';
  }
};

/**
 * Settings → Advanced → Remote app previews (`#settings-remote-preview`).
 * Supports:
 * - One-click automatic DuckDNS / Cloudflare setup (private Tailscale IPv4 wildcard DNS + Let's Encrypt ACME DNS-01
 *   wildcard TLS + Relay's built-in preview-only HTTPS listener)
 * - Manual dedicated HTTPS domain entry (overrides startup `RELAY_PREVIEW_DOMAIN`)
 * - 3-step automated verification (`dns`, `tls`, `proxy`) and recommended domain registrar links.
 */
export function RemotePreviewCard() {
  const { lang, t } = useI18n();
  const rp = t.remotePreview;
  const [view, setView] = useState<PreviewDomainSettingsView>();
  const [mode, setMode] = useState<'auto' | 'manual'>('manual');
  const [modeChosen, setModeChosen] = useState(false);

  // Manual domain state
  const [draft, setDraft] = useState('');

  // Auto setup state
  const [provider, setProvider] = useState<PreviewAutoProvider>('duckdns');
  const [autoDomain, setAutoDomain] = useState('');
  const [autoToken, setAutoToken] = useState('');
  const [autoPort, setAutoPort] = useState(String(PREVIEW_HTTPS_PORT_DEFAULT));

  const [busy, setBusy] = useState(false);
  const [busyKind, setBusyKind] = useState<'save' | 'setup' | 'renew' | 'check' | undefined>();
  const [note, setNote] = useState<{ text: string; error?: boolean; needsReload?: boolean }>();
  const [checkResult, setCheckResult] = useState<PreviewAutoCheckResult>();

  const applyView = (next: PreviewDomainSettingsView, initial = false) => {
    setView(next);
    setDraft(next.effective ?? '');
    if (next.auto) {
      setProvider(next.auto.provider);
      setAutoDomain(next.auto.domain);
      setAutoPort(String(next.auto.port));
      if (initial || !modeChosen) setMode('auto');
    } else if (initial && !modeChosen) {
      setMode(next.tailscaleRunning ? 'auto' : 'manual');
    }
  };

  useEffect(() => {
    let live = true;
    api
      .previewDomainSettings()
      .then((res) => {
        if (!live) return;
        applyView(res, true);
      })
      .catch((e) => {
        if (live) setNote({ text: (e as Error).message, error: true });
      });
    return () => {
      live = false;
    };
  }, []);

  const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
  const docsUrl = siteDocUrl(lang, 'remotePreview');

  // --- Manual mode validation ---
  const trimmed = draft.trim();
  const validation = trimmed ? validatePreviewDomain(trimmed, currentHost) : undefined;
  const validationMessage =
    validation && !validation.ok
      ? validation.error === 'localhost'
        ? rp.errors.localhost
        : validation.error === 'same-site'
          ? rp.errors.sameSite
          : rp.errors.invalid
      : undefined;

  const baseline = view?.effective ?? '';
  const changed = trimmed.toLowerCase() !== baseline;
  const canSave = Boolean(view) && !busy && changed && (trimmed ? Boolean(validation?.ok) : view?.source === 'saved');
  const canClear = Boolean(view) && !busy && (view?.source === 'saved' || trimmed.toLowerCase() !== (view?.env ?? ''));

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setBusyKind('save');
    setNote(undefined);
    setCheckResult(undefined);
    try {
      const next = await api.updatePreviewDomainSettings(trimmed ? trimmed : null);
      applyView(next);
      setNote({ text: trimmed ? rp.saved : rp.cleared, needsReload: true });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
      setBusyKind(undefined);
    }
  };

  const clear = async () => {
    if (!view || busy) return;
    if (view.source !== 'saved') {
      setDraft(view.env ?? '');
      setNote(undefined);
      return;
    }
    setBusy(true);
    setBusyKind('save');
    setNote(undefined);
    setCheckResult(undefined);
    try {
      const next = await api.updatePreviewDomainSettings(null);
      applyView(next);
      setNote({ text: rp.cleared, needsReload: true });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
      setBusyKind(undefined);
    }
  };

  // --- Auto setup validation ---
  const autoTrimmed = autoDomain.trim();
  const parsedPort = Number(autoPort.trim());
  const portValid = /^\d+$/.test(autoPort.trim()) && isValidPreviewTlsPort(parsedPort);
  let autoValidationError: string | undefined;
  if (autoTrimmed) {
    if (provider === 'duckdns') {
      const norm = normalizeDuckDnsDomain(autoTrimmed);
      if (!norm.ok) autoValidationError = rp.errors.duckdns;
      else {
        const siteCheck = validatePreviewDomain(norm.domain, currentHost);
        if (!siteCheck.ok) {
          autoValidationError = siteCheck.error === 'same-site' ? rp.errors.sameSite : rp.errors.duckdns;
        }
      }
    } else {
      const checked = validatePreviewDomain(autoTrimmed, currentHost);
      if (!checked.ok) {
        autoValidationError =
          checked.error === 'localhost' ? rp.errors.localhost : checked.error === 'same-site' ? rp.errors.sameSite : rp.errors.invalid;
      }
    }
  }
  const portError = autoPort.trim() && !portValid ? rp.errors.port : undefined;
  const canReuseToken = Boolean(view?.auto?.hasToken && view.auto.provider === provider);
  const canAutoSetup =
    Boolean(view) &&
    !busy &&
    Boolean(view?.tailscaleRunning && view?.detectedTailscaleIp) &&
    Boolean(autoTrimmed) &&
    !autoValidationError &&
    portValid &&
    Boolean(autoToken.trim() || canReuseToken);

  const runAutoSetup = async () => {
    if (!canAutoSetup) return;
    setBusy(true);
    setBusyKind('setup');
    setNote(undefined);
    setCheckResult(undefined);
    try {
      const next = await api.setupPreviewDomainAuto({
        provider,
        domain: autoTrimmed,
        ...(autoToken.trim() ? { token: autoToken.trim() } : {}),
        port: parsedPort,
      });
      setAutoToken('');
      applyView(next);
      setNote({ text: rp.auto.setupDone, needsReload: true });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
      setBusyKind(undefined);
    }
  };

  const runRenew = async () => {
    if (busy || !view?.auto) return;
    setBusy(true);
    setBusyKind('renew');
    setNote(undefined);
    try {
      const next = await api.renewPreviewDomainAuto();
      applyView(next);
      setNote({ text: rp.auto.renewDone });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
      setBusyKind(undefined);
    }
  };

  const runDisableAuto = async () => {
    if (busy || !view?.auto) return;
    setBusy(true);
    setBusyKind('save');
    setNote(undefined);
    setCheckResult(undefined);
    try {
      const next = await api.disablePreviewDomainAuto();
      setAutoToken('');
      applyView(next);
      setNote({ text: rp.auto.disabled, needsReload: true });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
      setBusyKind(undefined);
    }
  };

  const runCheck = async () => {
    if (busy || !view?.effective) return;
    setBusy(true);
    setBusyKind('check');
    setNote(undefined);
    try {
      const res = await api.checkPreviewDomain();
      setCheckResult(res);
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
      setBusyKind(undefined);
    }
  };

  const inputId = 'remote-preview-domain';
  const hintId = `${inputId}-hint`;
  const errId = `${inputId}-err`;
  const describedBy = validationMessage ? `${hintId} ${errId}` : hintId;

  const autoDomainId = 'remote-preview-auto-domain';
  const autoDomainErrId = 'remote-preview-auto-domain-error';
  const autoTokenId = 'remote-preview-auto-token';
  const autoPortId = 'remote-preview-auto-port';
  const autoPortHintId = 'remote-preview-auto-port-hint';
  const autoPortErrId = 'remote-preview-auto-port-error';
  const autoTabId = 'remote-preview-tab-auto';
  const manualTabId = 'remote-preview-tab-manual';
  const autoPanelId = 'remote-preview-panel-auto';
  const manualPanelId = 'remote-preview-panel-manual';
  const activeAuto = view?.auto && view.auto.domain === view.effective ? view.auto : undefined;
  const providerLabel = activeAuto?.provider === 'cloudflare' ? 'Cloudflare' : 'DuckDNS';

  const selectMode = (nextMode: 'auto' | 'manual') => {
    setMode(nextMode);
    setModeChosen(true);
  };

  const onModeKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      selectMode(mode === 'auto' ? 'manual' : 'auto');
    }
  };

  const onProviderKeyDown = (e: React.KeyboardEvent) => {
    if (busy) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      setProvider(provider === 'duckdns' ? 'cloudflare' : 'duckdns');
      setNote(undefined);
    }
  };

  return (
    <section className="card remote-preview-card" id={sectionId('remote-preview')} aria-label={rp.title}>
      <SectionTitle section="remote-preview">{rp.title}</SectionTitle>
      <p className="muted small">{rp.hint}</p>
      <p className="small remote-preview-why">{rp.why}</p>

      <div className="remote-preview-meta">
        <code className="runtime-limit-env">
          {nameParts('RELAY_PREVIEW_DOMAIN').map((part, i) => (
            <Fragment key={i}>
              {i > 0 && <wbr />}
              {part}
            </Fragment>
          ))}
        </code>
        {activeAuto ? (
          <span className="runtime-limit-source is-saved">{rp.auto.activeBadge(providerLabel)}</span>
        ) : (
          view && <span className={`runtime-limit-source is-${view.source}`}>{rp.sources[view.source]}</span>
        )}
      </div>

      {view?.env && <p className="muted small remote-preview-env-note">{rp.envNote(view.env)}</p>}

      <div className="remote-preview-modes" role="tablist" aria-label={rp.title} onKeyDown={onModeKeyDown}>
        <button
          id={autoTabId}
          type="button"
          role="tab"
          aria-selected={mode === 'auto'}
          aria-controls={autoPanelId}
          className={`ghost small-button remote-preview-mode-tab${mode === 'auto' ? ' is-active' : ''}`}
          onClick={() => selectMode('auto')}
        >
          {rp.modes.auto}
        </button>
        <button
          id={manualTabId}
          type="button"
          role="tab"
          aria-selected={mode === 'manual'}
          aria-controls={manualPanelId}
          className={`ghost small-button remote-preview-mode-tab${mode === 'manual' ? ' is-active' : ''}`}
          onClick={() => selectMode('manual')}
        >
          {rp.modes.manual}
        </button>
      </div>

      {mode === 'auto' ? (
        <div id={autoPanelId} role="tabpanel" aria-labelledby={autoTabId} className="remote-preview-auto">
          <p className="muted small remote-preview-hint">{rp.auto.intro}</p>

          <p className={`small remote-preview-ts-banner${view?.tailscaleRunning && view?.detectedTailscaleIp ? ' is-ok' : ' is-warn'}`}>
            {view?.tailscaleRunning && view?.detectedTailscaleIp
              ? rp.auto.tailscaleReady(view.detectedTailscaleIp)
              : rp.auto.tailscaleMissing}
          </p>

          {activeAuto && (
            <div className="remote-preview-active-box">
              <div className="remote-preview-active-head">
                <code className="remote-preview-active-url">
                  https://*.{activeAuto.domain}
                  {activeAuto.port !== 443 ? `:${activeAuto.port}` : ''}
                </code>
                <span className={`remote-preview-listener-pill${activeAuto.listenerActive ? ' is-on' : ' is-off'}`}>
                  {activeAuto.listenerActive ? rp.auto.listenerOn : rp.auto.listenerOff}
                </span>
              </div>
              {activeAuto.certExpiresAt && (
                <p className="muted small remote-preview-hint">{rp.auto.certExpires(formatExpiryDate(activeAuto.certExpiresAt))}</p>
              )}
              {activeAuto.lastError && (
                <p className="error-line small" role="alert">
                  {activeAuto.lastError}
                </p>
              )}
              <div className="remote-preview-actions">
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => void runRenew()}>
                  {busyKind === 'renew' ? rp.auto.renewing : rp.auto.renewButton}
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => void runDisableAuto()}>
                  {rp.auto.disableButton}
                </button>
              </div>
            </div>
          )}

          <div className="remote-preview-providers" role="radiogroup" aria-label={rp.modes.auto} onKeyDown={onProviderKeyDown}>
            <button
              type="button"
              role="radio"
              aria-checked={provider === 'duckdns'}
              className={`ghost small-button remote-preview-provider-btn${provider === 'duckdns' ? ' is-active' : ''}`}
              disabled={busy}
              onClick={() => {
                setProvider('duckdns');
                setNote(undefined);
              }}
            >
              {rp.auto.providers.duckdns}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={provider === 'cloudflare'}
              className={`ghost small-button remote-preview-provider-btn${provider === 'cloudflare' ? ' is-active' : ''}`}
              disabled={busy}
              onClick={() => {
                setProvider('cloudflare');
                setNote(undefined);
              }}
            >
              {rp.auto.providers.cloudflare}
            </button>
          </div>

          <p className="muted small remote-preview-hint">
            {provider === 'duckdns' ? rp.auto.duckdnsSteps : rp.auto.cloudflareSteps}{' '}
            <a
              className="remote-preview-inline-link"
              href={provider === 'duckdns' ? 'https://www.duckdns.org/' : 'https://dash.cloudflare.com/profile/api-tokens'}
              target="_blank"
              rel="noreferrer"
            >
              {provider === 'duckdns' ? rp.auto.duckdnsOpen : rp.auto.cloudflareTokenLink}
              <ExternalIcon size={12} />
            </a>
          </p>

          <div className="remote-preview-field">
            <label className="small" htmlFor={autoDomainId}>
              {provider === 'duckdns' ? rp.auto.duckdnsLabel : rp.auto.cloudflareLabel}
            </label>
            <input
              id={autoDomainId}
              type="text"
              inputMode="url"
              placeholder={provider === 'duckdns' ? rp.auto.duckdnsPlaceholder : rp.auto.cloudflarePlaceholder}
              value={autoDomain}
              disabled={busy || !view}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              aria-describedby={autoValidationError ? autoDomainErrId : undefined}
              aria-invalid={Boolean(autoValidationError) || undefined}
              onChange={(e) => {
                setAutoDomain(e.target.value);
                setNote(undefined);
              }}
            />
            {autoValidationError && (
              <p id={autoDomainErrId} className="error-line small" role="alert">
                {autoValidationError}
              </p>
            )}
          </div>

          <div className="remote-preview-field">
            <label className="small" htmlFor={autoTokenId}>
              {rp.auto.tokenLabel}
            </label>
            <input
              id={autoTokenId}
              type="password"
              placeholder={
                canReuseToken && activeAuto?.tokenMasked ? rp.auto.tokenSavedPlaceholder(activeAuto.tokenMasked) : rp.auto.tokenPlaceholder
              }
              value={autoToken}
              disabled={busy || !view}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              onChange={(e) => {
                setAutoToken(e.target.value);
                setNote(undefined);
              }}
            />
          </div>

          <div className="remote-preview-field">
            <label className="small" htmlFor={autoPortId}>
              {rp.auto.portLabel}
            </label>
            <input
              id={autoPortId}
              type="text"
              inputMode="numeric"
              className="remote-preview-port-input"
              value={autoPort}
              disabled={busy || !view}
              aria-describedby={portError ? `${autoPortHintId} ${autoPortErrId}` : autoPortHintId}
              aria-invalid={Boolean(portError) || undefined}
              onChange={(e) => {
                setAutoPort(e.target.value);
                setNote(undefined);
              }}
            />
            <p id={autoPortHintId} className="muted small remote-preview-hint">
              {rp.auto.portHint}
            </p>
            {portError && (
              <p id={autoPortErrId} className="error-line small" role="alert">
                {portError}
              </p>
            )}
          </div>

          <div className="remote-preview-actions">
            <button type="button" className="primary small-button" disabled={!canAutoSetup} onClick={() => void runAutoSetup()}>
              {busyKind === 'setup' ? rp.auto.settingUp : rp.auto.setupButton}
            </button>
            {view?.effective && (
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => void runCheck()}>
                {busyKind === 'check' ? rp.check.running : rp.check.button}
              </button>
            )}
            <a className="ghost small-button remote-preview-docs-link" href={docsUrl} target="_blank" rel="noreferrer">
              <ExternalIcon size={14} />
              {rp.docsLink}
            </a>
          </div>
        </div>
      ) : (
        <div id={manualPanelId} role="tabpanel" aria-labelledby={manualTabId}>
          <div className="remote-preview-field">
            <label className="small" htmlFor={inputId}>
              {rp.fieldLabel}
            </label>
            <div className="input-row remote-preview-input-row">
              <input
                id={inputId}
                type="text"
                inputMode="url"
                placeholder={rp.placeholder}
                value={draft}
                disabled={busy || !view}
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
                aria-describedby={describedBy}
                aria-invalid={Boolean(validationMessage) || undefined}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setNote(undefined);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && canSave) void save();
                }}
              />
              <button type="button" className="primary" disabled={!canSave} onClick={() => void save()}>
                {t.common.save}
              </button>
            </div>
            <p id={hintId} className="muted small remote-preview-hint">
              {rp.fieldHint}
            </p>
            {validationMessage && (
              <p id={errId} className="error-line small" role="alert">
                {validationMessage}
              </p>
            )}
          </div>

          <div className="remote-preview-actions">
            {canClear && (
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => void clear()}>
                {view?.env ? rp.resetEnv : rp.clear}
              </button>
            )}
            {view?.effective && (
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => void runCheck()}>
                {busyKind === 'check' ? rp.check.running : rp.check.button}
              </button>
            )}
            <a className="ghost small-button remote-preview-docs-link" href={docsUrl} target="_blank" rel="noreferrer">
              <ExternalIcon size={14} />
              {rp.docsLink}
            </a>
          </div>
        </div>
      )}

      {note && (
        <div className="remote-preview-note" role={note.error ? 'alert' : 'status'}>
          <p className={note.error ? 'error-line small' : 'muted small'}>{note.text}</p>
          {note.needsReload && (
            <button type="button" className="ghost small-button" onClick={() => window.location.reload()}>
              {rp.reloadPage}
            </button>
          )}
        </div>
      )}

      {checkResult && (
        <div className={`remote-preview-check${checkResult.ok ? ' is-ok' : ' is-fail'}`} role="status">
          <p className="small remote-preview-check-title">{checkResult.ok ? rp.check.allPassed : rp.check.hasFailure}</p>
          <ol className="remote-preview-check-list">
            {checkResult.steps.map((step) => (
              <li key={step.id} className={`small remote-preview-check-item${step.ok ? ' is-ok' : ' is-fail'}`}>
                <span className="remote-preview-check-mark" aria-hidden="true">
                  {step.ok ? '✓' : '✕'}
                </span>
                <div className="remote-preview-check-text">
                  <strong>{rp.check.stepNames[step.id]}</strong>
                  <span>{step.detail}</span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}

      <details className="remote-preview-steps">
        <summary>{mode === 'auto' ? rp.registrars.title : rp.checklistSummary}</summary>
        <div className="remote-preview-steps-body">
          {mode === 'manual' && (
            <>
              <p className="muted small">{rp.checklistIntro}</p>
              <ol className="small">
                {rp.steps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ol>
            </>
          )}
          <div className="remote-preview-registrars">
            {mode === 'manual' && <p className="small remote-preview-registrars-title">{rp.registrars.title}</p>}
            <ul className="small">
              <li>
                <a href="https://www.duckdns.org/" target="_blank" rel="noreferrer">
                  {rp.registrars.duckdns}
                </a>
              </li>
              <li>
                <a href="https://www.cloudflare.com/products/registrar/" target="_blank" rel="noreferrer">
                  {rp.registrars.cloudflare}
                </a>
              </li>
              <li>
                <a href="https://porkbun.com/" target="_blank" rel="noreferrer">
                  {rp.registrars.porkbun}
                </a>
              </li>
            </ul>
          </div>
          <a className="small" href={docsUrl} target="_blank" rel="noreferrer">
            {rp.docsLink}
          </a>
        </div>
      </details>
    </section>
  );
}
