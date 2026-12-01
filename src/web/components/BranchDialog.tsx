import { useEffect, useId, useRef, useState } from 'react';
import type { BranchPoint, ConversationBranchKind } from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { DialogShell } from './DialogShell';
import '../taskBoard.css';
import { BranchIcon, PlusIcon } from './icons';
import { Loading } from './Loading';

/**
 * A new conversation from one reply (design §11.1): up to which reply it takes, how (a topic of its own,
 * or a branch under this one), then Create conversation. Opened from a reply, or from the sidebar for
 * the conversation's latest one.
 */
export function BranchDialog({
  id,
  title,
  messageId,
  taskGroup,
  onCreated,
  onClose,
}: {
  id: string;
  title: string;
  messageId?: string;
  /** The task group the chat is a thread of: a branch below it joins it, a new topic does not (said before it is made). */
  taskGroup?: string;
  onCreated: (id: string) => void;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const s = t.branchDialog;
  const choice = useId();
  const choices = useRef<HTMLFieldSetElement>(null);
  const [point, setPoint] = useState<BranchPoint | null>();
  const [kind, setKind] = useState<ConversationBranchKind>('topic');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const creating = useRef(false);

  useEffect(() => {
    let current = true;
    api.branchPoint(id, messageId).then(
      (reply) => {
        if (current) setPoint(reply);
      },
      (e: Error) => {
        if (current) setError(e.message);
      },
    );
    return () => {
      current = false;
    };
  }, [id, messageId]);
  // The choices come once the reply is found: the focus goes to the one picked, unless the user moved it.
  useEffect(() => {
    if (!point) return;
    const box = choices.current;
    const dialog = box?.closest<HTMLElement>('[role="dialog"]');
    if (box && dialog && document.activeElement === dialog) box.querySelector<HTMLInputElement>('input:checked')?.focus();
  }, [point]);

  const create = async () => {
    if (!point || creating.current) return;
    const sourceRoute = window.location.hash;
    creating.current = true;
    setBusy(true);
    setError('');
    try {
      const chat = await api.branch(id, point.id, kind);
      if (choices.current?.isConnected && sourceRoute === window.location.hash) onCreated(chat.id);
    } catch (e) {
      creating.current = false;
      setBusy(false);
      setError((e as Error).message);
    }
  };

  return (
    <DialogShell
      title={s.title}
      portal
      className="branch-dialog"
      closeDisabled={busy}
      onClose={onClose}
      footer={(close) => (
        <>
          <button type="button" className="ghost" disabled={busy} onClick={close}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={!point || busy} onClick={() => void create()}>
            {busy ? s.copying : s.create}
          </button>
        </>
      )}
    >
      <p className="relay-dialog-intro">{s.intro}</p>
      {point && (
        <div className="branch-point">
          <span className="small muted">
            {s.through} · <span className="branch-origin">{title}</span> ·{' '}
            <time dateTime={new Date(point.createdAt).toISOString()}>{new Date(point.createdAt).toLocaleString(lang)}</time>
          </span>
          {point.excerpt && <p>{point.excerpt}</p>}
        </div>
      )}
      <fieldset ref={choices} className="choice-cards branch-choices" disabled={!point || busy} hidden={!point}>
        <legend className="visually-hidden">{s.kind}</legend>
        <label className="choice-card">
          <input type="radio" name={choice} checked={kind === 'topic'} onChange={() => setKind('topic')} />
          <PlusIcon size={18} />
          <span className="choice-card-text">
            <strong>{s.topic}</strong>
            <small>{s.topicHint}</small>
          </span>
        </label>
        <label className="choice-card">
          <input type="radio" name={choice} checked={kind === 'child'} onChange={() => setKind('child')} />
          <BranchIcon size={18} />
          <span className="choice-card-text">
            <strong>{s.child}</strong>
            <small>{s.childHint}</small>
          </span>
        </label>
      </fieldset>
      {point && taskGroup && (
        <p className="task-dialog-risk" role="note">
          {kind === 'child' ? t.taskGroup.branchJoins(taskGroup) : t.taskGroup.topicStaysOut(taskGroup)}
        </p>
      )}
      {!point && !error && (point === null ? <p role="status">{s.noReply}</p> : <Loading />)}
      {/* Said on the main button too: here for a screen reader. */}
      {busy && (
        <p role="status" className="visually-hidden">
          {s.copying}
        </p>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
    </DialogShell>
  );
}
