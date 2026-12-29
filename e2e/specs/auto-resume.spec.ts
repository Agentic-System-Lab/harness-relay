import { expect, test } from '../fixtures';
import { chooseChatAction, composer, finishedReply, replies, settled } from '../support/app';
import { chatWith, cli } from '../support/clis';

/*
 * Team auto-resume (Team settings' "Keep going automatically after restarts and transient errors"):
 * persisted per conversation, toggleable live while the team is replying, surfaced as a clickable
 * header badge (`.auto-resume-badge`), and laid out without overflow across 320px..1280px+ viewports.
 */
test.describe('team auto-resume', () => {
  const c = cli('claude');

  test('toggles team auto-resume idle and live while running, persists across reload, and opens Team settings from header badge', async ({
    page,
    relay,
  }) => {
    const id = await chatWith(page, relay, c);
    await expect(page.locator('.auto-resume-badge')).toHaveCount(0);

    // 1. Enable while idle via Team settings drawer.
    await chooseChatAction(page, 'Team settings');
    const drawer = page.getByRole('dialog', { name: 'Team settings' });
    const box = drawer.getByRole('checkbox', { name: 'Keep going automatically after restarts and transient errors' });
    await expect(box).not.toBeChecked();
    await box.check();
    await expect(drawer.locator('.auto-resume-option')).toContainText('up to 10 times in a row');
    await drawer.getByRole('button', { name: 'Save' }).click();
    await expect(drawer).toHaveCount(0);

    const badge = page.locator('.auto-resume-badge');
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText('Auto-resume');

    // 2. Persists across full page reload.
    await page.reload();
    await expect(badge).toBeVisible();

    // 3. Clicking the header badge opens Team settings directly.
    await badge.click();
    await expect(drawer).toBeVisible();
    await expect(box).toBeChecked();
    await box.uncheck();
    await drawer.getByRole('button', { name: 'Save' }).click();
    await expect(drawer).toHaveCount(0);
    await expect(badge).toHaveCount(0);

    // 4. Live toggle while the team is replying (uses PUT /api/conversations/:id/auto-resume).
    await composer(page).fill('Work on it e2e:steer=20');
    await composer(page).press('Enter');
    await expect(replies(page, c.name).last().locator('.live-tag')).toBeVisible();

    await chooseChatAction(page, 'Team settings');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('auto-resume alone can be saved now');
    await box.check();
    await drawer.getByRole('button', { name: 'Save' }).click();
    await expect(drawer).toHaveCount(0);
    await expect(badge).toBeVisible();

    await composer(page).fill('Finish up');
    await composer(page).press('Enter');
    await expect(await finishedReply(page, c.name)).toBeVisible();
    const conv = await settled(relay, id);
    expect(conv.settings.autoResume).toBe(true);
  });

  test('renders header badge and Team settings auto-resume option cleanly across 320px, 390px, 768px, 1024px, and 1280px viewports', async ({
    page,
    relay,
  }) => {
    await chatWith(page, relay, c, { autoResume: true });
    const badge = page.locator('.auto-resume-badge');

    for (const vp of [
      { width: 320, height: 640, wide: false },
      { width: 390, height: 844, wide: false },
      { width: 768, height: 1024, wide: false },
      { width: 1024, height: 768, wide: true },
      { width: 1280, height: 800, wide: true },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `no horizontal overflow at ${vp.width}px`).toBeLessThanOrEqual(1);

      if (vp.wide) {
        await expect(badge).toBeVisible();
        const box = await badge.boundingBox();
        expect(box, `badge visible at ${vp.width}px`).not.toBeNull();
        expect(box!.x + box!.width, `badge within right edge at ${vp.width}px`).toBeLessThanOrEqual(vp.width + 1);
        await badge.click();
      } else {
        await chooseChatAction(page, 'Team settings');
      }

      const drawer = page.getByRole('dialog', { name: 'Team settings' });
      await expect(drawer).toBeVisible();
      const opt = drawer.locator('.auto-resume-option');
      await opt.scrollIntoViewIfNeeded();
      await expect(opt).toBeVisible();
      await expect(opt.getByRole('checkbox')).toBeChecked();
      const drawerOverflow = await drawer.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(drawerOverflow, `no drawer overflow at ${vp.width}px`).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
    }
  });
});
