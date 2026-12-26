import { useCallback, useEffect, useRef, useState } from 'react';
import {
  VOICE_MAX_SECONDS,
  type ConversationSummary,
  type HostCopilotObservation,
  type HostCopilotStatus,
  type HostCopilotWindow,
  type VoiceControlMode,
} from '../../shared/types';
import { matchesVoiceShortcut, type VoiceContextSnapshot } from '../../shared/voiceControl';
import { api } from '../api';
import { useI18n } from '../i18n';
import { Recorder, canRecord } from '../recorder';
import { settingsHref, type Route } from '../route';
import { stopMark } from '../stopMarks';
import { ttsPlayer } from '../ttsPlayer';
import { isAppWindow } from '../update';
import { useVoiceStatus } from '../useVoice';
import { encodeWav, formatClock, isSilent, toBase64 } from '../voice';
import { executeVoiceCommand, type VoiceChoice, type VoiceExecutionResult, type VoiceExecutorHost } from '../voiceExecutor';
import { RealtimeVoiceClient, type RealtimeConnectionState } from '../voiceRealtime';
import { canSpeak, speakText, stopSpeaking } from '../voiceSpeech';
import { DialogClose } from './DialogShell';
import { MicIcon } from './icons';
import { LogoSpinner } from './Logo';
import '../voiceControl.css';

/** Custom window event dispatched by Electron's global shortcut or tray menu to trigger voice control. */
export const VOICE_TRIGGER_EVENT = 'relay:voice-trigger';

type CommandState = 'idle' | 'starting' | 'recording' | 'processing';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  route: Route;
  routeVersion: number;
  conversations: ConversationSummary[];
  onNavigate: (route: Route) => void;
  onRefreshConversations: () => void | Promise<unknown>;
  onFocusAnchor: (anchor: string) => void;
  onActiveChange?: (active: boolean) => void;
}

/**
 * App-level voice control strip supporting both:
 * 1. Command mode (local whisper.cpp or cloud STT + deterministic/model parser + optional TTS)
 * 2. Live Realtime mode (OpenAI Realtime WebRTC with barge-in and server-proxied SDP exchange)
 *
 * Mounted in `RelayApp` so switching conversations never cancels a recording or live session.
 */
