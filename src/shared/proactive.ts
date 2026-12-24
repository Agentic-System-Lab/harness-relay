/*
 * Pure logic for Settings → Advanced → Labs → Proactive assistant.
 *
 * All gate functions here are formally modeled in `bend/proactive.bend`, proved in `PROOF.bend`,
 * and exhaustively cross-checked in `test/bend-verify.test.ts`.
 *
 * Adapted conceptually from Coco (`collaborative-agents/coco`, Apache-2.0) with Harness Relay's
 * three-tier sensing cascade, Horvitz utility calibration, and live-capability orchestration.
 */

import type {
  Approvals,
  Permission,
  ProactiveCalibrationBucket,
  ProactiveCaptureHost,
  ProactiveDelivery,
  ProactiveDimension,
  ProactiveFeedbackType,
  ProactiveItem,
  ProactiveMode,
  ProactiveSettings,
  ProactiveToastPayload,
} from './types';

/** Hard caps enforced across IPC, DB persistence, and prompt construction. */
export const PROACTIVE_LIMITS = {
  /** Ambient JPEG base64 string cap (~192 KB decoded). */
  ambientFrameBase64Max: 256 * 1024,
  /** Hotkey JPEG base64 string cap (~288 KB decoded). */
  hotkeyFrameBase64Max: 384 * 1024,
  /** Maximum single-line length accepted on WSL2 `stdioParentPort`. */
  stdioMaxLineBytes: 1024 * 1024,
  /** Maximum serialized `ServerToDesktop` toast payload size (stays under Linux PIPE_BUF 4 KB). */
  toastMaxBytes: 3000,
  /** Maximum ephemeral frames kept in server memory ring buffer. */
  maxRingFrames: 3,
  /** Maximum persisted rows in `proactive_items`. */
  maxStoredItems: 200,
  /** Maximum persisted rows in `proactive_feedback`. */
  maxStoredFeedback: 1000,
  /** Maximum persisted calibration buckets (LRU evicted). */
  maxCalibrationBuckets: 500,
  /** Maximum waiting items shown in Inbox at once. */
  maxInboxItems: 8,
  /** Default item expiration (4 hours). */
  itemTtlMs: 4 * 60 * 60 * 1000,
  /** Dismissal suppression window (30 minutes, matching SupportFeedback). */
  dismissWindowMs: 30 * 60 * 1000,
  /** Grace period after enabling or waking from sleep before ambient pushes fire. */
  gracePeriodMs: 30 * 1000,
  /** Attention breakpoint wait window when user is actively typing/switching. */
  breakpointMaxWaitMs: 45 * 1000,
  /** Maximum cooldown cap in seconds (30 minutes). */
  maxCooldownSec: 1800,
  /** Field length caps before SQLite insert. */
  titleChars: 200,
  evidenceChars: 500,
  bodyChars: 8000,
  promptChars: 8000,
  windowTitleChars: 120,
  reasonChars: 500,
  excludedAppsMax: 40,
  excludedAppChars: 80,
  /** Pixel MSE threshold below which unchanged ambient frames are skipped. */
  defaultDiffThreshold: 0.015,
  /** Maximum seconds to stay silent when screen has subtle changes before one refresh. */
  maxQuietResendSec: 180,
  /** Thresholds for Horvitz utility graduated intrusiveness. */
  inboxThreshold: 0.35,
  nudgeThreshold: 0.62,
  toastThreshold: 0.78,
} as const;

/** Default built-in sensitive window/app exclusions (case-insensitive substring match). */
export const DEFAULT_EXCLUDED_APPS: readonly string[] = [
  '1password',
  'bitwarden',
  'keepass',
  'keychain access',
  'passwords',
  'lastpass',
  'dashlane',
  'incognito',
  'inprivate',
  'private browsing',
  '無痕',
  '私密瀏覽',
  '鑰匙圈存取',
  '密碼',
];

export const DEFAULT_PROACTIVE_SETTINGS: ProactiveSettings = {
  mode: 'off',
  delivery: 'inbox',
  intervalSec: 45,
  idleTimeoutSec: 300,
  cooldownSec: 180,
  hotkey: 'CommandOrControl+Shift+Space',
  excludedApps: [],
  allowCloudVision: false,
  useDecisionModel: true,
  batterySaver: true,
};

export function defaultProactiveSettings(): ProactiveSettings {
  return { ...DEFAULT_PROACTIVE_SETTINGS, excludedApps: [] };
}

