import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkWindowAuthorized,
  hostAppDenyReason,
  isSensitiveUiElement,
  looksLikeSecretText,
  matchAccessibilityElement,
  parseGroundingPoint,
  pointInsideBounds,
  validateHostHotkey,
} from '../src/shared/hostCopilot';
import { parseVoiceCommand, validateVoiceToolCall } from '../src/shared/voiceControl';
import type { HostCopilotElement, HostCopilotWindow } from '../src/shared/types';
import { openDatabase } from '../src/server/db';
import { SettingsStore } from '../src/server/settings';
import { HostCopilotService, type HostOverlayUpdate } from '../src/server/hostCopilot';
import type { HostOsDriver } from '../src/server/hostDriver';
import { createRealtimeVoiceSession } from '../src/server/voiceControl';
import { hostCopilotChanged, hostCopilotDraft, hostCopilotFormFrom } from '../src/web/labs';

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'relay-hc-test-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const SAMPLE_WINDOW: HostCopilotWindow = {
  id: 101,
  pid: 4242,
  appName: 'Keynote',
  bundleId: 'com.apple.iWork.Keynote',
  title: 'Q4 Deck.key',
  bounds: { x: 100, y: 80, width: 1000, height: 700 },
  frontmost: true,
};

const DENIED_WINDOW: HostCopilotWindow = {
  id: 202,
  pid: 5151,
  appName: '1Password',
  bundleId: 'com.1password.1password',
  title: 'Vault',
  bounds: { x: 200, y: 120, width: 600, height: 500 },
  frontmost: false,
  denied: true,
  denyReason: 'password manager',
};

const SAMPLE_ELEMENTS: HostCopilotElement[] = [
  {
    id: 1,
    role: 'AXButton',
    title: 'Export',
    enabled: true,
    bounds: { x: 960, y: 100, width: 80, height: 32 },
  },
  {
    id: 2,
    role: 'AXTextField',
    title: 'Slide Title',
    enabled: true,
    bounds: { x: 240, y: 200, width: 300, height: 36 },
  },
  {
    id: 3,
    role: 'AXSecureTextField',
    title: 'Password',
    enabled: true,
    secure: true,
    bounds: { x: 240, y: 300, width: 300, height: 36 },
  },
];

function makeFakeDriver(overrides: Partial<HostOsDriver> = {}): HostOsDriver {
  return {
    platform: 'darwin',
    supported: true,
    probe: vi.fn(async () => ({ accessibility: true, screenRecording: true, guiSession: true, helperReady: true })),
    listWindows: vi.fn(async () => [SAMPLE_WINDOW, DENIED_WINDOW]),
    inspectWindow: vi.fn(async () => SAMPLE_ELEMENTS),
    captureWindow: vi.fn(async () => ({
      dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      mimeType: 'image/jpeg',
      width: 2000,
      height: 1400,
    })),
    focusApp: vi.fn(async () => {}),
    click: vi.fn(async () => {}),
    typeText: vi.fn(async () => {}),
    pressHotkey: vi.fn(async () => {}),
    scroll: vi.fn(async () => {}),
    ...overrides,
  };
}

