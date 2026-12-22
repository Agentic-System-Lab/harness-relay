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

    // Switch to Ambient observation.
    await row.locator('input[name="labs-proactive-mode"]').nth(2).click();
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
      await row.locator('input[name="labs-proactive-mode"]').nth(2).click();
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
});
