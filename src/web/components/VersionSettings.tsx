import { useState } from 'react';
import type { UpdateStatus } from '../../shared/types';
import { sectionId } from '../route';
import { useI18n } from '../i18n';
import { isAppWindow, updateLine } from '../update';
import { SectionTitle } from './SectionTitle';

interface Props {
  /** undefined until the server answered. */
  status?: UpdateStatus;
  /** Has the desktop app update (it asks the user first, in its own dialog). */
  onUpdate: () => Promise<void>;
  /** Has the desktop app roll back to the previous version (it asks the user first, in its own dialog). */
  onRollback?: () => Promise<void>;
}

/**
 * The Version card in Settings: this version, the desktop app's updates (a newer version to update to,
 * one under way, or when it last checked), and rolling back to the previous version kept from the last
 * update. "Check again" at the top of the page checks GitHub now.
 */
export function VersionCard({ status, onUpdate, onRollback }: Props) {
  const { t, lang } = useI18n();
  const v = t.settings.version;
  const [asked, setAsked] = useState<string>();
  const [askedRollback, setAskedRollback] = useState<string>();
  /** Update or rollback was pressed and the server has not answered yet. */
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const line = status ? updateLine(status, t, lang) : undefined;
  const offer = status?.available && !status.progress ? status.available : undefined;
  const rollback = status?.rollback && !status.progress && onRollback ? status.rollback : undefined;

  const update = async () => {
    setError('');
    setAskedRollback(undefined);
    setBusy(true);
    try {
      await onUpdate();
      setAsked(offer?.version);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runRollback = async () => {
    if (!onRollback || !rollback) return;
    setError('');
    setAsked(undefined);
    setBusy(true);
    try {
      await onRollback();
      setAskedRollback(rollback.version);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" id={sectionId('version')}>
      <SectionTitle section="version">{v.title}</SectionTitle>
      <p className="version-current">
        <span className="muted small">{v.current}</span>
        <strong>{status?.current ?? '…'}</strong>
      </p>
      {line && (
        <div className="version-update">
          <span className={`small version-${line.tone}`} role="status">
            {line.text}
          </span>
          {offer && (
            <>
              <button type="button" className="primary small-button" disabled={busy} onClick={() => void update()}>
                {v.update}
              </button>
              <a className="small" href={offer.changes} target="_blank" rel="noopener noreferrer">
                {v.whatChanged}
              </a>
            </>
          )}
          {!offer && status?.updateBlockedByLicense && (
            <>
              <a className="small" href="#/settings/plan">
                {v.managePlan}
              </a>
              <a className="small" href={status.updateBlockedByLicense.changes} target="_blank" rel="noopener noreferrer">
                {v.whatChanged}
              </a>
            </>
          )}
        </div>
      )}
      {offer && asked === offer.version && (
        <p className="muted small">{isAppWindow(navigator.userAgent) ? v.confirmHere : v.confirmThere}</p>
      )}
      {rollback && (
        <div className="version-rollback">
          <span className="muted small">
            {v.rollbackLabel(rollback.version)}
            {!rollback.offline ? v.rollbackOnlineNote : ''}
            {rollback.schemaChanged ? v.rollbackSchemaNote : ''}
          </span>
          <button type="button" className="ghost small-button" disabled={busy} onClick={() => void runRollback()}>
            {v.rollbackButton(rollback.version)}
          </button>
        </div>
      )}
      {rollback && askedRollback === rollback.version && (
        <p className="muted small">{isAppWindow(navigator.userAgent) ? v.confirmRollbackHere : v.confirmRollbackThere}</p>
      )}
      {error && (
        <p className="small warn-text" role="alert">
          {error}
        </p>
      )}
      {status?.updates && <p className="muted small">{v.hint}</p>}
    </section>
  );
}
