import { expect, test } from '../fixtures';
import { TURN_MS, chooseChatAction, composer, openTeamChat, replies, send, settled } from '../support/app';
import { withClis } from '../support/clis';
import { fakeGithub, openShared } from '../support/share';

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

  test('scrolls only the role/identity body while keeping header, character stage, badges and role heading fixed across viewports', async ({
    page,
    relay,
  }) => {
    const longRole = [
      'You are the principal system architect responsible for end-to-end reliability.',
      ...Array.from(
        { length: 24 },
        (_, i) =>
          `Responsibility ${i + 1}: verify interface contracts, failure isolation, rollback paths, and telemetry for subsystem ${i + 1}.`,
      ),
    ].join('\n\n');
    const chatId = await openTeamChat(
      page,
      relay,
      [
        { name: 'Architect', provider: 'claude', role: longRole },
        { name: 'Builder', provider: 'codex', role: 'Implement and verify tests.' },
      ],
      { mode: 'roundtable', rounds: 1 },
    );
    await send(page, 'Check fixed modal layout.');
    await settled(relay, chatId);

    for (const [width, height] of [
      [320, 640],
      [375, 812],
      [667, 375],
      [768, 1024],
      [1280, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`${relay.base}/#/c/${chatId}`);
      await expect(replies(page, 'Architect').first().locator('.avatar-character')).toBeVisible({ timeout: TURN_MS });

      await replies(page, 'Architect').first().locator('.msg-head .member-identity-btn').click();
      const dialog = page.locator('.member-profile-dialog');
      await expect(dialog).toBeVisible();

      const metrics = await dialog.evaluate((el) => {
        const dialogBody = el.querySelector<HTMLElement>('.relay-dialog-body')!;
        const head = el.querySelector<HTMLElement>('.relay-dialog-head')!;
        const stage = el.querySelector<HTMLElement>('.member-profile-stage')!;
        const meta = el.querySelector<HTMLElement>('.member-profile-meta')!;
        const roleHeading = el.querySelector<HTMLElement>('.member-profile-role h3')!;
        const roleBody = el.querySelector<HTMLElement>('.member-profile-role-body')!;
        const before = {
          headY: head.getBoundingClientRect().y,
          stageY: stage.getBoundingClientRect().y,
          metaY: meta.getBoundingClientRect().y,
          roleHeadingY: roleHeading.getBoundingClientRect().y,
        };
        roleBody.scrollTop = 220;
        const after = {
          headY: head.getBoundingClientRect().y,
          stageY: stage.getBoundingClientRect().y,
          metaY: meta.getBoundingClientRect().y,
          roleHeadingY: roleHeading.getBoundingClientRect().y,
        };
        return {
          bodyOverflowY: getComputedStyle(dialogBody).overflowY,
          bodyScrollDiff: dialogBody.scrollHeight - dialogBody.clientHeight,
          roleOverflowY: getComputedStyle(roleBody).overflowY,
          roleClientHeight: roleBody.clientHeight,
          roleScrollable: roleBody.scrollHeight > roleBody.clientHeight + 20,
          roleScrollTop: roleBody.scrollTop,
          deltas: {
            head: Math.abs(after.headY - before.headY),
            stage: Math.abs(after.stageY - before.stageY),
            meta: Math.abs(after.metaY - before.metaY),
            roleHeading: Math.abs(after.roleHeadingY - before.roleHeadingY),
          },
        };
      });

      expect(metrics.bodyOverflowY, `body overflow at ${width}x${height}`).toBe('hidden');
      expect(metrics.bodyScrollDiff, `body non-scrolling at ${width}x${height}`).toBeLessThanOrEqual(1);
      expect(metrics.roleOverflowY, `role body overflow at ${width}x${height}`).toBe('auto');
      expect(metrics.roleClientHeight, `role body visible height at ${width}x${height}`).toBeGreaterThanOrEqual(40);
      expect(metrics.roleScrollable, `role body scrollable at ${width}x${height}`).toBe(true);
      expect(metrics.roleScrollTop, `role body scrolled at ${width}x${height}`).toBeGreaterThan(0);
      expect(metrics.deltas.head, `head fixed at ${width}x${height}`).toBeLessThanOrEqual(1);
      expect(metrics.deltas.stage, `stage fixed at ${width}x${height}`).toBeLessThanOrEqual(1);
      expect(metrics.deltas.meta, `meta fixed at ${width}x${height}`).toBeLessThanOrEqual(1);
      expect(metrics.deltas.roleHeading, `role heading fixed at ${width}x${height}`).toBeLessThanOrEqual(1);

      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  });

  test('opens zero-JS member profile modal on shared pages from role name, avatar icon, and header chip, scrolling only role content, and omits it when avatars are off', async ({
    page,
    context,
    relay,
  }) => {
    const longRole = [
      'You are the technical architect overseeing platform boundaries.',
      ...Array.from(
        { length: 24 },
        (_, i) => `Guideline ${i + 1}: document contracts, invariants, security boundaries, and recovery steps for module ${i + 1}.`,
      ),
    ].join('\n\n');
    const longPrompt = Array.from({ length: 14 }, (_, i) => `Point ${i + 1}: check detail ${i + 1}.`).join('\n');
    const chatId = await openTeamChat(
      page,
      relay,
      [
        { name: 'Architect', provider: 'claude', role: longRole },
        { name: 'Builder', provider: 'codex', role: 'Implement features cleanly and write thorough regression tests.' },
      ],
      { mode: 'roundtable', rounds: 1 },
    );
    await send(page, longPrompt);
    await settled(relay, chatId);
    await expect(replies(page, 'Architect').first().locator('.avatar-character')).toBeVisible({ timeout: TURN_MS });

    // Share the conversation via the share dialog.
    await chooseChatAction(page, 'Share');
    const shareDialog = page.getByRole('dialog', { name: 'Share this conversation' });
    await expect(shareDialog).toBeVisible();
    await shareDialog.getByRole('button', { name: 'Create share link' }).click();
    const linkInput = shareDialog.getByRole('textbox', { name: 'Public link' });
    await expect(linkInput).toHaveValue(/^https:\/\/share\.harnessrelay\.app\//);
    const shareUrl = await linkInput.inputValue();
    await shareDialog.getByRole('button', { name: 'Close' }).click();

    // Open the shared conversation inside Harness Relay's zero-JS sandboxed viewer.
    const shared = await openShared(context, fakeGithub(relay), shareUrl);
    await expect(shared.frame.locator('.msg-agent').first()).toBeVisible();

    // Verify across portrait mobile, landscape mobile, tablet, and desktop viewports.
    for (const [width, height] of [
      [320, 640],
      [375, 812],
      [667, 375],
      [768, 1024],
      [1280, 800],
    ] as const) {
      await shared.page.setViewportSize({ width, height });

      const pageOverflow = await shared.frame.locator('body').evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(pageOverflow, `shared page overflow at ${width}x${height}`).toBeLessThanOrEqual(1);

      // Clicking the member's role name opens the zero-JS :target profile modal.
      await shared.frame.locator('.msg-agent').first().locator('.msg-head .member-identity-btn').click();
      const activeModal = shared.frame.locator('.share-member-profile:target');
      await expect(activeModal).toBeVisible();
      const dialog = activeModal.locator('.member-profile-dialog');
      await expect(dialog.getByRole('heading', { name: '@Architect' })).toBeVisible();

      // Portrait is embedded directly as a transparent WebP data: URL (no white JPEG background on WebKit) and loads under strict CSP.
      const spriteInfo = await dialog.locator('.member-profile-stage .avatar-character img').evaluate((img: HTMLImageElement) => ({
        src: img.getAttribute('src') ?? '',
        loaded: img.complete && img.naturalWidth > 0,
      }));
      expect(spriteInfo.src.startsWith('data:image/webp;base64,')).toBe(true);
      expect(spriteInfo.loaded).toBe(true);

      // Badges and role description match Harness Relay's modal.
      await expect(dialog.locator('.member-profile-badges .provider-tag')).toHaveText('Anthropic Claude Code');
      await expect(dialog.locator('.member-profile-role')).toContainText('overseeing platform boundaries');

      // Only `.member-profile-role-body` scrolls vertically; header, stage, badges, and role heading stay fixed.
      const metrics = await dialog.evaluate((el) => {
        const dialogBody = el.querySelector<HTMLElement>('.relay-dialog-body')!;
        const head = el.querySelector<HTMLElement>('.relay-dialog-head')!;
        const stage = el.querySelector<HTMLElement>('.member-profile-stage')!;
        const meta = el.querySelector<HTMLElement>('.member-profile-meta')!;
        const roleHeading = el.querySelector<HTMLElement>('.member-profile-role h3')!;
        const roleBody = el.querySelector<HTMLElement>('.member-profile-role-body')!;
        const rect = el.getBoundingClientRect();
        const before = {
          headY: head.getBoundingClientRect().y,
          stageY: stage.getBoundingClientRect().y,
          metaY: meta.getBoundingClientRect().y,
          roleHeadingY: roleHeading.getBoundingClientRect().y,
        };
        roleBody.scrollTop = 220;
        const after = {
          headY: head.getBoundingClientRect().y,
          stageY: stage.getBoundingClientRect().y,
          metaY: meta.getBoundingClientRect().y,
          roleHeadingY: roleHeading.getBoundingClientRect().y,
        };
        return {
          fitsWidth: rect.x >= 0 && rect.x + rect.width <= window.innerWidth + 1,
          bodyOverflowY: getComputedStyle(dialogBody).overflowY,
          bodyScrollDiff: dialogBody.scrollHeight - dialogBody.clientHeight,
          roleOverflowY: getComputedStyle(roleBody).overflowY,
          roleClientHeight: roleBody.clientHeight,
          roleScrollable: roleBody.scrollHeight > roleBody.clientHeight + 20,
          roleScrollTop: roleBody.scrollTop,
          deltas: {
            head: Math.abs(after.headY - before.headY),
            stage: Math.abs(after.stageY - before.stageY),
            meta: Math.abs(after.metaY - before.metaY),
            roleHeading: Math.abs(after.roleHeadingY - before.roleHeadingY),
          },
        };
      });

      expect(metrics.fitsWidth, `shared modal fits ${width}x${height}`).toBe(true);
      expect(metrics.bodyOverflowY, `shared body overflow at ${width}x${height}`).toBe('hidden');
      expect(metrics.bodyScrollDiff, `shared body non-scrolling at ${width}x${height}`).toBeLessThanOrEqual(1);
      expect(metrics.roleOverflowY, `shared role overflow at ${width}x${height}`).toBe('auto');
      expect(metrics.roleClientHeight, `shared role visible height at ${width}x${height}`).toBeGreaterThanOrEqual(40);
      expect(metrics.roleScrollable, `shared role scrollable at ${width}x${height}`).toBe(true);
      expect(metrics.roleScrollTop, `shared role scrolled at ${width}x${height}`).toBeGreaterThan(0);
      expect(metrics.deltas.head, `shared head fixed at ${width}x${height}`).toBeLessThanOrEqual(1);
      expect(metrics.deltas.stage, `shared stage fixed at ${width}x${height}`).toBeLessThanOrEqual(1);
      expect(metrics.deltas.meta, `shared meta fixed at ${width}x${height}`).toBeLessThanOrEqual(1);
      expect(metrics.deltas.roleHeading, `shared role heading fixed at ${width}x${height}`).toBeLessThanOrEqual(1);

      // Dismiss via Close link.
      await dialog.locator('.share-member-profile-close').click();
      await expect(shared.frame.locator('.share-member-profile:target')).toHaveCount(0);
    }

    // Clicking the avatar icon directly opens Builder's modal, and clicking the backdrop scrim closes it.
    await shared.frame.locator('.msg-agent').nth(1).locator('.msg-avatar-btn').click();
    const builderModal = shared.frame.locator('.share-member-profile:target');
    await expect(builderModal).toBeVisible();
    await expect(builderModal.getByRole('heading', { name: '@Builder' })).toBeVisible();
    await expect(builderModal.locator('.member-profile-stage .avatar-character[data-avatar-outfit="builder"]')).toBeVisible();
    await builderModal.locator('.share-member-profile-scrim').click({ position: { x: 10, y: 10 } });
    await expect(shared.frame.locator('.share-member-profile:target')).toHaveCount(0);

    // Header team chip on desktop also opens the member profile modal.
    await shared.frame.locator('.chat-head .team-chip .member-identity-btn').first().click();
    await expect(shared.frame.locator('.share-member-profile:target .member-profile-dialog')).toBeVisible();
    await shared.frame.locator('.share-member-profile:target .share-member-profile-close').click();
    await expect(shared.frame.locator('.share-member-profile:target')).toHaveCount(0);

    // Opening and closing via avatar icon at a phone viewport does not reset the shared page's scroll position.
    await shared.page.setViewportSize({ width: 375, height: 640 });
    const scroller = shared.frame.locator('.messages');
    const secondAvatar = shared.frame.locator('.msg-agent').nth(1).locator('.msg-avatar-btn');
    await secondAvatar.scrollIntoViewIfNeeded();
    const scrolledDown = await scroller.evaluate((el) => {
      if (el.scrollTop <= 20) el.scrollTop = Math.min(240, el.scrollHeight - el.clientHeight);
      return el.scrollTop;
    });
    expect(scrolledDown).toBeGreaterThan(20);
    await secondAvatar.scrollIntoViewIfNeeded();
    const scrollBefore = await scroller.evaluate((el) => el.scrollTop);
    expect(scrollBefore).toBeGreaterThan(20);
    await secondAvatar.click();
    await expect(shared.frame.locator('.share-member-profile:target')).toBeVisible();
    await shared.frame.locator('.share-member-profile:target .share-member-profile-close').click();
    await expect(shared.frame.locator('.share-member-profile:target')).toHaveCount(0);
    const afterClose = await scroller.evaluate((el) => el.scrollTop);
    expect(Math.abs(afterClose - scrollBefore)).toBeLessThanOrEqual(2);

    await shared.page.close();

    // When member avatars are turned off in Settings, shared pages omit profile modals and links.
    await page.goto(`${relay.base}/#/settings/overview`);
    await page.locator('#settings-member-avatars input[type="checkbox"]').uncheck();
    await page.goto(`${relay.base}/#/c/${chatId}`);
    await expect(replies(page, 'Architect').first().locator('.avatar-character')).toHaveCount(0);
    await chooseChatAction(page, 'Share');
    const shareOffDialog = page.getByRole('dialog', { name: 'Share this conversation' });
    await shareOffDialog.getByRole('button', { name: 'Create share link' }).click();
    const offLink = await shareOffDialog.getByRole('textbox', { name: 'Public link' }).inputValue();
    await shareOffDialog.getByRole('button', { name: 'Close' }).click();

    const sharedOff = await openShared(context, fakeGithub(relay), offLink);
    await expect(sharedOff.frame.locator('.msg-agent').first()).toBeVisible();
    await expect(sharedOff.frame.locator('.share-member-profile')).toHaveCount(0);
    await expect(sharedOff.frame.locator('.share-member-profile-link')).toHaveCount(0);
    await sharedOff.page.close();
  });
});