/** Finite exponential backoff steps — mirrors `CooldownStep` ADT in `bend/proactive.bend`. */
export const COOLDOWN_STEPS = [0, 1, 2, 3, 4] as const;
export type CooldownStep = (typeof COOLDOWN_STEPS)[number];

/** Monotonic backoff step advancement (`next_cooldown_step` in `bend/proactive.bend`). */
export function nextCooldownStep(step: CooldownStep): CooldownStep {
  if (step >= 4) return 4;
  return (step + 1) as CooldownStep;
}

/** Step recovery when the user accepts/uses a suggestion (`reset_cooldown_step` in `bend/proactive.bend`). */
export function resetCooldownStep(): CooldownStep {
  return 0;
}

/** Effective cooldown duration in seconds for a given step, always bounded by `maxCooldownSec`. */
export function cooldownSecondsForStep(baseSec: number, step: CooldownStep): number {
  const safeBase = Math.max(60, Math.min(PROACTIVE_LIMITS.maxCooldownSec, Math.round(baseSec)));
  const multiplier = 1 << step; // 1, 2, 4, 8, 16
  return Math.min(PROACTIVE_LIMITS.maxCooldownSec, safeBase * multiplier);
}

/**
 * Tier 0 capture gate — mirrors `proactive_capture_gate` in `bend/proactive.bend`.
 *
 * Ambient capture is blocked whenever mode is off, paused, host is idle/asleep,
 * a meeting is actively recording, running on Linux Wayland, Screen Recording permission is missing,
 * or an excluded/self window is active.
 * Explicit on-demand shortcut (`trigger: 'hotkey'`) bypasses idle/meeting/wayland-ambient checks,
 * while still requiring mode !== 'off', permissionOk, and non-excluded window.
 */
export function proactiveCaptureGate(input: {
  mode: ProactiveMode;
  trigger: 'ambient' | 'hotkey';
  paused: boolean;
  hostIdleOrAsleep: boolean;
  meetingRecording: boolean;
  waylandAmbient: boolean;
  permissionOk: boolean;
  windowExcluded: boolean;
}): boolean {
  if (input.mode === 'off') return false;
  if (!input.permissionOk) return false;
  if (input.windowExcluded) return false;
  if (input.trigger === 'hotkey') return true;
  if (input.paused) return false;
  if (input.hostIdleOrAsleep) return false;
  if (input.meetingRecording) return false;
  if (input.waylandAmbient) return false;
  return true;
}

/**
 * Resolves which capture host owns screen observation — mirrors `resolve_capture_host` in `bend/proactive.bend`.
 * Electron desktop host always takes precedence over standalone native capture so two hosts never double-capture.
 */
export function resolveCaptureHost(hasDesktop: boolean, nativeGuiAvailable: boolean): ProactiveCaptureHost {
  if (hasDesktop) return 'desktop';
  if (nativeGuiAvailable) return 'native';
  return 'none';
}

/** Whether `host` can render an OS floating companion toast — mirrors `proactive_host_supports_toast` in `bend/proactive.bend`. */
export function proactiveHostSupportsToast(host: ProactiveCaptureHost): boolean {
  return host === 'desktop';
}

/**
 * Full host + Tier-0 capture gate — mirrors `proactive_host_can_capture` in `bend/proactive.bend`.
 * `none` never captures; both `desktop` and `native` obey the exact same `proactiveCaptureGate` invariants.
 */
export function proactiveHostCanCapture(host: ProactiveCaptureHost, input: Parameters<typeof proactiveCaptureGate>[0]): boolean {
  if (host === 'none') return false;
  return proactiveCaptureGate(input);
}

/**
 * Local-first privacy gate — mirrors `proactive_vision_target_allowed` in `bend/proactive.bend`.
 * Sending screenshots (or screen-derived judge context) to a non-local endpoint is refused unless
 * the user explicitly opted into `allowCloudVision`.
 */
export function proactiveVisionTargetAllowed(isLocal: boolean, allowCloudVision: boolean): boolean {
  return isLocal || allowCloudVision;
}

/**
 * Push notification / floating toast gate — mirrors `proactive_push_gate` in `bend/proactive.bend`.
 * Even when push is blocked, the item may still be stored silently in Level 1 Inbox if worthy.
 */
export function proactivePushGate(input: {
  delivery: ProactiveDelivery;
  cooldownActive: boolean;
  supportFeedbackBlocked: boolean;
  inGracePeriod: boolean;
  fullscreen: boolean;
  meetingRecording: boolean;
  relayFocused: boolean;
}): boolean {
  if (input.delivery === 'inbox') return false;
  if (input.cooldownActive) return false;
  if (input.supportFeedbackBlocked) return false;
  if (input.inGracePeriod) return false;
  if (input.fullscreen) return false;
  if (input.meetingRecording) return false;
  if (input.relayFocused) return false;
  return true;
}

