import { expect, test } from '../fixtures';
import { TURN_MS, composer, openTeamChat, replies, send, settled } from '../support/app';
import { withClis } from '../support/clis';

/*
 * Member cartoon character avatars, dynamic role outfits, clickable character profile modal,
 * localized Chinese role names, and the Settings → Members → Available members toggle.
 */

withClis('codex', 'grok');

test.describe('Member character avatars & role profiles', () => {
  test('renders role-dressed character avatars, opens animated profile modal on avatar or role name click, and toggles off cleanly in Settings', async ({
    page,
    relay,
  }) => {
    const chatId = await openTeamChat(
      page,
      relay,
      [
        {
          name: 'Architect',
          provider: 'claude',
          role: 'You are the technical architect. Design interfaces and break down the plan.',
        },
        {
          name: 'Builder',
          provider: 'codex',
          role: 'You are the implementation engineer. Write code and run tests.',
        },
        {
          name: 'Reviewer',
          provider: 'grok',
          role: 'You are the code reviewer. Inspect edge cases and security risks.',
        },
      ],
      { mode: 'roundtable', rounds: 1 },
    );

    // Team intro shows role-dressed character avatars for each member.
    await expect(page.locator('.intro-card .avatar-character[data-avatar-species="claude"][data-avatar-outfit="architect"]')).toBeVisible();
    await expect(page.locator('.intro-card .avatar-character[data-avatar-species="codex"][data-avatar-outfit="builder"]')).toBeVisible();
    await expect(page.locator('.intro-card .avatar-character[data-avatar-species="grok"][data-avatar-outfit="reviewer"]')).toBeVisible();

    // Send a message so replies render with character avatars and clickable names.
    await send(page, 'Quick architecture check.');
    await settled(relay, chatId);

    const archReply = replies(page, 'Architect').first();
    await expect(archReply.locator('.avatar-character[data-avatar-species="claude"][data-avatar-outfit="architect"]')).toBeVisible({
      timeout: TURN_MS,
    });

    // Clicking the role name opens the character profile modal with role description and animated portrait.
    await archReply.locator('.msg-head .member-identity-btn').click();
    const dialog = page.locator('.member-profile-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '@Architect' })).toBeVisible();
    await expect(dialog.locator('.member-profile-stage .avatar-character[data-avatar-outfit="architect"] img')).toBeVisible();
    await expect(dialog.locator('.member-profile-role')).toContainText('Design interfaces and break down the plan.');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    // Clicking the reply avatar directly also opens the same modal.
    await replies(page, 'Builder').first().locator('.msg-avatar-btn').click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '@Builder' })).toBeVisible();
    await expect(dialog.locator('.member-profile-stage .avatar-character[data-avatar-outfit="builder"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Turn off the feature at the top of Settings → Members → Available members.
    await page.goto(`${relay.base}/#/settings/overview`);
    const toggle = page.locator('#settings-member-avatars input[type="checkbox"]');
    await expect(toggle).toBeVisible();
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await expect(toggle).not.toBeChecked();
    await expect(page.locator('#settings-member-avatars .saved-note')).toHaveText(/Saved|已儲存/);

    // Return to the chat: avatars revert to classic initial circles and names are no longer clickable buttons.
    await page.goto(`${relay.base}/#/c/${chatId}`);
    await expect(replies(page, 'Architect').first().locator('.avatar-character')).toHaveCount(0);
    await expect(replies(page, 'Architect').first().locator('.avatar')).toHaveText('A');
    await expect(replies(page, 'Architect').first().locator('.msg-head .member-identity-btn')).toHaveCount(0);
    await expect(replies(page, 'Architect').first().locator('.msg-avatar-btn')).toHaveCount(0);

    // Re-enable in Settings so persistence works both ways.
    await page.goto(`${relay.base}/#/settings/overview`);
    await toggle.check();
    await expect(toggle).toBeChecked();
    await page.goto(`${relay.base}/#/c/${chatId}`);
    await expect(replies(page, 'Architect').first().locator('.avatar-character')).toBeVisible();
  });

  test.describe('Traditional Chinese appearance language', () => {
    test.use({ lang: 'zh-TW' });

    test('uses Traditional Chinese role names when UI appearance language is zh-TW', async ({ page, relay }) => {
      // Navigate to Settings → Teams in zh-TW and verify the browser fetches Traditional Chinese built-in presets.
      const presetsPromise = page.waitForResponse((r) => r.url().endsWith('/api/presets') && r.status() === 200);
      await page.goto(`${relay.base}/#/settings/templates`);
      const presets = (await (await presetsPromise).json()) as Array<{ id: string; agents: Array<{ name: string; role: string }> }>;
      const abr = presets.find((p) => p.id === 'builtin-architect-builder-reviewer');
      expect(abr?.agents.map((a) => a.name)).toEqual(['架構師', '實作者', '審查者']);

      await expect(page.locator('#settings-templates')).toContainText('架構師');
      await expect(page.locator('#settings-templates')).toContainText('實作者');
      await expect(page.locator('#settings-templates')).toContainText('審查者');

      // Create a zh-TW team chat and confirm the modal shows Chinese role name and outfit badge.
      const chatId = await openTeamChat(
        page,
        relay,
        abr!.agents.map((a, i) => ({
          name: a.name,
          provider: (['claude', 'codex', 'grok'] as const)[i]!,
          role: a.role,
        })),
        { mode: 'roundtable', rounds: 1 },
      );
      await page.goto(`${relay.base}/#/c/${chatId}`);
      await expect(page.locator('.intro-card .member-identity-name', { hasText: '@架構師' })).toBeVisible();
      await page.locator('.intro-card .member-identity-btn').first().click();
      const dialog = page.locator('.member-profile-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('heading', { name: '@架構師' })).toBeVisible();
      await expect(dialog).toContainText('架構規劃裝');
      await expect(dialog).toContainText('暖焰靈狐');
      await expect(composer(page)).toBeVisible();
    });
  });

  test('keeps character avatars and profile modal responsive with zero horizontal overflow at 320px, 375px, 768px and 1280px', async ({
    page,
    relay,
  }) => {
    const chatId = await openTeamChat(
      page,
      relay,
      [
        { name: 'Architect', provider: 'claude', role: 'Design the architecture cleanly.' },
        { name: 'Builder', provider: 'codex', role: 'Implement and verify tests.' },
      ],
      { mode: 'roundtable', rounds: 1 },
    );
    await send(page, 'Responsive avatar check.');
    await settled(relay, chatId);

    for (const [width, height] of [
      [320, 640],
      [375, 812],
      [768, 1024],
      [1280, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`${relay.base}/#/c/${chatId}`);
      await expect(replies(page, 'Architect').first().locator('.avatar-character')).toBeVisible({ timeout: TURN_MS });

      const chatOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(chatOverflow, `chat overflow at ${width}px`).toBeLessThanOrEqual(1);

      await replies(page, 'Architect').first().locator('.msg-head .member-identity-btn').click();
      const dialog = page.locator('.member-profile-dialog');
      await expect(dialog).toBeVisible();
      const box = await dialog.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width + 1, `dialog fits ${width}px`).toBe(true);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  });

  test('keeps reply icon pinned beside the role name, does not jolt scroll on click, and vertically centers modal badges', async ({
    page,
    relay,
  }) => {
    const longPrompt = Array.from({ length: 12 }, (_, i) => `Section ${i + 1}: explain step ${i + 1} in detail.`).join('\n');
    const chatId = await openTeamChat(
      page,
      relay,
      [
        { name: 'Explainer', provider: 'claude', role: 'Explain concepts clearly with examples.' },
        { name: 'Reviewer', provider: 'codex', role: 'Check edge cases and verify formulas.' },
      ],
      { mode: 'roundtable', rounds: 1 },
    );
    await send(page, longPrompt);
    await settled(relay, chatId);

    const reply = replies(page, 'Explainer').first();
    const avatarBtn = reply.locator('.msg-avatar-btn');
    const head = reply.locator('.msg-head');
    await expect(avatarBtn).toBeVisible({ timeout: TURN_MS });

    // 1. Avatar button stays pinned at top-left right beside the role name (never vertically centered on a tall reply).
    const [avatarBox, headBox] = await Promise.all([avatarBtn.boundingBox(), head.boundingBox()]);
    expect(avatarBox && headBox).toBeTruthy();
    expect(Math.abs(avatarBox!.y - headBox!.y)).toBeLessThanOrEqual(8);
    expect(avatarBox!.height).toBeLessThanOrEqual(36);

    // 2. Clicking the icon opens the modal without jolting the message list scroll position, and closing keeps it steady.
    const scrollBefore = await page.locator('.messages').evaluate((el) => el.scrollTop);
    await avatarBtn.click();
    const dialog = page.locator('.member-profile-dialog');
    await expect(dialog).toBeVisible();
    const scrollOpen = await page.locator('.messages').evaluate((el) => el.scrollTop);
    expect(Math.abs(scrollOpen - scrollBefore)).toBeLessThanOrEqual(2);

    // 3. Every pill inside `.member-profile-badges` (including `.provider-tag`) shares consistent height and vertical centering.
    const pillHeights = await dialog.locator('.member-profile-badges > *').evaluateAll((els) =>
      els.map((el) => {
        const rect = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return { height: rect.height, display: cs.display, alignItems: cs.alignItems };
      }),
    );
    expect(pillHeights.length).toBeGreaterThanOrEqual(3);
    for (const p of pillHeights) {
      expect(['flex', 'inline-flex']).toContain(p.display);
      expect(p.alignItems).toBe('center');
      expect(Math.abs(p.height - pillHeights[0]!.height)).toBeLessThanOrEqual(2);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    const scrollAfter = await page.locator('.messages').evaluate((el) => el.scrollTop);
    expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(2);
  });
});
