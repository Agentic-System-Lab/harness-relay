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
    expect(spoken[0]!.text).toContain('This is Claude, played by Claude Code.');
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
});
