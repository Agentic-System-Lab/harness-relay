// Pure safety gates, element matching, coordinate normalization, and defaults for
// Labs → Host Desktop Co-pilot (Skydive-style live voice + host screen control).
// Shared by server, client, and offline unit tests with zero OS or DOM dependencies.

import type { HostCopilotBounds, HostCopilotElement, HostCopilotSettings, HostCopilotWindow } from './types';

export const DEFAULT_HOST_COPILOT_MAX_APM = 30;
export const MIN_HOST_COPILOT_APM = 5;
export const MAX_HOST_COPILOT_APM = 120;
export const HOST_COPILOT_MAX_TEXT_CHARS = 800;

export const DEFAULT_HOST_COPILOT_SETTINGS: HostCopilotSettings = {
  mode: 'off',
  showOverlay: true,
  maxActionsPerMinute: DEFAULT_HOST_COPILOT_MAX_APM,
};

/**
 * Curated open-source GUI grounding models users can run locally (Ollama / vLLM / MLX)
 * or via any OpenAI-compatible Model connection for pure-canvas / non-AX pixel grounding.
 */
export const HOST_COPILOT_OPEN_MODELS = [
  {
    id: 'ui-tars-1.5-7b',
    label: 'ByteDance-Seed/UI-TARS-1.5-7B',
    hint: 'End-to-end GUI grounding & desktop action (~6–8 GB VRAM)',
    suggestedSuffix: 'ui-tars-1.5-7b',
    hfUrl: 'https://huggingface.co/ByteDance-Seed/UI-TARS-1.5-7B',
  },
  {
    id: 'qwen3-vl-8b',
    label: 'Qwen/Qwen3-VL-8B-Instruct',
    hint: 'Strong zh-TW / EN dense UI grounding via Ollama / vLLM / MLX (~6–8 GB VRAM)',
    suggestedSuffix: 'qwen3-vl:8b',
    hfUrl: 'https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct',
  },
  {
    id: 'fara-7b',
    label: 'microsoft/Fara-7B',
    hint: 'Compact computer-use & browser automation SLM (~6 GB VRAM)',
    suggestedSuffix: 'fara-7b',
    hfUrl: 'https://huggingface.co/microsoft/Fara-7B',
  },
] as const;

/**
 * Applications that Host Desktop Co-pilot NEVER automates, even if listed in `allowedApps`:
 * password managers, OS security/auth prompts, terminal emulators (use Harness Relay's sandboxed
 * agent tools instead), and Harness Relay itself (prevent self-clicking approval/settings UI).
 */
const DENIED_APP_PATTERNS: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /\b(1password|bitwarden|keepass|keepassxc|dashlane|lastpass|enpass|proton\s*pass)\b/i, reason: 'password manager' },
  { pattern: /^(passwords|密碼|keychain\s*access|鑰匙圈存取)$/i, reason: 'credential vault' },
  {
    pattern: /\b(securityagent|coreservicesuiagent|authhost|localauthentication|usernotificationcenter|loginwindow|screensaverengine)\b/i,
    reason: 'system security prompt',
  },
  {
    pattern: /^(terminal|終端機|iterm2?|warp|alacritty|kitty|wezterm|ghostty|hyper|powershell|windows\s*terminal|command\s*prompt)$/i,
    reason: 'terminal emulator (use sandboxed agent tools instead)',
  },
  { pattern: /\b(harness\s*relay)\b|^electron$/i, reason: 'Harness Relay app (cannot self-approve)' },
];

const DENIED_BUNDLE_PATTERNS: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /^com\.1password\./i, reason: 'password manager' },
  { pattern: /^com\.bitwarden\./i, reason: 'password manager' },
  { pattern: /^com\.apple\.(passwords|keychainaccess|securityagent|terminal)$/i, reason: 'system credential or terminal app' },
  { pattern: /^com\.googlecode\.iterm2$/i, reason: 'terminal emulator' },
  { pattern: /^dev\.warp\.Warp/i, reason: 'terminal emulator' },
  { pattern: /^com\.mitchellh\.ghostty$/i, reason: 'terminal emulator' },
  { pattern: /^com\.harnessrelay\./i, reason: 'Harness Relay app (cannot self-approve)' },
];

/** Returns a refusal reason when `appName` or `bundleId` is on the permanent safety denylist. */
export function hostAppDenyReason(appName: string, bundleId?: string): string | undefined {
  const name = appName.trim();
  const bundle = (bundleId ?? '').trim();
  for (const rule of DENIED_APP_PATTERNS) {
    if (name && rule.pattern.test(name)) return rule.reason;
  }
  for (const rule of DENIED_BUNDLE_PATTERNS) {
    if (bundle && rule.pattern.test(bundle)) return rule.reason;
  }
  return undefined;
}

/** Whether an Accessibility element represents a password, OTP, or payment secret input. */
export function isSensitiveUiElement(el: Pick<HostCopilotElement, 'role' | 'title' | 'description' | 'secure'>): boolean {
  if (el.secure) return true;
  if (/securetextfield|password/i.test(el.role)) return true;
  const label = `${el.title} ${el.description ?? ''}`.trim();
  if (!label) return false;
  return /\b(password|passcode|passphrase|pin\s*code|secret\s*key|api\s*key|one[- ]?time|otp|2fa|mfa|cvv|cvc|security\s*code)\b|(?:密碼|驗證碼|動態碼|安全碼|密鑰|金鑰)/iu.test(
    label,
  );
}

