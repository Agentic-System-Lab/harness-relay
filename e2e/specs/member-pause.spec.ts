import { expect, test } from '../fixtures';
import { chooseChatAction, finishedReply, openTeamChat, replies, send, sendToTeam, settled } from '../support/app';
import { withClis } from '../support/clis';

// Codex besides Claude Code (default): lets one member be paused while the other continues participating.
withClis('codex');

test.describe('pausing and resuming members', () => {
  test('pausing a member keeps sign-in intact, stops it from speaking or joining new teams, and resuming restores it', async ({
    page,
    relay,
  }) => {
    // 1. Start a two-member team chat with Claude + Codex.
    const convId = await openTeamChat(page, relay, [
      { name: 'Claude', provider: 'claude' },
      { name: 'Codex', provider: 'codex' },
    ]);

    // 2. Open Settings -> Members and pause Claude Code from Available members.
    await page.goto(`${relay.base}/#/settings/members`);
    const overview = page.locator('#settings-overview');
    await expect(overview).toContainText('Anthropic Claude Code');
    await expect(overview).toContainText('OpenAI Codex');

    const pauseBtn = overview.getByRole('button', { name: 'Pause Anthropic Claude Code' });
    await expect(pauseBtn).toBeVisible();
    await pauseBtn.click();

    // Stays listed in Available members as Paused, with Resume button, and provider card keeps sign-in intact.
    await expect(overview.getByRole('button', { name: 'Resume Anthropic Claude Code' })).toBeVisible();
    await expect(overview).toContainText('OpenAI Codex can start (Anthropic Claude Code paused).');

    const claudeCard = page.locator('#settings-claude');
    await expect(claudeCard).toBeVisible();
    await expect(claudeCard.locator('.pill.paused')).toHaveText('Paused');
    await expect(claudeCard.locator('.paused-member-note')).toContainText('sign-in, keys and settings are kept');
    // Sign-in state inside AccountBlock is preserved (not signed out).
    await expect(claudeCard.locator('.account-block')).toContainText('Signed in');

    // Sidebar footer reflects Claude Code paused.
    await expect(page.locator('.sidebar .health.paused')).toHaveCount(1);

    // 3. New template flow excludes paused Claude Code from initial blank team and Add member list.
    await page.goto(`${relay.base}/#/settings/teams`);
    await page.getByRole('button', { name: 'New template' }).click();
    const templateDialog = page.getByRole('dialog', { name: 'New template' });
    await templateDialog.getByRole('button', { name: 'Next' }).click();
    await expect(templateDialog.locator('.member-row')).toHaveCount(1);
    await expect(templateDialog.locator('.member-row')).toContainText('OpenAI Codex');
    await templateDialog.getByRole('button', { name: '＋ Add a member' }).click();
    await expect(templateDialog.locator('.member-add-list .add-agent', { hasText: 'Anthropic Claude Code' })).toHaveCount(0);
    await expect(templateDialog.locator('.member-add-list .add-agent', { hasText: 'OpenAI Codex' })).toHaveCount(1);
    await templateDialog.getByRole('button', { name: 'Close' }).click();

    // 4. Existing two-member conversation: send a message -> only Codex answers, Claude does not speak.
    await page.goto(`${relay.base}/#/c/${convId}`);
    await send(page, 'Check while paused');
    await expect(await finishedReply(page, 'Codex')).toContainText('You said: “Check while paused”.');
    await settled(relay, convId);
    await expect(replies(page, 'Claude')).toHaveCount(0);

    // Team settings still lets the user inspect the team, marks Claude paused, and disables picking paused Claude on Codex.
    await chooseChatAction(page, 'Team settings');
    const drawer = page.getByRole('dialog', { name: 'Team settings' });
    await expect(drawer.locator('.agent-card.paused .pill.paused')).toHaveText('Paused');
    await expect(drawer.locator('.add-card-list .add-agent', { hasText: 'Anthropic Claude Code' })).toHaveCount(0);
    const codexCard = drawer
      .locator('.agent-card')
      .filter({ hasNot: page.locator('.pill.paused') })
      .first();
    const pausedOpt = codexCard.locator('select.cli-picker option[value="claude"].paused');
    await expect(pausedOpt).toBeDisabled();
    await expect(pausedOpt).toHaveText('Anthropic Claude Code (Paused)');
    await drawer.getByRole('button', { name: 'Close' }).click();

    // 5. Resume Claude Code from its provider card and confirm both members answer again.
    await page.goto(`${relay.base}/#/settings/members`);
    await claudeCard.getByRole('button', { name: 'Resume Anthropic Claude Code' }).click();
    await expect(overview.getByRole('button', { name: 'Pause Anthropic Claude Code' })).toBeVisible();
    await expect(page.locator('.sidebar .health.paused')).toHaveCount(0);

    await page.goto(`${relay.base}/#/c/${convId}`);
    await sendToTeam(page, 'Back together');
    await expect(await finishedReply(page, 'Claude')).toContainText('You said: “Back together”.');
    await expect(await finishedReply(page, 'Codex')).toContainText('You said: “Back together”.');
  });

  test('fits cleanly with zero horizontal overflow at 320px, 375px, 768px, and 1280px in English and zh-TW', async ({ page, relay }) => {
    // Pause Claude Code via API so both Ready and Paused rows render together.
    await relay.api('/api/settings/providers/claude', { method: 'PUT', body: { paused: true } });

    for (const [width, height] of [
      [320, 568],
      [375, 812],
      [768, 1024],
      [1280, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`${relay.base}/#/settings/members`);
      const overview = page.locator('#settings-overview');
      await expect(overview.locator('.member-pause-btn').first()).toBeVisible();

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow at ${width}x${height}`).toBeLessThanOrEqual(0);

      // Every pause/resume button must stay inside the viewport horizontally.
      const boxes = await overview.locator('.member-pause-btn').evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, width: r.width, height: r.height };
        }),
      );
      expect(boxes.length).toBe(2);
      for (const b of boxes) {
        expect(b.left).toBeGreaterThanOrEqual(0);
        expect(b.right).toBeLessThanOrEqual(width + 1);
      }
    }

    // Switch to zh-TW and verify Traditional Chinese labels fit cleanly on 320px too.
    await page.evaluate(() => localStorage.setItem('relay:lang', 'zh-TW'));
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(`${relay.base}/#/settings/members`);
    await page.reload();
    await expect(page.locator('#settings-overview').getByRole('button', { name: '恢復 Anthropic Claude Code' })).toBeVisible();
    const zhOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(zhOverflow).toBeLessThanOrEqual(0);
  });

  test.describe('on a touch device', () => {
    test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });

    test('pause and resume buttons meet the 44px touch target height with zero overflow', async ({ page, relay }) => {
      await relay.api('/api/settings/providers/claude', { method: 'PUT', body: { paused: true } });
      await page.goto(`${relay.base}/#/settings/members`);
      const overview = page.locator('#settings-overview');
      await expect(overview.locator('.member-pause-btn').first()).toBeVisible();

      const heights = await overview.locator('.member-pause-btn').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      expect(heights.length).toBe(2);
      for (const h of heights) {
        expect(h).toBeGreaterThanOrEqual(44);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  });
});
