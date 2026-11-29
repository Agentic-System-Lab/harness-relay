import { useEffect, useRef, useState } from 'react';
import type { PreviewDockerView } from '../../shared/types';
import { api } from '../api';
import { logTail } from '../clis';
import { useT } from '../i18n';
import { DialogShell } from './DialogShell';

export function PreviewDockerDialog({
  initial,
  onReady,
  onClose,
}: {
  initial: PreviewDockerView;
  onReady: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const p = t.appPreview;
  const [view, setView] = useState(initial);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [installError, setInstallError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const request = useRef<AbortController | null>(null);
  const ready = useRef(onReady);
  ready.current = onReady;

  useEffect(() => {
    if (starting) return;
    const controller = new AbortController();
    request.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const next = await api.previewDocker(controller.signal);
        if (controller.signal.aborted) return;
        setView(next);
        setError('');
        if (next.state === 'ready') {
          ready.current();
          return;
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setError((err as Error).message);
      }
      timer = setTimeout(() => void check(), 3000);
    };
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [starting, refresh]);

  const install = async () => {
    if (starting || !view.canInstall || view.state !== 'missing') return;
    request.current?.abort();
    setStarting(true);
    setError('');
    setInstallError('');
    try {
      setView(await api.installPreviewDocker());
    } catch (err) {
      setInstallError((err as Error).message);
    } finally {
      setStarting(false);
      setRefresh((n) => n + 1);
    }
  };
  const running = starting || view.job?.state === 'running';
  const failure = installError || error || view.job?.error;
  // The shared frame (design §10.1): what it needs, then Cancel on the left and the way to get it on the right.
  return (
    <DialogShell
      title={p.dockerTitle}
      portal
      className="docker-dialog"
      onClose={onClose}
      footer={(close) => (
        <>
          {/* Installing goes on once it is closed: Close then, not Cancel. */}
          {!running && (
            <button type="button" className="ghost" onClick={close}>
              {t.common.cancel}
            </button>
          )}
          <button type="button" className="ghost" disabled={starting} onClick={() => setRefresh((n) => n + 1)}>
            {t.apps.checkAgain}
          </button>
          {view.state === 'missing' && view.canInstall && !running && (
            <button type="button" className="primary relay-dialog-primary" data-autofocus onClick={() => void install()}>
              {p.dockerInstall}
            </button>
          )}
        </>
      )}
    >
      <p className="relay-dialog-intro">{view.state === 'missing' ? p.dockerMissing : p.dockerUnavailable}</p>
      {view.detail && <p className="muted small">{view.detail}</p>}
      {running && <p role="status">{p.dockerInstalling}</p>}
      {failure && <p role="alert">{failure}</p>}
      {view.job?.state === 'failed' && view.job.log && (
        <details className="sub">
          <summary>{t.apps.installLog}</summary>
          <pre className="cli-install-log">{logTail(view.job.log)}</pre>
        </details>
      )}
      {view.command && <pre className="cli-install-log">{view.command}</pre>}
      {view.help === 'linux-access' && (
        <a href="https://docs.docker.com/engine/security/rootless/" target="_blank" rel="noreferrer">
          {p.dockerLinuxAccess}
        </a>
      )}
      {view.state === 'missing' && !running && !view.canInstall && (
        <a href="https://docs.docker.com/get-started/get-docker/" target="_blank" rel="noreferrer">
          {p.dockerGuide}
        </a>
      )}
    </DialogShell>
  );
}