describe('Host Desktop Co-pilot pure safety gates', () => {
  it('permanently denies password managers, terminals, security prompts, and Harness Relay', () => {
    expect(hostAppDenyReason('1Password')).toBeTruthy();
    expect(hostAppDenyReason('Keychain Access')).toBeTruthy();
    expect(hostAppDenyReason('Terminal')).toBeTruthy();
    expect(hostAppDenyReason('iTerm2')).toBeTruthy();
    expect(hostAppDenyReason('Harness Relay')).toBeTruthy();
    expect(hostAppDenyReason('Unknown', 'com.1password.desktop')).toBeTruthy();
    expect(hostAppDenyReason('Keynote', 'com.apple.iWork.Keynote')).toBeUndefined();
    expect(hostAppDenyReason('Figma', 'com.figma.Desktop')).toBeUndefined();
  });

  it('detects sensitive UI fields and secret-like text', () => {
    expect(isSensitiveUiElement(SAMPLE_ELEMENTS[2]!)).toBe(true);
    expect(isSensitiveUiElement({ role: 'AXTextField', title: 'Enter 2FA OTP code', secure: false })).toBe(true);
    expect(isSensitiveUiElement({ role: 'AXTextField', title: '請輸入密碼', secure: false })).toBe(true);
    expect(isSensitiveUiElement(SAMPLE_ELEMENTS[1]!)).toBe(false);

    expect(looksLikeSecretText('sk-proj-abcdefghijklmnopqrstuvwxyz123456')).toBe(true);
    expect(looksLikeSecretText('ghp_1234567890abcdefghij1234567890')).toBe(true);
    expect(looksLikeSecretText('Q4 Product Roadmap')).toBe(false);
  });

  it('blocks destructive OS hotkeys and allows safe ones', () => {
    expect(validateHostHotkey('cmd+q').ok).toBe(false);
    expect(validateHostHotkey('alt+f4').ok).toBe(false);
    expect(validateHostHotkey('cmd+option+esc').ok).toBe(false);
    expect(validateHostHotkey('cmd+k')).toEqual({ ok: true, normalized: 'cmd+k' });
    expect(validateHostHotkey('Command+Shift+P')).toEqual({ ok: true, normalized: 'cmd+shift+p' });
  });

  it('matches Accessibility elements deterministically and parses open-source vision coordinates', () => {
    const hit = matchAccessibilityElement(SAMPLE_ELEMENTS, 'Export');
    expect(hit?.element.id).toBe(1);

    // Qwen3-VL / UI-TARS normalized 0..1000 JSON format
    const p1 = parseGroundingPoint('{"x": 500, "y": 500, "space": "normalized_1000"}', SAMPLE_WINDOW.bounds);
    expect(p1).toEqual({ x: 600, y: 430 });

    // UI-TARS start_box format
    const p2 = parseGroundingPoint("click(start_box='(250, 500)')", SAMPLE_WINDOW.bounds);
    expect(p2).toEqual({ x: 350, y: 430 });

    // Retina 2x pixel coordinates scaled back to logical window bounds
    const p3 = parseGroundingPoint('{"x": 1000, "y": 700, "space": "pixels"}', SAMPLE_WINDOW.bounds, {
      width: 2000,
      height: 1400,
    });
    expect(p3).toEqual({ x: 600, y: 430 });

    // Out-of-bounds or not_found returns undefined
    expect(parseGroundingPoint('{"not_found": true}', SAMPLE_WINDOW.bounds)).toBeUndefined();
    expect(parseGroundingPoint('{"x": 1500, "y": 500, "space": "normalized_1000"}', SAMPLE_WINDOW.bounds)).toBeUndefined();
    expect(pointInsideBounds(50, 50, SAMPLE_WINDOW.bounds)).toBe(false);
    expect(pointInsideBounds(600, 430, SAMPLE_WINDOW.bounds)).toBe(true);
  });

  it('enforces window authorization and denylist regardless of allowlist', () => {
    expect(checkWindowAuthorized(DENIED_WINDOW, { mode: 'assist', allowedApps: ['1Password'] }).ok).toBe(false);
    expect(checkWindowAuthorized(SAMPLE_WINDOW, { mode: 'assist', allowedApps: ['Figma'] }).ok).toBe(false);
    expect(checkWindowAuthorized(SAMPLE_WINDOW, { mode: 'assist', allowedApps: ['Keynote'] }).ok).toBe(true);
  });
});

