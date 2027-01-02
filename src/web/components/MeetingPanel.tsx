import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  MEETING_LIMITS,
  levelSettings,
  type Conversation,
  type MeetingSegment,
  type MeetingSummaryRunner,
  type MeetingSummaryTemplate,
  type MeetingView,
} from '../../shared/types';
import {
  MEETING_IMPORT_ACCEPT,
  MEETING_SUMMARY_TEMPLATES,
  formatMeetingTime,
  meetingNoticeText,
  parseImportedTranscript,
  segmentLooksActionable,
  segmentSpeakerLabel,
  validateTranscriptFileMeta,
  validateTranscriptUpload,
} from '../../shared/meeting';
import { api } from '../api';
import { useI18n } from '../i18n';
import { captureFailure, detectCaptureEnvironment, systemAudioDeniedHint } from '../meetingCapture';
import { installsDiarizationWithVoice, meetingSetupAsks, warmsSpeechEngines } from '../meetingSetup';
import { meetingManager, type MeetingClientSnapshot } from '../meetingManager';
import { settingsHref } from '../route';
import { prefersReducedMotion, scrollInContainer } from '../scroll';
import { formatBytes } from '../util';
import { useVoiceStatus } from '../useVoice';
import { DialogClose, DialogShell } from './DialogShell';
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
  const systemAudioDenied = useMemo(() => {
    const hint = systemAudioDeniedHint(typeof navigator === 'undefined' ? '' : navigator.userAgent);
    return hint === 'mac-app' ? m.warnSystemDeniedMacApp : hint === 'app' ? m.warnSystemDeniedApp : m.warnSystemDenied;
  }, [m]);
  const { status: voiceStatus, setStatus: setVoiceStatus, refresh: refreshVoice } = useVoiceStatus();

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
  const importReadSeq = useRef(0);

  useEffect(() => {
    if (!meeting) return;
    if (lastMeetingId.current !== meeting.id) {
      lastMeetingId.current = meeting.id;
      setNotesDraft(meeting.notes);
    }
  }, [meeting]);

  useEffect(
    () => () => {
      importReadSeq.current += 1;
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
  const [template, setTemplate] = useState<MeetingSummaryTemplate>('auto');
  const [summaryInstructions, setSummaryInstructions] = useState('');
  const choiceId = useId();
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importFile, setImportFile] = useState<{ name: string; size: number; segments: number; text: string } | null>(null);
  const [importError, setImportError] = useState('');
  const [draggingImport, setDraggingImport] = useState(false);
  const importFileInputRef = useRef<HTMLInputElement>(null);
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
      scrollInContainer(document.getElementById(`meeting-seg-${target.id}`), {
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'center',
      });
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
  const diarization = voiceStatus?.diarization;
  const diarizationInstalling = diarization?.job?.state === 'running';
  const diarizationReady = Boolean(diarization?.installed && diarization.enabled);
  const asks = meetingSetupAsks(voiceStatus);
  const noticeText = meetingNoticeText(lang, voiceCloudLabel);

  // Warm up local whisper-server (and multi-speaker diarization when enabled) as soon as a meeting
  // note is opened before recording starts or resumes, and again once either finishes installing.
  const warm = warmsSpeechEngines(status, voiceReady, diarizationReady);
  useEffect(() => {
    if (!warm) return;
    let cancelled = false;
    void api
      .prepareVoice({ diarization: diarizationReady })
      .then(() => {
        if (!cancelled) void refreshVoice();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [warm, voiceReady, diarizationReady, refreshVoice]);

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
      // Call meetingManager.start() before any network await so AudioContext.resume() and getUserMedia()
      // stay inside the user tap gesture on iOS Safari; POST /meeting/start ensures the row on the server.
      const started = await meetingManager.start(conv.id, {
        title: meeting?.title || conv.title,
        initialElapsedMs: meeting?.elapsedMs ?? 0,
        mic: useMic,
        systemAudio: env.canCaptureSystemAudio && useSystemAudio,
        captureScreen: env.canCaptureScreen && captureScreen,
      });
      onMeeting(started);
      setTab('transcript');
    } catch (err) {
      const failure = captureFailure(err);
      // Closing the picker is the user's own choice: nothing to report.
      if (failure !== 'cancelled') {
        const msg =
          failure === 'system-audio-denied'
            ? systemAudioDenied
            : failure === 'picker-timeout'
              ? m.capturePickerTimeout
              : failure === 'system-denied'
                ? m.captureScreenDenied
                : failure === 'unknown'
                  ? (err as Error).message
                  : m.captureErrors[failure];
        setLocalError(msg);
        onError(msg);
      }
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

  const closeSummary = () => {
    setSummaryOpen(false);
    setSummaryInstructions('');
  };

  const handleStopOnly = async () => {
    setBusy(true);
    try {
      const ended = await meetingManager.stop(conv.id);
      onMeeting(ended);
      closeSummary();
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSummarize = async () => {
    setBusy(true);
    try {
      const instructions = summaryInstructions.trim();
      const ended = await meetingManager.summarize(conv.id, {
        runner,
        template,
        ...(instructions ? { instructions } : {}),
      });
      onMeeting(ended);
      closeSummary();
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const importLimitLabel = formatBytes(MEETING_LIMITS.maxImportBytes);
  const importFileErrorMessage = (reason: keyof typeof m.importFileErrors) => {
    const entry = m.importFileErrors[reason];
    return typeof entry === 'function' ? entry(importLimitLabel) : entry;
  };
  const importEditedSegments = useMemo(() => {
    if (!importFile || importText === importFile.text) return null;
    return parseImportedTranscript(importText).length;
  }, [importFile, importText]);

  const closeImport = () => {
    importReadSeq.current += 1;
    setImportOpen(false);
    setImportText('');
    setImportFile(null);
    setImportError('');
    setDraggingImport(false);
  };

  const clearImportFile = () => {
    importReadSeq.current += 1;
    setImportText('');
    setImportFile(null);
    setImportError('');
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file || busy) return;
    const seq = ++importReadSeq.current;
    setImportError('');
    const metaErr = validateTranscriptFileMeta(file);
    if (metaErr) {
      setImportError(importFileErrorMessage(metaErr));
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      if (seq === importReadSeq.current) setImportError(importFileErrorMessage('read-failed'));
      return;
    }
    if (seq !== importReadSeq.current) return;
    const result = validateTranscriptUpload(file, bytes);
    if (!result.ok) {
      setImportError(importFileErrorMessage(result.reason));
      return;
    }
    setImportText(result.text);
    setImportFile({ name: file.name, size: bytes.byteLength, segments: result.segmentCount, text: result.text });
    setImportError('');
  };

  const handleImportDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (!busy) setDraggingImport(true);
  };

  const handleImportDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = busy ? 'none' : 'copy';
  };

  const handleImportDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDraggingImport(false);
  };

  const handleImportDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    setDraggingImport(false);
    if (busy) return;
    if (e.dataTransfer.files.length > 1) {
      setImportError(importFileErrorMessage('multiple-files'));
      return;
    }
    void handleImportFile(e.dataTransfer.files?.[0]);
  };

  const handleImport = async () => {
    if (!importText.trim()) return;
    if (importText.includes('\u0000')) {
      setImportError(importFileErrorMessage('binary'));
      return;
    }
    if (importText.length > MEETING_LIMITS.maxImportChars) {
      setImportError(importFileErrorMessage('too-large'));
      return;
    }
    setBusy(true);
    setLocalError('');
    setImportError('');
    try {
      const { meeting: next } = await api.importMeetingTranscript(conv.id, importText, meeting?.title || conv.title);
      onMeeting(next);
      closeImport();
      setTab('transcript');
    } catch (err) {
      setImportError((err as Error).message);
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
    setLocalError('');
    // As the button's label says: diarization too only when it offered it (never turning one back on).
    const withDiarization = installsDiarizationWithVoice(voiceStatus.diarization);
    try {
      const next = await api.installVoice(voiceStatus.model);
      setVoiceStatus(next);
      if (withDiarization && installsDiarizationWithVoice(next.diarization) && next.diarization?.job?.state !== 'running') {
        setVoiceStatus(await api.installVoiceDiarization());
      }
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const installDiarization = async () => {
    setBusy(true);
    setLocalError('');
    try {
      setVoiceStatus(await api.installVoiceDiarization());
    } catch (err) {
      setLocalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const enableDiarization = async (enabled: boolean) => {
    setBusy(true);
    setLocalError('');
    try {
      setVoiceStatus(await api.updateVoice({ diarization: enabled }));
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

  const otherRecording = snap.active && snap.active.conversationId !== conv.id && snap.active.status === 'recording' ? snap.active : null;
  const canStart = (useMic || (env.canCaptureSystemAudio && useSystemAudio)) && voiceReady && !busy && !otherRecording;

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
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={busy || (status === 'paused' && Boolean(otherRecording))}
                      onClick={() => void handlePauseToggle()}
                    >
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
                    ? systemAudioDenied
                    : snap.warning === 'system-audio-ended'
                      ? m.warnSystemEnded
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

          {otherRecording && (
            <div className="meeting-box warn" role="status">
              <span>{m.otherRecordingNote(otherRecording.title || otherRecording.conversationId)}</span>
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
              {voiceStatus && (asks.voice || asks.diarization) && (
                <div className="meeting-box">
                  {asks.voice === 'cloud' ? (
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
                      {asks.voice === 'provided' && (
                        // Its files come with the installation: nothing here installs them, Settings says what is there.
                        <>
                          <strong>{m.voiceProvidedTitle}</strong>
                          <span className="muted">{t.voice.providedMissing}</span>
                          <div className="button-row">
                            <a className="ghost small-button voice-link-btn" href={settingsHref('voice')}>
                              {m.voiceOpenSettings}
                            </a>
                          </div>
                        </>
                      )}
                      {asks.voice === 'install' && (
                        <>
                          <strong>{m.voiceMissingTitle}</strong>
                          <span className="muted">
                            {installsDiarizationWithVoice(diarization) ? m.voiceMissingBodyWithDiarization : m.voiceMissingBody}
                          </span>
                          {voiceStatus.job && (
                            <JobProgress
                              job={voiceStatus.job}
                              onCancel={() =>
                                void api
                                  .cancelVoiceInstall()
                                  .then(setVoiceStatus)
                                  .catch(() => undefined)
                              }
                            />
                          )}
                          {!voiceInstalling && (
                            <div className="button-row">
                              <button type="button" className="primary small-button" disabled={busy} onClick={() => void installVoice()}>
                                {installsDiarizationWithVoice(diarization) ? m.voiceInstallWithDiarization : m.voiceInstallAction}
                              </button>
                              <a className="ghost small-button voice-link-btn" href={settingsHref('voice')}>
                                {m.voiceOpenSettings}
                              </a>
                            </div>
                          )}
                        </>
                      )}
                      {asks.diarization && diarization && (
                        <>
                          {asks.diarization === 'install' ? (
                            <>
                              <strong>{m.diarizationMissingTitle}</strong>
                              <span className="muted">{m.diarizationMissingBody}</span>
                              {!diarizationInstalling && (
                                <div className="button-row">
                                  <button
                                    type="button"
                                    className="primary small-button"
                                    disabled={busy}
                                    onClick={() => void installDiarization()}
                                  >
                                    {diarization.downloadSize
                                      ? m.diarizationInstallSize(formatBytes(diarization.downloadSize))
                                      : m.diarizationInstallAction}
                                  </button>
                                </div>
                              )}
                            </>
                          ) : (
                            <>
                              <strong>{m.diarizationDisabledTitle}</strong>
                              <label className="meeting-toggle">
                                <input
                                  type="checkbox"
                                  checked={diarization.enabled}
                                  disabled={busy}
                                  onChange={(e) => void enableDiarization(e.target.checked)}
                                />
                                <span>{m.diarizationEnableLabel}</span>
                              </label>
                            </>
                          )}
                        </>
                      )}
                      {diarization?.job && (diarization.job.state === 'running' || diarization.job.state === 'failed') && (
                        <div className={`login-panel voice-job ${diarization.job.state}`}>
                          <div className="login-state">
                            <strong>
                              {diarization.job.state === 'running' ? m.voiceDiarizationInstalling : t.voice.jobState[diarization.job.state]}
                            </strong>
                            {diarization.job.state === 'running' && (
                              <button
                                type="button"
                                className="ghost small-button"
                                onClick={() =>
                                  void api
                                    .cancelVoiceDiarizationInstall()
                                    .then(setVoiceStatus)
                                    .catch(() => undefined)
                                }
                              >
                                {t.voice.cancelInstall}
                              </button>
                            )}
                          </div>
                          {diarization.job.state === 'running' && (
                            <p className="muted small" style={{ margin: '4px 0 0' }}>
                              {t.voice.diarization.steps[diarization.job.step]}
                              {diarization.job.total
                                ? ` · ${t.voice.progress(formatBytes(diarization.job.received ?? 0), formatBytes(diarization.job.total))}`
                                : ''}
                            </p>
                          )}
                          {diarization.job.error && <p className="warn-line">{diarization.job.error}</p>}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {voiceStatus &&
                voiceReady &&
                !voiceCloud &&
                (voiceStatus.server === 'running' || voiceStatus.server === 'starting' || diarizationReady) && (
                  <div className="muted small" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                    {voiceStatus.server === 'running' && <span>{m.voiceEngineReady}</span>}
                    {voiceStatus.server === 'starting' && <span>{m.voiceWarmingUp}</span>}
                    {diarizationReady && (
                      <span>
                        {voiceStatus.server === 'running' || voiceStatus.server === 'starting'
                          ? `· ${m.voiceDiarizationEnabled}`
                          : m.voiceDiarizationEnabled}
                      </span>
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
                    <div className="muted small">{env.isDesktopApp ? m.sourceSystemUnsupportedApp : m.sourceSystemUnsupported}</div>
                  )}

                  <label className="meeting-toggle">
                    <input type="checkbox" checked={useMic} onChange={(e) => setUseMic(e.target.checked)} />
                    <span>
                      <strong>{m.sourceMic}</strong>
                      <div className="muted small">{m.sourceMicHint}</div>
                    </span>
                  </label>

                  {env.canCaptureScreen && (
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

      {summaryOpen && (
        <DialogShell
          portal
          title={m.summaryModalTitle}
          onClose={closeSummary}
          dirty={Boolean(summaryInstructions.trim())}
          closeDisabled={busy}
          footer={() => (
            <>
              <button type="button" className="ghost" disabled={busy} onClick={() => void handleStopOnly()}>
                {m.endOnly}
              </button>
              <button type="button" className="primary relay-dialog-primary" disabled={busy} onClick={() => void handleSummarize()}>
                {m.startSummarize}
              </button>
            </>
          )}
        >
          <p className="relay-dialog-intro">{m.summaryModalIntro}</p>
          <fieldset className="choice-cards" disabled={busy}>
            <legend>{m.summaryRunnerLabel}</legend>
            {(['team', 'lead'] as const).map((value) => (
              <label key={value} className="choice-card">
                <input
                  type="radio"
                  name={`${choiceId}-runner`}
                  value={value}
                  checked={runner === value}
                  onChange={() => setRunner(value)}
                />
                <span className="choice-card-text">
                  <strong>{value === 'team' ? m.summaryRunnerTeam : m.summaryRunnerLead}</strong>
                  <small>{value === 'team' ? m.summaryRunnerTeamHint : m.summaryRunnerLeadHint}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset className="choice-cards" disabled={busy}>
            <legend>{m.summaryTemplateLabel}</legend>
            {MEETING_SUMMARY_TEMPLATES.map((value) => (
              <label key={value} className="choice-card">
                <input
                  type="radio"
                  name={`${choiceId}-template`}
                  value={value}
                  checked={template === value}
                  onChange={() => setTemplate(value)}
                />
                <span className="choice-card-text">
                  <strong>{m.summaryTemplates[value]}</strong>
                  <small>{m.summaryTemplateHints[value]}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <label className="field">
            <span>{m.summaryInstructionsLabel}</span>
            <input
              type="text"
              value={summaryInstructions}
              maxLength={MEETING_LIMITS.maxSummaryInstructionsChars}
              placeholder={m.summaryInstructionsPlaceholder}
              disabled={busy}
              onChange={(e) => setSummaryInstructions(e.target.value)}
            />
          </label>
        </DialogShell>
      )}

      {importOpen && (
        <DialogShell
          portal
          wide
          title={m.importModalTitle}
          onClose={closeImport}
          dirty={Boolean(importText.trim())}
          closeDisabled={busy}
          dialogProps={{
            onDragEnter: handleImportDragEnter,
            onDragOver: handleImportDragOver,
            onDragLeave: handleImportDragLeave,
            onDrop: handleImportDrop,
          }}
          footer={(close) => (
            <>
              <button type="button" className="ghost" disabled={busy} onClick={close}>
                {t.common.cancel}
              </button>
              <button
                type="button"
                className="primary relay-dialog-primary"
                disabled={busy || !importText.trim()}
                onClick={() => void handleImport()}
              >
                {m.importSubmit}
              </button>
            </>
          )}
        >
          <p className="relay-dialog-intro">{m.importModalIntro}</p>
          <div className={`meeting-import-dropzone ${draggingImport ? 'dragging' : ''}`}>
            <div className="meeting-import-dropzone-copy">
              <strong>{importFile ? importFile.name : m.importFilePrompt}</strong>
              <span className="muted small" role="status" aria-live="polite">
                {importFile
                  ? importEditedSegments !== null
                    ? m.importFileEdited(importEditedSegments)
                    : m.importFileLoaded(importFile.segments, formatBytes(importFile.size))
                  : m.importFileHint(importLimitLabel)}
              </span>
            </div>
            <div className="meeting-import-dropzone-actions">
              <input
                ref={importFileInputRef}
                type="file"
                accept={MEETING_IMPORT_ACCEPT}
                className="visually-hidden"
                tabIndex={-1}
                aria-hidden="true"
                disabled={busy}
                onChange={(e) => {
                  void handleImportFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => importFileInputRef.current?.click()}>
                {importFile ? m.importReplaceFile : m.importChooseFile}
              </button>
              {importFile && (
                <button type="button" className="ghost small-button" disabled={busy} onClick={clearImportFile}>
                  {m.importClearFile}
                </button>
              )}
            </div>
          </div>
          {importError && (
            <div className="meeting-box error" role="alert">
              {importError}
            </div>
          )}
          <textarea
            rows={8}
            value={importText}
            aria-label={m.importTextareaLabel}
            placeholder={m.importPlaceholder}
            disabled={busy}
            onChange={(e) => {
              setImportText(e.target.value);
              setImportError('');
              if (!e.target.value.trim()) setImportFile(null);
            }}
            data-autofocus
          />
        </DialogShell>
      )}

      {discardOpen && (
        <DialogShell
          portal
          title={m.discardModalTitle}
          onClose={() => setDiscardOpen(false)}
          closeDisabled={busy}
          footer={(close) => (
            <>
              <button type="button" className="ghost" data-autofocus disabled={busy} onClick={close}>
                {t.common.cancel}
              </button>
              <button type="button" className="ghost danger relay-dialog-primary" disabled={busy} onClick={() => void handleDiscard()}>
                {m.discardConfirm}
              </button>
            </>
          )}
        >
          <p className="relay-dialog-intro">{m.discardModalBody}</p>
          <p className="muted small">{m.discardModalKeep}</p>
        </DialogShell>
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
