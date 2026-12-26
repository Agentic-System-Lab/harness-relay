// Labs → Host Desktop Co-pilot service:
// Orchestrates authorized single-window screen inspection, fast-path Accessibility matching,
// optional open-source vision grounding (UI-TARS-1.5-7B / Qwen3-VL-8B / Fara-7B via Model connections),
// rate-limited guarded GUI actions, emergency stop kill switch, and desktop Electron overlay updates.

import type {
  HostCopilotAction,
  HostCopilotActionResult,
  HostCopilotBounds,
  HostCopilotMode,
  HostCopilotObservation,
  HostCopilotSettings,
  HostCopilotStatus,
  HostCopilotWindow,
} from '../shared/types';
import {
  boundsCenter,
  checkWindowAuthorized,
  DEFAULT_HOST_COPILOT_MAX_APM,
  DEFAULT_HOST_COPILOT_SETTINGS,
  formatObservationSummary,
  HOST_COPILOT_MAX_TEXT_CHARS,
  isSensitiveUiElement,
  looksLikeSecretText,
  matchAccessibilityElement,
  parseGroundingPoint,
  pointInsideBounds,
  validateHostHotkey,
} from '../shared/hostCopilot';
import { HttpError } from './errors';
import { createHostOsDriver, type HostOsDriver } from './hostDriver';
import { llmAnswer, llmTarget } from './llmQuery';
import { pinnedSend } from './oauth/net';
import type { SettingsStore } from './settings';

const GROUNDING_TIMEOUT_MS = 20_000;
const ROLLING_WINDOW_MS = 60_000;

export interface HostOverlayUpdate {
  active: boolean;
  bounds?: HostCopilotBounds;
  label?: string;
  point?: { x: number; y: number };
  mode?: HostCopilotMode;
}

export interface HostCopilotDeps {
  driver?: HostOsDriver;
  send?: typeof pinnedSend;
  onOverlay?: (update: HostOverlayUpdate) => void;
  now?: () => number;
}

/**
 * Ask the user's configured vision grounding model (e.g. local Ollama/vLLM `ui-tars-1.5-7b` or
 * `qwen3-vl:8b`, or a cloud vision model) for the coordinates of `target` inside the screenshot.
 * Uses `pinnedSend()` so API keys never leave the server and redirects are never followed.
 */
export async function groundTargetWithVisionModel(
  settings: SettingsStore,
  modelId: string,
  targetDescription: string,
  screenshotDataUrl: string,
  windowBounds: HostCopilotBounds,
  imageSize?: { width: number; height: number },
  send: typeof pinnedSend = pinnedSend,
): Promise<{ x: number; y: number } | undefined> {
  const target = llmTarget(settings.backends.forRun(), modelId);
  const comma = screenshotDataUrl.indexOf(',');
  const base64 = comma >= 0 ? screenshotDataUrl.slice(comma + 1) : screenshotDataUrl;
  const mime = screenshotDataUrl.startsWith('data:image/png') ? 'image/png' : 'image/jpeg';

  const prompt = [
    `Locate the UI element described as: "${targetDescription}".`,
    'Return ONLY a single JSON object with normalized coordinates on a 0 to 1000 scale relative to this window image:',
    '{"x": <0..1000>, "y": <0..1000>, "space": "normalized_1000"}',
    'If the element is clearly not visible, return {"not_found": true}. Output JSON only.',
  ].join('\n');

  let headers: Record<string, string>;
  let body: string;

  if (target.kind === 'anthropic') {
    headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-api-key': target.key ?? '',
      'anthropic-version': '2023-06-01',
    };
    body = JSON.stringify({
      model: target.model,
      max_tokens: 120,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mime, data: base64 } },
            { type: 'text', text: prompt },
          ],
        },
      ],
    });
  } else {
    headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(target.key ? { Authorization: `Bearer ${target.key}` } : {}),
    };
    body = JSON.stringify({
      model: target.model,
      max_tokens: 120,
      temperature: 0,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } },
            { type: 'text', text: prompt },
          ],
        },
      ],
    });
  }

  const res = await send(target.url, { method: 'POST', headers, body, timeoutMs: GROUNDING_TIMEOUT_MS }, undefined);
  if (res.status < 200 || res.status > 299) {
    throw new Error(`Vision grounding model returned HTTP ${res.status}`);
  }
  const parsedBody = (await res.json()) as unknown;
  const answer = llmAnswer(target, parsedBody);
  return parseGroundingPoint(answer.text, windowBounds, imageSize);
}

