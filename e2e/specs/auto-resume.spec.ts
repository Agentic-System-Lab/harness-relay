/**
 * Settings → Advanced → Runtime limits (`Continue after a restart` / `RELAY_RESTART_RESUMES`):
 * verifies the raised global default (10, range 0–20), live saving & persistence across reloads,
 * and clean layout with zero horizontal overflow across desktop, tablet, and mobile viewports.
 */
import { test, expect } from '../fixtures';

async function openRecoveryRow(page: import('@playwright/test').Page, baseUrl: string) {
  await page.goto(`${baseUrl}/#/settings/limits`);
  const group = page.locator('.runtime-limits-group', { has: page.locator('summary[aria-label="Failures & restarts"]') });
  await expect(group).toBeVisible();
  if ((await group.getAttribute('open')) === null) {
    await group.locator('> summary').click();
  }
  const row = group.locator('.runtime-limit-row[data-limit-key="restartResumes"]');
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeVisible();
  return row;
}

test.describe('restart auto-resume runtime limit', () => {
  test('defaults to 10 (0–20), updates and persists across reload, and resets cleanly', async ({ page, relay }) => {
    const row = await openRecoveryRow(page, relay.base);

    await expect(row).toContainText('Continue after a restart');
    await expect(row).toContainText('team design, reply, team checks, lead review');
    await expect(row).toContainText('Range 0–20 · default 10');

    const input = row.locator('input[type="number"]');
    await expect(input).toHaveValue('10');
    await expect(input).toHaveAttribute('min', '0');
    await expect(input).toHaveAttribute('max', '20');

    // Update to 15 and save -> persists across reload.
    await input.fill('15');
    const limitsRegion = page.getByRole('region', { name: 'Runtime limits' });
    const saveBtn = limitsRegion.getByRole('button', { name: 'Save', exact: true });
    await expect(saveBtn).toBeEnabled();
    const saveResp = page.waitForResponse(
      (res) => res.url().endsWith('/api/settings/limits') && res.request().method() === 'PUT' && res.ok(),
    );
    await saveBtn.click();
    await saveResp;
    await expect(limitsRegion.getByRole('status')).toBeVisible();
    await expect(saveBtn).toBeDisabled();

    await page.reload();
    const rowAfterReload = await openRecoveryRow(page, relay.base);
    await expect(rowAfterReload.locator('input[type="number"]')).toHaveValue('15');

    // Reset back to default 10.
    const resetBtn = rowAfterReload.getByRole('button', { name: /Reset/i });
    if (await resetBtn.isVisible()) {
      const resetResp = page.waitForResponse(
        (res) => res.url().endsWith('/api/settings/limits') && res.request().method() === 'PUT' && res.ok(),
      );
      await resetBtn.click();
      await resetResp;
    } else {
      await rowAfterReload.locator('input[type="number"]').fill('10');
      if (await saveBtn.isEnabled()) {
        const resetResp = page.waitForResponse(
          (res) => res.url().endsWith('/api/settings/limits') && res.request().method() === 'PUT' && res.ok(),
        );
        await saveBtn.click();
        await resetResp;
      }
    }
    await expect(rowAfterReload.locator('input[type="number"]')).toHaveValue('10');
  });

  test('renders Runtime limits (Failures & restarts) cleanly across 320px, 390px, 768px, 1024px, and 1280px viewports', async ({
    page,
    relay,
  }) => {
    const viewports = [
      { width: 320, height: 640 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1024, height: 768 },
      { width: 1280, height: 800 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      const row = await openRecoveryRow(page, relay.base);
      await expect(row.locator('input[type="number"]')).toHaveValue('10');

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
    }
  });
});
