import { useEffect, useState } from 'react';
import type { MeetingView } from '../../shared/types';
import { formatMeetingTime, segmentSpeakerLabel } from '../../shared/meeting';
import { useI18n } from '../i18n';
import { meetingManager } from '../meetingManager';

interface Props {
  meeting: MeetingView;
  panelOpen: boolean;
  onOpenPanel: () => void;
  onPauseToggle: () => void;
  onRequestSummarize: () => void;
}

/**
 * Compact meeting status card rendered in the chat stream: keeps the conversation readable while
 * live transcript, personal scratch notes and capture controls live in the right-hand side panel.
 */
export function MeetingCard({ meeting, panelOpen, onOpenPanel, onPauseToggle, onRequestSummarize }: Props) {
  const { t, lang } = useI18n();
  const m = t.meeting;
  const [nowTick, setNowTick] = useState(0);

  useEffect(() => {
    if (meeting.status !== 'recording') return;
    const id = window.setInterval(() => setNowTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [meeting.status]);

  void nowTick;
  const elapsedMs = meetingManager.isCapturing(meeting.conversationId)
    ? meetingManager.currentElapsedMs(meeting.elapsedMs)
    : meeting.elapsedMs;
  const lastSeg = [...meeting.segments].reverse().find((s) => !s.gap);
  const title = meeting.title || m.defaultTitle;

  return (
    <section className="meeting-chat-card" aria-label={m.panelTitle}>
      <div className="meeting-chat-card-head">
        <div className="meeting-chat-card-title">
          <span className={`meeting-dot ${meeting.status}`} aria-hidden="true" />
          <span>
            {title} · {m.status[meeting.status]}
          </span>
        </div>
        {meeting.status !== 'prep' && <span className="meeting-chat-card-clock">{formatMeetingTime(elapsedMs)}</span>}
      </div>

      {meeting.status === 'prep' ? (
        <p className="muted small" style={{ margin: 0 }}>
          {m.prepLead}
        </p>
      ) : (
        <>
          <div className="muted small">{m.cardStats(meeting.segmentCount, meeting.starredCount, Boolean(meeting.notes.trim()))}</div>
          {lastSeg && (
            <div className="meeting-chat-card-snippet">
              <strong>{segmentSpeakerLabel(lastSeg, lang)}</strong> ({formatMeetingTime(lastSeg.startMs)}): {lastSeg.text}
            </div>
          )}
        </>
      )}

      <div className="meeting-chat-card-actions">
        <button type="button" className="ghost small-button" onClick={onOpenPanel}>
          {panelOpen ? m.viewPanel : m.openPanel}
        </button>
        {(meeting.status === 'recording' || meeting.status === 'paused') && (
          <>
            <button type="button" className="ghost small-button" onClick={onPauseToggle}>
              {meeting.status === 'recording' ? m.pause : m.resume}
            </button>
            <button type="button" className="primary small-button" onClick={onRequestSummarize}>
              {m.endAndSummarize}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
