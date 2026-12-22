import { describe, expect, it, vi } from 'vitest';
import { bitmapToLuma, isLinuxWayland, ProactiveCaptureController } from '../desktop/src/proactiveCapture';
import { buildProactiveToastHtml, parseToastTitleEvent } from '../desktop/src/proactiveToast';
import { isCloudModelId, proactiveChanged, proactiveDraft, proactiveFormFrom, visionModelChoices } from '../src/web/proactive';
import type { DesktopToServer, ModelBackendsView } from '../src/shared/types';

describe('desktop/src/proactiveCapture', () => {
  it('enforces Wayland ambient block, macOS permission check, MSE diff skip, excluded windows, and single-in-flight', async () => {
    expect(isLinuxWayland('linux', { XDG_SESSION_TYPE: 'wayland' })).toBe(true);
    expect(isLinuxWayland('linux', { WAYLAND_DISPLAY: 'wayland-0' })).toBe(true);
    expect(isLinuxWayland('darwin', { WAYLAND_DISPLAY: 'wayland-0' })).toBe(false);

    const lumaA = bitmapToLuma(new Uint8Array(64 * 36 * 4).fill(120));
    const lumaB = bitmapToLuma(new Uint8Array(64 * 36 * 4).fill(240));
    let currentLuma = lumaA;
    let perm = true;
    let visibleTitles: string[] = ['VS Code — index.ts'];
    let relayFocused = false;
    const sent: DesktopToServer[] = [];
    const setHotkey = vi.fn();
    let now = 100_000;

    const ctrl = new ProactiveCaptureController({
      platform: 'darwin',
      env: {},
      hasScreenPermission: () => perm,
      isRelayFocused: () => relayFocused,
      visibleWindowTitles: async () => visibleTitles,
      grabDisplay: async () => ({
        dataBase64: Buffer.from('jpeg-bytes').toString('base64'),
        width: 960,
        height: 540,
        luma64x36: currentLuma,
      }),
      idleSeconds: () => 5,
      onBattery: () => false,
      setHotkey,
      send: (m) => {
        sent.push(m);
        return true;
      },
      now: () => now,
    });

    ctrl.applyConfig({
      enabled: true,
      mode: 'ambient',
      paused: false,
      intervalSec: 45,
      idleTimeoutSec: 300,
      hotkey: 'CommandOrControl+Shift+Space',
      excludedApps: ['secretvault'],
      batterySaver: true,
    });
    expect(setHotkey).toHaveBeenCalledWith('CommandOrControl+Shift+Space', expect.any(Function));

    // 1. First ambient capture succeeds, populates fallback windowTitle, and enters single-in-flight.
    expect(await ctrl.capture('ambient')).toBe(true);
    const frame1 = sent.find((m) => m.type === 'proactive-frame') as Extract<DesktopToServer, { type: 'proactive-frame' }>;
    expect(frame1).toBeDefined();
    expect(frame1.windowTitle).toBe('VS Code — index.ts');

    // 2. Second ambient capture before ack is dropped (backpressure).
    expect(await ctrl.capture('ambient')).toBe(false);
    ctrl.ackFrame(frame1.frameId);

    // 3. Unchanged frame (MSE === 0) is skipped.
    now += 10_000;
    expect(await ctrl.capture('ambient')).toBe(false);

    // 4. Changed frame with excluded window visible is blocked.
    currentLuma = lumaB;
    visibleTitles = ['1Password — Vault'];
    expect(await ctrl.capture('ambient')).toBe(false);

    // 5. Harness Relay self-focus blocks ambient capture.
    visibleTitles = ['VS Code'];
    relayFocused = true;
    expect(await ctrl.capture('ambient')).toBe(false);
    relayFocused = false;

    // 6. Missing macOS Screen Recording permission blocks capture and reports permission_denied.
    perm = false;
    expect(await ctrl.capture('hotkey')).toBe(false);
    expect(sent.some((m) => m.type === 'proactive-host-state' && m.state === 'permission_denied')).toBe(true);

    ctrl.stop();
  });

  it('fails closed when visibleWindowTitles() throws so sensitive windows are never captured unguarded', async () => {
    const sent: DesktopToServer[] = [];
    const ctrl = new ProactiveCaptureController({
      platform: 'darwin',
      env: {},
      hasScreenPermission: () => true,
      isRelayFocused: () => false,
      visibleWindowTitles: async () => {
        throw new Error('window enumeration failed');
      },
      grabDisplay: async () => ({
        dataBase64: Buffer.from('jpeg-bytes').toString('base64'),
        width: 960,
        height: 540,
        luma64x36: bitmapToLuma(new Uint8Array(64 * 36 * 4).fill(180)),
      }),
      idleSeconds: () => 1,
      onBattery: () => false,
      setHotkey: () => {},
      send: (m) => {
        sent.push(m);
        return true;
      },
    });
    ctrl.applyConfig({
      enabled: true,
      mode: 'ambient',
      paused: false,
      intervalSec: 45,
      idleTimeoutSec: 300,
      hotkey: 'CommandOrControl+Shift+Space',
      excludedApps: [],
      batterySaver: true,
    });
    expect(await ctrl.capture('ambient')).toBe(false);
    expect(sent.filter((m) => m.type === 'proactive-frame')).toHaveLength(0);
    ctrl.stop();
  });
});