/**
 * Delegated chat permission cap — mirrors `proactive_delegate_permission` in `bend/proactive.bend`.
 * Untrusted screenshot-derived prompts NEVER run with `approvals: 'auto'` (Approve for me) and
 * NEVER write directly to the user's live working tree (enforced via `openingSource: 'proactive'`).
 */
export function proactiveDelegatePermission(
  needsWrite: boolean,
  hasSafeFolder: boolean,
  editAllowed: boolean,
): { permission: Permission; approvals: Approvals; isolatedWorktree: boolean } {
  if (needsWrite && hasSafeFolder && editAllowed) {
    return { permission: 'edit', approvals: 'ask', isolatedWorktree: true };
  }
  return { permission: 'read-only', approvals: 'deny', isolatedWorktree: false };
}

/** Whether a visible window title or app name matches built-in or user-configured exclusions. */
export function windowMatchesExcluded(titles: readonly string[], userExcluded: readonly string[] = []): boolean {
  const needles = [...DEFAULT_EXCLUDED_APPS, ...userExcluded].map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0);
  if (needles.length === 0) return false;
  for (const raw of titles) {
    const hay = raw.trim().toLowerCase();
    if (!hay) continue;
    for (const needle of needles) {
      if (hay.includes(needle)) return true;
    }
  }
  return false;
}

/** Normalize an app/window label into a bounded category slug so calibration buckets never explode. */
export function normalizeAppCategory(appName?: string, windowTitle?: string): string {
  const text = `${appName ?? ''} ${windowTitle ?? ''}`.toLowerCase();
  if (/\b(code|vscode|visual studio|cursor|zed|xcode|intellij|pycharm|webstorm|goland|neovim|vim|emacs|sublime)\b/.test(text)) return 'ide';
  if (/\b(terminal|iterm|warp|ghostty|alacritty|kitty|wezterm|powershell|cmd|zsh|bash|tmux)\b/.test(text)) return 'terminal';
  if (/\b(mail|gmail|outlook|spark|thunderbird|superhuman)\b/.test(text)) return 'mail';
  if (/\b(slack|discord|teams|telegram|whatsapp|line|messages|wechat|zoom|meet)\b/.test(text)) return 'chat';
  if (/\b(notion|obsidian|docs|word|pages|keynote|powerpoint|slides|sheets|excel|numbers|figma|linear|jira)\b/.test(text)) return 'docs';
  if (/\b(chrome|safari|firefox|arc|edge|brave|opera|zen|vivaldi)\b/.test(text)) return 'browser';
  if (/\b(finder|explorer|files)\b/.test(text)) return 'files';
  return 'general';
}

export function calibrationBucketKey(appCategory: string, kind: 'content' | 'delegate', dimension: ProactiveDimension): string {
  return `${normalizeAppCategory(appCategory)}|${kind}|${dimension}`;
}

/** Feedback signal score in [-1.2, +1.0] for online EMA calibration. */
export function feedbackSignal(event: ProactiveFeedbackType): number {
  switch (event) {
    case 'explored_continued':
      return 1.0;
    case 'delegate':
      return 0.85;
    case 'copy':
      return 0.8;
    case 'self_asked_similar':
      return 0.3;
    case 'hovered_only':
      return 0.1;
    case 'expired_ignored':
      return -0.25;
    case 'explored_abandoned':
      return -0.4;
    case 'dismiss':
      return -0.6;
    case 'quick_dismiss':
      return -1.0;
    case 'thumbs_down':
      return -1.2;
  }
}

/** Online EMA calibration update: keeps `contextWeight` smoothly bounded in `[0.4, 1.4]`. */
export function updateCalibrationBucket(
  prev: ProactiveCalibrationBucket | undefined,
  bucketKey: string,
  event: ProactiveFeedbackType,
  now: number,
): ProactiveCalibrationBucket {
  const signal = feedbackSignal(event);
  const alpha = 0.25;
  const sampleCount = (prev?.sampleCount ?? 0) + 1;
  const prevEma = prev?.emaScore ?? 0;
  const emaScore = sampleCount === 1 ? signal * 0.5 : prevEma * (1 - alpha) + signal * alpha;
  const clampedEma = Math.max(-1, Math.min(1, Math.round(emaScore * 1000) / 1000));
  // Require a few samples before heavily damping or boosting a bucket.
  const confidenceScale = Math.min(1, sampleCount / 5);
  const rawWeight = 1.0 + clampedEma * 0.45 * confidenceScale;
  const contextWeight = Math.max(0.4, Math.min(1.4, Math.round(rawWeight * 1000) / 1000));
  return {
    bucketKey,
    sampleCount,
    emaScore: clampedEma,
    contextWeight,
    updatedAt: now,
  };
}

