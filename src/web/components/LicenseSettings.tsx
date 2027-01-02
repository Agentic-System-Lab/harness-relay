import { useCallback, useEffect, useState } from 'react';
import type { LicenseView } from '../../shared/types';
import { api } from '../api';
import { useI18n, useT } from '../i18n';
import { sectionId } from '../route';
import { DialogShell } from './DialogShell';
import { SectionTitle } from './SectionTitle';

function formatDate(epochMs: number | undefined, lang: string): string {
  if (!epochMs) return '—';
  try {
    return new Date(epochMs).toLocaleDateString(lang, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return new Date(epochMs).toISOString().slice(0, 10);
  }
}

/**
 * Settings → Advanced → Plan & license (`#/settings/plan`).
 * Displays current Free / Pro Monthly / Pro Perpetual status, quota usage, device activations,
 * license key activation, refresh, and Paddle Customer Portal management.
 */
export function LicenseCard() {
  const { t, lang } = useI18n();
  const p = t.settings.plan;
  const [view, setView] = useState<LicenseView | null>(null);
  const [keyInput, setKeyInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const next = await api.license();
      setView(next);
    } catch {
      // Leave previous state if offline or server restarting.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep LicenseCard live when background 24h refreshes or another tab updates license status.
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    let es: EventSource | undefined;
    try {
      es = new EventSource(api.globalEventsUrl());
      es.onmessage = (msg) => {
        try {
          const ev = JSON.parse(msg.data) as { type?: string };
          if (ev.type === 'license_changed') void load();
        } catch {
          // Ignore malformed SSE frames.
        }
      };
    } catch {
      // Ignore EventSource unavailability.
    }
    return () => {
      es?.close();
    };
  }, [load]);

  const activate = async () => {
    const trimmed = keyInput.trim();
    if (!trimmed) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await api.activateLicense(trimmed);
      setView(next);
      setKeyInput('');
      setNotice(p.activatedNotice);
    } catch (err) {
      setError((err as Error).message);
      // Refresh view so a 409 DEVICE_LIMIT_REACHED response immediately reveals the active device list.
      void load();
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await api.refreshLicense();
      setView(next);
      setNotice(p.refreshedNotice);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const deactivate = async (deviceId?: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const keyFallback = !view?.canRefresh ? keyInput.trim() || undefined : undefined;
      const next = await api.deactivateLicense(deviceId, keyFallback);
      setView(next);
      setNotice(p.deactivatedNotice);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openPortal = async () => {
    setBusy(true);
    setError('');
    try {
      const { url } = await api.licensePortal();
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const planLabel = view ? p.planNames[view.plan] : '…';
  const statusLabel = view ? p.statusNames[view.status] : '';

  return (
    <section className="card" id={sectionId('plan')}>
      <SectionTitle section="plan">{p.title}</SectionTitle>
      <p className="muted small">{p.subtitle}</p>

      {view && (
        <div className="license-body">
          <div className="license-status-row">
            <strong>{planLabel}</strong>
            <span className="muted small">· {statusLabel}</span>
            {view.keyHint && <span className="muted small">({view.keyHint})</span>}
          </div>

          {view.status === 'grace' && view.expiresAt && (
            <p className="small warn-text" role="status">
              {p.graceNotice(formatDate(view.expiresAt, lang))}
            </p>
          )}
          {view.status === 'updates_expired' && view.updatesUntil && (
            <p className="small warn-text" role="status">
              {p.updatesExpiredNotice(view.updatesUntil)}
            </p>
          )}
          {view.status === 'expired' && (
            <p className="small warn-text" role="status">
              {p.expiredNotice}
            </p>
          )}
          {view.status === 'revoked' && (
            <p className="small warn-text" role="status">
              {p.revokedNotice}
            </p>
          )}

          {view.plan === 'pro_perpetual' && view.updatesUntil && <p className="muted small">{p.updatesUntilLine(view.updatesUntil)}</p>}
          {view.plan === 'pro_monthly' && view.periodEndAt && (
            <p className="muted small">
              {view.cancelAtPeriodEnd
                ? p.cancelsAtLine(formatDate(view.periodEndAt, lang))
                : p.renewsAtLine(formatDate(view.periodEndAt, lang))}
            </p>
          )}

          <div className="license-quotas">
            <div className="small">
              <span className="muted">{p.quotaProjects}: </span>
              <strong>
                {view.limits.maxProjects === null
                  ? `${view.usage.projects} (${p.unlimited})`
                  : `${view.usage.projects} / ${view.limits.maxProjects}`}
              </strong>
            </div>
            <div className="small">
              <span className="muted">{p.quotaMembers}: </span>
              <strong>{view.limits.maxMembers === null ? p.unlimited : p.upToMembers(view.limits.maxMembers)}</strong>
            </div>
            <div className="small">
              <span className="muted">{p.quotaAutomations}: </span>
              <strong>
                {view.limits.maxAutomations === null
                  ? `${view.usage.automations} (${p.unlimited})`
                  : `${view.usage.automations} / ${view.limits.maxAutomations}`}
              </strong>
            </div>
            <div className="small">
              <span className="muted">{p.quotaMeetingNotes}: </span>
              <strong>
                {view.limits.maxMeetingNotes === null
                  ? `${view.usage.meetingNotes} (${p.unlimited})`
                  : `${view.usage.meetingNotes} / ${view.limits.maxMeetingNotes}`}
              </strong>
            </div>
          </div>

          <div className="input-row">
            <input
              type="text"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder={p.keyPlaceholder}
              aria-label={p.keyPlaceholder}
              disabled={busy}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && keyInput.trim() && !busy) void activate();
              }}
            />
            <button type="button" className="primary" disabled={busy || !keyInput.trim()} onClick={() => void activate()}>
              {p.activate}
            </button>
          </div>

          <div className="license-actions">
            {view.tier === 'free' && (
              <a className="primary small-button" href={view.pricingUrl} target="_blank" rel="noopener noreferrer">
                {p.upgradeCta}
              </a>
            )}
            {view.canRefresh && (
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => void refresh()}>
                {p.refresh}
              </button>
            )}
            {view.canManageBilling && (
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => void openPortal()}>
                {p.manageBilling}
              </button>
            )}
            {view.keyHint && (
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => void deactivate()}>
                {p.deactivateThis}
              </button>
            )}
          </div>

          {view.devices.length > 0 && (
            <div>
              <p className="muted small" style={{ marginBottom: '0.35rem' }}>
                {p.devicesHeading(view.devices.length, view.maxDevices)}
              </p>
              <div className="license-devices">
                {view.devices.map((d) => (
                  <div key={d.deviceId} className="small license-device-row">
                    <span>
                      <strong>{d.deviceName}</strong> <span className="muted">({d.platform})</span>
                      {d.current ? ` · ${p.thisDevice}` : ''}
                    </span>
                    <button type="button" className="ghost small-button" disabled={busy} onClick={() => void deactivate(d.deviceId)}>
                      {p.removeDevice}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {notice && (
            <p className="muted small" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="small warn-text" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Global upgrade prompt shown whenever the server rejects an action with HTTP 402 (`LICENSE_QUOTA_EXCEEDED`).
 * Explains the Free-tier limit, reassures that existing work stays accessible, and links directly to `#/settings/plan`.
 */
export function LicenseQuotaDialog({ message, onOpenPlan, onClose }: { message: string; onOpenPlan: () => void; onClose: () => void }) {
  const t = useT();
  const p = t.settings.plan;
  return (
    <DialogShell
      title={p.quotaDialogTitle}
      portal
      className="update-offer"
      onClose={onClose}
      footer={() => (
        <>
          <button type="button" className="ghost" onClick={onClose}>
            {t.common.close}
          </button>
          <button type="button" className="primary relay-dialog-primary" onClick={onOpenPlan} data-autofocus>
            {p.openPlanSettings}
          </button>
        </>
      )}
    >
      <p className="relay-dialog-intro" role="alert">
        {message}
      </p>
      <p className="muted small">{p.quotaDialogHint}</p>
    </DialogShell>
  );
}