describe('desktop/src/proactiveToast & web/proactive', () => {
  it('escapes untrusted XSS payloads in toast HTML and parses title feedback events', () => {
    const html = buildProactiveToastHtml({
      item: {
        id: 'pr_x',
        kind: 'content',
        title: '</script><img src=x onerror=alert(1)>',
        evidence: 'Bad & <script>',
        preview: 'Safe text',
        delivery: 'toast',
      },
      labels: { badge: 'Proactive', copy: 'Copy', delegate: 'Run', dismiss: 'Dismiss', notHelpful: 'Not helpful' },
      dark: true,
      lang: 'en',
    });
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain('</script><img');
    expect(html).toContain('\\u003c/script\\u003e');

    expect(parseToastTitleEvent('__RELAY_PROACTIVE_TOAST__:{"action":"dismiss","dwellMs":900,"hovered":false}', 'pr_x')).toEqual({
      close: true,
      decision: {
        itemId: 'pr_x',
        feedback: 'quick_dismiss',
        dwellMs: 900,
      },
    });
    expect(parseToastTitleEvent('__RELAY_PROACTIVE_TOAST__:{"action":"timeout","dwellMs":5000,"hovered":true}', 'pr_x')).toEqual({
      close: true,
      decision: {
        itemId: 'pr_x',
        feedback: 'hovered_only',
        dwellMs: 5000,
      },
    });
    // Unhovered auto-hide timeout still closes the toast window cleanly with no feedback decision.
    expect(parseToastTitleEvent('__RELAY_PROACTIVE_TOAST__:{"action":"timeout","dwellMs":12000,"hovered":false}', 'pr_x')).toEqual({
      close: true,
    });
    expect(parseToastTitleEvent('__RELAY_PROACTIVE_TOAST__:{"action":"delegate","dwellMs":3200,"hovered":true}', 'pr_x')).toEqual({
      close: true,
      decision: {
        itemId: 'pr_x',
        feedback: 'delegate',
        dwellMs: 3200,
      },
    });
    expect(parseToastTitleEvent('Unrelated page title', 'pr_x')).toBeUndefined();
  });

  it('validates proactive form drafts, rejects cli:* observer, and enforces cloud consent', () => {
    const backends: ModelBackendsView = {
      apis: [{ id: 'openai', keyMasked: 'sk-…1234', keyStorage: 'keychain' }],
      endpoints: [
        {
          id: 'ollama',
          name: 'Ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          models: ['qwen2.5vl:3b'],
          keyMasked: '',
          keyStorage: 'keychain',
        },
      ],
      deletedEndpoints: [],
    };
    const choices = visionModelChoices(backends);
    expect(choices[0]?.local).toBe(true);
    expect(choices[0]?.id).toBe('ollama/qwen2.5vl:3b');

    expect(isCloudModelId('ollama/qwen2.5vl:3b', backends)).toBe(false);
    expect(isCloudModelId('openai/gpt-4.1-mini', backends)).toBe(true);
    expect(isCloudModelId('cli:claude', backends)).toBe(true);

    const form = proactiveFormFrom(undefined);
    expect(proactiveDraft({ ...form, mode: 'ambient', observerModel: 'cli:claude/haiku' }, backends).problem).toBe('observerModel');
    expect(
      proactiveDraft({ ...form, mode: 'ambient', observerModel: 'ollama/qwen2.5vl:3b', judgeModel: 'cli:claude/haiku' }, backends).problem,
    ).toBe('judgeModel');
    expect(
      proactiveDraft({ ...form, mode: 'ambient', observerModel: 'openai/gpt-4.1-mini', allowCloudVision: false }, backends).problem,
    ).toBe('cloudConsent');

    const ok = proactiveDraft({ ...form, mode: 'ambient', observerModel: 'ollama/qwen2.5vl:3b' }, backends);
    expect(ok.settings?.mode).toBe('ambient');
    expect(proactiveChanged(undefined, ok.settings!)).toBe(true);
  });
});
