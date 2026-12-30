import { Fragment, useEffect, useState } from 'react';
import { validatePreviewDomain } from '../../shared/previewDomain';
import type { PreviewDomainSettingsView } from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { sectionId } from '../route';
import { siteDocUrl } from '../siteDocs';
import { nameParts } from '../skills';
import { ExternalIcon } from './icons';
import { SectionTitle } from './SectionTitle';

/**
 * Settings → Advanced → Remote app previews: live configuration for the dedicated HTTPS preview domain
 * (`RELAY_PREVIEW_DOMAIN`). Saved overrides win over the startup environment variable immediately on the
 * server; reloading the page lets the browser pick up the updated CSP `frame-src` header.
 */
export function RemotePreviewCard() {
  const { t, lang } = useI18n();
  const rp = t.remotePreview;
  const docsUrl = siteDocUrl(lang, 'remotePreview');
  const [view, setView] = useState<PreviewDomainSettingsView>();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean; needsReload?: boolean }>();

  useEffect(() => {
    let live = true;
    api.previewDomainSettings().then(
      (v) => {
        if (!live) return;
        setView(v);
        setDraft(v.effective ?? '');
      },
      (e: Error) => {
        if (live) setNote({ text: e.message, error: true });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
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
    setNote(undefined);
    try {
      const next = await api.updatePreviewDomainSettings(trimmed ? trimmed : null);
      setView(next);
      setDraft(next.effective ?? '');
      setNote({ text: trimmed ? rp.saved : rp.cleared, needsReload: true });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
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
    setNote(undefined);
    try {
      const next = await api.updatePreviewDomainSettings(null);
      setView(next);
      setDraft(next.effective ?? '');
      setNote({ text: rp.cleared, needsReload: true });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  const inputId = 'remote-preview-domain';
  const hintId = `${inputId}-hint`;
  const errId = `${inputId}-err`;
  const describedBy = validationMessage ? `${hintId} ${errId}` : hintId;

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
        {view && <span className={`runtime-limit-source is-${view.source}`}>{rp.sources[view.source]}</span>}
      </div>

      {view?.env && <p className="muted small remote-preview-env-note">{rp.envNote(view.env)}</p>}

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

      <div className="button-row remote-preview-actions">
        {canClear && (
          <button type="button" className="ghost small-button" disabled={busy} onClick={() => void clear()}>
            {view?.env ? rp.resetEnv : rp.clear}
          </button>
        )}
        <a className="ghost small-button remote-preview-docs-link" href={docsUrl} target="_blank" rel="noreferrer">
          <ExternalIcon size={14} />
          {rp.docsLink}
        </a>
      </div>

      <details className="remote-preview-steps">
        <summary>{rp.checklistSummary}</summary>
        <div className="remote-preview-steps-body">
          <p className="muted small">{rp.checklistIntro}</p>
          <ol className="small">
            {rp.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="small">
            <a href={docsUrl} target="_blank" rel="noreferrer">
              {rp.docsLink}
            </a>
          </p>
        </div>
      </details>
    </section>
  );
}
