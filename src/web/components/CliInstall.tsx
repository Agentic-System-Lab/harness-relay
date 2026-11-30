import { useState } from 'react';
import { PROVIDER_LABEL, type CliInstallView, type Provider, type ProviderStatus } from '../../shared/types';
import { api, requestGitInstall } from '../api';
import { cliInstallShown, logTail } from '../clis';
import { useT } from '../i18n';
import { LogoSpinner } from './Logo';

/**
 * A CLI's install from its card in Settings: an Install button when the CLI is not found (or why it
 * cannot be installed here), its install under way with the installer's output, and for a CLI Harness
 * Relay installed, Update when there is one to offer (`cliUpdate`: too old, or older than the version
 * checked) and Remove, which deletes only the folder it installed it in (`src/server/cliInstall.ts`).
 * `onChanged`: a removal (or an install or update refused) changed the CLI's status and executable path.
 */
export function CliInstall({
  provider,
  status,
  view,
  onView,
  onChanged,
}: {
  provider: Provider;
  status?: ProviderStatus;
  view?: CliInstallView;
  onView: (view: CliInstallView) => void;
  onChanged: () => Promise<void>;
}) {
  const t = useT();
  const i = t.settings.cliInstall;
  const label = PROVIDER_LABEL[provider];
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean }>({ text: '' });
  const shown = cliInstallShown(status, view);

  const act = async (fn: () => Promise<CliInstallView>, ok?: string, changed = false) => {
    setBusy(true);
    setNote({ text: '' });
    try {
      onView(await fn());
      if (changed) await onChanged();
      if (ok) setNote({ text: ok });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
      // Refused: what is there may have changed meanwhile (a copy an update left moving, put back).
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  // Ours, too old or older than the version checked: the server installs the new one in its place,
  // keeping this one until it runs (and when it does not), in the background as an install. The status is
  // asked again when the update is refused (its program gone since, say), so the card stays true to it.
  const update = async () => {
    setBusy(true);
    setNote({ text: '' });
    try {
      onView(await api.updateCli(provider));
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  if (shown.kind === 'none' || !view) return note.text ? <p className="muted small">{note.text}</p> : null;
  const job = view.job;

  if (shown.kind === 'ours') {
    const { update: offer, back, failed } = shown;
    return (
      <div className="cli-install ours">
        {failed?.state === 'failed' && (
          <div className="login-panel failed">
            <div className="login-state">
              <strong>{i.updateFailed}</strong>
            </div>
            {failed.error && <p className="error-line">{failed.error}</p>}
            <p className="muted small">{i.updateKept}</p>
            <details className="login-output">
              <summary className="small muted">{i.output}</summary>
              <pre>{failed.log.trim() || i.noOutput}</pre>
            </details>
          </div>
        )}
        {failed?.state === 'cancelled' && <p className="muted small">{i.updateCancelled}</p>}
        <span className="muted small cli-install-where">
          {i.installedHere(view.dir)}
          {!shown.inUse && i.notInUse}
        </span>
        {/* Together, beside the folder while it keeps about 12rem, else below it: the folder yields, never them. */}
        <span className="cli-install-actions">
          {offer && (
            <button className="primary small-button" disabled={busy} onClick={() => void update()}>
              {offer.to ? i.updateTo(offer.to) : i.update(label)}
            </button>
          )}
          {back && (
            <button
              className="ghost small-button"
              disabled={busy}
              onClick={() =>
                // Asked first: the copy in use is deleted (Update installs it again).
                confirm(i.confirmBack(label, back.version, view.installed?.version)) &&
                void act(() => api.rollbackCli(provider), i.wentBack(label, back.version), true)
              }
            >
              {i.back(back.version)}
            </button>
          )}
          <button
            className="ghost small-button"
            disabled={busy}
            onClick={() => confirm(i.confirmRemove(label, view.dir)) && void act(() => api.removeCli(provider), i.removed(label), true)}
          >
            {i.remove}
          </button>
        </span>
        {offer && (
          <p className="muted small">{offer.tooOld || !offer.to || !offer.from ? i.updateHint : i.behind(label, offer.from, offer.to)}</p>
        )}
        {back && <p className="muted small">{i.backHint(label, back.version)}</p>}
        {note.text && <p className={note.error ? 'error-line' : 'muted small'}>{note.text}</p>}
      </div>
    );
  }

  if (shown.kind === 'blocked') {
    return (
      <div className="cli-install">
        <p className="muted small">{i.blocked[shown.block](label)}</p>
        {shown.block === 'gitBash' && (
          <button type="button" className="ghost" onClick={() => requestGitInstall('gitBash')}>
            {t.gitInstall.install}
          </button>
        )}
      </div>
    );
  }

  if (shown.kind === 'running' && job) {
    return (
      <div className="cli-install login-panel running" aria-live="polite">
        <div className="login-state">
          <LogoSpinner />
          <strong>{job.update ? i.updating(label) : i.installing(label)}</strong>
          <button className="ghost small-button" disabled={busy} onClick={() => void act(() => api.cancelCliInstall(provider))}>
            {job.update ? i.cancelUpdate : i.cancel}
          </button>
        </div>
        <pre className="cli-install-log">{logTail(job.log) || i.noOutput}</pre>
        {note.text && <p className={note.error ? 'error-line' : 'muted small'}>{note.text}</p>}
      </div>
    );
  }

  // Not found: offer to install it (again, after a failed or cancelled install), and say where it
  // goes; not the command it runs, which shows in its output once it starts.
  const ended = shown.kind === 'offer' && shown.retry ? job : undefined;
  return (
    <div className="cli-install">
      {ended?.state === 'failed' && (
        <div className="login-panel failed">
          <div className="login-state">
            <strong>{ended.update ? i.updateFailed : i.failed}</strong>
          </div>
          {ended.error && <p className="error-line">{ended.error}</p>}
          <details className="login-output" open>
            <summary className="small muted">{i.output}</summary>
            <pre>{ended.log.trim() || i.noOutput}</pre>
          </details>
        </div>
      )}
      {/* An update cancelled whose copy could not be put back says where it is. */}
      {ended?.state === 'cancelled' && <p className="muted small">{(ended.update && ended.error) || i.cancelled}</p>}
      <div className="button-row">
        <button className="primary" disabled={busy} onClick={() => void act(() => api.installCli(provider))}>
          {ended ? i.retry : i.install(label)}
        </button>
      </div>
      <p className="muted small">
        {i.into(view.dir)}
        {view.method === 'script' && i.scriptHome}
        {view.node && i.withNode(view.node)}
      </p>
      {note.text && <p className={note.error ? 'error-line' : 'muted small'}>{note.text}</p>}
    </div>
  );
}
