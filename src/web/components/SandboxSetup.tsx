import { useState } from 'react';
import { providerLabel, type DesktopWslStatus, type SandboxNeedView, type SandboxSetupView } from '../../shared/types';
import { api } from '../api';
import { logTail } from '../clis';
import { useT } from '../i18n';
import { sectionId } from '../route';
import { byHand, canInstall, setupRunning, usersText, wslActionable, wslCanMigrate, wslCanRetryReboot, wslRunning } from '../sandboxSetup';
import { useSandboxSetup } from '../useSandboxSetup';
import { CopyButton } from './CopyButton';
import { LogoSpinner } from './Logo';
import { SectionTitle } from './SectionTitle';

/** One missing thing, in words: what it is, and whose sandboxes run it. */
function NeedItem({ need }: { need: SandboxNeedView }) {
  const t = useT();
  const s = t.sandboxSetup;
  const what =
    need.kind === 'packages'
      ? s.needs.packages(need.items.join(s.sep))
      : need.kind === 'apparmor'
        ? need.items.length > 1
          ? s.needs.apparmorOff(need.items[0] ?? '', need.items.slice(1).join(s.sep))
          : s.needs.apparmor(need.items[0] ?? '')
        : s.needs.node(need.items[0] ?? '');
  return (
    <li>
      <span>{what}</span>
      <span className="muted">{s.for(usersText(need.for, (p) => providerLabel(p), s.open, s.sep))}</span>
      {need.blocked && <span className="muted small block">{s.blocked[need.blocked]}</span>}
    </li>
  );
}

/** Windows desktop app's WSL2 status, guided install/update/switch info, and optional first-time data copy toggle. */
export function WslSetupSection({
  wsl,
  migrateData,
  onMigrateChange,
}: {
  wsl: DesktopWslStatus;
  migrateData: boolean;
  onMigrateChange: (next: boolean) => void;
}) {
  const t = useT();
  const w = t.sandboxSetup.wsl;
  if (wsl.runtime === 'wsl') {
    return <p className="small muted">{w.runningInWsl}</p>;
  }
  const running = wsl.phase === 'elevating' || wsl.phase === 'preparing' || wsl.phase === 'migrating';
  const showMigrate = wsl.hasNativeData && !wsl.hasWslData && Boolean(wsl.action) && wsl.phase !== 'reboot-required';
  const phaseText = wsl.phase === 'elevating' ? w.phase.elevating : wsl.phase === 'migrating' ? w.phase.migrating : w.phase.preparing;

  return (
    <div className="sandbox-wsl">
      {wsl.phase !== 'reboot-required' && <p className="small">{wsl.problem ? w.problem[wsl.problem] : w.nativeHint}</p>}
      {wsl.needsAdmin && !running && wsl.phase !== 'reboot-required' && <p className="muted small">{w.adminHint}</p>}
      {wsl.needsReboot && !running && wsl.phase !== 'reboot-required' && <p className="muted small">{w.rebootHint}</p>}
      {showMigrate && (
        <div className="sandbox-wsl-migrate-box">
          <label className="sandbox-wsl-migrate">
            <input type="checkbox" checked={migrateData} disabled={running} onChange={(e) => onMigrateChange(e.target.checked)} />
            <span className="small">{w.migrateLabel}</span>
          </label>
          <p className="muted small sandbox-wsl-migrate-hint">{w.migrateHint}</p>
          {migrateData && wsl.nativeWorktrees > 0 && <p className="small warn-line">{w.worktreeWarn(wsl.nativeWorktrees)}</p>}
        </div>
      )}
      {running && (
        <div className="login-panel running" aria-live="polite">
          <div className="login-state">
            <LogoSpinner />
            <strong>{phaseText}</strong>
          </div>
        </div>
      )}
      {wsl.phase === 'reboot-required' && (
        <div className="sandbox-wsl-notice" role="status">
          <p className="small">
            <strong>{w.phase.rebootRequired}</strong>
          </p>
          {wsl.migratePending && <p className="muted small">{w.phase.rebootWithMigrate}</p>}
        </div>
      )}
      {wsl.phase === 'failed' && (
        <div className="login-panel failed">
          <div className="login-state">
            <strong>{w.failed}</strong>
          </div>
          {wsl.error && <p className="error-line">{wsl.error}</p>}
        </div>
      )}
      {!running &&
        wsl.phase !== 'reboot-required' &&
        wsl.command &&
        (wsl.phase === 'failed' ||
          wsl.problem === 'not-installed' ||
          wsl.problem === 'not-enabled' ||
          wsl.problem === 'old' ||
          wsl.problem === 'wsl1') && (
          <details className="sandbox-wsl-manual">
            <summary className="small muted">{wsl.needsAdmin ? w.manualCommand : w.manualCommandPlain}</summary>
            <div className="sandbox-by-hand">
              <pre className="cli-install-log">{wsl.command}</pre>
              <CopyButton text={() => wsl.command ?? ''} className="ghost small-button" />
            </div>
          </details>
        )}
    </div>
  );
}

/**
 * What the sandboxes lack here, how it gets installed, the install under way (with its output and
 * Cancel) or how the last one ended, and what to run by hand for what Harness Relay cannot install
 * here. The Install button is the caller's (Settings' card, New chat's dialog).
 */
