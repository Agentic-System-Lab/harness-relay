// Singleton client-side recording manager so live capture survives route switches between chats/boards.

import type { ActiveMeetingSummary, MeetingSummaryRequest, MeetingView } from '../shared/types';
import { api } from './api';
import { MeetingCaptureSession, type CaptureWarning } from './meetingCapture';
import { ttsPlayer } from './ttsPlayer';

export interface MeetingClientSnapshot {
  /** Currently recording or paused meeting across the server (drives GlobalMeetingStrip & sidebar dot). */
  active: ActiveMeetingSummary | null;
  /** Live audio levels when this browser tab owns the capture session. */
  levels: { me: number; them: number };
  /** Whether this tab owns an active screen/video track for instant frame snapshots. */
  hasVideoFrame: boolean;
  /** Non-fatal capture warning (system audio denied, silent others, queue drop). */
  warning: CaptureWarning | null;
  /** Latest capture error message. */
  error: string;
}

type Listener = (s: MeetingClientSnapshot) => void;

class MeetingManager {
  private session: MeetingCaptureSession | null = null;
  private convId: string | null = null;
  private activeOpts: { mic: boolean; systemAudio: boolean; captureScreen: boolean } | null = null;
  private snapshot: MeetingClientSnapshot = {
    active: null,
    levels: { me: 0, them: 0 },
    hasVideoFrame: false,
    warning: null,
    error: '',
  };
  private listeners = new Set<Listener>();

