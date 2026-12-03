import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  levelSettings,
  type Conversation,
  type MeetingSegment,
  type MeetingSummaryRunner,
  type MeetingSummaryTemplate,
  type MeetingView,
} from '../../shared/types';
import { formatMeetingTime, meetingNoticeText, segmentLooksActionable, segmentSpeakerLabel } from '../../shared/meeting';
import { api } from '../api';
import { useI18n } from '../i18n';
import { detectCaptureEnvironment } from '../meetingCapture';
import { meetingManager, type MeetingClientSnapshot } from '../meetingManager';
import { settingsHref } from '../route';
import { useVoiceStatus } from '../useVoice';
import { DialogClose } from './DialogShell';
import { MeetingIcon, MoreIcon } from './icons';
import { MenuButton } from './MenuButton';
import { PanelDivider } from './PanelDivider';
import { useDialog } from './useDialog';
import { JobProgress } from './VoiceInput';
import '../meetings.css';

interface Props {
  conv: Conversation;
  meeting: MeetingView | null;
  onMeeting: (m: MeetingView) => void;
  /** Jump to and flash a specific transcript segment (triggered by clicking `[MM:SS]` in a summary). */
  jumpTarget?: { ms: number; token: number };
  /** Open the summary confirmation modal immediately (e.g. triggered from MeetingCard or GlobalMeetingStrip). */
  openSummaryToken?: number;
  onClose: () => void;
  onResize?: (width: number | undefined, final: boolean) => void;
  onAskTeam: (draft: string, frameFile?: File) => void;
  onAttachFrame: (frameFile: File) => void;
  onError: (message: string) => void;
}

type PanelTab = 'transcript' | 'notes' | 'context';

