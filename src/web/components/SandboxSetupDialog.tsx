import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SandboxSetupView } from '../../shared/types';
import { useT } from '../i18n';
import { canInstall, setupRunning, wslActionable, wslCanMigrate } from '../sandboxSetup';
import { SandboxSetupBody, startSandboxSetup, startWslSetup } from './SandboxSetup';
import { useDialog } from './useDialog';
import { DialogClose } from './DialogShell';

interface Props {
  view: SandboxSetupView;
  onView: (v: SandboxSetupView) => void;
  /** Not now, or Install: this browser is not asked again (Settings → Advanced → Sandboxes still offers it). */
  onAnswered: () => void;
  /** Closed (Escape, ×, outside, or Close once it is done): asked again on the next page load unless answered. */
  onClose: () => void;
}

/**
 * Asks, as New chat opens while the sandboxes lack something here (or Windows desktop runs outside
 * WSL2), to set it up: strongly recommended, since the agents whose sandbox lacks it run no command
 * below full access. The setup runs in the dialog, its progress shown as in Settings.
 */
export function SandboxSetupDialog({ view, onView, onAnswered, onClose }: Props) {
  const t = useT();
  const d = t.sandboxSetup.dialog;
  const dialog = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [started, setStarted] = useState(false);
  const [migrateData, setMigrateData] = useState(true);
  useDialog(dialog, onClose);

  const wslMode = !view.needs.length && Boolean(view.wsl);
  const wslAction = view.wsl?.action;

  const install = async () => {
    onAnswered();
    setStarted(true);
    setError(wslMode ? await startWslSetup(wslCanMigrate(view) && migrateData, onView) : await startSandboxSetup(onView));
  };
  const ended = started && !setupRunning(view);
  // Nothing missing any more (or WSL2 is now active): the dialog says so, not why to install.
  const done = !view.needs.length && (!view.wsl || view.wsl.runtime === 'wsl');
  const canAct = wslMode ? wslActionable(view) && Boolean(wslAction) : canInstall(view);
  const primaryLabel = wslMode && wslAction ? t.sandboxSetup.wsl.action[wslAction] : d.install;

  return createPortal(
    <div className="modal-scrim" onClick={onClose}>
      <div
        ref={dialog}
        className="modal update-dialog sandbox-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sandbox-setup-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head">
          <h2 id="sandbox-setup-title">{wslMode ? d.wslTitle : d.title}</h2>
          <DialogClose onClick={onClose} />
        </header>
        {done ? (
          <p role="status">
            {view.wsl?.runtime === 'wsl'
              ? t.sandboxSetup.wsl.runningInWsl
              : view.job?.state === 'success'
                ? t.sandboxSetup.done
                : t.sandboxSetup.allSet}
          </p>
        ) : (
          <>
            <p>{wslMode ? d.wslBody : d.body}</p>
            <SandboxSetupBody view={view} onView={onView} migrateData={migrateData} onMigrateChange={setMigrateData} />
          </>
        )}
        {error && (
          <p className="small warn-text" role="alert">
            {error}
          </p>
        )}
        <footer className="update-foot">
          <span className="update-buttons">
            {ended || setupRunning(view) || view.wsl?.phase === 'reboot-required' ? (
              <button type="button" className="ghost" onClick={onClose}>
                {d.close}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    onAnswered();
                    onClose();
                  }}
                >
                  {d.later}
                </button>
                {canAct && (
                  <button type="button" className={wslMode ? 'primary sandbox-wsl-action' : 'primary'} onClick={() => void install()}>
                    {primaryLabel}
                  </button>
                )}
              </>
            )}
          </span>
        </footer>
        {!done && <p className="muted small">{d.laterHint}</p>}
      </div>
    </div>,
    document.body,
  );
}
