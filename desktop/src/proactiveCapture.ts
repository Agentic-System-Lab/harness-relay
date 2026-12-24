/**
 * Desktop-side host screen capture & idle/privacy gate for Labs Proactive assistant.
 *
 * Intentionally imports NO `electron` APIs directly (all platform hooks are injected from
 * `desktop/src/main.ts`) so every gate, MSE diff, Wayland guard, and single-in-flight rule
 * can be unit-tested in Node without Electron.
 */

import { randomBytes } from 'node:crypto';
import { PROACTIVE_LIMITS, computeNormalizedMse, proactiveCaptureGate, windowMatchesExcluded } from '../../src/shared/proactive';
import type { DesktopToServer, ProactiveMode } from '../../src/shared/types';

export interface ProactiveCaptureConfig {
  enabled: boolean;
  mode: ProactiveMode;
  paused: boolean;
  intervalSec: number;
  idleTimeoutSec: number;
  hotkey: string;
  excludedApps: string[];
  batterySaver: boolean;
}

export interface CapturedScreenFrame {
  /** Base64-encoded JPEG (already resized/compressed). */
  dataBase64: string;
  width: number;
  height: number;
  /** Compact 64x36 grayscale luma vector for fast MSE diffing. */
  luma64x36: Uint8Array;
  appName?: string;
  windowTitle?: string;
  fullscreen?: boolean;
}

export interface ProactiveCaptureHost {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** True when the OS grants Screen Recording permission (`systemPreferences.getMediaAccessStatus('screen') === 'granted'` on macOS). */
  hasScreenPermission(): boolean;
  /** True when one of Harness Relay's own windows is currently focused (zero-permission self-exclusion). */
  isRelayFocused(): boolean;
  /** Visible window titles (zero Accessibility permission; from `desktopCapturer` window sources). */
  visibleWindowTitles(): Promise<string[]>;
  /** Captures the active display where the cursor sits; returns `undefined` if unavailable. */
  grabDisplay(maxWidth: number, jpegQuality: number): Promise<CapturedScreenFrame | undefined>;
  /** Seconds since last OS input (`powerMonitor.getSystemIdleTime()`). */
  idleSeconds(): number;
  /** True when running on battery (`powerMonitor.isOnBatteryPower()`). */
  onBattery(): boolean;
  /** Registers or unregisters the global visual-ask shortcut. */
  setHotkey(accelerator: string | undefined, onTrigger: () => void): void;
  /** Sends a `DesktopToServer` message over the authenticated parent channel (with backpressure check). */
  send(msg: DesktopToServer): boolean;
  now?: () => number;
}

/** Detects Linux Wayland sessions where `desktopCapturer.getSources()` opens a system portal picker each call. */
export function isLinuxWayland(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  if (platform !== 'linux') return false;
  return env.XDG_SESSION_TYPE?.toLowerCase() === 'wayland' || Boolean(env.WAYLAND_DISPLAY);
}

/** Converts an RGBA/BGRA raw bitmap buffer into a compact grayscale luma array for MSE comparison. */
export function bitmapToLuma(rgba: Uint8Array): Uint8Array {
  const pixels = Math.floor(rgba.length / 4);
  const out = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    // Fast perceptual luma approximation (works cleanly for both BGRA and RGBA ordering).
    out[i] = (rgba[o]! * 3 + rgba[o + 1]! * 6 + rgba[o + 2]!) / 10;
  }
  return out;
}

/** Safety timeout so a lost frame ack can never wedge single-in-flight forever. */
const INFLIGHT_TIMEOUT_MS = 45_000;

export class ProactiveCaptureController {
  private config: ProactiveCaptureConfig = {
    enabled: false,
    mode: 'off',
    paused: false,
    intervalSec: 45,
    idleTimeoutSec: 300,
    hotkey: 'CommandOrControl+Shift+Space',
    excludedApps: [],
    batterySaver: true,
  };
  private timer?: ReturnType<typeof setTimeout>;
  private sleeping = false;
  private inflightFrameId?: string;
  private inflightSince = 0;
  private lastLuma?: Uint8Array;
  private lastSentAt = 0;
  private lastReportedState?: string;
  private readonly now: () => number;

  constructor(private readonly host: ProactiveCaptureHost) {
    this.now = host.now ?? Date.now;
  }

  /** Applies updated server configuration, registers/unregisters hotkey, and schedules ambient ticks. */
  applyConfig(next: ProactiveCaptureConfig): void {
    const prevHotkey = this.config.enabled ? this.config.hotkey : undefined;
    this.config = { ...next, excludedApps: [...next.excludedApps] };
    const nextHotkey = next.enabled ? next.hotkey : undefined;
    if (prevHotkey !== nextHotkey) {
      this.host.setHotkey(nextHotkey, () => void this.capture('hotkey'));
    }
    this.clearTimer();
    if (!next.enabled) {
      this.lastLuma = undefined;
      this.inflightFrameId = undefined;
      return;
    }
    this.reportHostState();
    this.scheduleNextTick();
  }

  /** Called when Electron's `powerMonitor` reports suspend / lock-screen / resume / unlock. */
  setSleeping(sleeping: boolean): void {
    this.sleeping = sleeping;
    if (sleeping) {
      this.lastLuma = undefined;
      this.clearTimer();
    } else if (this.config.enabled) {
      this.scheduleNextTick();
    }
    this.reportHostState();
  }

  /** Acknowledges completion of a frame on the server, lifting the single-in-flight guard. */
  ackFrame(frameId: string): void {
    if (this.inflightFrameId === frameId) {
      this.inflightFrameId = undefined;
      this.inflightSince = 0;
    }
  }