export function VoiceControlBar({
  open,
  onOpenChange,
  route,
  routeVersion,
  conversations,
  onNavigate,
  onRefreshConversations,
  onFocusAnchor,
  onActiveChange,
}: Props) {
  const { t, lang } = useI18n();
  const vc = t.voiceControl;
  const { status, setStatus, refresh } = useVoiceStatus();

  const [mode, setMode] = useState<VoiceControlMode>('command');
  const [cmdState, setCmdState] = useState<CommandState>('idle');
  const [rtState, setRtState] = useState<RealtimeConnectionState>('disconnected');
  const [rtMuted, setRtMuted] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [heard, setHeard] = useState('');
  const [result, setResult] = useState<VoiceExecutionResult | null>(null);
  const [error, setError] = useState('');

  // Labs → Host Desktop Co-pilot state (only shown when enabled in Settings → Advanced → Labs).
  const [hcStatus, setHcStatus] = useState<HostCopilotStatus | null>(null);
  const [hcWindows, setHcWindows] = useState<HostCopilotWindow[]>([]);
  const [hcObs, setHcObs] = useState<HostCopilotObservation | null>(null);
  const [hcPoint, setHcPoint] = useState<{ x: number; y: number } | null>(null);
  const [hcBusy, setHcBusy] = useState(false);

  const refreshHostCopilot = useCallback(async () => {
    try {
      const st = await api.hostCopilotStatus();
      setHcStatus(st);
      if (st.settings.mode !== 'off' && st.supported) {
        const { windows } = await api.hostCopilotWindows();
        setHcWindows(windows);
      } else {
        setHcWindows([]);
      }
    } catch {
      setHcStatus(null);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshHostCopilot();
  }, [open, refreshHostCopilot]);

  // Keep latest state in refs so async transcription/Realtime callbacks always observe fresh app state.
  const openRef = useRef(open);
  openRef.current = open;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const cmdStateRef = useRef(cmdState);
  cmdStateRef.current = cmdState;
  const rtStateRef = useRef(rtState);
  rtStateRef.current = rtState;
  const routeRef = useRef(route);
  routeRef.current = route;
  const routeVerRef = useRef(routeVersion);
  routeVerRef.current = routeVersion;
  const convsRef = useRef(conversations);
  convsRef.current = conversations;
  const langRef = useRef(lang);
  langRef.current = lang;
  const statusRef = useRef(status);
  statusRef.current = status;

  const recorderRef = useRef<Recorder | null>(null);
  const capturedRef = useRef<VoiceContextSnapshot | null>(null);
  const startedAtRef = useRef(0);
  const rtClientRef = useRef<RealtimeVoiceClient | null>(null);

  // Follow saved default mode when status loads.
  const syncedModeRef = useRef(false);
  useEffect(() => {
    if (!status?.control) return;
    if (!syncedModeRef.current) {
      syncedModeRef.current = true;
      setMode(status.control.mode);
    }
    if (isAppWindow(navigator.userAgent)) {
      api.desktopVoiceShortcut(status.control.shortcut).catch(() => {});
    }
  }, [status?.control]);

  const active = cmdState !== 'idle' || rtState !== 'disconnected';
  useEffect(() => {
    onActiveChange?.(active);
    ttsPlayer.setCaptureActive(active, 'voice-control');
    return () => {
      ttsPlayer.setCaptureActive(false, 'voice-control');
    };
  }, [active, onActiveChange]);

  const snapshotContext = useCallback((): VoiceContextSnapshot => {
    const r = routeRef.current;
    const convId = r.page === 'chat' ? r.id : undefined;
    return {
      conversationId: convId,
      routeVersion: routeVerRef.current,
      stopCount: convId ? stopMark(convId) : 0,
    };
  }, []);

  const buildHost = useCallback((): VoiceExecutorHost => {
    return {
      lang: langRef.current,
      getConversations: () => convsRef.current,
      getContext: snapshotContext,
      navigate: onNavigate,
      focusAnchor: onFocusAnchor,
      refreshConversations: onRefreshConversations,
      api,
    };
  }, [onNavigate, onFocusAnchor, onRefreshConversations, snapshotContext]);

  const speakIfEnabled = useCallback((text: string) => {
    const ttsOn = statusRef.current?.control?.tts ?? true;
    if (!ttsOn || !canSpeak() || !text.trim()) return;
    const ok = speakText(text, langRef.current, {
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false),
    });
    if (!ok) setSpeaking(false);
  }, []);

  const stopTts = useCallback(() => {
    stopSpeaking();
    setSpeaking(false);
  }, []);

  const disconnectRealtime = useCallback(() => {
    rtClientRef.current?.disconnect();
    rtClientRef.current = null;
    setRtState('disconnected');
    setRtMuted(false);
  }, []);

  const cancelCommandRecording = useCallback(() => {
    recorderRef.current?.cancel();
    recorderRef.current = null;
    capturedRef.current = null;
    setCmdState('idle');
  }, []);

  // Clean up on unmount.
  useEffect(() => {
    return () => {
      recorderRef.current?.cancel();
      rtClientRef.current?.disconnect();
      stopSpeaking();
    };
  }, []);

  const runUtterance = useCallback(
    async (text: string, captured: VoiceContextSnapshot) => {
      setHeard(text);
      setError('');
      setCmdState('processing');
      try {
        const parsed = await api.parseVoiceCommand({
          text,
          activeConversationId: captured.conversationId,
          conversationTitles: convsRef.current.slice(0, 20).map((c) => ({ id: c.id, title: c.title })),
        });
        const outcome = await executeVoiceCommand(parsed.command, captured, buildHost());
        setResult(outcome);
        const shot = typeof outcome.data?.screenshotDataUrl === 'string' ? outcome.data.screenshotDataUrl : undefined;
        if (shot && outcome.data?.window) {
          setHcObs({
            window: outcome.data.window as HostCopilotWindow,
            elements: [],
            screenshotDataUrl: shot,
            capturedAt: Date.now(),
            summary: typeof outcome.data.summary === 'string' ? outcome.data.summary : outcome.spoken,
          });
          setHcPoint(null);
        }
        const pt = outcome.data?.point as { x?: unknown; y?: unknown } | undefined;
        if (pt && typeof pt.x === 'number' && typeof pt.y === 'number') setHcPoint({ x: pt.x, y: pt.y });
        if (parsed.command.type.startsWith('host_')) void refreshHostCopilot();
        speakIfEnabled(outcome.spoken);
      } catch (err) {
        const msg = (err as Error).message;
        setError(msg);
        setResult({ ok: false, spoken: msg });
      } finally {
        setCmdState('idle');
      }
    },
    [buildHost, speakIfEnabled],
  );

  const startCommandRecording = useCallback(async () => {
    if (cmdStateRef.current !== 'idle') return;
    stopTts();
    setError('');
    if (!canRecord()) {
      setError(t.voice.unsupported);
      return;
    }
    if (statusRef.current && !statusRef.current.ready) {
      setError(vc.sttNotReady);
      return;
    }
    setCmdState('starting');
    const captured = snapshotContext();
    capturedRef.current = captured;
    const rec = new Recorder();
    recorderRef.current = rec;
    try {
      await rec.start();
    } catch (e) {
      rec.cancel();
      if (recorderRef.current !== rec) return;
      recorderRef.current = null;
      capturedRef.current = null;
      setCmdState('idle');
      const err = e as DOMException;
      setError(err.name === 'NotAllowedError' || err.name === 'SecurityError' ? t.voice.micDenied : t.voice.micFailed(err.message));
      return;
    }
    if (recorderRef.current !== rec) {
      rec.cancel();
      return;
    }
    startedAtRef.current = Date.now();
    setSeconds(0);
    setCmdState('recording');
    void api.prepareVoice().catch(() => {});
  }, [snapshotContext, stopTts, t.voice.micDenied, t.voice.micFailed, t.voice.unsupported, vc.sttNotReady]);

  const finishCommandRecording = useCallback(async () => {
    const rec = recorderRef.current;
    const captured = capturedRef.current ?? snapshotContext();
    if (!rec) return;
    recorderRef.current = null;
    capturedRef.current = null;
    setCmdState('processing');
    try {
      const samples = await rec.stop();
      if (isSilent(samples)) {
        setError(t.voice.nothingHeard);
        setCmdState('idle');
        return;
      }
      const { text } = await api.transcribe(toBase64(encodeWav(samples)));
      const cleaned = text.trim();
      if (!cleaned) {
        setError(t.voice.nothingHeard);
        setCmdState('idle');
        return;
      }
      await runUtterance(cleaned, captured);
    } catch (e) {
      setError((e as Error).message);
      setCmdState('idle');
    } finally {
      void refresh();
    }
  }, [refresh, runUtterance, snapshotContext, t.voice.nothingHeard]);

  const connectRealtime = useCallback(async () => {
    if (rtClientRef.current) return;
    stopTts();
    setError('');
    const ctrl = statusRef.current?.control;
    if (ctrl && !ctrl.realtimeReady) {
      setError(ctrl.realtimeProblem ?? vc.realtimeNeedsKey);
      return;
    }
    const client = new RealtimeVoiceClient(buildHost(), {
      onState: (s) => setRtState(s),
      onUserTranscript: (text) => setHeard(text),
      onAssistantTranscript: (text) => setResult((prev) => ({ ok: true, spoken: text, choices: prev?.choices })),
      onToolResult: (name, res) => {
        setResult(res);
        const shot = typeof res.data?.screenshotDataUrl === 'string' ? res.data.screenshotDataUrl : undefined;
        if (shot && res.data?.window) {
          setHcObs({
            window: res.data.window as HostCopilotWindow,
            elements: [],
            screenshotDataUrl: shot,
            capturedAt: Date.now(),
            summary: typeof res.data.summary === 'string' ? res.data.summary : res.spoken,
          });
          setHcPoint(null);
        }
        const pt = res.data?.point as { x?: unknown; y?: unknown } | undefined;
        if (pt && typeof pt.x === 'number' && typeof pt.y === 'number') setHcPoint({ x: pt.x, y: pt.y });
        if (name.startsWith('host_')) void refreshHostCopilot();
      },
      onError: (msg) => setError(msg),
      onBargeIn: () => stopTts(),
    });
    rtClientRef.current = client;
    try {
      await client.connect();
    } catch (err) {
      rtClientRef.current = null;
      setRtState('disconnected');
      setError((err as Error).message);
    }
  }, [buildHost, stopTts, vc.realtimeNeedsKey]);

  // Recording clock & length limit in Command mode.
  useEffect(() => {
    if (cmdState !== 'recording') return;
    const timer = setInterval(() => {
      const s = (Date.now() - startedAtRef.current) / 1000;
      setSeconds(s);
      if (s >= VOICE_MAX_SECONDS) {
        setError(t.voice.limitReached(VOICE_MAX_SECONDS));
        void finishCommandRecording();
      }
    }, 250);
    return () => clearInterval(timer);
  }, [cmdState, finishCommandRecording, t.voice]);

  // Unified trigger (keyboard shortcut or Electron global shortcut).
  const triggerVoice = useCallback(() => {
    if (!openRef.current) {
      onOpenChange(true);
      if (modeRef.current === 'realtime') {
        if (rtStateRef.current === 'disconnected') void connectRealtime();
      } else {
        void startCommandRecording();
      }
      return;
    }
    if (modeRef.current === 'realtime') {
      if (rtStateRef.current === 'disconnected') void connectRealtime();
      else if (rtStateRef.current === 'speaking') rtClientRef.current?.interruptSpeech();
      else disconnectRealtime();
      return;
    }
    if (cmdStateRef.current === 'recording') {
      void finishCommandRecording();
    } else if (cmdStateRef.current === 'idle') {
      void startCommandRecording();
    }
  }, [connectRealtime, disconnectRealtime, finishCommandRecording, onOpenChange, startCommandRecording]);

  // Global browser shortcut + Electron global shortcut event + Escape to cancel recording/TTS.
  useEffect(() => {
    const shortcut = status?.control?.shortcut ?? 'Alt+Space';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        if (cmdStateRef.current === 'recording') {
          e.preventDefault();
          e.stopPropagation();
          cancelCommandRecording();
          return;
        }
        if (speaking) {
          stopTts();
          return;
        }
      }
      if (matchesVoiceShortcut(e, shortcut)) {
        e.preventDefault();
        e.stopPropagation();
        triggerVoice();
      }
    };
    const onExternalTrigger = () => triggerVoice();
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener(VOICE_TRIGGER_EVENT, onExternalTrigger);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener(VOICE_TRIGGER_EVENT, onExternalTrigger);
    };
  }, [cancelCommandRecording, speaking, status?.control?.shortcut, stopTts, triggerVoice]);

  const switchMode = (next: VoiceControlMode) => {
    if (next === mode) return;
    if (next === 'command') disconnectRealtime();
    else cancelCommandRecording();
    stopTts();
    setError('');
    setMode(next);
    void api
      .updateVoice({ controlMode: next })
      .then(setStatus)
      .catch(() => {});
  };

  const runChoice = async (choice: VoiceChoice) => {
    setError('');
    const a = choice.action;
    if (a.kind === 'open_chat') {
      onNavigate({ page: 'chat', id: a.conversationId });
      if (a.anchor) onFocusAnchor(a.anchor);
      setResult((prev) => (prev ? { ...prev, choices: undefined } : prev));
      return;
    }
    if (a.kind === 'approve_once') {
      const captured = snapshotContext();
      const outcome = await executeVoiceCommand(
        { type: 'approve_once', allow: a.allow, conversationId: a.conversationId, approvalId: a.approvalId },
        captured,
        buildHost(),
      );
      setResult(outcome);
      speakIfEnabled(outcome.spoken);
      return;
    }
    if (a.kind === 'send_text') {
      const captured = snapshotContext();
      const outcome = await executeVoiceCommand(
        { type: 'send_message', text: a.text, interrupt: Boolean(a.interrupt) },
        captured,
        buildHost(),
      );
      setResult(outcome);
      speakIfEnabled(outcome.spoken);
    }
  };

  const handleClose = () => {
    cancelCommandRecording();
    disconnectRealtime();
    stopTts();
    onOpenChange(false);
  };

  if (!open) return null;

  const isRealtime = mode === 'realtime';
  const dotClass = isRealtime
    ? rtState === 'listening'
      ? 'listening'
      : rtState === 'speaking' || rtState === 'running_tool' || rtState === 'connecting'
        ? 'speaking'
        : ''
    : cmdState === 'recording'
      ? 'recording'
      : cmdState === 'processing' || speaking
        ? 'running'
        : result?.ok
          ? 'ok'
          : '';

  const stateLabel = isRealtime
    ? vc.realtimeState[rtState]
    : cmdState === 'recording'
      ? vc.listening
      : cmdState === 'processing'
        ? vc.processing
        : speaking
          ? vc.speaking
          : vc.readyHint;

  const shortcut = status?.control?.shortcut ?? 'Alt+Space';
  const ttsOn = status?.control?.tts ?? true;

  return (
    <section className="voice-control-strip" role="region" aria-label={vc.title}>
      <div className="voice-control-row">
        <div className="voice-control-left">
          <span className={`voice-control-dot ${dotClass}`} aria-hidden="true" />
          <span className="voice-control-title">{vc.title}</span>
          <span className="voice-control-state">{stateLabel}</span>
          {cmdState === 'recording' && (
            <span role="timer" className="voice-control-clock">
              {formatClock(seconds)}
            </span>
          )}
          {shortcut !== 'off' && <span className="voice-control-shortcut">{shortcut}</span>}
        </div>

        <div className="voice-control-actions">
          <div className="voice-control-mode" role="radiogroup" aria-label={vc.modeLabel}>
            <button
              type="button"
              role="radio"
              aria-checked={!isRealtime}
              className={!isRealtime ? 'on' : ''}
              onClick={() => switchMode('command')}
            >
              {vc.modes.command}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={isRealtime}
              className={isRealtime ? 'on' : ''}
              onClick={() => switchMode('realtime')}
            >
              {vc.modes.realtime}
            </button>
          </div>

          {!isRealtime ? (
            <>
              {cmdState === 'recording' ? (
                <>
                  <button type="button" className="ghost small-button" onClick={cancelCommandRecording}>
                    {t.common.cancel}
                  </button>
                  <button type="button" className="primary small-button" onClick={() => void finishCommandRecording()}>
                    {vc.stopAndRun}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="primary small-button"
                  disabled={cmdState === 'starting' || cmdState === 'processing'}
                  onClick={() => void startCommandRecording()}
                >
                  {cmdState === 'processing' || cmdState === 'starting' ? (
                    <LogoSpinner size={14} />
                  ) : (
                    <>
                      <MicIcon size={14} /> {vc.speak}
                    </>
                  )}
                </button>
              )}
              {speaking && (
                <button type="button" className="ghost small-button" onClick={stopTts}>
                  {vc.stopSpeaking}
                </button>
              )}
              {canSpeak() && (
                <button
                  type="button"
                  className="ghost small-button"
                  aria-pressed={ttsOn}
                  onClick={() =>
                    void api
                      .updateVoice({ tts: !ttsOn })
                      .then(setStatus)
                      .catch(() => {})
                  }
                >
                  {ttsOn ? vc.ttsOn : vc.ttsOff}
                </button>
              )}
            </>
          ) : (
            <>
              {rtState === 'disconnected' ? (
                <button type="button" className="primary small-button" onClick={() => void connectRealtime()}>
                  <MicIcon size={14} /> {vc.connectRealtime}
                </button>
              ) : (
                <>
                  {rtState === 'speaking' && (
                    <button type="button" className="ghost small-button" onClick={() => rtClientRef.current?.interruptSpeech()}>
                      {vc.interruptSpeech}
                    </button>
                  )}
                  <button
                    type="button"
                    className="ghost small-button"
                    aria-pressed={rtMuted}
                    onClick={() => {
                      const next = !rtMuted;
                      setRtMuted(next);
                      rtClientRef.current?.setMuted(next);
                    }}
                  >
                    {rtMuted ? vc.unmute : vc.mute}
                  </button>
                  <button type="button" className="ghost small-button" onClick={disconnectRealtime}>
                    {vc.disconnect}
                  </button>
                </>
              )}
            </>
          )}

          <a className="ghost small-button" href={settingsHref('voice')}>
            {vc.settings}
          </a>
          <DialogClose label={t.common.close} onClick={handleClose} />
        </div>
      </div>

      {hcStatus && hcStatus.settings.mode !== 'off' && (
        <div className="voice-control-host">
          <span className={`pill${hcStatus.settings.mode === 'assist' ? ' ok' : ''}`}>{vc.hostCopilot.badge(hcStatus.settings.mode)}</span>
          <select
            className="voice-control-host-select"
            aria-label={vc.hostCopilot.selectWindow}
            disabled={hcBusy || !hcStatus.supported}
            value={hcStatus.targetWindow?.id ?? ''}
            onChange={(e) => {
              const raw = e.target.value;
              const id = raw ? Number(raw) : null;
              setHcBusy(true);
              setError('');
              void api
                .hostCopilotSelectTarget(id)
                .then(() => {
                  if (id === null) {
                    setHcObs(null);
                    setHcPoint(null);
                  }
                  return refreshHostCopilot();
                })
                .catch((err: Error) => setError(err.message))
                .finally(() => setHcBusy(false));
            }}
          >
            <option value="">{vc.hostCopilot.pickWindow}</option>
            {hcWindows.map((w) => (
              <option key={w.id} value={w.id} disabled={w.denied}>
                {w.appName}
                {w.title ? ` — ${w.title.slice(0, 40)}` : ''}
                {w.denied ? ` (${vc.hostCopilot.protected})` : ''}
              </option>
            ))}
          </select>
          <button type="button" className="ghost small-button" disabled={hcBusy} onClick={() => void refreshHostCopilot()}>
            {vc.hostCopilot.refresh}
          </button>
          <button
            type="button"
            className="ghost small-button"
            disabled={hcBusy || !hcStatus.targetWindow}
            onClick={() => {
              setHcBusy(true);
              setError('');
              void api
                .hostCopilotObserve({ includeScreenshot: true })
                .then((obs) => {
                  setHcObs(obs);
                  setHcPoint(null);
                  setResult({
                    ok: true,
                    spoken: vc.hostCopilot.observed(obs.window.appName, obs.elements.length),
                    detail: obs.summary,
                  });
                })
                .catch((err: Error) => setError(err.message))
                .finally(() => setHcBusy(false));
            }}
          >
            {vc.hostCopilot.inspect}
          </button>
          <button
            type="button"
            className={`small-button ${hcStatus.emergencyStopped ? 'ghost' : 'voice-control-estop'}`}
            disabled={hcBusy}
            onClick={() => {
              setHcBusy(true);
              setError('');
              void (hcStatus.emergencyStopped ? api.hostCopilotResume() : api.hostCopilotEmergencyStop())
                .then(() => refreshHostCopilot())
                .catch((err: Error) => setError(err.message))
                .finally(() => setHcBusy(false));
            }}
          >
            {hcStatus.emergencyStopped ? vc.hostCopilot.resume : vc.hostCopilot.emergencyStop}
          </button>
          <a className="ghost small-button" href={settingsHref('labs')}>
            {vc.hostCopilot.labsLink}
          </a>
        </div>
      )}

      {hcObs?.screenshotDataUrl && (
        <div className="voice-control-host-preview">
          <div className="voice-control-host-shot">
            <img src={hcObs.screenshotDataUrl} alt={hcObs.window.appName} />
            {hcPoint && hcObs.window.bounds.width > 0 && hcObs.window.bounds.height > 0 && (
              <span
                className="voice-control-host-reticle"
                style={{
                  left: `${Math.max(0, Math.min(100, ((hcPoint.x - hcObs.window.bounds.x) / hcObs.window.bounds.width) * 100))}%`,
                  top: `${Math.max(0, Math.min(100, ((hcPoint.y - hcObs.window.bounds.y) / hcObs.window.bounds.height) * 100))}%`,
                }}
                aria-hidden="true"
              />
            )}
          </div>
        </div>
      )}

      {!isRealtime && cmdState === 'idle' && !heard && !result && !error && (
        <div className="voice-control-hints">
          <button
            type="button"
            className="voice-control-chip"
            onClick={() => void runUtterance(vc.quickCommands.waiting, snapshotContext())}
          >
            {vc.quickCommands.waiting}
          </button>
          <button
            type="button"
            className="voice-control-chip"
            onClick={() => void runUtterance(vc.quickCommands.latest, snapshotContext())}
          >
            {vc.quickCommands.latest}
          </button>
          <button
            type="button"
            className="voice-control-chip"
            onClick={() => void runUtterance(vc.quickCommands.newChat, snapshotContext())}
          >
            {vc.quickCommands.newChat}
          </button>
          {route.page === 'chat' && (
            <button
              type="button"
              className="voice-control-chip"
              onClick={() => void runUtterance(vc.quickCommands.stop, snapshotContext())}
            >
              {vc.quickCommands.stop}
            </button>
          )}
        </div>
      )}

      {(heard || result || error || (isRealtime && status?.control && !status.control.realtimeReady)) && (
        <div className="voice-control-body" aria-live="polite">
          {heard && <div className="voice-control-heard">{vc.heard(heard)}</div>}
          {error && (
            <div className="voice-control-result warn">
              {error}{' '}
              {isRealtime && status?.control && !status.control.realtimeReady && (
                <a href={settingsHref('backends')}>{t.voice.cloudOpenBackends}</a>
              )}
              {!isRealtime && status && !status.ready && <a href={settingsHref('voice')}>{vc.openVoiceSettings}</a>}
            </div>
          )}
          {!error && isRealtime && status?.control && !status.control.realtimeReady && (
            <div className="voice-control-result warn">
              {status.control.realtimeProblem ?? vc.realtimeNeedsKey} <a href={settingsHref('backends')}>{t.voice.cloudOpenBackends}</a>
            </div>
          )}
          {result && !error && (
            <>
              <div className={`voice-control-result ${result.ok ? '' : 'warn'}`}>{result.spoken}</div>
              {result.detail && result.detail !== result.spoken && <div className="voice-control-detail">{result.detail}</div>}
              {result.choices && result.choices.length > 0 && (
                <div className="voice-control-choices">
                  {result.choices.map((ch) => (
                    <button key={ch.id} type="button" className="ghost voice-control-choice" onClick={() => void runChoice(ch)}>
                      <span>{ch.label}</span>
                      {ch.detail && <span className="voice-control-choice-detail">{ch.detail}</span>}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