export class HostCopilotService {
  private readonly driver: HostOsDriver;
  private readonly send: typeof pinnedSend;
  private readonly onOverlay?: (update: HostOverlayUpdate) => void;
  private readonly now: () => number;

  private targetWindowId?: number;
  private lastObservation?: HostCopilotObservation;
  private emergencyStopped = false;
  private emergencyReason?: string;
  private actionTimestamps: number[] = [];

  constructor(
    private readonly settings: SettingsStore,
    dataDir: string,
    deps: HostCopilotDeps = {},
  ) {
    this.driver = deps.driver ?? createHostOsDriver(dataDir);
    this.send = deps.send ?? pinnedSend;
    this.onOverlay = deps.onOverlay;
    this.now = deps.now ?? (() => Date.now());
  }

  private currentSettings(): HostCopilotSettings {
    return this.settings.hostCopilot() ?? DEFAULT_HOST_COPILOT_SETTINGS;
  }

  private pruneActions(): number {
    const cutoff = this.now() - ROLLING_WINDOW_MS;
    this.actionTimestamps = this.actionTimestamps.filter((ts) => ts > cutoff);
    return this.actionTimestamps.length;
  }

  private emitOverlay(update: HostOverlayUpdate): void {
    const cfg = this.currentSettings();
    if (!update.active || cfg.showOverlay === false || cfg.mode === 'off') {
      this.onOverlay?.({ active: false });
      return;
    }
    this.onOverlay?.(update);
  }

  async status(): Promise<HostCopilotStatus> {
    const cfg = this.currentSettings();
    const permissions = await this.driver.probe();
    let targetWindow: HostCopilotWindow | undefined;
    if (this.targetWindowId !== undefined && this.driver.supported) {
      const windows = await this.driver.listWindows().catch(() => []);
      targetWindow = windows.find((w) => w.id === this.targetWindowId);
      if (!targetWindow) {
        this.targetWindowId = undefined;
        this.emitOverlay({ active: false });
      }
    }
    return {
      platform: this.driver.platform,
      supported: this.driver.supported,
      ...(this.driver.unsupportedReason ? { reason: this.driver.unsupportedReason } : {}),
      permissions,
      settings: cfg,
      emergencyStopped: this.emergencyStopped,
      ...(this.emergencyReason ? { emergencyReason: this.emergencyReason } : {}),
      ...(targetWindow ? { targetWindow } : {}),
      actionsInLastMinute: this.pruneActions(),
      groundingModelConfigured: Boolean(cfg.groundingModel?.trim()),
    };
  }

  async listWindows(): Promise<HostCopilotWindow[]> {
    if (!this.driver.supported) return [];
    return this.driver.listWindows();
  }

  /** Explicitly lock Host Desktop Co-pilot to one authorized window (or clear when windowId is null). */
  async selectTargetWindow(windowId: number | null): Promise<HostCopilotWindow | undefined> {
    if (windowId === null) {
      this.targetWindowId = undefined;
      this.lastObservation = undefined;
      this.emitOverlay({ active: false });
      return undefined;
    }
    const cfg = this.currentSettings();
    if (cfg.mode === 'off') {
      throw new HttpError(409, 'Host Desktop Co-pilot is turned off in Settings → Advanced → Labs.');
    }
    const windows = await this.driver.listWindows();
    const win = windows.find((w) => w.id === windowId);
    if (!win) throw new HttpError(404, `Window #${windowId} is no longer open.`);
    const auth = checkWindowAuthorized(win, cfg);
    if (!auth.ok) throw new HttpError(403, auth.reason);

    this.targetWindowId = win.id;
    this.lastObservation = undefined;
    this.emitOverlay({
      active: true,
      bounds: win.bounds,
      label: `${win.appName}${win.title ? ` — ${win.title}` : ''}`,
      mode: cfg.mode,
    });
    return win;
  }

  /** Instant kill switch: blocks all further GUI actions and clears overlay immediately. */
  emergencyStop(reason = 'Emergency stop triggered by user'): void {
    this.emergencyStopped = true;
    this.emergencyReason = reason;
    this.emitOverlay({ active: false });
  }

  /** Explicitly clear the emergency stop latch. */
  resume(): void {
    this.emergencyStopped = false;
    this.emergencyReason = undefined;
  }