  stop(): void {
    this.clearTimer();
    this.host.setHotkey(undefined, () => {});
    this.lastLuma = undefined;
    this.inflightFrameId = undefined;
  }

  /** Triggers an immediate screen observation (hotkey or ambient timer). */
  async capture(trigger: 'ambient' | 'hotkey'): Promise<boolean> {
    const ts = this.now();
    const wayland = isLinuxWayland(this.host.platform, this.host.env);
    const permissionOk = this.host.hasScreenPermission();
    const idleSec = this.host.idleSeconds();
    const idleOrAsleep = this.sleeping || (this.config.idleTimeoutSec > 0 && idleSec >= this.config.idleTimeoutSec);

    this.reportHostState();

    // Enforce single-in-flight backpressure for ambient frames (hotkey overrides stale inflight).
    if (this.inflightFrameId && ts - this.inflightSince < INFLIGHT_TIMEOUT_MS) {
      if (trigger === 'ambient') return false;
    }

    // Zero-permission self-focus check + zero-Accessibility visible-window exclusion check.
    const relayFocused = trigger === 'ambient' && this.host.isRelayFocused();
    let windowExcluded = relayFocused;
    let windowTitles: string[] = [];
    if (!windowExcluded && permissionOk && !(wayland && trigger === 'ambient')) {
      try {
        windowTitles = await this.host.visibleWindowTitles();
        windowExcluded = windowMatchesExcluded(windowTitles, this.config.excludedApps);
      } catch {
        // Fail closed when window enumeration fails so sensitive apps are never captured unguarded.
        windowExcluded = true;
      }
    }

    const allowed = proactiveCaptureGate({
      mode: this.config.mode,
      trigger,
      paused: this.config.paused,
      hostIdleOrAsleep: idleOrAsleep,
      meetingRecording: false, // Server enforces active meeting pause
      waylandAmbient: wayland,
      permissionOk,
      windowExcluded,
    });
    if (!allowed) return false;

    const maxWidth = trigger === 'hotkey' ? 1440 : 960;
    const quality = trigger === 'hotkey' ? 75 : 65;
    const shot = await this.host.grabDisplay(maxWidth, quality);
    if (!shot || !shot.dataBase64) return false;

    // Enforce strict base64 size cap before sending over parentPort / WSL2 stdio.
    const cap = trigger === 'hotkey' ? PROACTIVE_LIMITS.hotkeyFrameBase64Max : PROACTIVE_LIMITS.ambientFrameBase64Max;
    if (shot.dataBase64.length > cap) return false;

    const mseDiff = this.lastLuma ? computeNormalizedMse(this.lastLuma, shot.luma64x36) : 1.0;
    if (
      trigger === 'ambient' &&
      mseDiff < PROACTIVE_LIMITS.defaultDiffThreshold &&
      ts - this.lastSentAt < PROACTIVE_LIMITS.maxQuietResendSec * 1000
    ) {
      return false;
    }

    const fallbackTitle = windowTitles.find((title) => {
      const low = title.trim().toLowerCase();
      return low.length > 0 && !low.includes('harness relay');
    });
    const effectiveTitle = shot.windowTitle || fallbackTitle;
    const frameId = `fr_${randomBytes(5).toString('hex')}`;
    const ok = this.host.send({
      type: 'proactive-frame',
      frameId,
      trigger,
      capturedAt: ts,
      mime: 'image/jpeg',
      dataBase64: shot.dataBase64,
      width: shot.width,
      height: shot.height,
      mseDiff,
      ...(shot.appName ? { appName: shot.appName } : {}),
      ...(effectiveTitle ? { windowTitle: effectiveTitle.slice(0, PROACTIVE_LIMITS.windowTitleChars) } : {}),
      onBattery: this.host.onBattery(),
      ...(shot.fullscreen ? { fullscreen: true } : {}),
    });
    if (!ok) return false;

    this.inflightFrameId = frameId;
    this.inflightSince = ts;
    this.lastLuma = shot.luma64x36;
    this.lastSentAt = ts;
    return true;
  }

  private reportHostState(): void {
    if (!this.config.enabled) return;
    const wayland = isLinuxWayland(this.host.platform, this.host.env);
    const permissionOk = this.host.hasScreenPermission();
    const idleSec = this.host.idleSeconds();
    const onBattery = this.host.onBattery();
    const state: Extract<DesktopToServer, { type: 'proactive-host-state' }>['state'] = !permissionOk
      ? 'permission_denied'
      : wayland && this.config.mode === 'ambient'
        ? 'wayland'
        : this.sleeping
          ? 'sleeping'
          : this.config.idleTimeoutSec > 0 && idleSec >= this.config.idleTimeoutSec
            ? 'idle'
            : 'active';
    const key = `${state}:${onBattery}`;
    if (this.lastReportedState === key) return;
    this.lastReportedState = key;
    this.host.send({ type: 'proactive-host-state', state, idleSeconds: Math.round(idleSec), onBattery });
  }

  private scheduleNextTick(): void {
    this.clearTimer();
    if (!this.config.enabled || this.config.mode !== 'ambient' || this.config.paused || this.sleeping) return;
    const baseMs = Math.max(15, this.config.intervalSec) * 1000;
    const delayMs = this.config.batterySaver && this.host.onBattery() ? baseMs * 2 : baseMs;
    this.timer = setTimeout(() => {
      void this.capture('ambient').finally(() => this.scheduleNextTick());
    }, delayMs);
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
