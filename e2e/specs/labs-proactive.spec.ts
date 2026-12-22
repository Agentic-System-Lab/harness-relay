import { expect, test } from '../fixtures';

test.describe('Labs → Proactive assistant', () => {
  test('renders Proactive assistant in Labs, enforces cloud consent, and saves local loopback vision model', async ({ page, relay }) => {
    const backends = await relay.api<{ endpoints: Array<{ id: string; baseUrl: string; models: string[] }> }>('/api/backends');
    const localEp = backends.endpoints[0]!;
    const localModel = `${localEp.id}/${localEp.models[0]!}`;

    await page.goto(relay.base + '/#/settings/labs');
    const row = page.locator('#labs-proactive');
    await expect(row).toBeVisible();
    // Expand the Proactive assistant LibraryCategory row.
    await row.locator('summary, button').first().click();

    // Default is Off.
    const offRadio = row.locator('input[name="labs-proactive-mode"]').nth(0);
    await expect(offRadio).toBeChecked();

    // Switch to Ambient observation (only 2 modes: Off and Ambient).
    await expect(row.locator('input[name="labs-proactive-mode"]')).toHaveCount(2);
    await row.locator('input[name="labs-proactive-mode"]').nth(1).click();
    const observerInput = row.locator('#labs-proactive-observer');
    await expect(observerInput).toBeVisible();

    // Cloud model without consent keeps Save disabled and shows consent checkbox.
    await observerInput.fill('openai/gpt-4.1-mini');
    await expect(row.locator('.proactive-cloud-box')).toBeVisible();
    const saveBtn = row.locator('.proactive-actions button.primary');
    await expect(saveBtn).toBeDisabled();

    // Local loopback model shows local privacy badge and allows saving.
    await observerInput.fill(localModel);
    await expect(row.locator('.proactive-privacy-badge.local')).toBeVisible();
    await expect(saveBtn).toBeEnabled();
    await saveBtn.click();
    await expect(row.getByText(/Saved|已儲存/)).toBeVisible();

    // Persists across reload.
    await page.reload();
    await page.locator('#labs-proactive summary, #labs-proactive button').first().click();
    await expect(page.locator('#labs-proactive #labs-proactive-observer')).toHaveValue(localModel);
  });

  test('has no horizontal overflow across desktop, tablet, and narrow phone viewports in both languages', async ({ page, relay }) => {
    const viewports = [
      { width: 1280, height: 800 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
      { width: 320, height: 640 },
    ];
    for (const lang of ['en', 'zh-TW'] as const) {
      await page.goto(relay.base + '/#/settings/labs');
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.reload();
      const row = page.locator('#labs-proactive');
      await expect(row).toContainText(lang === 'zh-TW' ? '主動助理' : 'Proactive assistant');
      await row.locator('summary, button').first().click();
      await row.locator('input[name="labs-proactive-mode"]').nth(1).click();
      await row.locator('#labs-proactive-observer').fill('ollama/qwen2.5vl:3b');

      for (const vp of viewports) {
        await page.setViewportSize(vp);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `overflow at ${vp.width}px (${lang})`).toBeLessThanOrEqual(1);
        if (vp.width <= 390) {
          const btnHeight = await row.locator('.proactive-actions button.primary').evaluate((el) => el.getBoundingClientRect().height);
          expect(btnHeight, `touch target height at ${vp.width}px (${lang})`).toBeGreaterThanOrEqual(44);
        }
      }
    }
  });

  test('renders ProactiveCard items inside Inbox without showing the empty-state message', async ({ page, relay }) => {
    const now = Date.now();
    await page.route('**/api/notifications/summary', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          unread: 0,
          unreadIn: [],
          proactive: { unread: 1, newest: 'pr_e2e_1', title: 'Draft reply to invoice email' },
        }),
      });
    });
    await page.route('**/api/proactive/items', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'pr_e2e_1',
            createdAt: now - 60_000,
            expiresAt: now + 3_600_000,
            trigger: 'hotkey',
            kind: 'content',
            title: 'Draft reply to invoice email',
            dimensions: ['execution'],
            evidence: 'Captured email compose window via hotkey.',
            appCategory: 'mail',
            body: 'Thanks for sending the invoice — Finance will settle it by Friday.',
            deliveryLevel: 3,
            state: 'waiting',
          },
        ]),
      });
    });
    const feedbackSent: string[] = [];
    await page.route('**/api/proactive/items/pr_e2e_1/feedback', async (route) => {
      feedbackSent.push(route.request().postData() ?? '');
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    });

    await page.goto(relay.base + '/#/inbox');
    const card = page.locator('.proactive-card');
    await expect(card).toBeVisible();
    await expect(card.locator('.proactive-title')).toHaveText('Draft reply to invoice email');
    // Inbox empty-state placeholder must NOT appear when Proactive cards are present.
    await expect(page.locator('.inbox-empty')).toHaveCount(0);
    // Title must stay compact (not stretched by row flex-basis).
    const titleHeight = await card.locator('.proactive-title').evaluate((el) => el.getBoundingClientRect().height);
    expect(titleHeight).toBeLessThan(60);

    await card.locator('button.primary').click();
    await expect.poll(() => feedbackSent.some((b) => b.includes('"copy"'))).toBe(true);
  });

  test('shows standalone native OS capture banner, hides desktop hotkey field, and triggers Observe now', async ({ page, relay }) => {
    const backends = await relay.api<{ endpoints: Array<{ id: string; baseUrl: string; models: string[] }> }>('/api/backends');
    const localModel = `${backends.endpoints[0]!.id}/${backends.endpoints[0]!.models[0]!}`;
    let captureTriggered = false;

    await page.route('**/api/labs', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const orig = await route.fetch();
      const data = await orig.json();
      data.proactive = {
        mode: 'ambient',
        observerModel: localModel,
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
      data.proactiveStatus = {
        state: 'active',
        captureHost: 'native',
        framesSkippedDiff: 3,
        framesObserved: 2,
        vlmCallsToday: 2,
        isLocalModel: true,
        calibrationBuckets: 1,
      };
      await route.fulfill({ response: orig, json: data });
    });
    await page.route('**/api/proactive/capture', async (route) => {
      captureTriggered = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          status: {
            state: 'active',
            captureHost: 'native',
            framesSkippedDiff: 3,
            framesObserved: 2,
            vlmCallsToday: 2,
            isLocalModel: true,
            calibrationBuckets: 1,
          },
        }),
      });
    });

    await page.goto(relay.base + '/#/settings/labs');
    const row = page.locator('#labs-proactive');
    await row.locator('summary, button').first().click();

    await expect(row.locator('.proactive-notice')).toContainText(/local OS screen capture|本機作業系統原生螢幕擷取/);
    await expect(row.locator('#labs-proactive-hotkey')).toHaveCount(0);
    const observeBtn = row.locator('.proactive-actions button', { hasText: /Observe now|立即觀察/ });
    await expect(observeBtn).toBeVisible();
    await observeBtn.click();
    expect(captureTriggered).toBe(true);
    await expect(row.getByText(/Screen observation requested|已觸發一次螢幕觀察/)).toBeVisible();
  });
});