  /** Resolve the currently authorized window (refreshing live bounds from the OS). */
  private async resolveTargetWindow(requestedApp?: string): Promise<HostCopilotWindow> {
    const cfg = this.currentSettings();
    if (cfg.mode === 'off') {
      throw new HttpError(409, 'Host Desktop Co-pilot is turned off in Settings → Advanced → Labs.');
    }
    if (!this.driver.supported) {
      throw new HttpError(400, this.driver.unsupportedReason ?? 'Host Desktop Co-pilot is not supported on this platform.');
    }
    const windows = await this.driver.listWindows();
    let win: HostCopilotWindow | undefined;
    if (this.targetWindowId !== undefined) {
      win = windows.find((w) => w.id === this.targetWindowId);
      if (!win) {
        this.targetWindowId = undefined;
        this.emitOverlay({ active: false });
        throw new HttpError(409, 'The authorized target window was closed. Select another window first.');
      }
    } else if (requestedApp?.trim()) {
      const q = requestedApp.trim().toLowerCase();
      win = windows.find((w) => !w.denied && (w.appName.toLowerCase().includes(q) || w.title.toLowerCase().includes(q)));
      if (!win) throw new HttpError(404, `No eligible window found matching "${requestedApp}".`);
      const auth = checkWindowAuthorized(win, cfg);
      if (!auth.ok) throw new HttpError(403, auth.reason);
      this.targetWindowId = win.id;
    } else {
      throw new HttpError(409, 'No target window selected. Pick a window in the Voice Control bar first.');
    }
    const auth = checkWindowAuthorized(win, cfg, this.targetWindowId);
    if (!auth.ok) throw new HttpError(403, auth.reason);
    return win;
  }

  /** Capture the authorized window's live Accessibility tree and screenshot (read-only). */
  async observe(opts?: { targetApp?: string; includeScreenshot?: boolean }): Promise<HostCopilotObservation> {
    const cfg = this.currentSettings();
    const win = await this.resolveTargetWindow(opts?.targetApp);
    const [elements, shot] = await Promise.all([
      this.driver.inspectWindow(win.pid, win.id, 70),
      opts?.includeScreenshot === false ? Promise.resolve(undefined) : this.driver.captureWindow(win.id, win.bounds),
    ]);
    const obs: HostCopilotObservation = {
      window: win,
      elements,
      ...(shot ? { screenshotDataUrl: shot.dataUrl, screenshotWidth: shot.width, screenshotHeight: shot.height } : {}),
      capturedAt: this.now(),
      summary: formatObservationSummary(win, elements),
    };
    this.lastObservation = obs;
    this.emitOverlay({
      active: true,
      bounds: win.bounds,
      label: `${win.appName}${win.title ? ` — ${win.title}` : ''}`,
      mode: cfg.mode,
    });
    return obs;
  }

  /** Resolve a click/focus target via: elementId -> AX text match -> open-source vision grounding -> explicit coordinates. */
  private async resolvePoint(
    win: HostCopilotWindow,
    obs: HostCopilotObservation,
    opts: { elementId?: number; target?: string; x?: number; y?: number },
  ): Promise<{ point: { x: number; y: number }; source: 'ax' | 'grounding' | 'coordinates'; elementLabel?: string }> {
    const cfg = this.currentSettings();

    // 1. Explicit elementId from latest observation.
    if (opts.elementId !== undefined) {
      const el = obs.elements.find((e) => e.id === opts.elementId);
      if (!el) throw new HttpError(404, `UI element [${opts.elementId}] was not found in the latest screen observation.`);
      if (isSensitiveUiElement(el)) throw new HttpError(403, 'Refused: target element is a password or sensitive security field.');
      const pt = boundsCenter(el.bounds);
      if (!pointInsideBounds(pt.x, pt.y, win.bounds)) {
        throw new HttpError(403, `Element [${opts.elementId}] is outside the authorized window bounds.`);
      }
      return { point: pt, source: 'ax', elementLabel: el.title || el.description || el.role };
    }

    // 2. Natural-language target: try zero-latency AX tree match first, then open-source vision grounding.
    if (opts.target?.trim()) {
      const targetText = opts.target.trim();
      const matched = matchAccessibilityElement(obs.elements, targetText);
      if (matched) {
        if (isSensitiveUiElement(matched.element)) {
          throw new HttpError(403, 'Refused: matched element is a password or sensitive security field.');
        }
        const pt = boundsCenter(matched.element.bounds);
        if (pointInsideBounds(pt.x, pt.y, win.bounds)) {
          return { point: pt, source: 'ax', elementLabel: matched.element.title || matched.element.description || targetText };
        }
      }
      const groundingModel = cfg.groundingModel?.trim();
      if (!groundingModel) {
        throw new HttpError(
          409,
          `Could not match "${targetText}" in the window's Accessibility tree, and no Vision Grounding model (e.g. UI-TARS-1.5-7B / Qwen3-VL-8B) is configured in Labs.`,
        );
      }
      const shotUrl = obs.screenshotDataUrl;
      if (!shotUrl) {
        throw new HttpError(409, 'Window screenshot unavailable for vision grounding (check Screen Recording permission).');
      }
      const grounded = await groundTargetWithVisionModel(
        this.settings,
        groundingModel,
        targetText,
        shotUrl,
        win.bounds,
        obs.screenshotWidth && obs.screenshotHeight ? { width: obs.screenshotWidth, height: obs.screenshotHeight } : undefined,
        this.send,
      );
      if (!grounded) {
        throw new HttpError(404, `Vision grounding model could not locate "${targetText}" inside ${win.appName}.`);
      }
      return { point: grounded, source: 'grounding', elementLabel: targetText };
    }

    // 3. Explicit screen coordinates (strictly clamped to authorized window bounds).
    if (typeof opts.x === 'number' && typeof opts.y === 'number') {
      if (!pointInsideBounds(opts.x, opts.y, win.bounds)) {
        throw new HttpError(403, `Coordinates (${opts.x}, ${opts.y}) are outside the authorized window (${win.appName}).`);
      }
      return { point: { x: Math.round(opts.x), y: Math.round(opts.y) }, source: 'coordinates' };
    }

    throw new HttpError(400, 'Specify elementId, target description, or (x, y) coordinates.');
  }

