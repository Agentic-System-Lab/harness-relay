import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { TURN_MS, chooseChatAction, finishedReply, openTeamChat, replies, send, settled } from '../support/app';

/**
 * Installs a deterministic mock `window.speechSynthesis` in the page so headless Linux/WebKit
 * browsers exercise the full TtsPlayer + UI flow reliably and expose spoken utterances to assertions.
 */
async function mockSpeechSynthesis(page: Page) {
  const install = () => {
    const spoken: { text: string; lang: string; rate: number; pitch: number }[] = [];
    let paused = false;
    let speaking = false;
    (window as unknown as { __ttsSpoken?: typeof spoken }).__ttsSpoken = spoken;
    class FakeSpeechSynthesisUtterance {
      text: string;
      lang = '';
      rate = 1;
      pitch = 1;
      voice: SpeechSynthesisVoice | null = null;
      onstart: ((ev: Event) => void) | null = null;
      onend: ((ev: Event) => void) | null = null;
      onerror: ((ev: { error: string }) => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    const synth = {
      get paused() {
        return paused;
      },
      get speaking() {
        return speaking;
      },
      pending: false,
      getVoices: () => [
        { name: 'Meijia', lang: 'zh-TW', default: true, localService: true, voiceURI: 'meijia' } as SpeechSynthesisVoice,
        { name: 'Samantha', lang: 'en-US', default: false, localService: true, voiceURI: 'samantha' } as SpeechSynthesisVoice,
        { name: 'Daniel', lang: 'en-GB', default: false, localService: true, voiceURI: 'daniel' } as SpeechSynthesisVoice,
      ],
      speak: (u: FakeSpeechSynthesisUtterance) => {
        spoken.push({ text: u.text, lang: u.lang, rate: u.rate, pitch: u.pitch });
        speaking = true;
        paused = false;
        setTimeout(() => u.onstart?.(new Event('start')), 10);
      },
      cancel: () => {
        speaking = false;
        paused = false;
      },
      pause: () => {
        paused = true;
      },
      resume: () => {
        paused = false;
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    };
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: FakeSpeechSynthesisUtterance, configurable: true });
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  };
  await page.addInitScript(install);
  await page.evaluate(install);
}

test.describe('Voice output (TTS, spoken briefings & Lead Ask playback)', () => {
  test('reads a member reply aloud, rewrites code blocks into speech, toggles speed/depth/pause, and supports auto-read menu', async ({
    page,
    relay,
  }) => {
    await mockSpeechSynthesis(page);
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { mode: 'roundtable' }, 'Voice Output Demo');

    await send(page, 'Check findings e2e:markdown');
    const firstReply = await finishedReply(page, 'Claude');
    await settled(relay, id);

    const listenBtn = firstReply.locator('.msg-actions button[aria-label="Listen"]');
    await expect(listenBtn).toBeVisible();
    await listenBtn.click();

    const strip = page.locator('.tts-playback-strip');
    await expect(strip).toBeVisible();
    await expect(strip).toContainText('Claude');
    await expect(firstReply).toHaveClass(/tts-speaking-highlight/);

    // Verify speaker/role intro comes first and Markdown/table were converted into spoken prose instead of raw code tokens.
    const spoken = await page.evaluate(() => (window as unknown as { __ttsSpoken?: { text: string }[] }).__ttsSpoken ?? []);
    expect(spoken.length).toBeGreaterThan(0);
    expect(spoken[0]!.text).toContain('This is Anthropic Claude Code.');
    expect(spoken[0]!.text).toContain('Fake findings');
    expect(spoken[0]!.text).toContain('table with 2 columns');
    expect(spoken[0]!.text).not.toContain('const answer = 42');

    // Cycle playback speed 1× → 1.25×
    const rateBtn = strip.locator('button[title="Change playback speed"]');
    await expect(rateBtn).toContainText('1×');
    await rateBtn.click();
    await expect(rateBtn).toContainText('1.25×');

    // Toggle depth Key points → Full reply
    const depthBtn = strip.locator('button[title="Switch between key points and full reply"]');
    await expect(depthBtn).toContainText('Key points');
    await depthBtn.click();
    await expect(depthBtn).toContainText('Full reply');

    // Pause and resume
    await strip.locator('button[aria-label="Pause"]').click();
    await expect(strip.locator('button[aria-label="Resume"]')).toBeVisible();
    await strip.locator('button[aria-label="Resume"]').click();
    await expect(strip.locator('button[aria-label="Pause"]')).toBeVisible();

    // Close stops playback and hides strip
    await strip.getByRole('button', { name: 'Close' }).click();
    await expect(strip).toBeHidden();

    // Toggle hands-free auto-read and live streaming speech from the chat overflow menu (⋯)
    await chooseChatAction(page, 'Auto-read new replies');
    await chooseChatAction(page, 'Live streaming speech');
    const ttsAfter = await relay.api<{ autoRead: boolean; streamRead: boolean }>('/api/tts');
    expect(ttsAfter.autoRead).toBe(true);
    expect(ttsAfter.streamRead).toBe(true);
  });

  test('plays FocusDigest round summary and Phase 3 spoken briefing', async ({ page, relay }) => {
    await mockSpeechSynthesis(page);
    // Turn Focus reading on so FocusDigest appears.
    await relay.api('/api/settings', { method: 'PUT', body: { focusReading: true } });

    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Architect', provider: 'claude', role: 'Architect' },
        { name: 'Builder', provider: 'claude', role: 'Builder' },
      ],
      { mode: 'roundtable' },
      'Digest Briefing Chat',
    );

    await send(page, 'e2e:say=Implemented the voice output architecture and verified all tests.');
    await expect(replies(page, 'Architect')).toHaveCount(1, { timeout: TURN_MS });
    await expect(replies(page, 'Builder')).toHaveCount(1, { timeout: TURN_MS });
    await finishedReply(page, 'Builder');
    await settled(relay, id);

    const digest = page.locator('.focus-digest');
    await expect(digest).toBeVisible();

    // Click Listen on FocusDigest
    const digestListen = digest.getByRole('button', { name: 'Listen' });
    await expect(digestListen).toBeVisible();
    await digestListen.click();
    const strip = page.locator('.tts-playback-strip');
    await expect(strip).toBeVisible();
    await expect(strip).toContainText('Round digest');
    await strip.getByRole('button', { name: 'Close' }).click();

    // Click Spoken briefing (calls POST /api/conversations/:id/briefing)
    const briefingBtn = digest.getByRole('button', { name: 'Spoken briefing' });
    await expect(briefingBtn).toBeVisible();
    await briefingBtn.click();
    await expect(strip).toBeVisible();
    await expect(strip).toContainText('Round summary');
    await strip.getByRole('button', { name: 'Close' }).click();
  });

  test('reads Ask the Lead Member answers aloud inside the side panel and continues on the global strip after closing', async ({
    page,
    relay,
  }) => {
    await mockSpeechSynthesis(page);
    await page.goto(relay.base);

    const threadPayload = {
      leadProvider: 'claude',
      leadName: 'Claude',
      messages: [
        { id: 'q1', role: 'user', status: 'done', text: 'What needs my attention?', createdAt: 1000 },
        {
          id: 'a1',
          role: 'agent',
          status: 'done',
          text: 'Everything is on track. You have zero pending approvals right now.',
          routes: [],
          createdAt: 1001,
        },
      ],
    };
    let answered = false;

    // Intercept workspace/ask thread, SSE, and POST so the test runs fast and deterministically.
    await page.route('**/api/workspace/ask/thread', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(answered ? threadPayload : { leadProvider: 'claude', leadName: 'Claude', messages: [] }),
      });
    });
    await page.route('**/api/workspace/ask/events', async (route) => {
      const payload = answered ? threadPayload : { leadProvider: 'claude', leadName: 'Claude', messages: [] };
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `data: ${JSON.stringify({ type: 'thread', thread: payload })}\n\n`,
      });
    });
    await page.route('**/api/workspace/ask', async (route) => {
      if (route.request().method() === 'POST') {
        answered = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(threadPayload),
        });
        return;
      }
      await route.continue();
    });

    await page.locator('.sidebar-actions .sidebar-action-lead').click();
    const panel = page.locator('.lead-ask-panel');
    await expect(panel).toBeVisible();
    await panel.locator('textarea').fill('What needs my attention?');
    await panel.locator('textarea').press('Enter');

    const answer = panel.locator('.side-follow-up-msg.agent').first();
    await expect(answer).toContainText('Everything is on track.');

    const listenBtn = answer.locator('button[aria-label="Listen"]');
    await expect(listenBtn).toBeVisible();
    await listenBtn.click();

    // Embedded playback strip is directly usable inside the panel, and the duplicate top strip is suppressed.
    const panelStrip = panel.locator('.tts-playback-strip.embedded');
    await expect(panelStrip).toBeVisible();
    await expect(page.locator('.tts-playback-strip')).toHaveCount(1);
    await expect(panelStrip).toContainText('Lead member');
    await expect(answer).toHaveClass(/tts-speaking-highlight/);

    // Pause & resume right inside LeadAskPanel
    await panelStrip.locator('button[aria-label="Pause"]').click();
    await expect(panelStrip.locator('button[aria-label="Resume"]')).toBeVisible();
    await panelStrip.locator('button[aria-label="Resume"]').click();
    await expect(panelStrip.locator('button[aria-label="Pause"]')).toBeVisible();

    // Opening VoiceSetupDialog from inside LeadAskPanel portals above the divider and disables background resize dragging
    await page.setViewportSize({ width: 1280, height: 800 });
    const divider = page.locator('.main > .app-preview-resize');
    await expect(divider).toBeVisible();
    await panel.locator('button.mic-button').click();
    const voiceDialog = page.locator('body > .modal-scrim .voice-dialog');
    await expect(voiceDialog).toBeVisible();
    await expect(divider).toHaveCSS('pointer-events', 'none');
    await voiceDialog.getByRole('button', { name: 'Close' }).click();
    await expect(voiceDialog).toBeHidden();
    await expect(divider).toHaveCSS('pointer-events', 'auto');

    // Close the side panel while audio continues playing on the global playback strip
    await panel.locator('header').getByRole('button', { name: 'Close' }).click();
    await expect(panel).toBeHidden();
    const globalStrip = page.locator('.tts-playback-strip:not(.embedded)');
    await expect(globalStrip).toBeVisible();
    await expect(globalStrip).toContainText('Lead member');
    await globalStrip.getByRole('button', { name: 'Close' }).click();
    await expect(globalStrip).toBeHidden();
  });

  test('configures Settings → Advanced → Voice output across engines and holds layout across device sizes', async ({ page, relay }) => {
    await mockSpeechSynthesis(page);
    await page.goto(`${relay.base}/#/settings/tts`);

    const card = page.locator('#settings-tts');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Voice output');

    // Verify default 1× speed pill is clearly visually highlighted compared to unselected 1.5× pill
    const rate1 = card.getByRole('radio', { name: '1×' });
    const rate15 = card.getByRole('radio', { name: '1.5×' });
    await expect(rate1).toHaveAttribute('aria-checked', 'true');
    await expect(rate15).toHaveAttribute('aria-checked', 'false');
    const bgBefore = await rate1.evaluate((el) => getComputedStyle(el).backgroundColor);
    const bgUnselected = await rate15.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bgBefore).not.toBe(bgUnselected);

    // Test playback directly from Settings
    await card.getByRole('button', { name: 'Test voice' }).click();
    const strip = page.locator('.tts-playback-strip');
    await expect(strip).toBeVisible();

    // Verify no horizontal overflow at 320px, 390px, 768px, and 1280px while strip is visible
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 760 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(1);
    }

    // Verify Voice engine segmented order: System voice | Local neural voice | Cloud model (Cloud rightmost)
    const modeRadios = card.getByRole('radiogroup', { name: 'Voice engine' }).getByRole('radio');
    await expect(modeRadios).toHaveText(['System voice', 'Local neural voice', 'Cloud model']);

    // Switch engine modes and verify UI sections
    await card.getByRole('radio', { name: 'Cloud model' }).click();
    await expect(card).toContainText('Speech synthesis model');

    await card.getByRole('radio', { name: 'Local neural voice' }).click();
    await expect(card).toContainText('Inference backend');
    await expect(card).toContainText('Detected hardware:');
    await expect(card).toContainText(/Qwen3-TTS-12Hz-0\.6B-Base|Kokoro/);
    await expect(card.locator('.ollama-fit').first()).toBeVisible();

    // When a GPU backend is active, verify 0.6B-Base multilingual + Reference voice cloning UI hold layout across 320px..1280px.
    const ttsLocal = await relay.api<{ local: { activeBackend: string } }>('/api/tts');
    if (ttsLocal.local.activeBackend === 'mlx-metal' || ttsLocal.local.activeBackend === 'qwen-cuda') {
      await expect(card).toContainText('Qwen3-TTS-12Hz-0.6B-Base');
      await expect(card).toContainText(/English|multilingual/i);
      await expect(card).toContainText('Built-in Taiwanese voice');
      await expect(card.getByRole('button', { name: 'Upload WAV' })).toBeVisible();
    }

    // Verify Local neural voice backend selector & cards never overflow horizontally across 320px..1280px
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 760 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `local TTS horizontal overflow at ${width}px`).toBeLessThanOrEqual(1);
    }

    // Switch back to System voice and persist speed 1.5× (active highlight moves to 1.5×)
    await card.getByRole('radio', { name: 'System voice' }).click();
    await rate15.click();
    await expect(rate15).toHaveAttribute('aria-checked', 'true');
    await expect(rate1).toHaveAttribute('aria-checked', 'false');
    await expect(rate15).toHaveCSS('background-color', bgBefore);
    await expect(rate1).toHaveCSS('background-color', bgUnselected);
    await page.reload();
    await expect(page.locator('#settings-tts').getByRole('radio', { name: '1.5×' })).toHaveAttribute('aria-checked', 'true');

    // Settings exposes Live streaming speech toggle and persists it cleanly
    const streamCheck = card.getByRole('checkbox', { name: /while streaming/i });
    await expect(streamCheck).toBeVisible();
    await streamCheck.click();
    await expect(streamCheck).toBeChecked();
    await page.reload();
    await expect(page.locator('#settings-tts').getByRole('checkbox', { name: /while streaming/i })).toBeChecked();

    // Settings search finds Voice output
    await page.locator('.settings-search input').fill('voice output');
    await expect(page.locator('#settings-search-results')).toContainText('Voice output');
  });

  test('holds segmented controls, model cards, touch targets, and clean chat composer across phone/tablet/desktop in zh-TW and en', async ({
    browser,
    relay,
    browserName,
  }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');

    const mockMlxTts = {
      mode: 'local',
      ready: true,
      speechDepth: 'focus',
      rate: 1,
      autoRead: false,
      streamRead: false,
      distinctVoices: true,
      speakerCue: true,
      browser: { available: true },
      cloud: {
        backend: 'openai',
        label: 'OpenAI',
        model: 'gpt-4o-mini-tts',
        voice: 'nova',
        ready: true,
        backends: [{ id: 'openai', kind: 'openai', label: 'OpenAI', configured: true, models: ['gpt-4o-mini-tts', 'tts-1'] }],
      },
      local: {
        ready: true,
        provided: false,
        backend: 'mlx-metal',
        activeBackend: 'mlx-metal',
        model: 'kokoro-v1.1',
        gpuModel: 'qwen3-base-0.6b',
        hardware: {
          platform: 'darwin-arm64',
          gpu: 'apple-silicon',
          gpuLabel: 'Apple Silicon (Metal / MLX)',
          recommendedBackend: 'mlx-metal',
          unifiedMemory: true,
          gpuMemoryAvailableBytes: 3.7 * 1024 ** 3,
          gpuMemoryTotalBytes: 32 * 1024 ** 3,
          ramAvailableBytes: 3.7 * 1024 ** 3,
        },
        backends: [
          {
            id: 'mlx-metal',
            supported: true,
            installed: false,
            recommended: true,
            downloadSize: 2.3 * 1024 ** 3,
            availableMemoryBytes: 3.7 * 1024 ** 3,
          },
          { id: 'sherpa-cpu', supported: true, installed: false, recommended: false, downloadSize: 380 * 1024 ** 2 },
        ],
        engine: { installed: false, supported: true, downloadSize: 25 * 1024 ** 2 },
        models: [
          {
            id: 'kokoro-v1.1',
            size: 365 * 1024 ** 2,
            downloaded: false,
            recommended: true,
            fit: 'ok',
            requiredMemoryBytes: 900 * 1024 ** 2,
          },
        ],
        gpuModels: [
          {
            id: 'qwen3-base-0.6b',
            size: 2.3 * 1024 ** 3,
            downloaded: false,
            recommended: true,
            fit: 'tight',
            requiredMemoryBytes: 3.2 * 1024 ** 3,
          },
        ],
        refVoice: {
          source: 'builtin',
          text: '在密碼學中，加密是將明文資訊改變為難以讀取的密文內容。',
        },
      },
      briefing: { model: '', resolvedLabel: 'Claude', available: [{ id: 'claude:sonnet', label: 'Claude · sonnet' }] },
    };

    const mockCloudVoice = {
      mode: 'cloud',
      ready: true,
      language: 'auto',
      model: 'base',
      server: 'stopped',
      engine: { installed: false, supported: true, accel: 'cpu' },
      models: [],
      cloud: {
        backend: 'openai',
        label: 'OpenAI',
        model: 'whisper-1',
        api: 'auto',
        resolvedApi: 'transcriptions',
        ready: true,
        backends: [{ id: 'openai', kind: 'openai', label: 'OpenAI', configured: true, models: ['whisper-1'] }],
      },
    };

    const checkLayout = async (page: Page, expectTouchTarget: boolean, label: string) => {
      const issues = await page.evaluate((touchTarget) => {
        const out: string[] = [];
        const vw = document.documentElement.clientWidth;
        if (document.documentElement.scrollWidth > vw + 1) {
          out.push(`page horizontal overflow: scrollWidth=${document.documentElement.scrollWidth} > vw=${vw}`);
        }
        for (const seg of document.querySelectorAll<HTMLElement>('.segmented')) {
          if (!seg.checkVisibility()) continue;
          const style = getComputedStyle(seg);
          const segRect = seg.getBoundingClientRect();
          const parentRect = seg.parentElement?.getBoundingClientRect();
          const name = seg.getAttribute('aria-label') || seg.className;
          const scrollable = style.overflowX === 'auto' || style.overflowX === 'scroll';
          if (segRect.right > vw + 1) out.push(`segmented "${name}" past viewport`);
          if (parentRect && segRect.right > parentRect.right + 2) out.push(`segmented "${name}" past parent`);
          if (!scrollable && seg.scrollWidth > seg.clientWidth + 2) {
            out.push(`segmented "${name}" internal overflow (${seg.scrollWidth} > ${seg.clientWidth})`);
          }
          const buttons = [...seg.querySelectorAll<HTMLElement>('button')].filter((b) => b.checkVisibility());
          const boxes = buttons.map((b) => {
            const r = b.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(b);
            const rects = [...range.getClientRects()].filter((tr) => tr.width > 0 && tr.height > 0);
            const textBox = rects.length
              ? {
                  left: Math.min(...rects.map((t) => t.left)),
                  right: Math.max(...rects.map((t) => t.right)),
                  top: Math.min(...rects.map((t) => t.top)),
                  bottom: Math.max(...rects.map((t) => t.bottom)),
                }
              : { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
            return { el: b, text: b.textContent?.trim() ?? '', r, textBox };
          });
          for (const item of boxes) {
            if (item.textBox.left < item.r.left - 1 || item.textBox.right > item.r.right + 1) {
              out.push(`button text overflow in "${name}": "${item.text}"`);
            }
            if (item.el.scrollWidth > item.el.clientWidth + 2) {
              out.push(`button scroll overflow in "${name}": "${item.text}"`);
            }
            if (touchTarget && item.r.height < 43.5) {
              out.push(`touch target too short in "${name}": "${item.text}" (${item.r.height.toFixed(1)}px)`);
            }
          }
          for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
              const a = boxes[i]!.textBox;
              const b = boxes[j]!.textBox;
              if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) {
                out.push(`button text collision in "${name}": "${boxes[i]!.text}" vs "${boxes[j]!.text}"`);
              }
            }
          }
        }
        for (const copy of document.querySelectorAll<HTMLElement>('.tts-card .voice-model-copy')) {
          if (!copy.checkVisibility()) continue;
          const r = copy.getBoundingClientRect();
          const last = copy.lastElementChild?.getBoundingClientRect();
          if (last && r.bottom - last.bottom > 24) {
            out.push(`voice-model-copy dead bottom space: ${Math.round(r.bottom - last.bottom)}px`);
          }
        }
        return out;
      }, expectTouchTarget);
      expect(issues, label).toEqual([]);
    };

    const matrix = [
      { name: '320-phone-zh', width: 320, height: 568, touch: true, lang: 'zh-TW' },
      { name: '390-phone-zh', width: 390, height: 844, touch: true, lang: 'zh-TW' },
      { name: '320-phone-en', width: 320, height: 568, touch: true, lang: 'en' },
      { name: '390-phone-en', width: 390, height: 844, touch: true, lang: 'en' },
      { name: '768-tablet-zh', width: 768, height: 1024, touch: true, lang: 'zh-TW' },
      { name: '1280-desktop-en', width: 1280, height: 800, touch: false, lang: 'en' },
    ] as const;

    for (const cfg of matrix) {
      const context = await browser.newContext({
        viewport: { width: cfg.width, height: cfg.height },
        hasTouch: cfg.touch,
        isMobile: cfg.touch && cfg.width < 700,
      });
      try {
        const p = await context.newPage();
        await p.addInitScript((lang) => {
          localStorage.setItem('relay:onboarded', '999');
          localStorage.setItem('relay:lang', lang);
          localStorage.setItem('relay:theme', 'dark');
          localStorage.setItem('relay:seasonal', '0');
        }, cfg.lang);
        await p.route('**/api/tts', (route) =>
          route.request().method() === 'GET' ? route.fulfill({ json: mockMlxTts }) : route.continue(),
        );
        await p.route('**/api/voice', (route) =>
          route.request().method() === 'GET' ? route.fulfill({ json: mockCloudVoice }) : route.continue(),
        );
        await p.goto(`${relay.base}/#code=${await relay.newSignInCode()}`);
        await expect(p.locator('.app main.main')).toBeVisible();

        await p.goto(`${relay.base}/#/settings/tts`);
        await expect(p.locator('#settings-tts')).toBeVisible();
        await checkLayout(p, cfg.touch && cfg.width < 700, `${cfg.name} settings/tts`);

        // Also check a chat view has no folder path list under the chat composer.
        const chatId = await openTeamChat(
          p,
          relay,
          [{ name: 'Claude', provider: 'claude' }],
          { permission: 'read-only' },
          `Chat ${cfg.name}`,
        );
        expect(chatId).toBeTruthy();
        await expect(p.locator('.cwd-line')).toHaveCount(0);
      } finally {
        await context.close();
      }
    }
  });

  test('recovers cleanly from browser NotAllowedError on server TTS playback without re-fetching', async ({ page, relay }) => {
    await page.addInitScript(() => {
      // Simulate iOS Safari rejecting the first blob playback with NotAllowedError while allowing the user-gesture retry.
      const origPlay = HTMLMediaElement.prototype.play;
      let blockedOnce = false;
      HTMLMediaElement.prototype.play = function patchedPlay(this: HTMLMediaElement) {
        if (this.src.startsWith('blob:') && !blockedOnce) {
          blockedOnce = true;
          return Promise.reject(
            new DOMException(
              'The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.',
              'NotAllowedError',
            ),
          );
        }
        return origPlay.call(this).catch(() => undefined);
      };
    });

    await page.route('**/api/tts', (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      return route.fulfill({
        json: {
          mode: 'local',
          ready: true,
          speechDepth: 'focus',
          rate: 1.25,
          autoRead: false,
          streamRead: false,
          distinctVoices: true,
          speakerCue: false,
          browser: { available: true },
          cloud: { ready: false, backend: 'openai', model: 'gpt-4o-mini-tts', voice: 'nova', backends: [] },
          local: {
            ready: true,
            provided: false,
            backend: 'sherpa-cpu',
            activeBackend: 'sherpa-cpu',
            model: 'kokoro-v1.1',
            gpuModel: 'qwen3-base-0.6b',
            hardware: { platform: 'linux-x64', gpu: 'none', gpuLabel: 'CPU', recommendedBackend: 'sherpa-cpu' },
            backends: [{ id: 'sherpa-cpu', supported: true, installed: true, recommended: true }],
            engine: { installed: true, supported: true },
            models: [],
            gpuModels: [],
            refVoice: { source: 'builtin', text: '' },
          },
          briefing: { model: '', available: [] },
        },
      });
    });

    // Minimal valid 16-sample silent PCM WAV for deterministic playback.
    const wavBytes = Buffer.from('UklGRjQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YRAAAACAgICAgICAgICAgICAgICA', 'base64');
    const speakTexts: string[] = [];
    await page.route('**/api/tts/speak', (route) => {
      const body = route.request().postDataJSON() as { text?: string } | null;
      speakTexts.push(body?.text ?? '');
      return route.fulfill({
        status: 200,
        contentType: 'audio/wav',
        headers: { 'x-tts-synthesized-rate': '1' },
        body: wavBytes,
      });
    });

    await page.goto(`${relay.base}/#/settings/tts`);
    await page.reload();
    const card = page.locator('#settings-tts');
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Test voice' }).click();

    // First blob play was blocked by NotAllowedError -> friendly localized message shown (not raw WebKit text).
    const strip = page.locator('.tts-playback-strip');
    await expect(strip).toBeVisible();
    await expect(strip.locator('.tts-strip-error')).toContainText('tap Play to continue');
    expect(speakTexts.length).toBeGreaterThanOrEqual(1);
    const firstChunkText = speakTexts[0]!;

    // Clicking Retry (play icon) resumes the already-fetched chunk 0 directly without re-synthesizing it.
    await strip.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(strip.locator('.tts-strip-error')).toHaveCount(0);
    expect(speakTexts.filter((t) => t === firstChunkText)).toHaveLength(1);
  });
});
