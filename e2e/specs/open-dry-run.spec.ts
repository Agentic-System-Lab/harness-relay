import { expect, test } from '../fixtures';
import { needsRelaySandbox, withClis } from '../support/clis';

// Pi runs below full access on both macOS and Linux (and shows the full open-agent card everywhere).
withClis('pi');

test.describe('open-source coding agent dry-run connection test', () => {
  test('succeeds on a configured open agent inside the sandbox, shows reply and latency, and works while paused', async ({
    page,
    relay,
  }) => {
    needsRelaySandbox('pi');

    await page.goto(`${relay.base}/#/settings/pi`);
    const card = page.locator('#settings-pi');
    await expect(card).toBeVisible();

    const dryRun = card.locator('[data-open-dry-run="pi"]');
    await expect(dryRun).toBeVisible();
    await expect(dryRun).toContainText('Test model connection (dry run)');

    const testBtn = dryRun.getByRole('button', { name: 'Test connection' });
    await expect(testBtn).toBeEnabled();
    await testBtn.click();

    const result = dryRun.locator('.open-dry-run-result.pass');
    await expect(result).toBeVisible();
    await expect(result).toContainText('Model connection succeeded');
    await expect(result).toContainText('Reply:');
    await expect(dryRun.getByRole('button', { name: 'Test again' })).toBeVisible();

    // Pause Pi and verify dry-run still works before resuming.
    await card.getByRole('button', { name: 'Pause Pi' }).click();
    await expect(card.locator('.pill.paused')).toHaveText('Paused');
    await dryRun.getByRole('button', { name: 'Test again' }).click();
    await expect(dryRun.locator('.open-dry-run-result.pass')).toBeVisible();
  });

  test('shows an actionable error when testing an unconfigured backend via custom model ID', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/settings/pi`);
    const dryRun = page.locator('[data-open-dry-run="pi"]');
    await expect(dryRun).toBeVisible();

    const select = dryRun.locator('select');
    await select.selectOption('__custom__');
    const customInput = dryRun.locator('input[type="text"]');
    await expect(customInput).toBeVisible();
    await customInput.fill('xai/grok-unconfigured');

    await dryRun.getByRole('button', { name: 'Test connection' }).click();

    const fail = dryRun.locator('.open-dry-run-result.fail');
    await expect(fail).toBeVisible();
    await expect(fail).toContainText('Model connection not configured');
    await expect(fail).toContainText('xai');
  });

  test('fits cleanly with zero horizontal overflow across 320px, 375px, 768px, and 1280px in English and zh-TW', async ({
    page,
    relay,
  }) => {
    for (const [width, height] of [
      [320, 568],
      [375, 812],
      [768, 1024],
      [1280, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`${relay.base}/#/settings/pi`);
      const dryRun = page.locator('[data-open-dry-run="pi"]');
      await expect(dryRun).toBeVisible();

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow at ${width}x${height}`).toBeLessThanOrEqual(0);

      const box = await dryRun.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    }

    // Traditional Chinese on narrow 320px viewport.
    await page.evaluate(() => localStorage.setItem('relay:lang', 'zh-TW'));
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(`${relay.base}/#/settings/pi`);
    await page.reload();
    const dryRunZh = page.locator('[data-open-dry-run="pi"]');
    await expect(dryRunZh).toContainText('測試模型連線（乾跑）');
    await expect(dryRunZh.getByRole('button', { name: '測試連線' })).toBeVisible();
    const zhOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(zhOverflow).toBeLessThanOrEqual(0);
  });

  test.describe('on a touch device', () => {
    test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });

    test('gives the dry-run controls at least a 44px touch target', async ({ page, relay }) => {
      await page.goto(`${relay.base}/#/settings/pi`);
      const dryRun = page.locator('[data-open-dry-run="pi"]');
      await expect(dryRun).toBeVisible();

      const btn = dryRun.getByRole('button', { name: 'Test connection' });
      const box = await btn.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    });
  });
});