  /** Execute one guarded Host OS action inside the authorized window. */
  async act(action: HostCopilotAction): Promise<HostCopilotActionResult> {
    const started = this.now();
    const cfg = this.currentSettings();

    if (cfg.mode === 'off') {
      return {
        ok: false,
        action: action.kind,
        summary: 'Host Desktop Co-pilot is turned off in Settings → Advanced → Labs.',
        blocked: 'disabled',
        latencyMs: this.now() - started,
      };
    }

    if (this.emergencyStopped) {
      return {
        ok: false,
        action: action.kind,
        summary: `Blocked by Emergency Stop (${this.emergencyReason ?? 'active'}). Click Resume to re-enable.`,
        blocked: 'emergency_stop',
        latencyMs: this.now() - started,
      };
    }

    // Rate limit check.
    const maxApm = cfg.maxActionsPerMinute ?? DEFAULT_HOST_COPILOT_MAX_APM;
    if (this.pruneActions() >= maxApm) {
      return {
        ok: false,
        action: action.kind,
        summary: `Rate limit reached (${maxApm} actions/min). Pause briefly before continuing.`,
        blocked: 'rate_limit',
        latencyMs: this.now() - started,
      };
    }

    const win = await this.resolveTargetWindow();

    // Observe-only mode: resolve target & highlight on overlay, but NEVER inject OS input!
    if (cfg.mode === 'observe') {
      if (action.kind === 'click' || action.kind === 'type') {
        const obs = this.lastObservation?.window.id === win.id ? this.lastObservation : await this.observe();
        try {
          const resolved = await this.resolvePoint(win, obs, action);
          this.emitOverlay({
            active: true,
            bounds: win.bounds,
            label: `${win.appName} · Highlight: ${resolved.elementLabel ?? 'target'}`,
            point: resolved.point,
            mode: 'observe',
          });
          return {
            ok: false,
            action: action.kind,
            source: resolved.source,
            point: resolved.point,
            blocked: 'observe_only',
            summary: `Observe mode highlighted "${resolved.elementLabel ?? 'target'}" at (${resolved.point.x}, ${resolved.point.y}) via ${resolved.source} without clicking. Switch Labs mode to Assist to allow clicks.`,
            latencyMs: this.now() - started,
          };
        } catch (err) {
          return {
            ok: false,
            action: action.kind,
            blocked: 'observe_only',
            summary: `Observe mode (read-only): ${(err as Error).message}`,
            latencyMs: this.now() - started,
          };
        }
      }
      return {
        ok: false,
        action: action.kind,
        blocked: 'observe_only',
        summary: 'Host Desktop Co-pilot is in Observe-only mode. Switch to Assist in Settings → Advanced → Labs to execute actions.',
        latencyMs: this.now() - started,
      };
    }

    // Assist mode: validate every safety boundary before touching OS input.
    if (action.kind === 'focus') {
      await this.driver.focusApp(win.pid);
      this.actionTimestamps.push(this.now());
      return {
        ok: true,
        action: 'focus',
        source: 'direct',
        summary: `Focused ${win.appName}.`,
        latencyMs: this.now() - started,
      };
    }

    if (action.kind === 'hotkey') {
      const check = validateHostHotkey(action.keys);
      if (!check.ok) {
        return { ok: false, action: 'hotkey', blocked: 'forbidden_hotkey', summary: check.reason, latencyMs: this.now() - started };
      }
      await this.driver.focusApp(win.pid);
      await this.driver.pressHotkey(check.normalized);
      this.actionTimestamps.push(this.now());
      return {
        ok: true,
        action: 'hotkey',
        source: 'direct',
        summary: `Pressed ${check.normalized} in ${win.appName}.`,
        latencyMs: this.now() - started,
      };
    }

    if (action.kind === 'scroll') {
      const pt =
        typeof action.x === 'number' && typeof action.y === 'number' && pointInsideBounds(action.x, action.y, win.bounds)
          ? { x: Math.round(action.x), y: Math.round(action.y) }
          : boundsCenter(win.bounds);
      const deltaY = Math.max(-2000, Math.min(2000, Math.round(action.deltaY)));
      await this.driver.focusApp(win.pid);
      await this.driver.scroll(pt.x, pt.y, deltaY);
      this.actionTimestamps.push(this.now());
      return {
        ok: true,
        action: 'scroll',
        source: 'direct',
        point: pt,
        summary: `Scrolled ${deltaY < 0 ? 'down' : 'up'} in ${win.appName}.`,
        latencyMs: this.now() - started,
      };
    }

    if (action.kind === 'click') {
      const obs =
        this.lastObservation && this.lastObservation.window.id === win.id && this.now() - this.lastObservation.capturedAt < 15_000
          ? this.lastObservation
          : await this.observe();
      const resolved = await this.resolvePoint(win, obs, action);
      this.emitOverlay({
        active: true,
        bounds: win.bounds,
        label: `${win.appName} · ${resolved.elementLabel ?? 'click'}`,
        point: resolved.point,
        mode: 'assist',
      });
      await this.driver.focusApp(win.pid);
      await this.driver.click(resolved.point.x, resolved.point.y, { button: action.button, double: action.double });
      this.actionTimestamps.push(this.now());
      return {
        ok: true,
        action: 'click',
        source: resolved.source,
        point: resolved.point,
        summary: `Clicked "${resolved.elementLabel ?? `(${resolved.point.x}, ${resolved.point.y})`}" in ${win.appName} (${resolved.source}).`,
        latencyMs: this.now() - started,
      };
    }

    if (action.kind === 'type') {
      const text = action.text;
      if (!text || text.length > HOST_COPILOT_MAX_TEXT_CHARS) {
        return {
          ok: false,
          action: 'type',
          blocked: 'invalid_text',
          summary: `Text must be 1..${HOST_COPILOT_MAX_TEXT_CHARS} characters.`,
          latencyMs: this.now() - started,
        };
      }
      if (looksLikeSecretText(text)) {
        return {
          ok: false,
          action: 'type',
          blocked: 'secret_text',
          summary: 'Refused: text looks like a secret/API key. Type secrets yourself.',
          latencyMs: this.now() - started,
        };
      }
      let source: 'ax' | 'grounding' | 'coordinates' | 'direct' = 'direct';
      let point: { x: number; y: number } | undefined;
      if (action.elementId !== undefined || action.target?.trim()) {
        const obs =
          this.lastObservation && this.lastObservation.window.id === win.id && this.now() - this.lastObservation.capturedAt < 15_000
            ? this.lastObservation
            : await this.observe();
        const resolved = await this.resolvePoint(win, obs, action);
        source = resolved.source;
        point = resolved.point;
        this.emitOverlay({
          active: true,
          bounds: win.bounds,
          label: `${win.appName} · type`,
          point,
          mode: 'assist',
        });
        await this.driver.focusApp(win.pid);
        await this.driver.click(point.x, point.y);
      } else {
        await this.driver.focusApp(win.pid);
      }
      await this.driver.typeText(text, { submit: action.submit });
      this.actionTimestamps.push(this.now());
      return {
        ok: true,
        action: 'type',
        source,
        ...(point ? { point } : {}),
        summary: `Typed ${text.length} characters in ${win.appName}${action.submit ? ' and pressed Enter' : ''}.`,
        latencyMs: this.now() - started,
      };
    }

    throw new HttpError(400, 'Unsupported host co-pilot action.');
  }
}
