import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { ComputerSettingsView } from '../../shared/types';
import { api } from '../api';
import { logTail } from '../clis';
import { cuaRollback, cuaUpdate } from '../computer';
import { useT } from '../i18n';
import { AppDependencyInstall, DownloadProgress } from './AppDependencyInstall';
import { AppRow } from './AppRow';

/**
 * Settings → Common apps → Computer (Cua): installing Cua on its own (Harness Relay's copy, or the user's
 * own when new enough), updating Harness Relay's copy when an older Harness Relay installed it (its
 * computers on turned off first, asked), rolling back to the copy an update replaced, then its desktop image (downloaded by itself once Cua is installed here, with its
 * progress; a button for a Cua installed before, or a download that failed), whether this computer can run
 * its Linux desktops (`cua runtime doctor`, on the user's click: it takes seconds), the chats' computers to
 * delete, and which CLIs' agents get the tools.
 */
export function ComputerSettings({ access }: { access: ReactNode }) {
  const t = useT();
  const r = t.apps.computerRow;
  const [view, setView] = useState<ComputerSettingsView>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string>();
  // Removed (or not completely) is said only in the page that asked: a later visit shows the row as it is.
  const [removedHere, setRemovedHere] = useState(false);
  // So is how a rollback ended.
  const [rolledBackHere, setRolledBackHere] = useState(false);

  const load = useCallback(async (check = false) => {
    try {
      setView(await api.computerSettings(check));
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const check = async () => {
    setChecking(true);
    await load(true);
    setChecking(false);
  };
  // While Cua is being removed, its steps as they go; while it is updated, the row as it changes (its computers
  // turned off), until the update ended.
  const uninstalling = view?.removal?.state === 'running';
  const updating = Boolean(view?.updating);
  useEffect(() => {
    if (!updating) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [updating, load]);
  useEffect(() => {
    if (!uninstalling) return;
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [uninstalling, load]);
  // While its desktop image downloads, how far it is: the download alone (the computers are not listed for
  // it), one request at a time; the whole row again once it ended.
  const downloading = view?.image?.job?.state === 'running';
  useEffect(() => {
    if (!downloading) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const { image } = await api.computerImage();
        if (stopped) return;
        if (image?.job?.state === 'running') {
          setView((v) => (v ? { ...v, image } : v));
          timer = setTimeout(() => void poll(), 1500);
        } else void load();
      } catch {
        if (!stopped) timer = setTimeout(() => void poll(), 3000);
      }
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [downloading, load]);
  const downloadImage = async () => {
    try {
      setView(await api.downloadComputerImage());
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const cancelImage = async () => {
    try {
      await api.cancelComputerImage();
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const removeCua = async () => {
    if (!confirm(r.confirmRemoveCua(view?.computers.length ?? 0))) return;
    try {
      setRemovedHere(true);
      setView(await api.removeCua());
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const remove = async (name: string, folder: string) => {
    if (!confirm(r.confirmRemove(folder))) return;
    setRemoving(name);
    try {
      await api.deleteComputerNamed(name);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRemoving(undefined);
    }
  };

  // The copy an update replaced, kept: Roll back puts it back in place of Harness Relay's own, once the user said
  // yes (the computers on asked about as they are now).
  const rollback = cuaRollback(view);
  const rollingBack = view?.rollback?.state === 'running';
  const rollBack = async () => {
    try {
      const now = await api.computerSettings(false);
      setView(now);
      const { offered, version, on } = cuaRollback(now);
      if (!offered || !version || !now.cua || !confirm(r.confirmRollback(version, now.cua.version, on))) return;
      const started = await api.rollbackCua();
      setRolledBackHere(true);
      setView(started);
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  // Harness Relay's own cua, older than the version it installs now (or too old): Update installs that one over
  // it, once the user said yes to turning off the computers that are on.
  const { offered: updatable } = cuaUpdate(view);
  const about = [view && (!view.cua || updatable) ? r.installs(view.installs) : '', view && !view.direct ? r.where : '']
    .filter(Boolean)
    .join(t.filesEdit.sentenceGap);
  // Asked with the computers on as they are now, not as when the row was loaded.
  const confirmUpdate = async () => {
    const now = await api.computerSettings(false);
    setView(now);
    const { on } = cuaUpdate(now);
    return !on || confirm(r.confirmUpdate(on));
  };

  return (
    <AppRow
      item="computer"
      name={r.name}
      description={t.apps.details.computer}
      label={view?.cua ? t.apps.manage : t.apps.options}
      status={view?.cua ? r.version(view.cua.version, view.cua.own) : undefined}
    >
      {view?.cua && !view.cua.own && <p className="small muted">{r.theirs(view.cua.path)}</p>}
      {view?.tooOld && (
        <p className="small">
          {view.tooOld.own
            ? r.ownTooOld(view.tooOld.version ?? '', view.installs)
            : r.tooOld(view.tooOld.version ?? '', view.tooOld.path, view.installs)}
        </p>
      )}
      {view?.cua?.outdated && <p className="small">{r.outdated(view.cua.version, view.installs)}</p>}
      {/* Each folder's computer, said only once the view tells it is not the one beside Harness Relay. */}
      {about && <p className="small muted">{about}</p>}
      {view && (!view.cua || updatable) && !rollingBack && (
        <AppDependencyInstall
          name="cua"
          onReady={() => load()}
          checkAgain={false}
          onStarted={() => void load()}
          {...(updatable ? { label: r.update(view.installs), confirm: confirmUpdate } : {})}
        />
      )}
      {(rollback.offered || (view?.rollback && (rollingBack || rolledBackHere))) && (
        <div className="computer-rollback">
          {rollback.offered && (
            <>
              <p className="small muted">{r.previousKept(rollback.version!)}</p>
              <button type="button" className="ghost small-button" onClick={() => void rollBack()}>
                {r.rollback(rollback.version!)}
              </button>
            </>
          )}
          {view?.rollback && (rollingBack || rolledBackHere) && (
            <>
              <p className={view.rollback.state === 'failed' ? 'error-line' : 'small'} role="status">
                {view.rollback.state === 'running'
                  ? r.rollingBack
                  : view.rollback.state === 'success'
                    ? r.rolledBack(view.cua?.version ?? '')
                    : `${r.rollbackFailed} ${view.rollback.error ?? ''}`}
              </p>
              {view.rollback.state === 'failed' && view.rollback.log && (
                <details className="sub">
                  <summary>{t.apps.installLog}</summary>
                  <pre className="cli-install-log">{logTail(view.rollback.log)}</pre>
                </details>
              )}
            </>
          )}
        </div>
      )}
      {view?.cua && view.image && !uninstalling && !updating && (
        <ComputerImage image={view.image} onDownload={() => void downloadImage()} onCancel={() => void cancelImage()} />
      )}
      {view?.direct && (
        // The computer beside Harness Relay (RELAY_COMPUTER): every chat's, which Compose starts and stops.
        <div className="computer-list">
          <h5>{r.direct.title}</h5>
          <p className="small muted" dir="auto">
            {r.direct.about(view.direct.address)}
          </p>
          {/* Harness Relay's connection to it, once there is one: "not connected" beside its check's "answers" would read as a fault. */}
          {view.direct.status !== 'off' && <p className="small muted">{t.computer.direct.status[view.direct.status]}</p>}
        </div>
      )}
      {view?.cua && !updating && (
        <div className="computer-runtime">
          <button type="button" className="ghost small-button" disabled={checking} onClick={() => void check()}>
            {checking ? r.checking : view.direct ? r.direct.check : r.check}
          </button>
          {view.runtime && (
            <p className={`small ${view.runtime.ready ? 'muted' : 'error-line'}`} role="status">
              {view.direct
                ? view.runtime.ready
                  ? r.direct.ready(view.runtime.detail)
                  : view.runtime.detail
                : view.runtime.ready
                  ? r.ready(view.runtime.detail)
                  : r.notReady(view.runtime.detail)}
            </p>
          )}
        </div>
      )}
      {view?.removal && (uninstalling || removedHere) && (
        <div className="computer-removal" role="status">
          <p className={view.removal.state === 'failed' ? 'error-line' : 'small'}>
            {view.removal.state === 'running'
              ? r.removing
              : view.removal.state === 'success'
                ? r.removed
                : `${r.removalFailed} ${view.removal.error ?? ''}`}
          </p>
        </div>
      )}
      {(view?.cua || view?.tooOld?.own || view?.computers.length) && !uninstalling && !updating ? (
        <button type="button" className="ghost small-button approval-deny" onClick={() => void removeCua()}>
          {r.removeCua}
        </button>
      ) : null}
      {view?.cua && !view.direct && (
        <div className="computer-list">
          <h5>{r.computers}</h5>
          {view.computers.length ? (
            <ul className="lib-list">
              {view.computers.map((x) => (
                <li key={x.name} className="lib-row">
                  <div>
                    <strong dir="auto">{x.folder ? folderName(x.folder) : r.noFolder}</strong>
                    {x.folder && (
                      <span className="small muted" dir="auto">
                        {x.folder}
                      </span>
                    )}
                    <span className="small muted">
                      {r.status[x.status]} · {r.chats(x.chats.length)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ghost small-button"
                    disabled={removing === x.name || updating}
                    aria-label={r.removeLabel(x.folder ?? x.name)}
                    onClick={() => void remove(x.name, x.folder ?? x.name)}
                  >
                    {r.remove}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="small muted">{r.none}</p>
          )}
        </div>
      )}
      {access}
      {error && (
        <p role="alert" className="error-line">
          {error}
        </p>
      )}
    </AppRow>
  );
}

/**
 * The desktop image computers are made from: its download as it goes (bytes once Docker's pull says, else
 * that it is being prepared), downloaded, or a button to download it (again, after a failure: why, and its log).
 */
function ComputerImage({
  image,
  onDownload,
  onCancel,
}: {
  image: NonNullable<ComputerSettingsView['image']>;
  onDownload: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const r = t.apps.computerRow;
  const job = image.job;
  const failed = job?.state === 'failed';
  return (
    <div className="computer-image">
      <h5>{r.image}</h5>
      {job?.state === 'running' ? (
        <>
          <p className="small">{r.imageDownloading}</p>
          {job.progress ? (
            <DownloadProgress done={job.progress.done} total={job.progress.total} />
          ) : (
            <p className="small muted" role="status">
              {r.imagePreparing}
            </p>
          )}
          <button type="button" className="ghost small-button" onClick={onCancel}>
            {t.common.cancel}
          </button>
        </>
      ) : image.downloadedAt ? (
        <p className="small muted" role="status">
          {r.imageReady}
        </p>
      ) : (
        <>
          {failed && (
            <p className="error-line" role="alert">
              {job.error || r.imageFailed}
            </p>
          )}
          {failed && job.log && (
            <details className="sub">
              <summary>{t.apps.installLog}</summary>
              <pre className="cli-install-log">{logTail(job.log)}</pre>
            </details>
          )}
          <p className="small muted">{r.imageMissing}</p>
          <button type="button" className="ghost small-button" onClick={onDownload}>
            {failed ? r.imageRetry : r.imageDownload}
          </button>
        </>
      )}
    </div>
  );
}

/** A folder's last part, as a list names it. */
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