export function MeetingPanel({
  conv,
  meeting,
  onMeeting,
  jumpTarget,
  openSummaryToken,
  onClose,
  onResize,
  onAskTeam,
  onAttachFrame,
  onError,
}: Props) {
  const { t, lang } = useI18n();
  const m = t.meeting;
  const panelRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const env = useMemo(() => detectCaptureEnvironment(), []);
  const { status: voiceStatus, setStatus: setVoiceStatus } = useVoiceStatus();

  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 1100px)').matches);
  useEffect(() => {
    const media = matchMedia('(max-width: 1100px)');
    const changed = () => setNarrow(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  useDialog(panelRef, onClose, narrow);

  const [snap, setSnap] = useState<MeetingClientSnapshot>(() => meetingManager.getSnapshot());
  useEffect(() => meetingManager.subscribe(setSnap), []);

  // Capture source toggles (preserved across remounts during an active/paused meeting)
  const initialCapture = meetingManager.captureOptions(conv.id);
  const [useSystemAudio, setUseSystemAudio] = useState(() =>
    initialCapture
      ? initialCapture.systemAudio
      : meeting
        ? meeting.audioMode !== 'mic-only' && env.canCaptureSystemAudio
        : env.canCaptureSystemAudio,
  );
  const [useMic, setUseMic] = useState(() => (initialCapture ? initialCapture.mic : meeting ? meeting.audioMode !== 'system-only' : true));
  const [captureScreen, setCaptureScreen] = useState(() =>
    initialCapture ? initialCapture.captureScreen : Boolean(meeting?.captureScreen),
  );

  const [tab, setTab] = useState<PanelTab>('transcript');
  const [search, setSearch] = useState('');
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [frameFeedback, setFrameFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [tick, setTick] = useState(0);
  const [flashSegId, setFlashSegId] = useState<string>();

  // Scratchpad & context local state with debounced persistence (flushed on unmount)
  const [notesDraft, setNotesDraft] = useState(meeting?.notes ?? '');
  const [notesState, setNotesState] = useState<'saved' | 'saving'>('saved');
  const notesTimer = useRef<number | undefined>(undefined);
  const pendingNotes = useRef<{ convId: string; text: string } | null>(null);
  const lastMeetingId = useRef<string | undefined>(meeting?.id);

  useEffect(() => {
    if (!meeting) return;
    if (lastMeetingId.current !== meeting.id) {
      lastMeetingId.current = meeting.id;
      setNotesDraft(meeting.notes);
    }
  }, [meeting]);

  useEffect(
    () => () => {
      if (notesTimer.current !== undefined) {
        clearTimeout(notesTimer.current);
        notesTimer.current = undefined;
      }
      const pending = pendingNotes.current;
      if (pending) {
        pendingNotes.current = null;
        void api.updateMeeting(pending.convId, { notes: pending.text }).catch(() => undefined);
      }
    },
    [],
  );

  // Modals
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [runner, setRunner] = useState<MeetingSummaryRunner>('team');
  const [template, setTemplate] = useState<MeetingSummaryTemplate>('onepage');
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [discardOpen, setDiscardOpen] = useState(false);

  const lastSummaryToken = useRef(openSummaryToken ?? 0);
  useEffect(() => {
    if (openSummaryToken && openSummaryToken !== lastSummaryToken.current) {
      lastSummaryToken.current = openSummaryToken;
      setSummaryOpen(true);
    }
  }, [openSummaryToken]);

  // Live timer tick
  useEffect(() => {
    if (meeting?.status !== 'recording') return;
    const id = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [meeting?.status]);
  void tick;

  // Escape closes any open modal dialog cleanly.
  useEffect(() => {
    if (!summaryOpen && !importOpen && !discardOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (discardOpen) setDiscardOpen(false);
      else if (importOpen) setImportOpen(false);
      else if (summaryOpen) setSummaryOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [summaryOpen, importOpen, discardOpen]);

  // Timestamp jump from chat summary (gated by jumpTarget.token so live segments never hijack tab/scroll)
  const lastJumpToken = useRef(0);
  useEffect(() => {
    if (!jumpTarget || jumpTarget.token === lastJumpToken.current || !meeting?.segments.length) return;
    lastJumpToken.current = jumpTarget.token;
    setTab('transcript');
    setSearch('');
    const target =
      meeting.segments.find((s) => !s.gap && s.startMs <= jumpTarget.ms && s.endMs >= jumpTarget.ms) ??
      meeting.segments.reduce<MeetingSegment | undefined>((best, cur) => {
        if (cur.gap) return best;
        if (!best) return cur;
        return Math.abs(cur.startMs - jumpTarget.ms) < Math.abs(best.startMs - jumpTarget.ms) ? cur : best;
      }, undefined);
    if (!target) return;
    setFlashSegId(target.id);
    requestAnimationFrame(() => {
      document.getElementById(`meeting-seg-${target.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    const timer = window.setTimeout(() => setFlashSegId(undefined), 1700);
    return () => clearTimeout(timer);
  }, [jumpTarget, meeting?.segments]);

  const status = meeting?.status ?? 'prep';
  const isPrep = status === 'prep';
  const elapsedMs =
    meeting && meetingManager.isCapturing(conv.id) ? meetingManager.currentElapsedMs(meeting.elapsedMs) : (meeting?.elapsedMs ?? 0);
  const voiceReady = Boolean(voiceStatus?.ready);
  const voiceCloud = voiceStatus?.mode === 'cloud';
  const voiceCloudLabel = voiceCloud ? voiceStatus.cloud.label : undefined;
  const voiceInstalling = !voiceCloud && voiceStatus?.job?.state === 'running';
  const noticeText = meetingNoticeText(lang, voiceCloudLabel);

  const ensureRow = async (): Promise<MeetingView> => {
    if (meeting) return meeting;
    const { meeting: created } = await api.ensureMeeting(conv.id, { title: conv.title });
    onMeeting(created);
    return created;
  };

  const handleStart = async () => {
    setBusy(true);
    setLocalError('');
    try {
      const current = await ensureRow();
      const started = await meetingManager.start(conv.id, {
        title: current.title || conv.title,
        initialElapsedMs: current.elapsedMs,
        mic: useMic,
        systemAudio: env.canCaptureSystemAudio && useSystemAudio,
        captureScreen: env.canCaptureSystemAudio && captureScreen,
      });
      onMeeting(started);
      setTab('transcript');
    } catch (err) {
      const msg = (err as Error).message;
      setLocalError(msg);
      onError(msg);
    } finally {
      setBusy(false);
    }
  };

  const handlePauseToggle = async () => {
    if (status !== 'recording') {
      await handleStart();
      return;
    }
    setBusy(true);
    setLocalError('');
    try {
      const paused = await meetingManager.pause(conv.id);
      onMeeting(paused);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleStopOnly = async () => {
    setBusy(true);
    try {
      const ended = await meetingManager.stop(conv.id);
      onMeeting(ended);
      setSummaryOpen(false);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSummarize = async () => {
    setBusy(true);
    try {
      const ended = await meetingManager.summarize(conv.id, { runner, template });
      onMeeting(ended);
      setSummaryOpen(false);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!importText.trim()) return;
    setBusy(true);
    setLocalError('');
    try {
      const { meeting: next } = await api.importMeetingTranscript(conv.id, importText, meeting?.title || conv.title);
      onMeeting(next);
      setImportText('');
      setImportOpen(false);
      setTab('transcript');
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDiscard = async () => {
    setBusy(true);
    try {
      const next = await meetingManager.discard(conv.id);
      onMeeting(next);
      setNotesDraft('');
      setDiscardOpen(false);
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyNotice = () => {
    void navigator.clipboard?.writeText(noticeText).catch(() => undefined);
    setCopiedNotice(true);
    window.setTimeout(() => setCopiedNotice(false), 2000);
  };

  const handleSnapFrame = async () => {
    const file = await meetingManager.captureFrameFile();
    if (!file) {
      setLocalError(m.frameUnavailable);
      return;
    }
    onAttachFrame(file);
    setFrameFeedback(m.frameCaptured);
    window.setTimeout(() => setFrameFeedback(''), 2000);
  };

  const handleAskSegment = async (seg: MeetingSegment) => {
    const draft = m.askTeamDraft(formatMeetingTime(seg.startMs), segmentSpeakerLabel(seg, lang), seg.text);
    const frame = snap.hasVideoFrame ? ((await meetingManager.captureFrameFile()) ?? undefined) : undefined;
    onAskTeam(draft, frame);
    if (narrow) onClose();
  };

  const handleStar = async (seg: MeetingSegment) => {
    try {
      await api.toggleMeetingStar(conv.id, seg.id, !seg.starred);
    } catch (err) {
      setLocalError((err as Error).message);
    }
  };

  const handleNotesChange = (next: string) => {
    setNotesDraft(next);
    setNotesState('saving');
    pendingNotes.current = { convId: conv.id, text: next };
    clearTimeout(notesTimer.current);
    notesTimer.current = window.setTimeout(async () => {
      pendingNotes.current = null;
      try {
        await ensureRow();
        const { meeting: updated } = await api.updateMeeting(conv.id, { notes: next });
        onMeeting(updated);
        setNotesState('saved');
      } catch (err) {
        setLocalError((err as Error).message);
        setNotesState('saved');
      }
    }, 550);
  };

  const handleContextBlur = async (patch: {
    title?: string;
    context?: { time?: string; link?: string; attendees?: string; agenda?: string };
  }) => {
    try {
      await ensureRow();
      const { meeting: updated } = await api.updateMeeting(conv.id, patch);
      onMeeting(updated);
    } catch (err) {
      setLocalError((err as Error).message);
    }
  };

  const lowerPermission = async (level: 'auto' | 'read-only') => {
    setBusy(true);
    try {
      const next = levelSettings(level, conv.settings);
      await api.updateConversation(conv.id, { settings: { ...conv.settings, ...next } });
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const installVoice = async () => {
    if (!voiceStatus) return;
    setBusy(true);
    try {
      setVoiceStatus(await api.installVoice(voiceStatus.model));
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const filteredSegments = useMemo(() => {
    const list = meeting?.segments ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((s) => s.text.toLowerCase().includes(q) || (s.speaker?.toLowerCase().includes(q) ?? false));
  }, [meeting?.segments, search]);

  const moreItems = [
    { key: 'notice', label: m.copyNotice, onSelect: handleCopyNotice },
    { key: 'import', label: m.importTranscript, onSelect: () => setImportOpen(true) },
    ...(meeting && (meeting.segmentCount > 0 || meeting.notes.trim())
      ? [{ key: 'discard', label: m.discardTranscript, danger: true, dividerBefore: true, onSelect: () => setDiscardOpen(true) }]
      : []),
  ];

  const canStart = (useMic || (env.canCaptureSystemAudio && useSystemAudio)) && voiceReady && !busy;

  return (
    <>
      {!narrow && onResize && (
        <PanelDivider panel={panelRef} onResize={onResize} label={t.appPreview.resize} title={t.appPreview.resizeTitle} />
      )}
      <aside
        ref={panelRef}
        className="app-preview meeting-panel"
        aria-label={m.panelTitle}
        role={narrow ? 'dialog' : 'region'}
        aria-modal={narrow || undefined}
        tabIndex={-1}
      >
        <header className="drawer-head meeting-panel-head">
          <h2>
            <MeetingIcon size={17} />
            <span>{m.panelTitle}</span>
          </h2>
          <DialogClose onClick={onClose} />
        </header>

        {!isPrep && (
          <div className="meeting-live-bar">
            <div className="meeting-live-top">
              <div className="meeting-live-clock">
                <span className={`meeting-dot ${status}`} aria-hidden="true" />
                <span>{m.status[status]}</span>
                <span className="meeting-seg-time">{formatMeetingTime(elapsedMs)}</span>
              </div>
              <div className="meeting-live-actions">
                {snap.hasVideoFrame && status === 'recording' && (
                  <button type="button" className="ghost small-button" onClick={() => void handleSnapFrame()}>
                    {m.captureFrame}
                  </button>
                )}
                {(status === 'recording' || status === 'paused') && (
                  <>
                    <button type="button" className="ghost small-button" disabled={busy} onClick={() => void handlePauseToggle()}>
                      {status === 'recording' ? m.pause : m.resume}
                    </button>
                    <button type="button" className="primary small-button" disabled={busy} onClick={() => setSummaryOpen(true)}>
                      {m.endAndSummarize}
                    </button>
                  </>
                )}
                {status === 'ended' && (meeting?.segmentCount ?? 0) > 0 && (
                  <button type="button" className="primary small-button" disabled={busy} onClick={() => setSummaryOpen(true)}>
                    {m.startSummarize}
                  </button>
                )}
                <MenuButton className="icon-button" label={m.moreActions} items={moreItems}>
                  <MoreIcon size={16} />
                </MenuButton>
              </div>
            </div>

            {status === 'recording' && (
              <div className="meeting-vu-row">
                {useMic && (
                  <span className="meeting-vu-item">
                    {m.meLabel}
                    <span className="meeting-vu-meter" aria-hidden="true">
                      <span className="meeting-vu-fill" style={{ width: `${Math.max(8, Math.round(snap.levels.me * 100))}%` }} />
                    </span>
                  </span>
                )}
                {env.canCaptureSystemAudio && useSystemAudio && (
                  <span className="meeting-vu-item">
                    {m.themLabel}
                    <span className="meeting-vu-meter" aria-hidden="true">
                      <span className="meeting-vu-fill" style={{ width: `${Math.max(8, Math.round(snap.levels.them * 100))}%` }} />
                    </span>
                  </span>
                )}
                {frameFeedback && <span className="meeting-inline-ok">{frameFeedback}</span>}
                {copiedNotice && <span className="meeting-inline-ok">{t.common.copied}</span>}
              </div>
            )}

            {meeting?.pausedReason === 'lease' && status === 'paused' && (
              <div className="meeting-box">
                <span>{m.leasePausedNote}</span>
              </div>
            )}
          </div>
        )}

        {!isPrep && (
          <div className="meeting-tabs" role="tablist">
            {(['transcript', 'notes', 'context'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                className={`meeting-tab ${tab === k ? 'on' : ''}`}
                onClick={() => setTab(k)}
              >
                {m.tabs[k]}
              </button>
            ))}
          </div>
        )}

        <div className="meeting-panel-body" ref={bodyRef}>
          {(localError || snap.error) && (
            <div className="meeting-box error" role="alert">
              <div className="meeting-box-row">
                <span>{localError || snap.error}</span>
                <button
                  type="button"
                  className="ghost small-button"
                  onClick={() => {
                    setLocalError('');
                    meetingManager.clearError();
                  }}
                >
                  {m.dismiss}
                </button>
              </div>
            </div>
          )}

          {snap.warning && (
            <div className="meeting-box warn" role="status">
              <div className="meeting-box-row">
                <span>
                  {snap.warning === 'system-audio-denied'
                    ? m.warnSystemDenied
                    : snap.warning === 'them-silent'
                      ? m.warnThemSilent
                      : m.warnQueueDropped}
                </span>
                <button type="button" className="ghost small-button" onClick={() => meetingManager.clearWarning()}>
                  {m.dismiss}
                </button>
              </div>
            </div>
          )}

          {conv.settings.permission === 'full' && (
            <div className="meeting-box warn">
              <strong>{m.fullAccessTitle}</strong>
              <span>{m.fullAccessBody}</span>
              <div className="button-row">
                <button type="button" className="primary small-button" disabled={busy} onClick={() => void lowerPermission('auto')}>
                  {m.switchToAuto}
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => void lowerPermission('read-only')}>
                  {m.switchToReadOnly}
                </button>
              </div>
            </div>
          )}

          {isPrep ? (
            <>
              {voiceStatus && !voiceReady && (
                <div className="meeting-box">
                  {voiceCloud ? (
                    <>
                      <strong>{m.voiceCloudMissingTitle}</strong>
                      <span className="muted">{voiceStatus.cloud.problem}</span>
                      <div className="button-row">
                        <a className="primary small-button voice-link-btn" href={settingsHref('backends')}>
                          {m.voiceCloudOpenBackends}
                        </a>
                        <a className="ghost small-button voice-link-btn" href={settingsHref('voice')}>
                          {m.voiceOpenSettings}
                        </a>
                      </div>
                    </>
                  ) : (
                    <>
                      <strong>{m.voiceMissingTitle}</strong>
                      <span className="muted">{m.voiceMissingBody}</span>
                      {voiceStatus.job && (
                        <JobProgress job={voiceStatus.job} onCancel={() => void api.cancelVoiceInstall().then(setVoiceStatus)} />
                      )}
                      {!voiceInstalling && (
                        <div className="button-row">
                          <button type="button" className="primary small-button" disabled={busy} onClick={() => void installVoice()}>
                            {m.voiceInstallAction}
                          </button>
                          <a className="ghost small-button voice-link-btn" href={settingsHref('voice')}>
                            {m.voiceOpenSettings}
                          </a>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              <div className="meeting-box">
                <strong>{m.sourcesTitle}</strong>
                <div className="meeting-toggle-list">
                  {env.canCaptureSystemAudio ? (
                    <label className="meeting-toggle">
                      <input type="checkbox" checked={useSystemAudio} onChange={(e) => setUseSystemAudio(e.target.checked)} />
                      <span>
                        <strong>{m.sourceSystem}</strong>
                        <div className="muted small">{env.isDesktopApp ? m.sourceSystemDesktopHint : m.sourceSystemTabHint}</div>
                      </span>
                    </label>
                  ) : (
                    <div className="muted small">{m.sourceSystemUnsupported}</div>
                  )}

                  <label className="meeting-toggle">
                    <input type="checkbox" checked={useMic} onChange={(e) => setUseMic(e.target.checked)} />
                    <span>
                      <strong>{m.sourceMic}</strong>
                      <div className="muted small">{m.sourceMicHint}</div>
                    </span>
                  </label>

                  {env.canCaptureSystemAudio && (
                    <label className="meeting-toggle">
                      <input type="checkbox" checked={captureScreen} onChange={(e) => setCaptureScreen(e.target.checked)} />
                      <span>
                        <strong>{m.sourceScreen}</strong>
                        <div className="muted small">{m.sourceScreenHint}</div>
                      </span>
                    </label>
                  )}
                </div>
              </div>

              <div className="meeting-box">
                <strong>{m.noticeTitle}</strong>
                <span className="muted small">{m.noticeBody}</span>
                <div className="meeting-notice-sample">{noticeText}</div>
                <div className="meeting-box-row">
                  <button type="button" className="ghost small-button" onClick={handleCopyNotice}>
                    {m.copyNotice}
                  </button>
                  {copiedNotice && <span className="meeting-inline-ok">{t.common.copied}</span>}
                </div>
              </div>

              <p className="muted small" style={{ margin: 0 }}>
                {voiceCloudLabel ? m.privacyNoteCloud(voiceCloudLabel) : m.privacyNote}
              </p>

              <div className="meeting-prep-actions">
                <button type="button" className="primary" disabled={!canStart} onClick={() => void handleStart()}>
                  {m.startRecording}
                </button>
                <button type="button" className="ghost" disabled={busy} onClick={() => setImportOpen(true)}>
                  {m.importTranscript}
                </button>
              </div>
            </>
          ) : tab === 'transcript' ? (
            <>
              <div className="meeting-search-row">
                <input
                  type="search"
                  value={search}
                  placeholder={m.searchPlaceholder}
                  aria-label={m.searchPlaceholder}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>

              {filteredSegments.length === 0 ? (
                <p className="muted small" style={{ textAlign: 'center', padding: '20px 0' }}>
                  {search.trim() ? m.noSearchMatches(search.trim()) : m.emptyTranscript}
                </p>
              ) : (
                <div className="meeting-seg-list">
                  {filteredSegments.map((seg) =>
                    seg.gap ? (
                      <div key={seg.id} className="meeting-gap">
                        {m.gapLine(formatMeetingTime(seg.startMs), formatMeetingTime(seg.endMs))}
                      </div>
                    ) : (
                      <article
                        key={seg.id}
                        id={`meeting-seg-${seg.id}`}
                        className={`meeting-seg ${seg.stream === 'me' ? 'me' : ''} ${seg.starred ? 'starred' : ''} ${segmentLooksActionable(seg) ? 'actionable' : ''} ${flashSegId === seg.id ? 'flash' : ''}`}
                      >
                        <div className="meeting-seg-head">
                          <span className="meeting-seg-speaker">
                            <span>{segmentSpeakerLabel(seg, lang)}</span>
                            {segmentLooksActionable(seg) && <span className="badge">{m.actionableTag}</span>}
                            {seg.starred && <span className="badge">{m.starredTag}</span>}
                          </span>
                          <span className="meeting-seg-time">{formatMeetingTime(seg.startMs)}</span>
                        </div>
                        <div className="meeting-seg-text">{seg.text}</div>
                        <div className="meeting-seg-actions">
                          <button
                            type="button"
                            className={`meeting-seg-btn ${seg.starred ? 'on' : ''}`}
                            onClick={() => void handleStar(seg)}
                          >
                            {seg.starred ? `★ ${m.starred}` : `☆ ${m.star}`}
                          </button>
                          <button type="button" className="meeting-seg-btn" onClick={() => void handleAskSegment(seg)}>
                            {m.askTeam}
                          </button>
                        </div>
                      </article>
                    ),
                  )}
                </div>
              )}
            </>
          ) : tab === 'notes' ? (
            <>
              <p className="muted small" style={{ margin: 0 }}>
                {m.notesHint}
              </p>
              <textarea
                className="meeting-notes-pad"
                value={notesDraft}
                placeholder={m.notesPlaceholder}
                onChange={(e) => handleNotesChange(e.target.value)}
              />
              <span className="muted small">{notesState === 'saving' ? m.notesSaving : m.notesSaved}</span>
            </>
          ) : (
            <MeetingContextForm key={meeting?.id ?? conv.id} meeting={meeting} convTitle={conv.title} onSave={handleContextBlur} />
          )}
        </div>
      </aside>

      {summaryOpen &&
        createPortal(
          <div className="modal-scrim" onClick={() => setSummaryOpen(false)}>
            <div
              className="modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="meeting-summary-title"
              onClick={(e) => e.stopPropagation()}
            >
              <header className="drawer-head">
                <h2 id="meeting-summary-title">{m.summaryModalTitle}</h2>
                <DialogClose onClick={() => setSummaryOpen(false)} />
              </header>
              <p className="muted small">{m.summaryModalIntro}</p>
              <div className="field">
                <span>{m.summaryRunnerLabel}</span>
                <label className={`meeting-choice ${runner === 'team' ? 'on' : ''}`}>
                  <input type="radio" name="meeting-runner" checked={runner === 'team'} onChange={() => setRunner('team')} />
                  <span>
                    <strong>{m.summaryRunnerTeam}</strong>
                    <div className="muted small">{m.summaryRunnerTeamHint}</div>
                  </span>
                </label>
                <label className={`meeting-choice ${runner === 'lead' ? 'on' : ''}`}>
                  <input type="radio" name="meeting-runner" checked={runner === 'lead'} onChange={() => setRunner('lead')} />
                  <span>
                    <strong>{m.summaryRunnerLead}</strong>
                    <div className="muted small">{m.summaryRunnerLeadHint}</div>
                  </span>
                </label>
              </div>
              <label className="field">
                <span>{m.summaryTemplateLabel}</span>
                <select value={template} onChange={(e) => setTemplate(e.target.value as MeetingSummaryTemplate)}>
                  <option value="onepage">{m.summaryTemplates.onepage}</option>
                  <option value="decisions">{m.summaryTemplates.decisions}</option>
                  <option value="client">{m.summaryTemplates.client}</option>
                </select>
              </label>
              <footer className="drawer-foot">
                <button type="button" className="ghost" disabled={busy} onClick={() => void handleStopOnly()}>
                  {m.endOnly}
                </button>
                <button type="button" className="primary" disabled={busy} onClick={() => void handleSummarize()}>
                  {m.startSummarize}
                </button>
              </footer>
            </div>
          </div>,
          document.body,
        )}

      {importOpen &&
        createPortal(
          <div className="modal-scrim" onClick={() => setImportOpen(false)}>
            <div
              className="modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="meeting-import-title"
              onClick={(e) => e.stopPropagation()}
            >
              <header className="drawer-head">
                <h2 id="meeting-import-title">{m.importModalTitle}</h2>
                <DialogClose onClick={() => setImportOpen(false)} />
              </header>
              <p className="muted small">{m.importModalIntro}</p>
              <textarea
                rows={8}
                value={importText}
                placeholder={m.importPlaceholder}
                onChange={(e) => setImportText(e.target.value)}
                style={{ width: '100%' }}
              />
              <footer className="drawer-foot">
                <button type="button" className="ghost" onClick={() => setImportOpen(false)}>
                  {t.common.cancel}
                </button>
                <button type="button" className="primary" disabled={busy || !importText.trim()} onClick={() => void handleImport()}>
                  {m.importSubmit}
                </button>
              </footer>
            </div>
          </div>,
          document.body,
        )}

      {discardOpen &&
        createPortal(
          <div className="modal-scrim" onClick={() => setDiscardOpen(false)}>
            <div
              className="modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="meeting-discard-title"
              onClick={(e) => e.stopPropagation()}
            >
              <header className="drawer-head">
                <h2 id="meeting-discard-title">{m.discardModalTitle}</h2>
                <DialogClose onClick={() => setDiscardOpen(false)} />
              </header>
              <p>{m.discardModalBody}</p>
              <p className="muted small">{m.discardModalKeep}</p>
              <footer className="drawer-foot">
                <button type="button" className="ghost" autoFocus onClick={() => setDiscardOpen(false)}>
                  {t.common.cancel}
                </button>
                <button type="button" className="danger" disabled={busy} onClick={() => void handleDiscard()}>
                  {m.discardConfirm}
                </button>
              </footer>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

function MeetingContextForm({
  meeting,
  convTitle,
  onSave,
}: {
  meeting: MeetingView | null;
  convTitle: string;
  onSave: (patch: { title?: string; context?: { time?: string; link?: string; attendees?: string; agenda?: string } }) => void;
}) {
  const { t } = useI18n();
  const m = t.meeting;
  const [title, setTitle] = useState(meeting?.title || convTitle);
  const [time, setTime] = useState(meeting?.context.time ?? '');
  const [link, setLink] = useState(meeting?.context.link ?? '');
  const [attendees, setAttendees] = useState(meeting?.context.attendees ?? '');
  const [agenda, setAgenda] = useState(meeting?.context.agenda ?? '');

  useEffect(() => {
    setTitle(meeting?.title || convTitle);
    setTime(meeting?.context.time ?? '');
    setLink(meeting?.context.link ?? '');
    setAttendees(meeting?.context.attendees ?? '');
    setAgenda(meeting?.context.agenda ?? '');
  }, [
    meeting?.updatedAt,
    meeting?.title,
    meeting?.context.time,
    meeting?.context.link,
    meeting?.context.attendees,
    meeting?.context.agenda,
    convTitle,
  ]);

  return (
    <>
      <label className="field">
        <span>{m.contextTitleLabel}</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => onSave({ title })} />
      </label>
      <label className="field">
        <span>{m.contextTimeLabel}</span>
        <input value={time} onChange={(e) => setTime(e.target.value)} onBlur={() => onSave({ context: { time } })} />
      </label>
      <label className="field">
        <span>{m.contextLinkLabel}</span>
        <input value={link} onChange={(e) => setLink(e.target.value)} onBlur={() => onSave({ context: { link } })} />
      </label>
      <label className="field">
        <span>{m.contextAttendeesLabel}</span>
        <input value={attendees} onChange={(e) => setAttendees(e.target.value)} onBlur={() => onSave({ context: { attendees } })} />
      </label>
      <label className="field">
        <span>{m.contextAgendaLabel}</span>
        <textarea rows={4} value={agenda} onChange={(e) => setAgenda(e.target.value)} onBlur={() => onSave({ context: { agenda } })} />
      </label>
    </>
  );
}
