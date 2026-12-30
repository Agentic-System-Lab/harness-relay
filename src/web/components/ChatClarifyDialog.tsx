import { useEffect, useId, useRef, useState } from 'react';
import { CHAT_CLARIFY_LIMITS, type ChatClarifyState } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { DialogShell } from './DialogShell';
import { LogoSpinner } from './Logo';

interface Props {
  convId: string;
  clarify: ChatClarifyState;
  onUpdated: () => void;
  onClose: () => void;
}

/**
 * Modal for reviewing and editing a standalone chat's synthesized specification brief before
 * transitioning out of read-only clarification into Auto Team execution.
 */
export function ChatClarifyDialog({ convId, clarify, onUpdated, onClose }: Props) {
  const t = useT().chatClarify;
  const fieldId = useId();
  const [brief, setBrief] = useState(clarify.brief ?? '');
  const [regenerating, setRegenerating] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState(clarify.status === 'failed' ? (clarify.error ?? '') : '');
  const lastSyncedBriefRef = useRef<string | undefined>(clarify.brief);

  useEffect(() => {
    if (clarify.status === 'ready' && clarify.brief !== undefined && clarify.brief !== lastSyncedBriefRef.current) {
      lastSyncedBriefRef.current = clarify.brief;
      setBrief(clarify.brief);
      setError('');
    } else if (clarify.status === 'failed') {
      setError(clarify.error ?? t.barFailedTitle);
    }
  }, [clarify.status, clarify.brief, clarify.error, t.barFailedTitle]);

  const busy = regenerating || launching || clarify.status === 'synthesizing';
  const trimmed = brief.trim();
  const dirty = !launching && brief !== (clarify.brief ?? '');

  const regenerate = async () => {
    if (busy) return;
    setRegenerating(true);
    setError('');
    try {
      const updated = await api.synthesizeChatClarify(convId, true);
      if (updated.clarify?.brief !== undefined) {
        lastSyncedBriefRef.current = updated.clarify.brief;
        setBrief(updated.clarify.brief);
      }
      onUpdated();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRegenerating(false);
    }
  };

  const launch = async () => {
    if (busy || !trimmed) return;
    setLaunching(true);
    setError('');
    try {
      await api.launchChatClarify(convId, { brief: trimmed });
      onUpdated();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLaunching(false);
    }
  };

  return (
    <DialogShell
      title={t.dialogTitle}
      wide
      portal
      dirty={dirty}
      closeDisabled={launching}
      onClose={onClose}
      className="chat-clarify-dialog"
      footer={(close) => (
        <div className="chat-clarify-dialog-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => void regenerate()}>
            {regenerating ? <LogoSpinner size={14} /> : t.regenerate}
          </button>
          <div className="chat-clarify-dialog-end">
            <button type="button" className="ghost" disabled={launching} onClick={close}>
              {t.cancel}
            </button>
            <button type="button" className="primary" disabled={busy || !trimmed} onClick={() => void launch()}>
              {launching ? <LogoSpinner size={14} /> : t.launch}
            </button>
          </div>
        </div>
      )}
    >
      <div className="chat-clarify-dialog-body">
        <p className="muted small">{t.dialogIntro}</p>
        {clarify.summary && clarify.status === 'ready' && <p className="chat-clarify-summary">{clarify.summary}</p>}
        {error && (
          <p className="error-line" role="alert">
            {error}
          </p>
        )}
        <label className="chat-clarify-field" htmlFor={fieldId}>
          <span>{t.briefLabel}</span>
          <textarea
            id={fieldId}
            data-autofocus
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            maxLength={CHAT_CLARIFY_LIMITS.briefChars}
            rows={10}
            placeholder={t.briefPlaceholder}
            disabled={busy}
          />
        </label>
      </div>
    </DialogShell>
  );
}