/**
 * Horvitz (1999) expected utility computation for graduated intrusiveness.
 * Returns both numeric score and recommended delivery level (0 = drop, 1 = Inbox, 2 = badge, 3 = push).
 */
export function evaluateHorvitzDelivery(input: {
  trigger: 'hotkey' | 'delegation' | 'struggle' | 'mistake';
  judgeConfidence: number;
  contextWeight: number;
  recentMse: number;
  justSwitchedWindow: boolean;
  pushAllowed: boolean;
  delivery: ProactiveDelivery;
}): { score: number; level: 0 | 1 | 2 | 3; deferForBreakpoint: boolean } {
  if (input.trigger === 'hotkey') {
    return {
      score: 1,
      level: input.pushAllowed && (input.delivery === 'toast' || input.delivery === 'nudge') ? 3 : 1,
      deferForBreakpoint: false,
    };
  }
  const baseValue = input.trigger === 'struggle' ? 0.95 : input.trigger === 'mistake' ? 0.9 : 0.8;
  const conf = Math.max(0, Math.min(1, input.judgeConfidence));
  const weight = Math.max(0.4, Math.min(1.4, input.contextWeight));
  const activityCost = (input.recentMse > 0.08 ? 0.18 : 0) + (input.justSwitchedWindow ? 0.14 : 0);
  const score = Math.round((baseValue * conf * weight - activityCost) * 1000) / 1000;

  if (score < PROACTIVE_LIMITS.inboxThreshold) {
    return { score, level: 0, deferForBreakpoint: false };
  }
  if (!input.pushAllowed || input.delivery === 'inbox') {
    return { score, level: 1, deferForBreakpoint: false };
  }
  const deferForBreakpoint = input.recentMse > 0.08 || input.justSwitchedWindow;
  if (score >= PROACTIVE_LIMITS.toastThreshold) {
    return { score, level: 3, deferForBreakpoint };
  }
  if (score >= PROACTIVE_LIMITS.nudgeThreshold) {
    return { score, level: 2, deferForBreakpoint };
  }
  return { score, level: 1, deferForBreakpoint: false };
}

/**
 * Normalized Mean Squared Error in `[0, 1]` between two equal-length grayscale/RGB byte arrays.
 * Used in Electron (`desktop/src/proactiveCapture.ts`) and tested directly in Vitest.
 */
export function computeNormalizedMse(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 1;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const d = (a[i]! - b[i]!) / 255;
    sum += d * d;
  }
  return Math.round((sum / len) * 10000) / 10000;
}

/** Compact toast payload builder guaranteed to stay strictly below Linux PIPE_BUF (3 KB). */
export function buildToastPayload(item: ProactiveItem, delivery: ProactiveDelivery): ProactiveToastPayload {
  const clip = (s: string | undefined, max: number) => {
    if (!s) return undefined;
    const t = s.replace(/\s+/g, ' ').trim();
    return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
  };
  const routeSummary = item.route
    ? item.route.strategy === 'single' && item.route.provider
      ? `${item.route.provider} · ${item.route.permission === 'worktree-ask' ? 'worktree' : 'read-only'}`
      : `auto-team · ${item.route.permission === 'worktree-ask' ? 'worktree' : 'read-only'}`
    : undefined;
  const payload: ProactiveToastPayload = {
    id: item.id,
    kind: item.kind,
    title: clip(item.title, 100) ?? '',
    evidence: clip(item.evidence, 180) ?? '',
    preview: clip(item.kind === 'content' ? item.body : item.prompt, 240),
    routeSummary: clip(routeSummary, 80),
    delivery,
  };
  const fullText = item.kind === 'content' ? item.body : item.prompt;
  if (fullText) {
    const withFull: ProactiveToastPayload = { ...payload, copyText: fullText };
    if (new TextEncoder().encode(JSON.stringify({ type: 'proactive-toast', item: withFull })).length <= PROACTIVE_LIMITS.toastMaxBytes) {
      return withFull;
    }
  }
  return payload;
}