describe('HostCopilotService lifecycle, vision grounding, and kill switch', () => {
  it('stays off by default, highlights without clicking in observe mode, and executes guarded actions in assist mode', async () => {
    const dir = tempDir();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    const driver = makeFakeDriver();
    const overlays: HostOverlayUpdate[] = [];
    let currentTime = 1_000_000;

    // Configure an Ollama local endpoint for open-source vision grounding (e.g. UI-TARS-1.5-7B).
    settings.backends.putEndpoint('ollama', {
      name: 'Ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: ['ui-tars-1.5-7b'],
    });

    const mockSend = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"x": 500, "y": 500, "space": "normalized_1000"}' } }],
          usage: { prompt_tokens: 100, completion_tokens: 12 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const svc = new HostCopilotService(settings, dir, {
      driver,
      send: mockSend as unknown as typeof import('../src/server/oauth/net').pinnedSend,
      onOverlay: (u) => overlays.push(u),
      now: () => currentTime,
    });

    // 1. Off by default -> blocked
    const offRes = await svc.act({ kind: 'click', target: 'Export' });
    expect(offRes.ok).toBe(false);
    expect(offRes.blocked).toBe('disabled');
    expect(driver.click).not.toHaveBeenCalled();

    // 2. Observe mode -> highlights via AX fast-path without clicking
    settings.setHostCopilot({ mode: 'observe', groundingModel: 'ollama/ui-tars-1.5-7b', showOverlay: true, maxActionsPerMinute: 10 });
    await svc.selectTargetWindow(SAMPLE_WINDOW.id);
    const obsClick = await svc.act({ kind: 'click', target: 'Export' });
    expect(obsClick.ok).toBe(false);
    expect(obsClick.blocked).toBe('observe_only');
    expect(obsClick.source).toBe('ax');
    expect(obsClick.point).toEqual({ x: 1000, y: 116 });
    expect(driver.click).not.toHaveBeenCalled();

    // 3. Assist mode -> AX fast-path clicks without calling vision model
    settings.setHostCopilot({ mode: 'assist', groundingModel: 'ollama/ui-tars-1.5-7b', showOverlay: true, maxActionsPerMinute: 5 });
    const axClick = await svc.act({ kind: 'click', target: 'Export' });
    expect(axClick.ok).toBe(true);
    expect(axClick.source).toBe('ax');
    expect(driver.click).toHaveBeenCalledWith(1000, 116, { button: undefined, double: undefined });
    expect(mockSend).not.toHaveBeenCalled();

    // 4. Pure-canvas target missing from AX -> falls back to open-source vision grounding model!
    const visionClick = await svc.act({ kind: 'click', target: 'timeline lock icon' });
    expect(visionClick.ok).toBe(true);
    expect(visionClick.source).toBe('grounding');
    expect(visionClick.point).toEqual({ x: 600, y: 430 });
    expect(mockSend).toHaveBeenCalledTimes(1);

    // 5. Blocks password fields, secret text, and forbidden hotkeys
    await expect(svc.act({ kind: 'click', elementId: 3 })).rejects.toThrow(/password|sensitive/i);
    const secretType = await svc.act({ kind: 'type', text: 'sk-proj-abcdefghijklmnopqrstuvwxyz123456' });
    expect(secretType.ok).toBe(false);
    expect(secretType.blocked).toBe('secret_text');
    const badKey = await svc.act({ kind: 'hotkey', keys: 'cmd+q' });
    expect(badKey.ok).toBe(false);
    expect(badKey.blocked).toBe('forbidden_hotkey');

    // 6. Emergency stop immediately blocks actions and clears overlay; resume re-enables
    svc.emergencyStop('User hit kill switch');
    expect(overlays.at(-1)?.active).toBe(false);
    const stoppedRes = await svc.act({ kind: 'hotkey', keys: 'cmd+k' });
    expect(stoppedRes.ok).toBe(false);
    expect(stoppedRes.blocked).toBe('emergency_stop');

    svc.resume();
    const okKey = await svc.act({ kind: 'hotkey', keys: 'cmd+k' });
    expect(okKey.ok).toBe(true);

    // 7. Refuses selecting denied password manager window
    await expect(svc.selectTargetWindow(DENIED_WINDOW.id)).rejects.toThrow(/protected/i);

    db.close();
  });

  it('exposes Host Co-pilot Realtime tools only when enabled in Labs', async () => {
    const dir = tempDir();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    settings.backends.setApiKey('openai', 'sk-test-openai-key');

    const capturedSessions: Array<Record<string, unknown>> = [];
    const fakeSend = vi.fn(async (_url: URL, req: { body?: string }) => {
      const raw = String(req.body ?? '');
      const m = raw.match(/name="session"\r\nContent-Type: application\/json\r\n\r\n([^\r\n]+)/);
      if (m?.[1]) capturedSessions.push(JSON.parse(m[1]) as Record<string, unknown>);
      return new Response('v=0\r\ns=answer\r\n', { status: 200 });
    });

    // Off by default -> no host_* tools
    await createRealtimeVoiceSession(settings, 'v=0\r\ns=offer\r\n', 'en', {
      send: fakeSend as unknown as typeof import('../src/server/oauth/net').pinnedSend,
    });
    const offTools = (capturedSessions[0]?.tools as Array<{ name: string }>) ?? [];
    expect(offTools.some((t) => t.name.startsWith('host_'))).toBe(false);

    // Enabled in Labs -> host_* tools attached
    settings.setHostCopilot({ mode: 'assist', showOverlay: true, maxActionsPerMinute: 30 });
    await createRealtimeVoiceSession(settings, 'v=0\r\ns=offer\r\n', 'zh-TW', {
      send: fakeSend as unknown as typeof import('../src/server/oauth/net').pinnedSend,
    });
    const onTools = (capturedSessions[1]?.tools as Array<{ name: string }>) ?? [];
    expect(onTools.some((t) => t.name === 'host_see_screen')).toBe(true);
    expect(onTools.some((t) => t.name === 'host_click')).toBe(true);
    expect(onTools.some((t) => t.name === 'host_emergency_stop')).toBe(true);

    db.close();
  });
});

