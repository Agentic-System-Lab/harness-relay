import { useEffect } from 'react';
import type { Provider } from '../../shared/types';
import { useT } from '../i18n';
import { ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot } from '../useTts';
import { providerColor } from '../util';
import { PauseIcon, PlayIcon, SkipBackIcon, SkipForwardIcon } from './icons';
import { LogoSpinner } from './Logo';
import '../tts.css';

interface Props {
  currentChatId?: string;
  existingChatIds?: Set<string>;
  onGoToMessage?: (convId: string, messageId?: string) => void;
  embedded?: boolean;
  /** Suppresses the strip while another embedded strip owns playback for this source prefix (e.g. `lead-ask:`). */
  suppressSourcePrefix?: string;
}

/**
 * Neutral cross-chat voice-output playback strip pinned beside GlobalMeetingStrip whenever
 * Harness Relay is reading aloud or paused, so users can control playback from any view.
 * Also supports `embedded` mode inside modal dialogs (such as Ask the Lead Member) so controls
 * stay directly reachable while the dialog scrim covers the app chrome.
 */
export function TtsPlaybackStrip({ currentChatId, existingChatIds, onGoToMessage, embedded = false, suppressSourcePrefix }: Props) {
  const t = useT();
  const s = t.tts.strip;
  const snap = useTtsSnapshot();

  useEffect(() => {
    const convId = snap.current?.conversationId;
    if (convId && existingChatIds && !existingChatIds.has(convId)) {
      ttsPlayer.onConversationDeleted(convId);
    }
  }, [snap.current?.conversationId, existingChatIds]);

  if (snap.state === 'idle' || !snap.current) return null;
  if (suppressSourcePrefix && snap.current.sourceId.startsWith(suppressSourcePrefix)) return null;

  const cur = snap.current;
  const speakerColor = cur.provider ? providerColor(cur.provider as Provider) : undefined;
  const loading = snap.state === 'loading';
  const playing = snap.state === 'playing';
  const errored = snap.state === 'error';
  const canPrev = snap.historyLength > 0 || cur.chunkIndex > 0;
  const canNext = snap.queueLength > 0;
  const showJump = Boolean(!embedded && onGoToMessage && cur.conversationId && (cur.conversationId !== currentChatId || cur.messageId));

  return (
    <div className={`tts-playback-strip${embedded ? ' embedded' : ''}`} role="region" aria-label={s.label}>
      <div className="tts-strip-main">
        {loading ? (
          <LogoSpinner size={14} />
        ) : (
          <span
            className={`tts-strip-dot ${snap.state}`}
            style={speakerColor && !errored ? { background: speakerColor } : undefined}
            aria-hidden="true"
          />
        )}
        <div className="tts-strip-copy">
          <span className="tts-strip-speaker" style={speakerColor ? { color: speakerColor } : undefined}>
            {cur.speakerName}
          </span>
          {errored && snap.error ? (
            <span className="tts-strip-error">{snap.error}</span>
          ) : loading ? (
            <span className="tts-strip-preview">{s.loading}</span>
          ) : (
            <span className="tts-strip-preview" title={cur.previewText}>
              {cur.previewText}
            </span>
          )}
        </div>
        {snap.queueLength > 0 && <span className="tts-strip-meta">{s.queueMore(snap.queueLength)}</span>}
      </div>

      <div className="tts-strip-controls">
        {(canPrev || canNext) && (
          <button
            type="button"
            className="tts-strip-icon-btn"
            aria-label={s.prev}
            title={s.prev}
            disabled={!canPrev}
            onClick={() => ttsPlayer.prev()}
          >
            <SkipBackIcon size={15} />
          </button>
        )}

        <button
          type="button"
          className="tts-strip-icon-btn"
          aria-label={errored ? s.retry : playing || loading ? s.pause : s.resume}
          title={errored ? s.retry : playing || loading ? s.pause : s.resume}
          onClick={() => ttsPlayer.togglePause()}
        >
          {playing || loading ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
        </button>

        {(canPrev || canNext) && (
          <button
            type="button"
            className="tts-strip-icon-btn"
            aria-label={s.next}
            title={s.next}
            disabled={!canNext}
            onClick={() => ttsPlayer.next()}
          >
            <SkipForwardIcon size={15} />
          </button>
        )}

        <button
          type="button"
          className="ghost small-button tts-strip-chip"
          title={s.rateTitle}
          aria-label={`${s.rateTitle}: ${s.rate(snap.rate)}`}
          onClick={() => ttsPlayer.cycleRate()}
        >
          {s.rate(snap.rate)}
        </button>

        {cur.hasSourceMessage && (
          <button type="button" className="ghost small-button tts-strip-chip" title={s.depthTitle} onClick={() => ttsPlayer.toggleDepth()}>
            {snap.depth === 'focus' ? s.depthFocus : s.depthFull}
          </button>
        )}

        {showJump && cur.conversationId && onGoToMessage && (
          <button
            type="button"
            className="ghost small-button tts-strip-chip"
            onClick={() => onGoToMessage(cur.conversationId!, cur.messageId)}
          >
            {s.goToMessage}
          </button>
        )}

        <button type="button" className="ghost small-button tts-strip-chip" onClick={() => ttsPlayer.stop()}>
          {s.close}
        </button>
      </div>
    </div>
  );
}
