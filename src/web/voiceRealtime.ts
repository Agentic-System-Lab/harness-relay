// OpenAI Realtime WebRTC client for bidirectional voice control with barge-in and tool execution.
// Exchanges SDP via Harness Relay's server (`POST /api/voice/realtime/session`) so no API key ever
// reaches the browser, and routes every tool call through the unified `executeVoiceCommand()` guard.

import { validateVoiceToolCall } from '../shared/voiceControl';
import { api } from './api';
import { executeVoiceCommand, type VoiceExecutionResult, type VoiceExecutorHost } from './voiceExecutor';

export type RealtimeConnectionState = 'disconnected' | 'connecting' | 'listening' | 'speaking' | 'running_tool';

export interface RealtimeVoiceCallbacks {
  onState: (state: RealtimeConnectionState) => void;
  onUserTranscript: (text: string) => void;
  onAssistantTranscript: (text: string, done: boolean) => void;
  onToolResult: (toolName: string, result: VoiceExecutionResult) => void;
  onError: (message: string) => void;
  onBargeIn?: () => void;
}

/** Wait briefly for ICE gathering so the SDP offer carries candidates without hanging indefinitely. */
function waitForIce(pc: RTCPeerConnection, timeoutMs = 1500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onChange);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onChange);
  });
}

export class RealtimeVoiceClient {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private stream: MediaStream | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private muted = false;
  private closed = false;
  private assistantBuf = '';

  constructor(
    private readonly host: VoiceExecutorHost,
    private readonly cb: RealtimeVoiceCallbacks,
  ) {}

  async connect(): Promise<void> {
    if (this.pc) return;
    this.closed = false;
    this.cb.onState('connecting');

    if (typeof RTCPeerConnection === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.cb.onState('disconnected');
      throw new Error('WebRTC microphone audio is not supported in this browser.');
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (this.closed) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;

      const pc = new RTCPeerConnection();
      this.pc = pc;

      const audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      this.audioEl = audioEl;
      pc.ontrack = (event) => {
        if (event.streams[0]) audioEl.srcObject = event.streams[0];
      };

      for (const track of stream.getTracks()) {
        track.enabled = !this.muted;
        pc.addTrack(track, stream);
      }

      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      dc.addEventListener('open', () => {
        if (!this.closed) this.cb.onState('listening');
      });
      dc.addEventListener('message', (event) => {
        void this.handleEvent(String(event.data ?? ''));
      });
      dc.addEventListener('close', () => {
        if (!this.closed) this.disconnect();
      });

      pc.addEventListener('connectionstatechange', () => {
        if (this.closed) return;
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected' || pc.connectionState === 'closed') {
          this.disconnect();
        }
      });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIce(pc);
      const localSdp = pc.localDescription?.sdp ?? offer.sdp ?? '';
      const answer = await api.createRealtimeVoiceSession(localSdp);
      if (this.closed) return;
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      if (dc.readyState === 'open') this.cb.onState('listening');
    } catch (err) {
      this.disconnect();
      throw err;
    }
  }

  /** Mute or unmute the local microphone track without dropping the WebRTC session. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    this.stream?.getAudioTracks().forEach((t) => {
      t.enabled = !muted;
    });
  }

  /** Stop the Realtime assistant from speaking right now (does NOT stop any running agent team). */
  interruptSpeech(): void {
    this.sendEvent({ type: 'response.cancel' });
    this.sendEvent({ type: 'output_audio_buffer.clear' });
    this.cb.onState('listening');
  }

  /** Send a text turn into the live Realtime session (e.g., after a quick UI choice). */
  sendText(text: string): void {
    if (!text.trim()) return;
    this.sendEvent({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
    });
    this.sendEvent({ type: 'response.create' });
  }

  disconnect(): void {
    if (this.closed && !this.pc && !this.stream) return;
    this.closed = true;
    try {
      this.dc?.close();
    } catch {
      /* ignore */
    }
    try {
      this.pc?.close();
    } catch {
      /* ignore */
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.audioEl) {
      this.audioEl.srcObject = null;
    }
    this.dc = null;
    this.pc = null;
    this.stream = null;
    this.audioEl = null;
    this.assistantBuf = '';
    this.cb.onState('disconnected');
  }

  private sendEvent(payload: Record<string, unknown>): void {
    if (this.dc?.readyState !== 'open') return;
    try {
      this.dc.send(JSON.stringify(payload));
    } catch {
      /* channel closed */
    }
  }

  private async handleEvent(raw: string): Promise<void> {
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = typeof ev.type === 'string' ? ev.type : '';

    if (type === 'input_audio_buffer.speech_started') {
      this.cb.onBargeIn?.();
      this.cb.onState('listening');
      return;
    }

    if (type === 'output_audio_buffer.started' || type === 'response.audio.delta' || type === 'response.output_audio.delta') {
      this.cb.onState('speaking');
      return;
    }

    if (type === 'output_audio_buffer.stopped' || type === 'response.done') {
      this.cb.onState('listening');
      return;
    }

    if (type === 'conversation.item.input_audio_transcription.completed') {
      const transcript = typeof ev.transcript === 'string' ? ev.transcript.trim() : '';
      if (transcript) this.cb.onUserTranscript(transcript);
      return;
    }

    if (type === 'response.audio_transcript.delta' || type === 'response.output_audio_transcript.delta') {
      const delta = typeof ev.delta === 'string' ? ev.delta : '';
      if (delta) {
        this.assistantBuf += delta;
        this.cb.onAssistantTranscript(this.assistantBuf, false);
      }
      return;
    }

    if (type === 'response.audio_transcript.done' || type === 'response.output_audio_transcript.done') {
      const text = typeof ev.transcript === 'string' ? ev.transcript : this.assistantBuf;
      this.assistantBuf = '';
      if (text.trim()) this.cb.onAssistantTranscript(text.trim(), true);
      return;
    }

    if (type === 'error') {
      const err = ev.error as { message?: string } | undefined;
      if (err?.message) this.cb.onError(err.message);
      return;
    }

    if (type === 'response.function_call_arguments.done') {
      const callId = typeof ev.call_id === 'string' ? ev.call_id : '';
      const name = typeof ev.name === 'string' ? ev.name : '';
      const argsRaw = typeof ev.arguments === 'string' ? ev.arguments : '{}';
      if (!callId || !name) return;

      this.cb.onState('running_tool');
      let parsedArgs: unknown = {};
      try {
        parsedArgs = JSON.parse(argsRaw);
      } catch {
        parsedArgs = {};
      }

      const command = validateVoiceToolCall(name, parsedArgs);
      const captured = this.host.getContext();
      let result: VoiceExecutionResult;
      try {
        result = await executeVoiceCommand(command, captured, this.host);
      } catch (err) {
        result = { ok: false, spoken: (err as Error).message, data: { error: (err as Error).message } };
      }
      this.cb.onToolResult(name, result);

      this.sendEvent({
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: callId,
          output: JSON.stringify({ ok: result.ok, summary: result.spoken, ...(result.data ?? {}) }),
        },
      });
      this.sendEvent({ type: 'response.create' });
      this.cb.onState('listening');
    }
  }
}
