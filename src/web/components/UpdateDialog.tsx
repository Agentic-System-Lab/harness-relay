import { useState } from 'react';
import { useT } from '../i18n';
import { DialogShell } from './DialogShell';

interface Props {
  version: string;
  current: string;
  /** Where what changed since the running version is read (GitHub's comparison of the two versions). */
  changes: string;
  /** Members are at work in some conversation: the update waits for them (the app does). */
  busy: boolean;
  /** Has the desktop app update (it asks the user first, in its own dialog). */
  onUpdate: () => Promise<void>;
  /** Later: this version is not offered again with a dialog (Settings still offers it). */
  onLater: () => void;
  /** Closed otherwise (Escape, Close, outside): not offered again while the page is open, but next time. */
  onClose: () => void;
}

/**
 * Offers a newer version of the desktop app, once per version, in the app's own window (src/web/update.ts,
 * `shouldOffer`). The tray menu offers it as before. No fields: the focus is on its main button.
 */
export function UpdateDialog({ version, current, changes, busy, onUpdate, onLater, onClose }: Props) {
  const t = useT();
  const u = t.update;
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState('');

  const update = async () => {
    setUpdating(true);
    setError('');
    try {
      await onUpdate();
    } catch (err) {
      setError((err as Error).message);
      setUpdating(false);
    }
  };

  // Escape may be a reflex: it closes the dialog for now, without dismissing the version for good (Later does).
  return (
    <DialogShell
      title={u.title}
      portal
      className="version-update"
      onClose={onClose}
      footer={() => (
        <>
          <button type="button" className="ghost" onClick={onLater}>
            {u.later}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={updating} onClick={() => void update()} data-autofocus>
            {u.update}
          </button>
        </>
      )}
    >
      <p className="relay-dialog-intro">{u.body(version, current)}</p>
      <p className="update-wait">{busy ? u.busy : u.idle}</p>
      {error && (
        <p className="small warn-text" role="alert">
          {error}
        </p>
      )}
      <p className="muted small">
        {u.laterHint}{' '}
        <a href={changes} target="_blank" rel="noopener noreferrer">
          {u.whatChanged}
        </a>
      </p>
    </DialogShell>
  );
}
