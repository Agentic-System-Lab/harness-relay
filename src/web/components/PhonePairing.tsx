import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { CODE_FRAGMENT } from '../../shared/auth';
import type { TailscaleSetupOutcome, TailscaleSetupStatus } from '../../shared/types';
import { api } from '../api';
import type { BrowserSessions } from '../browserSessions';
import { useI18n } from '../i18n';
import { CopyButton } from './CopyButton';
import { CheckIcon } from './icons';

export function PhonePairing({ phone, onPhone }: { phone: BrowserSessions['phone']; onPhone: boolean }) {
  const { t, lang } = useI18n();
  const b = t.browsers;
  const cs = b.computerSetup;
  const [code, setCode] = useState<{ code: string; expiresAt: number; phoneUrl?: string }>();
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState('');
  const [tsStatus, setTsStatus] = useState<TailscaleSetupStatus | null>(null);
  const [tsLoading, setTsLoading] = useState(!onPhone);
  const [tsSettingUp, setTsSettingUp] = useState(false);
  const [tsOutcome, setTsOutcome] = useState<TailscaleSetupOutcome | null>(null);
  const [tsError, setTsError] = useState('');

  const refreshTailscale = useCallback(async () => {
    setTsLoading(true);
    setTsError('');
    try {
      setTsStatus(await api.tailscaleStatus());
    } catch (e) {
      setTsError((e as Error).message);
    } finally {
      setTsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (onPhone) return;
    let active = true;
    setTsLoading(true);
    void api
      .tailscaleStatus()
      .then((s) => {
        if (active) setTsStatus(s);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setTsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [onPhone]);

  useEffect(() => {
    if (!code) return;
    const expire = () => {
      if (Date.now() >= code.expiresAt) {
        setCode(undefined);
        setExpired(true);
      }
    };
    const timer = window.setTimeout(expire, Math.max(0, code.expiresAt - Date.now()));
    document.addEventListener('visibilitychange', expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [code]);

  const setupTailscale = async () => {
    setTsSettingUp(true);
    setTsError('');
    setTsOutcome(null);
    try {
      const res = await api.tailscaleSetup();
      setTsStatus(res.status);
      setTsOutcome(res.outcome);
    } catch (e) {
      setTsError((e as Error).message);
    } finally {
      setTsSettingUp(false);
    }
  };

  const addDevice = async () => {
    setBusy(true);
    setError('');
    try {
      setCode(await api.newSignInCode());
      setExpired(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const installUrl = 'https://tailscale.com/download';
  const origin = code?.phoneUrl;
  const link = code ? `${origin ?? window.location.origin}/#${CODE_FRAGMENT}${code.code}` : '';

  const step1Done = Boolean(tsStatus?.installed && tsStatus.running);
  const step2Done = Boolean(tsStatus?.ready);
  const step2Temp = Boolean(tsStatus && !tsStatus.ready && tsStatus.servedUrl && !tsStatus.persistent);

  const step1Pill =
    tsLoading && !tsStatus
      ? { label: cs.step1Checking, tone: 'neutral' as const }
      : step1Done
        ? { label: cs.step1Installed, tone: 'ok' as const }
        : tsStatus?.installed
          ? { label: cs.step1NotRunning, tone: 'warn' as const }
          : { label: cs.step1Missing, tone: 'neutral' as const };

  const step2Pill =
    tsLoading && !tsStatus
      ? { label: cs.step1Checking, tone: 'neutral' as const }
      : step2Done
        ? { label: cs.step2Ready, tone: 'ok' as const }
        : step2Temp
          ? { label: cs.step2Temp, tone: 'warn' as const }
          : { label: cs.step2Pending, tone: 'neutral' as const };

  const step2Detail = (() => {
    if (step2Done && tsStatus?.servedUrl) {
      if (tsStatus.desktopApp) {
        return tsStatus.openAtLogin ? cs.step2ReadyDesktopAuto(tsStatus.servedUrl) : cs.step2ReadyDesktopManual(tsStatus.servedUrl);
      }
      return cs.step2ReadySource(tsStatus.servedUrl);
    }
    if (step2Temp) return cs.step2TempHint;
    return cs.step2Hint;
  })();

  const outcomeView = (() => {
    if (!tsOutcome) return null;
    switch (tsOutcome.kind) {
      case 'ready':
        return (
          <div className="ts-outcome ok" role="status">
            <p>{cs.outcomeReady}</p>
            {tsOutcome.needsLoginItemApproval && <p className="muted small">{cs.loginItemApprovalHint}</p>}
          </div>
        );
      case 'missing':
        return (
          <p className="ts-outcome warn" role="alert">
            {cs.outcomeMissing}
          </p>
        );
      case 'not-running':
        return (
          <p className="ts-outcome warn" role="alert">
            {cs.outcomeNotRunning}
          </p>
        );
      case 'needs-approval':
        return (
          <div className="ts-outcome warn" role="alert">
            <p>{cs.outcomeNeedsApproval}</p>
            <a className="ghost small-button ts-link-button" href={tsOutcome.link} target="_blank" rel="noreferrer">
              {cs.openApprovalPage}
            </a>
          </div>
        );
      case 'access-denied':
        return (
          <div className="ts-outcome warn" role="alert">
            <p>{cs.outcomeAccessDenied}</p>
            <div className="ts-cmd-row">
              <code>{cs.operatorCommand}</code>
              <CopyButton text={() => cs.operatorCommand} className="ghost small-button" />
            </div>
          </div>
        );
      case 'ports-taken':
        return (
          <p className="ts-outcome danger" role="alert">
            {cs.outcomePortsTaken}
          </p>
        );
      case 'status-unknown':
        return (
          <p className="ts-outcome warn" role="alert">
            {cs.outcomeStatusUnknown}
          </p>
        );
      case 'not-persistent':
        return (
          <p className="ts-outcome warn" role="alert">
            {cs.outcomeNotPersistent}
          </p>
        );
      case 'failed':
        return (
          <p className="ts-outcome danger" role="alert">
            {cs.outcomeFailed(tsOutcome.output)}
          </p>
        );
    }
  })();

  const computerSteps = !onPhone && (
    <div className="ts-setup">
      <h5 className="ts-setup-heading">{cs.heading}</h5>
      <p className="muted small ts-setup-intro">{cs.intro}</p>
      <ol className="ts-steps">
        <li className={`ts-step ${step1Done ? 'done' : ''}`}>
          <div className="ts-step-head">
            <span className={`ts-step-num ${step1Done ? 'done' : ''}`} aria-hidden="true">
              {step1Done ? <CheckIcon size={13} /> : '1'}
            </span>
            <strong className="ts-step-title">{cs.step1Title}</strong>
            <span className={`ts-pill ${step1Pill.tone}`}>{step1Pill.label}</span>
          </div>
          <p className="muted small ts-step-hint">
            {step1Done && tsStatus?.dnsName
              ? cs.step1DoneHint(tsStatus.dnsName)
              : tsStatus?.installed
                ? cs.step1NotRunningHint
                : cs.step1MissingHint}
          </p>
          {!step1Done && (
            <div className="ts-step-actions">
              {!tsStatus?.installed && (
                <a className="ghost small-button ts-link-button" href={installUrl} target="_blank" rel="noreferrer">
                  {cs.downloadComputer}
                </a>
              )}
              <button type="button" className="ghost small-button" disabled={tsLoading} onClick={() => void refreshTailscale()}>
                {cs.recheck}
              </button>
            </div>
          )}
        </li>
        <li className={`ts-step ${step2Done ? 'done' : ''}`}>
          <div className="ts-step-head">
            <span className={`ts-step-num ${step2Done ? 'done' : ''}`} aria-hidden="true">
              {step2Done ? <CheckIcon size={13} /> : '2'}
            </span>
            <strong className="ts-step-title">{cs.step2Title}</strong>
            <span className={`ts-pill ${step2Pill.tone}`}>{step2Pill.label}</span>
          </div>
          <p className="muted small ts-step-hint">{step2Detail}</p>
          <div className="ts-step-actions">
            <button
              type="button"
              className={step1Done && !step2Done ? 'primary small-button' : 'ghost small-button'}
              disabled={tsSettingUp}
              onClick={() => void setupTailscale()}
            >
              {tsSettingUp ? cs.settingUp : step2Done ? cs.recheckSetupButton : cs.setupButton}
            </button>
          </div>
          {outcomeView}
          {tsError && (
            <p className="error-line" role="alert">
              {tsError}
            </p>
          )}
        </li>
      </ol>
    </div>
  );

  const controls = (
    <div className="phone-pair-form">
      {(phone === 'paired' || phone === 'online') && (
        <p role="status" className="muted small">
          {b.phoneDetail[phone]}
        </p>
      )}
      {computerSteps}
      <details className="phone-setup">
        <summary>{b.install}</summary>
        <p>{b.setup}</p>
        <QRCodeSVG value={installUrl} size={176} marginSize={4} title={b.install} role="img" />
        <p>
          <a href={installUrl} target="_blank" rel="noreferrer">
            {b.download}
          </a>
        </p>
      </details>
      <p className="muted small">{!onPhone && tsStatus ? (step2Done ? b.readyAfterSteps : b.finishStepsFirst) : b.ready}</p>
      <div className="card-actions">
        <button
          type="button"
          className={!onPhone && step2Done ? 'primary small-button' : 'ghost small-button'}
          disabled={busy}
          onClick={() => void addDevice()}
        >
          {b.add}
        </button>
      </div>
      {expired && (
        <p role="status" className="muted small">
          {b.expired}
        </p>
      )}
      {code && (
        <div className="browsers-code" aria-live="polite">
          {origin ? <QRCodeSVG value={link} size={208} marginSize={4} title={b.scan} role="img" /> : <p>{b.local}</p>}
          <p className="small">{b.codeHint(new Date(code.expiresAt).toLocaleTimeString(lang, { timeStyle: 'short' }))}</p>
          <p className="browsers-code-value">
            <code>{code.code}</code> <CopyButton text={() => code.code} className="ghost small-button" />
          </p>
          <p className="small">
            {origin || location.protocol === 'https:' ? b.link : b.localLink} <code className="browsers-code-link">{link}</code>{' '}
            <CopyButton text={() => link} className="ghost small-button" />
          </p>
        </div>
      )}
      {error && (
        <p className="error-line" role="alert">
          {error}
        </p>
      )}
    </div>
  );
  return onPhone ? (
    <details className="guide-pairing">
      <summary>{b.phoneTitle[phone]}</summary>
      {controls}
    </details>
  ) : (
    <div className="guide-pairing">
      {(phone === 'paired' || phone === 'online') && <h4>{b.phoneTitle[phone]}</h4>}
      {controls}
    </div>
  );
}
