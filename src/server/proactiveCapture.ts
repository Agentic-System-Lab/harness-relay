/*
 * Standalone local OS-native screen capture host for Labs → Proactive assistant (`src/server/proactiveCapture.ts`).
 *
 * Used ONLY when Harness Relay runs standalone (`npm start` / `npm run dev`) without the Electron desktop app,
 * on a local signed-in GUI session (macOS Aqua, Linux X11 with `import`/`ffmpeg`/`scrot`, or Windows desktop).
 * Docker, Codespaces, SSH, and WSL2 without the Windows desktop app cleanly report `available: false`.
 *
 * Security & privacy invariants:
 * - Zero shell interpolation: every child process runs directly via `runProcess()` (`src/server/process.ts`);
 *   the Windows PowerShell script is fixed text with dimensions/quality passed exclusively in env vars.
 * - Zero persistent screenshots: stdout pipes on Linux (`import`/`ffmpeg`) and Windows; on macOS (`screencapture`)
 *   and Linux `scrot`, captures use an owner-only `0o700` folder inside `relayTmpDir()` (`RUN_TMP_PREFIXES.proactive`,
 *   denied to all sandboxes and auto-cleaned on startup) and are unconditionally removed in `finally`.
 * - Zero Accessibility permission & fail-closed window exclusion: probes active app/window via `lsappinfo` (macOS),
 *   `xdotool` (Linux X11), or `GetForegroundWindow` (Windows), failing closed if an active probe errors.
 */

import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PROACTIVE_LIMITS, computeNormalizedMse, proactiveCaptureGate, windowMatchesExcluded } from '../shared/proactive';
import type { DesktopToServer, ServerToDesktop } from '../shared/types';
import { macGuiSession } from './browser/handover';
import { findOnPath } from './executable';
import { runProcess, type SpawnOptions, type SpawnResult } from './process';
import { RUN_TMP_PREFIXES, relayTmpDir } from './protect';

type ProactiveConfigMsg = Extract<ServerToDesktop, { type: 'proactive-config' }>;
type ProactiveFrameMsg = Extract<DesktopToServer, { type: 'proactive-frame' }>;
type ProactiveHostStateMsg = Extract<DesktopToServer, { type: 'proactive-host-state' }>;

export type NativeCaptureBackend = 'macos' | 'linux-import' | 'linux-ffmpeg' | 'linux-scrot' | 'windows' | 'wayland' | 'none';

export interface NativeCaptureSupport {
  available: boolean;
  backend: NativeCaptureBackend;
  wayland: boolean;
  bins: {
    capture?: string;
    sips?: string;
    ioreg?: string;
    lsappinfo?: string;
    pmset?: string;
    xdotool?: string;
    xprintidle?: string;
  };
}

export interface NativeCaptureDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  macGui?: () => boolean;
  findBin?: (name: string) => string | undefined;
  run?: (opts: SpawnOptions) => Promise<SpawnResult>;
  tmpRoot?: () => string;
  now?: () => number;
  onFrame: (frame: ProactiveFrameMsg) => void | Promise<unknown>;
  onHostState: (state: ProactiveHostStateMsg) => void;
}

const INFLIGHT_TIMEOUT_MS = 60_000;
const PROBE_TIMEOUT_MS = 4000;
const WINDOWS_PROBE_TIMEOUT_MS = 8000;
const CAPTURE_TIMEOUT_MS = 10_000;

/**
 * Fixed PowerShell script for interactive Windows desktop capture (no string interpolation;
 * maxWidth and jpegQuality arrive via `RELAY_CAP_MAX_WIDTH` and `RELAY_CAP_QUALITY` env vars).
 */