describe('Voice commands & Labs UI form helpers for Host Desktop Co-pilot', () => {
  it('parses bilingual host commands and validates Realtime tool calls', () => {
    expect(parseVoiceCommand('桌面急停')).toEqual({ type: 'host_emergency_stop' });
    expect(parseVoiceCommand('emergency stop desktop')).toEqual({ type: 'host_emergency_stop' });
    expect(parseVoiceCommand('看看畫面')).toEqual({ type: 'host_see_screen' });
    expect(parseVoiceCommand('點擊 匯出按鈕')).toEqual({ type: 'host_click', target: '匯出按鈕' });
    expect(parseVoiceCommand('double click Export')).toEqual({ type: 'host_click', target: 'Export', double: true });
    expect(parseVoiceCommand('向下捲動')).toEqual({ type: 'host_scroll', direction: 'down', amount: 420 });

    expect(validateVoiceToolCall('host_click', { elementId: 2, double: true })).toEqual({
      type: 'host_click',
      elementId: 2,
      double: true,
    });
    expect(validateVoiceToolCall('host_type', { text: 'Hello', submit: true })).toEqual({
      type: 'host_type',
      text: 'Hello',
      submit: true,
    });
    expect(validateVoiceToolCall('host_emergency_stop', {})).toEqual({ type: 'host_emergency_stop' });
  });

  it('validates Labs Host Co-pilot form drafts', () => {
    const initial = hostCopilotFormFrom(undefined);
    expect(initial.mode).toBe('off');
    expect(hostCopilotDraft({ ...initial, mode: 'assist', groundingModel: 'badmodel' }, ['ollama']).problem).toBe('model');
    expect(hostCopilotDraft({ ...initial, mode: 'assist', groundingModel: 'vllm/ui-tars' }, ['ollama']).problem).toBe('connection');
    expect(hostCopilotDraft({ ...initial, mode: 'assist', maxActionsPerMinute: 2 }, ['ollama']).problem).toBe('apm');

    const ok = hostCopilotDraft({ ...initial, mode: 'assist', groundingModel: 'ollama/ui-tars-1.5-7b' }, ['ollama']);
    expect(ok.settings).toEqual({
      mode: 'assist',
      groundingModel: 'ollama/ui-tars-1.5-7b',
      showOverlay: true,
      maxActionsPerMinute: 30,
    });
    expect(hostCopilotChanged(undefined, ok.settings!)).toBe(true);
  });
});