  getSnapshot(): MeetingClientSnapshot {
    return this.snapshot;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  isCapturing(convId: string): boolean {
    return this.session !== null && this.convId === convId;
  }

  captureOptions(convId: string): { mic: boolean; systemAudio: boolean; captureScreen: boolean } | null {
    return this.convId === convId ? this.activeOpts : null;
  }

  currentElapsedMs(fallbackMs: number): number {
    return this.session ? this.session.elapsedMs() : fallbackMs;
  }

  clearWarning(): void {
    this.set({ warning: null });
  }

  clearError(): void {
    this.set({ error: '' });
  }

  async refreshActive(): Promise<ActiveMeetingSummary | null> {
    try {
      const { active } = await api.activeMeeting();
      this.set({ active });
      return active;
    } catch {
      return this.snapshot.active;
    }
  }

  syncFromMeeting(m: MeetingView | null): void {
    if (!m) {
      if (this.snapshot.active && this.convId === null) void this.refreshActive();
      return;
    }
    if (m.status === 'recording' || m.status === 'paused') {
      const next = {
        id: m.id,
        conversationId: m.conversationId,
        title: m.title,
        status: m.status,
        elapsedMs: this.isCapturing(m.conversationId) ? this.session!.elapsedMs() : m.elapsedMs,
        startedAt: m.startedAt,
        updatedAt: m.updatedAt,
      };
      const cur = this.snapshot.active;
      if (
        cur &&
        cur.id === next.id &&
        cur.conversationId === next.conversationId &&
        cur.title === next.title &&
        cur.status === next.status &&
        cur.updatedAt === next.updatedAt
      ) {
        return;
      }
      this.set({ active: next });
    } else if (this.snapshot.active?.conversationId === m.conversationId) {
      this.set({ active: null });
    }
  }

  async start(
    convId: string,
    opts: { title?: string; initialElapsedMs: number; mic: boolean; systemAudio: boolean; captureScreen: boolean },
  ): Promise<MeetingView> {
    // If another conversation is actively recording (in this tab or another), fail cleanly via the
    // server's 409 lock without tearing down the active capture or prompting for media permissions.
    if (
      (this.session && this.convId !== convId) ||
      (this.snapshot.active && this.snapshot.active.conversationId !== convId && this.snapshot.active.status === 'recording')
    ) {
      await api.startMeeting(convId, { title: opts.title });
    }
    if (this.session && this.convId === convId) await this.stopLocalCapture({ flush: false });
    this.set({ warning: null, error: '' });
    const capture = new MeetingCaptureSession({
      convId,
      initialElapsedMs: opts.initialElapsedMs,
      mic: opts.mic,
      systemAudio: opts.systemAudio,
      captureScreen: opts.captureScreen,
      onLevels: (levels) => this.set({ levels }),
      onWarning: (warning) => this.set({ warning }),
      onError: (error) => this.set({ error }),
      onVideoEnded: () => this.set({ hasVideoFrame: false }),
      onEndedBySystem: () => {
        const endedConv = this.convId;
        this.session = null;
        this.convId = null;
        this.activeOpts = null;
        ttsPlayer.setCaptureActive(false, 'meeting');
        this.set({ hasVideoFrame: false, levels: { me: 0, them: 0 } });
        if (endedConv)
          void api
            .pauseMeeting(endedConv, {})
            .catch(() => undefined)
            .finally(() => void this.refreshActive());
        else void this.refreshActive();
      },
    });
    ttsPlayer.setCaptureActive(true, 'meeting');
    let started: Awaited<ReturnType<typeof capture.start>>;
    try {
      started = await capture.start();
    } catch (err) {
      ttsPlayer.setCaptureActive(false, 'meeting');
      throw err;
    }
    const { audioMode, hasScreen } = started;
    try {
      const { meeting } = await api.startMeeting(convId, {
        audioMode,
        captureScreen: hasScreen,
        title: opts.title,
      });
      this.session = capture;
      this.convId = convId;
      this.activeOpts = { mic: opts.mic, systemAudio: opts.systemAudio, captureScreen: hasScreen };
      this.set({ hasVideoFrame: hasScreen });
      this.syncFromMeeting(meeting);
      return meeting;
    } catch (err) {
      ttsPlayer.setCaptureActive(false, 'meeting');
      await capture.stop({ flush: false }).catch(() => undefined);
      throw err;
    }
  }

  async pause(convId: string): Promise<MeetingView> {
    const elapsedMs = this.isCapturing(convId) ? await this.stopLocalCapture() : undefined;
    const { meeting } = await api.pauseMeeting(convId, elapsedMs !== undefined ? { elapsedMs } : {});
    this.syncFromMeeting(meeting);
    return meeting;
  }

  async stop(convId: string): Promise<MeetingView> {
    const elapsedMs = this.isCapturing(convId) ? await this.stopLocalCapture() : undefined;
    const { meeting } = await api.stopMeeting(convId, elapsedMs !== undefined ? { elapsedMs } : {});
    this.syncFromMeeting(meeting);
    return meeting;
  }

  async summarize(convId: string, req: MeetingSummaryRequest): Promise<MeetingView> {
    const elapsedMs = this.isCapturing(convId) ? await this.stopLocalCapture() : undefined;
    const { meeting } = await api.summarizeMeeting(convId, { ...req, ...(elapsedMs !== undefined ? { elapsedMs } : {}) });
    this.syncFromMeeting(meeting);
    return meeting;
  }

  async discard(convId: string): Promise<MeetingView> {
    if (this.isCapturing(convId)) await this.stopLocalCapture({ flush: false });
    const { meeting } = await api.discardMeeting(convId);
    this.syncFromMeeting(meeting);
    return meeting;
  }

  /** Clears local capture and active strip immediately when a conversation is deleted. */
  async onConversationDeleted(convId: string): Promise<void> {
    if (this.isCapturing(convId)) await this.stopLocalCapture({ flush: false });
    if (this.snapshot.active?.conversationId === convId) {
      this.set({ active: null });
    }
    void this.refreshActive();
  }

  async captureFrameFile(): Promise<File | null> {
    if (!this.session) return null;
    return this.session.captureFrameFile();
  }

  private async stopLocalCapture(options: { flush?: boolean } = {}): Promise<number | undefined> {
    const s = this.session;
    this.session = null;
    this.convId = null;
    this.activeOpts = null;
    ttsPlayer.setCaptureActive(false, 'meeting');
    this.set({ hasVideoFrame: false, levels: { me: 0, them: 0 } });
    if (!s) return undefined;
    return s.stop(options);
  }

  private set(patch: Partial<MeetingClientSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const fn of this.listeners) fn(this.snapshot);
  }
}

export const meetingManager = new MeetingManager();