export function SandboxSetupBody({
  view,
  onView,
  migrateData = true,
  onMigrateChange,
}: {
  view: SandboxSetupView | undefined;
  onView: (v: SandboxSetupView) => void;
  migrateData?: boolean;
  onMigrateChange?: (next: boolean) => void;
}) {
  const t = useT();
  const s = t.sandboxSetup;
  const [error, setError] = useState('');
  if (!view) return <p className="muted small">{s.checking}</p>;
  const job = view.job;
  const running = setupRunning(view);
  const manual = byHand(view);
  const cancel = async () => {
    setError('');
    try {
      onView(await api.cancelSandboxSetup());
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const showWsl = Boolean(view.wsl);
  return (
    <div className="sandbox-setup">
      {showWsl && view.wsl && <WslSetupSection wsl={view.wsl} migrateData={migrateData} onMigrateChange={onMigrateChange ?? (() => {})} />}
      {view.needs.length ? (
        <>
          <p className="small">{s.missing}</p>
          <ul className="sandbox-needs small">
            {view.needs.map((n) => (
              <NeedItem key={n.kind} need={n} />
            ))}
          </ul>
          {view.admin && view.needs.some((n) => n.kind !== 'node' && !n.blocked) && !running && (
            <p className="muted small">{s.admin[view.admin]}</p>
          )}
        </>
      ) : !showWsl ? (
        <p className="muted small">{job?.state === 'success' ? s.done : view.platform === 'win32' ? s.windows : s.allSet}</p>
      ) : null}
      {job?.state === 'running' && (
        <div className="login-panel running" aria-live="polite">
          <div className="login-state">
            <LogoSpinner />
            <strong>{s.installing}</strong>
            {view.cancellable && (
              <button className="ghost small-button" onClick={() => void cancel()}>
                {s.cancel}
              </button>
            )}
          </div>
          <pre className="cli-install-log">{logTail(job.log) || s.noOutput}</pre>
        </div>
      )}
      {job?.state === 'failed' && (
        <div className="login-panel failed">
          <div className="login-state">
            <strong>{s.failed}</strong>
          </div>
          {job.error && <p className="error-line">{job.error}</p>}
          <details className="login-output">
            <summary className="small muted">{s.output}</summary>
            <pre>{job.log.trim() || s.noOutput}</pre>
          </details>
        </div>
      )}
      {job?.state === 'cancelled' && <p className="muted small">{s.cancelled}</p>}
      {job?.state === 'success' && view.needs.length > 0 && <p className="small">{s.partlyDone}</p>}
      {!running &&
        manual.map((n) => (
          <div key={n.kind} className="sandbox-by-hand">
            <p className="muted small">{n.blocked === 'packageManager' ? s.packagesToInstall : s.byHand}</p>
            <pre className="cli-install-log">{n.command}</pre>
            <CopyButton text={() => n.command} className="ghost small-button" />
          </div>
        ))}
      {error && (
        <p className="error-line" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Starts the install; the view it answers with, or the error's words. */
export async function startSandboxSetup(onView: (v: SandboxSetupView) => void): Promise<string> {
  try {
    onView(await api.installSandboxSetup());
    return '';
  } catch (err) {
    return (err as Error).message;
  }
}

/** Starts the Windows desktop app's guided WSL2 setup/switch; returns error text or empty string. */
export async function startWslSetup(migrateData: boolean, onView: (v: SandboxSetupView) => void): Promise<string> {
  try {
    onView(await api.setupWsl(migrateData));
    return '';
  } catch (err) {
    return (err as Error).message;
  }
}

/** Settings → Advanced → Sandboxes: what the sandboxes lack here, Windows WSL2 guided setup, and Install. */
export function SandboxSetupCard() {
  const t = useT();
  const s = t.sandboxSetup;
  const { view, setView } = useSandboxSetup();
  const [migrateData, setMigrateData] = useState(true);
  const [busyWsl, setBusyWsl] = useState(false);
  const [error, setError] = useState('');
  const wslAction = view?.wsl?.action;
  const canRunWsl = wslActionable(view);
  const canRetryReboot = wslCanRetryReboot(view);
  const effectiveMigrate = wslCanMigrate(view) && migrateData;

  const runWsl = async (migrate = effectiveMigrate) => {
    setError('');
    setBusyWsl(true);
    try {
      setError(await startWslSetup(migrate, setView));
    } finally {
      setBusyWsl(false);
    }
  };

  return (
    <section className="card" id={sectionId('sandboxes')}>
      <SectionTitle section="sandboxes">{s.title}</SectionTitle>
      <p className="muted small">{s.hint}</p>
      <SandboxSetupBody view={view} onView={setView} migrateData={migrateData} onMigrateChange={setMigrateData} />
      {canRunWsl && wslAction && (
        <div className="button-row">
          <button type="button" className="primary sandbox-wsl-action" disabled={busyWsl || wslRunning(view)} onClick={() => void runWsl()}>
            {s.wsl.action[wslAction]}
          </button>
        </div>
      )}
      {canRetryReboot && (
        <div className="button-row">
          <button
            type="button"
            className="ghost sandbox-wsl-action"
            disabled={busyWsl || wslRunning(view)}
            onClick={() => void runWsl(Boolean(view?.wsl?.migratePending))}
          >
            {s.wsl.retryAfterReboot}
          </button>
        </div>
      )}
      {canInstall(view) && (
        <div className="button-row">
          <button className="primary" onClick={() => void startSandboxSetup(setView).then(setError)}>
            {s.install}
          </button>
        </div>
      )}
      {error && (
        <p className="error-line" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
