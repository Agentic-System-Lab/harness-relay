import { useEffect, useState } from 'react';
import { formatMeetingTime } from '../../shared/meeting';
import { useT } from '../i18n';
import { meetingManager, type MeetingClientSnapshot } from '../meetingManager';
import '../meetings.css';

interface Props {
  /** Current conversation ID when viewing a chat; hidden while viewing the recording chat itself. */
  currentChatId?: string;
  /** Live conversation IDs when loaded; clears a stale active strip if its conversation was deleted elsewhere. */
  existingChatIds?: Set<string>;
  onReturn: (convId: string) => void;
  onFinishAndReturn: (convId: string) => void;
}

/**
 * Neutral cross-chat recording status bar pinned to the top of the main view whenever a meeting is
 * recording or paused in another conversation, so the user never loses track of live capture.
 */
export function GlobalMeetingStrip({ currentChatId, existingChatIds, onReturn, onFinishAndReturn }: Props) {
  const t = useT();
  const m = t.meeting;
  const [snap, setSnap] = useState<MeetingClientSnapshot>(() => meetingManager.getSnapshot());
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void meetingManager.refreshActive();
    // Ignore high-frequency audio-level ticks: GlobalMeetingStrip only renders active meeting state.
    const unsub = meetingManager.subscribe((next) => setSnap((prev) => (prev.active === next.active ? prev : next)));
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') void meetingManager.refreshActive();
    }, 10_000);
    return () => {
      unsub();
      clearInterval(poll);
    };
  }, []);

  const active = snap.active;
  const recording = active?.status === 'recording';

  useEffect(() => {
    if (active && existingChatIds && !existingChatIds.has(active.conversationId)) {
      void meetingManager.onConversationDeleted(active.conversationId);
    }
  }, [active, existingChatIds]);

  useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [recording]);

  void tick;
  if (!active || active.conversationId === currentChatId) return null;
  if (existingChatIds && !existingChatIds.has(active.conversationId)) return null;

  const elapsedMs = meetingManager.isCapturing(active.conversationId)
    ? meetingManager.currentElapsedMs(active.elapsedMs)
    : active.elapsedMs;
  const title = active.title || m.defaultTitle;

  const togglePause = async () => {
    setBusy(true);
    try {
      if (active.status === 'recording') {
        await meetingManager.pause(active.conversationId);
      } else {
        onReturn(active.conversationId);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="global-meeting-strip" role="status" aria-live="polite">
      <div className="global-meeting-left">
        <span className={`meeting-dot ${active.status}`} aria-hidden="true" />
        <span className="global-meeting-title">{active.status === 'recording' ? m.stripRecording(title) : m.stripPaused(title)}</span>
        <span className="global-meeting-clock">{formatMeetingTime(elapsedMs)}</span>
      </div>
      <div className="global-meeting-actions">
        <button type="button" className="ghost small-button" onClick={() => onReturn(active.conversationId)}>
          {m.stripBack}
        </button>
        {active.status === 'recording' && (
          <button type="button" className="ghost small-button" disabled={busy} onClick={() => void togglePause()}>
            {m.pause}
          </button>
        )}
        <button type="button" className="primary small-button" disabled={busy} onClick={() => onFinishAndReturn(active.conversationId)}>
          {m.endAndSummarize}
        </button>
      </div>
    </div>
  );
}