export const WINDOWS_CAPTURE_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class RelayNativeCap {
  [StructLayout(LayoutKind.Sequential)]
  public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static uint IdleMs() {
    var info = new LASTINPUTINFO();
    info.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    if (!GetLastInputInfo(ref info)) return 0;
    return unchecked((uint)Environment.TickCount - info.dwTime);
  }
  public static string ActiveTitle() {
    var h = GetForegroundWindow();
    if (h == IntPtr.Zero) return "";
    var sb = new StringBuilder(256);
    GetWindowText(h, sb, sb.Capacity);
    return sb.ToString();
  }
}
"@
$idleSec = [int][Math]::Floor([RelayNativeCap]::IdleMs() / 1000)
$title = [RelayNativeCap]::ActiveTitle()
$maxW = [int]($env:RELAY_CAP_MAX_WIDTH)
if ($maxW -lt 320) { $maxW = 960 }
$qual = [long]($env:RELAY_CAP_QUALITY)
if ($qual -lt 30 -or $qual -gt 95) { $qual = 65 }
$mode = $env:RELAY_CAP_PROBE_ONLY
if ($mode -eq "1") {
  @{ idleSec = $idleSec; windowTitle = $title } | ConvertTo-Json -Compress
  exit 0
}
[void][RelayNativeCap]::SetProcessDPIAware()
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$g.Dispose()
$targetW = [Math]::Min($maxW, [Math]::Max(320, $bounds.Width))
$targetH = [Math]::Max(180, [int][Math]::Round($targetW * ($bounds.Height / [double][Math]::Max(1, $bounds.Width))))
$scaled = New-Object System.Drawing.Bitmap($targetW, $targetH)
$sg = [System.Drawing.Graphics]::FromImage($scaled)
$sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
$sg.DrawImage($bmp, 0, 0, $targetW, $targetH)
$sg.Dispose()
$bmp.Dispose()
$ms = New-Object System.IO.MemoryStream
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, $qual)
$scaled.Save($ms, $codec, $ep)
$scaled.Dispose()
$b64 = [Convert]::ToBase64String($ms.ToArray())
$ms.Dispose()
@{ idleSec = $idleSec; windowTitle = $title; width = $targetW; height = $targetH; dataBase64 = $b64 } | ConvertTo-Json -Compress
`.trim();

/** Detects whether the current standalone host can perform local OS-native screen observation. */
export function detectNativeCaptureSupport(opts?: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  macGui?: () => boolean;
  findBin?: (name: string) => string | undefined;
}): NativeCaptureSupport {
  const platform = opts?.platform ?? process.platform;
  const env = opts?.env ?? process.env;
  const find = opts?.findBin ?? ((name: string) => findOnPath(name, env, platform));

  if (env.RELAY_PROACTIVE_NATIVE === 'off') {
    return { available: false, backend: 'none', wayland: false, bins: {} };
  }

  if (platform === 'darwin') {
    const hasGui = (opts?.macGui ?? macGuiSession)();
    const capture = find('screencapture');
    const lsappinfo = find('lsappinfo');
    // Require `lsappinfo` so frontmost app exclusion can never fail open.
    if (!hasGui || !capture || !lsappinfo) {
      return { available: false, backend: 'none', wayland: false, bins: {} };
    }
    return {
      available: true,
      backend: 'macos',
      wayland: false,
      bins: {
        capture,
        sips: find('sips'),
        ioreg: find('ioreg'),
        lsappinfo,
        pmset: find('pmset'),
      },
    };
  }

  if (platform === 'linux') {
    // WSL2 standalone server runs inside Linux without a direct Windows desktop unless Electron runs on Windows.
    if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) {
      return { available: false, backend: 'none', wayland: false, bins: {} };
    }
    const isWayland = (env.XDG_SESSION_TYPE ?? '').toLowerCase() === 'wayland' || (Boolean(env.WAYLAND_DISPLAY) && !env.DISPLAY);
    if (isWayland) {
      return { available: true, backend: 'wayland', wayland: true, bins: {} };
    }
    if (!env.DISPLAY) {
      return { available: false, backend: 'none', wayland: false, bins: {} };
    }
    // Require `xdotool` on Linux X11 so active window exclusion never fails open.
    const xdotool = find('xdotool');
    if (!xdotool) {
      return { available: false, backend: 'none', wayland: false, bins: {} };
    }
    const xprintidle = find('xprintidle');
    const imp = find('import');
    if (imp) {
      return {
        available: true,
        backend: 'linux-import',
        wayland: false,
        bins: { capture: imp, xdotool, xprintidle },
      };
    }
    const ff = find('ffmpeg');
    if (ff) {
      return {
        available: true,
        backend: 'linux-ffmpeg',
        wayland: false,
        bins: { capture: ff, xdotool, xprintidle },
      };
    }
    const sc = find('scrot');
    if (sc) {
      return {
        available: true,
        backend: 'linux-scrot',
        wayland: false,
        bins: { capture: sc, xdotool, xprintidle },
      };
    }
    return { available: false, backend: 'none', wayland: false, bins: {} };
  }

  if (platform === 'win32') {
    if (!env.SESSIONNAME) {
      return { available: false, backend: 'none', wayland: false, bins: {} };
    }
    const ps = find('powershell.exe') ?? find('pwsh.exe');
    if (!ps) {
      return { available: false, backend: 'none', wayland: false, bins: {} };
    }
    return {
      available: true,
      backend: 'windows',
      wayland: false,
      bins: { capture: ps },
    };
  }

  return { available: false, backend: 'none', wayland: false, bins: {} };
}

/** Parses `HIDIdleTime = <nanoseconds>` from `ioreg -c IOHIDSystem` output. */
export function parseMacIdleSeconds(stdout: string): number {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(stdout);
  if (!m) return 0;
  const ns = Number(m[1]);
  return Number.isFinite(ns) && ns >= 0 ? Math.floor(ns / 1e9) : 0;
}

/** Parses `"LSDisplayName"="<App>"` from `lsappinfo info -only name` output. */
export function parseMacFrontAppName(stdout: string): string | undefined {
  const m = /"LSDisplayName"\s*=\s*"([^"]+)"/.exec(stdout);
  return m?.[1]?.trim() || undefined;
}

/** Parses `pmset -g batt` output to detect battery power. */
export function parseMacOnBattery(stdout: string): boolean {
  return /Battery Power/i.test(stdout);
}

/**
 * Pure-JS 256-byte perceptual signature extracted from the JPEG entropy scan payload (after `FF DA`),
 * allowing Tier-0 unchanged-frame skipping without native image decoding dependencies.
 */
export function computeJpegSignature(jpeg: Buffer): Uint8Array {
  const sig = new Uint8Array(256);
  if (jpeg.length === 0) return sig;
  // Locate Start of Scan (FF DA) so header metadata changes do not dominate the signature.
  let start = 0;
  for (let i = 0; i < jpeg.length - 1; i++) {
    if (jpeg[i] === 0xff && jpeg[i + 1] === 0xda) {
      start = Math.min(jpeg.length - 1, i + 14);
      break;
    }
  }
  const span = Math.max(1, jpeg.length - start);
  for (let b = 0; b < 256; b++) {
    const from = start + Math.floor((b * span) / 256);
    const to = Math.max(from + 1, start + Math.floor(((b + 1) * span) / 256));
    let sum = 0;
    let count = 0;
    for (let i = from; i < to && i < jpeg.length; i++) {
      sum += jpeg[i]!;
      count++;
    }
    sig[b] = count > 0 ? Math.round(sum / count) : 0;
  }
  return sig;
}

/**
 * Local OS-native capture controller for standalone `npm start` servers.
 * Mirrors `desktop/src/proactiveCapture.ts` using the exact same `ProactiveConfigMsg` / `proactiveCaptureGate`
 * contract so `ProactiveService` requires zero mode-specific branching.
 */
export class NativeProactiveCapture {
  readonly support: NativeCaptureSupport;
  private readonly env: NodeJS.ProcessEnv;
  private readonly run: (opts: SpawnOptions) => Promise<SpawnResult>;
  private readonly tmpRoot: () => string;
  private readonly now: () => number;
  private config: Omit<ProactiveConfigMsg, 'type'> = {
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
  private abort?: AbortController;
  private capturing = false;
  private stopped = false;
  private lastOnBattery = false;
  private inflightFrameId?: string;
  private inflightSince = 0;
  private lastHash = '';
  private lastSig?: Uint8Array;
  private lastSentAt = 0;
  private lastHostState?: ProactiveHostStateMsg['state'];

  constructor(private readonly deps: NativeCaptureDeps) {
    this.env = deps.env ?? process.env;
    this.run = deps.run ?? runProcess;
    this.tmpRoot = deps.tmpRoot ?? (() => relayTmpDir());
    this.now = deps.now ?? Date.now;
    this.support = detectNativeCaptureSupport({
      platform: deps.platform,
      env: this.env,
      macGui: deps.macGui,
      findBin: deps.findBin,
    });
  }

  get available(): boolean {
    return this.support.available;
  }

  applyConfig(msg: Omit<ProactiveConfigMsg, 'type'>): void {
    this.stopped = false;
    this.config = { ...msg, excludedApps: [...msg.excludedApps] };
    this.clearTimer();
    if (!this.support.available) return;
    if (this.support.wayland) {
      this.reportState('wayland', 0, false);
      return;
    }
    if (!msg.enabled || msg.mode === 'off' || msg.paused) {
      this.abort?.abort();
      if (!msg.enabled || msg.mode === 'off') {
        this.lastHash = '';
        this.lastSig = undefined;
        this.inflightFrameId = undefined;
      }
      return;
    }
    if (msg.mode === 'ambient' && !msg.paused) {
      this.scheduleNext(this.lastOnBattery);
    }
  }

  ackFrame(frameId: string): void {
    if (this.inflightFrameId === frameId) this.inflightFrameId = undefined;
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
    this.abort?.abort();
    this.abort = undefined;
    this.capturing = false;
    this.lastHash = '';
    this.lastSig = undefined;
    this.inflightFrameId = undefined;
  }

  /** Performs one guarded capture (`ambient` timer tick or explicit `hotkey` on-demand API capture). */
  async capture(trigger: 'ambient' | 'hotkey'): Promise<boolean> {
    if (this.stopped || !this.support.available) return false;
    const ts = this.now();

    if (this.support.wayland) {
      this.reportState('wayland', 0, false);
      return false;
    }

    if (this.capturing) {
      if (trigger === 'ambient') return false;
      this.abort?.abort();
    }

    if (this.inflightFrameId && ts - this.inflightSince < INFLIGHT_TIMEOUT_MS) {
      if (trigger === 'ambient') return false;
    }

    const ctrl = new AbortController();
    this.abort = ctrl;
    this.capturing = true;
    try {
      const probe = await this.probeHost(ctrl.signal);
      if (ctrl.signal.aborted || this.stopped) return false;
      this.lastOnBattery = probe.onBattery;

      const idleOrAsleep = this.config.idleTimeoutSec > 0 && probe.idleSec >= this.config.idleTimeoutSec;
      // Do not clobber `permission_denied` before a real capture succeeds; otherwise reading Settings
      // or being idle would hide the macOS Screen Recording guidance while permission is still denied.
      if (this.lastHostState !== 'permission_denied') {
        this.reportState(idleOrAsleep ? 'idle' : 'active', probe.idleSec, probe.onBattery);
      }

      const titles = [probe.appName, probe.windowTitle].filter((s): s is string => Boolean(s));
      const relayFocused = trigger === 'ambient' && titles.some((t) => t.toLowerCase().includes('harness relay'));
      const windowExcluded = probe.probeFailed || relayFocused || windowMatchesExcluded(titles, this.config.excludedApps);

      const allowed = proactiveCaptureGate({
        mode: this.config.mode,
        trigger,
        paused: this.config.paused,
        hostIdleOrAsleep: idleOrAsleep,
        meetingRecording: false, // Server enforces active meeting pause
        waylandAmbient: this.support.wayland,
        permissionOk: true,
        windowExcluded,
      });
      if (!allowed) return false;

      const maxWidth = trigger === 'hotkey' ? 1440 : 960;
      const quality = trigger === 'hotkey' ? 75 : 65;
      const cap = trigger === 'hotkey' ? PROACTIVE_LIMITS.hotkeyFrameBase64Max : PROACTIVE_LIMITS.ambientFrameBase64Max;

      const shot = await this.captureScreen(maxWidth, quality, cap, ctrl.signal);
      if (ctrl.signal.aborted || this.stopped) return false;
      if (shot.permissionDenied) {
        this.reportState('permission_denied', probe.idleSec, probe.onBattery);
        return false;
      }
      if (!shot.jpeg || shot.jpeg.length === 0) return false;

      // Re-check any foreground metadata captured alongside the bitmap (prevents Windows TOCTOU between probe and capture).
      const shotTitles = [shot.appName, shot.windowTitle].filter((s): s is string => Boolean(s));
      if (shotTitles.length > 0) {
        const shotRelayFocused = trigger === 'ambient' && shotTitles.some((t) => t.toLowerCase().includes('harness relay'));
        if (shotRelayFocused || windowMatchesExcluded(shotTitles, this.config.excludedApps)) {
          return false;
        }
      }

      // Recover cleanly from an earlier `permission_denied` once a real capture succeeded, before handing frame to server.
      if (this.lastHostState === 'permission_denied') {
        this.reportState('active', probe.idleSec, probe.onBattery);
      }

      const dataBase64 = shot.jpeg.toString('base64');
      if (dataBase64.length > cap) return false;

      const hash = createHash('sha256').update(shot.jpeg).digest('hex');
      const sig = computeJpegSignature(shot.jpeg);
      const mseDiff = hash === this.lastHash ? 0 : this.lastSig ? computeNormalizedMse(this.lastSig, sig) : 1.0;

      if (
        trigger === 'ambient' &&
        mseDiff < PROACTIVE_LIMITS.defaultDiffThreshold &&
        ts - this.lastSentAt < PROACTIVE_LIMITS.maxQuietResendSec * 1000
      ) {
        return false;
      }

      const frameId = `fr_${randomBytes(5).toString('hex')}`;
      this.inflightFrameId = frameId;
      this.inflightSince = ts;
      this.lastHash = hash;
      this.lastSig = sig;
      this.lastSentAt = ts;

      const effectiveApp = shot.appName ?? probe.appName;
      const effectiveTitle = shot.windowTitle ?? probe.windowTitle;

      await this.deps.onFrame({
        type: 'proactive-frame',
        frameId,
        trigger,
        capturedAt: ts,
        mime: 'image/jpeg',
        dataBase64,
        width: shot.width || maxWidth,
        height: shot.height || Math.round((maxWidth * 9) / 16),
        mseDiff,
        ...(effectiveApp ? { appName: effectiveApp.slice(0, 80) } : {}),
        ...(effectiveTitle ? { windowTitle: effectiveTitle.slice(0, PROACTIVE_LIMITS.windowTitleChars) } : {}),
        onBattery: probe.onBattery,
      });
      return true;
    } finally {
      if (this.abort === ctrl) {
        this.abort = undefined;
        this.capturing = false;
      }
    }
  }

  private scheduleNext(onBattery: boolean): void {
    this.clearTimer();
    if (this.stopped || !this.config.enabled || this.config.mode !== 'ambient' || this.config.paused) return;
    const baseMs = Math.max(15, this.config.intervalSec) * 1000;
    const delayMs = this.config.batterySaver && onBattery ? baseMs * 2 : baseMs;
    this.timer = setTimeout(() => {
      void this.tick();
    }, delayMs);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    try {
      await this.capture('ambient');
    } catch {
      // Never crash the server on a transient OS probe/capture failure.
    } finally {
      if (!this.stopped) this.scheduleNext(this.lastOnBattery);
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private reportState(state: ProactiveHostStateMsg['state'], idleSeconds: number, onBattery: boolean): void {
    if (this.lastHostState === state) return;
    this.lastHostState = state;
    this.deps.onHostState({ type: 'proactive-host-state', state, idleSeconds, onBattery });
  }

  private async probeHost(signal: AbortSignal): Promise<{
    idleSec: number;
    onBattery: boolean;
    appName?: string;
    windowTitle?: string;
    probeFailed: boolean;
  }> {
    if (this.support.backend === 'macos') {
      let idleSec = 0;
      let onBattery = false;
      let appName: string | undefined;
      let probeFailed = false;

      if (this.support.bins.ioreg) {
        const r = await this.run({
          bin: this.support.bins.ioreg,
          args: ['-c', 'IOHIDSystem'],
          env: this.env,
          signal,
          timeoutMs: PROBE_TIMEOUT_MS,
          maxCapture: 128 * 1024,
        });
        if (r.code === 0) idleSec = parseMacIdleSeconds(r.stdout);
      }
      if (this.support.bins.pmset) {
        const r = await this.run({
          bin: this.support.bins.pmset,
          args: ['-g', 'batt'],
          env: this.env,
          signal,
          timeoutMs: PROBE_TIMEOUT_MS,
        });
        if (r.code === 0) onBattery = parseMacOnBattery(r.stdout);
      }
      if (!this.support.bins.lsappinfo) {
        probeFailed = true;
      } else {
        const front = await this.run({
          bin: this.support.bins.lsappinfo,
          args: ['front'],
          env: this.env,
          signal,
          timeoutMs: PROBE_TIMEOUT_MS,
        });
        const asn = front.code === 0 ? front.stdout.trim() : '';
        if (asn) {
          const info = await this.run({
            bin: this.support.bins.lsappinfo,
            args: ['info', '-only', 'name', asn],
            env: this.env,
            signal,
            timeoutMs: PROBE_TIMEOUT_MS,
          });
          if (info.code === 0) {
            appName = parseMacFrontAppName(info.stdout);
            if (!appName) probeFailed = true;
          } else {
            probeFailed = true;
          }
        } else {
          probeFailed = true;
        }
      }
      return { idleSec, onBattery, appName, probeFailed };
    }

    if (this.support.backend === 'linux-import' || this.support.backend === 'linux-ffmpeg' || this.support.backend === 'linux-scrot') {
      let idleSec = 0;
      let windowTitle: string | undefined;
      let probeFailed = false;

      if (this.support.bins.xprintidle) {
        const r = await this.run({
          bin: this.support.bins.xprintidle,
          args: [],
          env: this.env,
          signal,
          timeoutMs: PROBE_TIMEOUT_MS,
        });
        const ms = r.code === 0 ? Number(r.stdout.trim()) : NaN;
        if (Number.isFinite(ms) && ms >= 0) idleSec = Math.floor(ms / 1000);
      }
      if (!this.support.bins.xdotool) {
        probeFailed = true;
      } else {
        const r = await this.run({
          bin: this.support.bins.xdotool,
          args: ['getactivewindow', 'getwindowname'],
          env: this.env,
          signal,
          timeoutMs: PROBE_TIMEOUT_MS,
        });
        if (r.code === 0) windowTitle = r.stdout.trim() || undefined;
        else probeFailed = true;
      }
      return { idleSec, onBattery: false, windowTitle, probeFailed };
    }

    if (this.support.backend === 'windows' && this.support.bins.capture) {
      const r = await this.run({
        bin: this.support.bins.capture,
        args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_CAPTURE_SCRIPT],
        env: { ...this.env, RELAY_CAP_PROBE_ONLY: '1', RELAY_CAP_MAX_WIDTH: '960', RELAY_CAP_QUALITY: '65' },
        signal,
        timeoutMs: WINDOWS_PROBE_TIMEOUT_MS,
      });
      if (r.code !== 0) return { idleSec: 0, onBattery: false, probeFailed: true };
      try {
        const parsed = JSON.parse(r.stdout.trim()) as { idleSec?: number; windowTitle?: string };
        return {
          idleSec: typeof parsed.idleSec === 'number' && Number.isFinite(parsed.idleSec) ? parsed.idleSec : 0,
          onBattery: false,
          windowTitle: typeof parsed.windowTitle === 'string' && parsed.windowTitle.trim() ? parsed.windowTitle.trim() : undefined,
          probeFailed: false,
        };
      } catch {
        return { idleSec: 0, onBattery: false, probeFailed: true };
      }
    }

    return { idleSec: 0, onBattery: false, probeFailed: true };
  }

  private async captureScreen(
    maxWidth: number,
    quality: number,
    base64Cap: number,
    signal: AbortSignal,
  ): Promise<{ jpeg?: Buffer; width?: number; height?: number; appName?: string; windowTitle?: string; permissionDenied?: boolean }> {
    const maxRawBytes = Math.floor((base64Cap * 3) / 4);

    if (this.support.backend === 'macos' && this.support.bins.capture) {
      const root = this.tmpRoot();
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const dir = mkdtempSync(join(root, RUN_TMP_PREFIXES.proactive));
      const file = join(dir, 'frame.jpg');
      try {
        chmodSync(dir, 0o700);
        const capRes = await this.run({
          bin: this.support.bins.capture,
          args: ['-x', '-m', '-t', 'jpg', file],
          env: this.env,
          signal,
          timeoutMs: CAPTURE_TIMEOUT_MS,
        });
        if (capRes.aborted || capRes.timedOut || signal.aborted) return {};
        if (capRes.code !== 0) {
          return { permissionDenied: true };
        }
        if (this.support.bins.sips) {
          await this.run({
            bin: this.support.bins.sips,
            args: ['-Z', String(maxWidth), '-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), file],
            env: this.env,
            signal,
            timeoutMs: CAPTURE_TIMEOUT_MS,
          });
          if (signal.aborted) return {};
        }
        let buf = readFileSync(file);
        if (buf.length === 0) return { permissionDenied: true };
        // If Retina display image still exceeds IPC/VLM size budget, downscale one step further.
        if (buf.length > maxRawBytes && this.support.bins.sips) {
          await this.run({
            bin: this.support.bins.sips,
            args: ['-Z', '720', '-s', 'format', 'jpeg', '-s', 'formatOptions', '50', file],
            env: this.env,
            signal,
            timeoutMs: CAPTURE_TIMEOUT_MS,
          });
          if (signal.aborted) return {};
          buf = readFileSync(file);
        }
        return { jpeg: buf, width: maxWidth };
      } catch {
        return signal.aborted ? {} : { permissionDenied: true };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    if (this.support.backend === 'linux-import' && this.support.bins.capture) {
      const r = await this.run({
        bin: this.support.bins.capture,
        args: ['-window', 'root', '-resize', `${maxWidth}x`, '-quality', String(quality), 'jpeg:-'],
        env: this.env,
        signal,
        timeoutMs: CAPTURE_TIMEOUT_MS,
        maxCapture: maxRawBytes + 64 * 1024,
        keepStart: true,
      });
      if (r.code !== 0 || r.stdoutTruncated || r.stdoutBytes.length === 0) return {};
      return { jpeg: r.stdoutBytes, width: maxWidth };
    }

    if (this.support.backend === 'linux-ffmpeg' && this.support.bins.capture) {
      const display = this.env.DISPLAY || ':0';
      const r = await this.run({
        bin: this.support.bins.capture,
        args: [
          '-loglevel',
          'error',
          '-f',
          'x11grab',
          '-i',
          display,
          '-frames:v',
          '1',
          '-vf',
          `scale=${maxWidth}:-2`,
          '-q:v',
          '6',
          '-f',
          'image2pipe',
          '-vcodec',
          'mjpeg',
          'pipe:1',
        ],
        env: this.env,
        signal,
        timeoutMs: CAPTURE_TIMEOUT_MS,
        maxCapture: maxRawBytes + 64 * 1024,
        keepStart: true,
      });
      if (r.code !== 0 || r.stdoutTruncated || r.stdoutBytes.length === 0) return {};
      return { jpeg: r.stdoutBytes, width: maxWidth };
    }

    if (this.support.backend === 'linux-scrot' && this.support.bins.capture) {
      const root = this.tmpRoot();
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const dir = mkdtempSync(join(root, RUN_TMP_PREFIXES.proactive));
      const file = join(dir, 'frame.jpg');
      try {
        chmodSync(dir, 0o700);
        const r = await this.run({
          bin: this.support.bins.capture,
          args: ['-z', '-q', String(quality), file],
          env: this.env,
          signal,
          timeoutMs: CAPTURE_TIMEOUT_MS,
        });
        if (r.code !== 0) return {};
        const buf = readFileSync(file);
        return buf.length > 0 ? { jpeg: buf, width: maxWidth } : {};
      } catch {
        return {};
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    if (this.support.backend === 'windows' && this.support.bins.capture) {
      const r = await this.run({
        bin: this.support.bins.capture,
        args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_CAPTURE_SCRIPT],
        env: {
          ...this.env,
          RELAY_CAP_PROBE_ONLY: '0',
          RELAY_CAP_MAX_WIDTH: String(maxWidth),
          RELAY_CAP_QUALITY: String(quality),
        },
        signal,
        timeoutMs: CAPTURE_TIMEOUT_MS,
        maxCapture: base64Cap + 16 * 1024,
        keepStart: true,
      });
      if (r.code !== 0 || r.stdoutTruncated) return {};
      try {
        const parsed = JSON.parse(r.stdout.trim()) as {
          dataBase64?: string;
          width?: number;
          height?: number;
          windowTitle?: string;
        };
        if (typeof parsed.dataBase64 !== 'string' || !parsed.dataBase64) return {};
        return {
          jpeg: Buffer.from(parsed.dataBase64, 'base64'),
          width: parsed.width,
          height: parsed.height,
          windowTitle: parsed.windowTitle,
        };
      } catch {
        return {};
      }
    }

    return {};
  }
}