/** Whether typed text looks like a secret/token that must never be blindly typed by GUI automation. */
export function looksLikeSecretText(text: string): boolean {
  const s = text.trim();
  if (!s) return false;
  return (
    /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b/.test(
      s,
    ) || /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----/.test(s)
  );
}

const SAFE_HOTKEY_RE = /^(?:[a-z0-9_]{1,16}|[-=[\];'`,./\\])(?:\+(?:[a-z0-9_]{1,16}|[-=[\];'`,./\\])){0,3}$/;

/** Dangerous OS-level shortcuts that Host Desktop Co-pilot never emits automatically. */
const FORBIDDEN_HOTKEYS = new Set([
  'cmd+q',
  'command+q',
  'meta+q',
  'super+q',
  'cmd+shift+q',
  'command+shift+q',
  'cmd+option+esc',
  'cmd+alt+esc',
  'cmd+option+escape',
  'cmd+ctrl+q',
  'alt+f4',
  'ctrl+alt+delete',
  'ctrl+alt+del',
  'cmd+delete',
  'cmd+backspace',
]);

/** Normalize and validate a hotkey string, returning `{ ok, normalized, reason }`. */
export function validateHostHotkey(raw: string): { ok: true; normalized: string } | { ok: false; reason: string } {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/\bcommand\b/g, 'cmd')
    .replace(/\bcontrol\b/g, 'ctrl')
    .replace(/\boption\b/g, 'alt');
  if (!cleaned || !SAFE_HOTKEY_RE.test(cleaned)) {
    return { ok: false, reason: 'Invalid hotkey format (use e.g. cmd+c, enter, tab, cmd+k).' };
  }
  const parts = cleaned.split('+');
  const key = parts[parts.length - 1]!;
  const mods = parts.slice(0, -1).sort();
  const canonical = [...mods, key].join('+');
  if (FORBIDDEN_HOTKEYS.has(cleaned) || FORBIDDEN_HOTKEYS.has(canonical)) {
    return { ok: false, reason: `Hotkey "${cleaned}" is blocked for safety.` };
  }
  return { ok: true, normalized: cleaned };
}

/** Check whether a screen coordinate `(x, y)` lies strictly inside `bounds` (with optional inset). */
export function pointInsideBounds(x: number, y: number, bounds: HostCopilotBounds): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (bounds.width <= 0 || bounds.height <= 0) return false;
  return x >= bounds.x && x <= bounds.x + bounds.width && y >= bounds.y && y <= bounds.y + bounds.height;
}

/** Center point of a bounding box (rounded to whole screen coordinates). */
export function boundsCenter(bounds: HostCopilotBounds): { x: number; y: number } {
  return {
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2),
  };
}

/**
 * Deterministic fast-path matching of a natural-language UI target against the window's
 * Accessibility Tree elements (zero LLM latency, exact / substring / token overlap scoring).
 */
export function matchAccessibilityElement(
  elements: readonly HostCopilotElement[],
  query: string,
): { element: HostCopilotElement; score: number } | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;

  const tokens = q.split(/[\s,，。、"'「」()[\]]+/).filter((t) => t.length >= 1);
  let best: { element: HostCopilotElement; score: number } | undefined;

  for (const el of elements) {
    if (!el.enabled || el.bounds.width <= 0 || el.bounds.height <= 0) continue;
    const title = el.title.trim().toLowerCase();
    const desc = (el.description ?? '').trim().toLowerCase();
    const val = (el.value ?? '').trim().toLowerCase();
    const combined = `${title} ${desc} ${val}`.trim();
    if (!combined) continue;

    let score = 0;
    if (title === q || desc === q) score = 100;
    else if (title && (title.includes(q) || q.includes(title))) score = 80;
    else if (desc && (desc.includes(q) || q.includes(desc))) score = 72;
    else if (tokens.length > 0) {
      let hits = 0;
      for (const tok of tokens) {
        if (combined.includes(tok)) hits++;
      }
      if (hits > 0) score = Math.round((hits / tokens.length) * 65);
    }

    if (score >= 55 && (!best || score > best.score)) {
      best = { element: el, score };
    }
  }
  return best;
}

/**
 * Parse a vision grounding model response (supports Qwen3-VL / UI-TARS 0–1000 normalized coordinates,
 * pixel coordinates, JSON `{"x":..,"y":..}`, `point(x,y)`, or `<box>` tuples) into absolute screen
 * coordinates clamped inside the target window bounds.
 */
export function parseGroundingPoint(
  raw: string,
  windowBounds: HostCopilotBounds,
  imageSize?: { width: number; height: number },
): { x: number; y: number } | undefined {
  const text = raw.trim();
  if (!text) return undefined;

  let rx: number | undefined;
  let ry: number | undefined;
  let isNormalized1000 = false;

  // 1. JSON object: {"x": 450, "y": 320, "space": "normalized"|"pixels"} or {"point": [x, y]}
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const obj = JSON.parse(text.slice(start, end + 1)) as {
        x?: unknown;
        y?: unknown;
        point?: unknown;
        bbox?: unknown;
        space?: unknown;
        not_found?: unknown;
      };
      if (obj.not_found === true) return undefined;
      if (typeof obj.x === 'number' && typeof obj.y === 'number') {
        rx = obj.x;
        ry = obj.y;
        isNormalized1000 = obj.space === 'normalized_1000' || obj.space === 'normalized';
      } else if (Array.isArray(obj.point) && obj.point.length >= 2) {
        rx = Number(obj.point[0]);
        ry = Number(obj.point[1]);
        isNormalized1000 = obj.space === 'normalized_1000' || obj.space === 'normalized';
      } else if (Array.isArray(obj.bbox) && obj.bbox.length >= 4) {
        rx = (Number(obj.bbox[0]) + Number(obj.bbox[2])) / 2;
        ry = (Number(obj.bbox[1]) + Number(obj.bbox[3])) / 2;
        isNormalized1000 = obj.space === 'normalized_1000' || obj.space === 'normalized';
      }
    } catch {
      /* fall through to regex */
    }
  }

  // 2. UI-TARS / Qwen-VL box or click format: click(start_box='(450,320)') or (450, 320)
  if (rx === undefined || ry === undefined) {
    const m = /(?:\(|\[)\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:\)|\])/.exec(text);
    if (m) {
      rx = Number(m[1]);
      ry = Number(m[2]);
      // UI-TARS / Qwen-VL box syntax uses 0..1000 normalized space by convention.
      if (/start_box|box|point/i.test(text) && rx <= 1000 && ry <= 1000) isNormalized1000 = true;
    }
  }

  if (rx === undefined || ry === undefined || !Number.isFinite(rx) || !Number.isFinite(ry)) return undefined;
  if (rx < 0 || ry < 0) return undefined;

  let localX: number;
  let localY: number;

  if (rx <= 1 && ry <= 1 && (rx > 0 || ry > 0)) {
    // 0..1 relative coordinates.
    localX = rx * windowBounds.width;
    localY = ry * windowBounds.height;
  } else if (isNormalized1000) {
    // 0..1000 normalized coordinates.
    localX = (rx / 1000) * windowBounds.width;
    localY = (ry / 1000) * windowBounds.height;
  } else if (imageSize && imageSize.width > 0 && imageSize.height > 0) {
    // Image pixel coordinates (handles Retina 2x scale automatically).
    localX = (rx / imageSize.width) * windowBounds.width;
    localY = (ry / imageSize.height) * windowBounds.height;
  } else {
    localX = rx;
    localY = ry;
  }

  const absX = Math.round(windowBounds.x + localX);
  const absY = Math.round(windowBounds.y + localY);
  if (!pointInsideBounds(absX, absY, windowBounds)) return undefined;
  return { x: absX, y: absY };
}

/** Format a compact, model-readable summary of the authorized window and its numbered UI elements. */
export function formatObservationSummary(win: HostCopilotWindow, elements: readonly HostCopilotElement[], maxShown = 40): string {
  const header = `Window: ${win.appName}${win.title ? ` — ${win.title}` : ''} (${Math.round(win.bounds.width)}×${Math.round(win.bounds.height)} at ${Math.round(win.bounds.x)},${Math.round(win.bounds.y)})`;
  if (elements.length === 0) {
    return `${header}\nNo Accessibility UI elements exposed (pure canvas or web view — use visual target description).`;
  }
  const lines = elements.slice(0, maxShown).map((el) => {
    const label = el.title || el.description || '(unlabeled)';
    const flags = [el.role.replace(/^AX/, ''), ...(el.secure ? ['secure-blocked'] : []), ...(!el.enabled ? ['disabled'] : [])].join(',');
    const c = boundsCenter(el.bounds);
    return `[${el.id}] (${flags}) "${label.slice(0, 60)}" @(${c.x},${c.y})`;
  });
  return `${header}\nInteractive elements (${elements.length} total, showing ${lines.length}):\n${lines.join('\n')}`;
}

/** Check whether a window is eligible to be targeted under the current settings. */
export function checkWindowAuthorized(
  win: HostCopilotWindow,
  settings: HostCopilotSettings,
  selectedWindowId?: number,
): { ok: true } | { ok: false; reason: string } {
  const denied = win.denyReason ?? hostAppDenyReason(win.appName, win.bundleId);
  if (denied) return { ok: false, reason: `Blocked: ${win.appName} is protected (${denied}).` };
  const allow = (settings.allowedApps ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean);
  if (allow.length > 0 && !allow.some((a) => win.appName.toLowerCase().includes(a))) {
    return { ok: false, reason: `${win.appName} is not in the Host Co-pilot allowed apps list.` };
  }
  if (selectedWindowId !== undefined && win.id !== selectedWindowId) {
    return { ok: false, reason: `Target window mismatch (authorized window #${selectedWindowId}).` };
  }
  return { ok: true };
}
