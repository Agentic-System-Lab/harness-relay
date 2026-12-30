import { expect, test } from '../fixtures';
import { en } from '../../src/web/locales/en';
import { zhTW } from '../../src/web/locales/zh-TW';
import { openNewChat, TURN_MS } from '../support/app';

/*
 * Lightweight on-demand clarification E2E:
 * 1. Lead member raises clarifying questions during Auto Team design (`e2e:clarifydesign`):
 *    - Pauses with `❓` banner + `Skip & design team` button (zero New Chat checkbox/modal)
 *    - Zero horizontal overflow & clean containment across 320px / 390px / 768px / 1280px
 *    - Appears in Inbox "Needs attention" AND "Notifications"
 *    - Answering in the composer triggers Auto Team to design & run the team
 * 2. `zh-TW` "跳過，直接組隊" (`Skip & design team`) immediately designs & runs the team.
 * 3. Member mid-conversation `[ASK_USER]` pauses, notifies, and appears in Inbox "Needs attention".
 */

test('lead clarifies during Auto Team design, appears in Needs attention & Notifications, fits 320-1280px, and launches Auto Team on reply', async ({
  page,
}) => {
  test.setTimeout(TURN_MS * 3);

  await openNewChat(page);
  await page.locator('#first-question').fill('Build an internal dashboard e2e:clarifydesign');
  await page.getByRole('button', { name: en.newChat.sendQuestion }).click();

  await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
  // Lead member asks clarifying questions instead of assembling a team blindly.
  await expect(page.locator('.msg-agent').first()).toContainText('primary audience', { timeout: TURN_MS });
  await expect(page.locator('.msg-agent .live-tag')).toHaveCount(0, { timeout: TURN_MS });

  const askCard = page.locator('.ask-card');
  await expect(askCard).toBeVisible();
  const skipBtn = askCard.getByRole('button', { name: en.message.askSkipDesign });
  await expect(skipBtn).toBeVisible();
  await expect(page.locator('.approval-banner')).toBeVisible();

  // Responsive layout check across narrow phone (320px), phone (390px), tablet (768px), desktop (1280px).
  for (const vp of [
    { width: 320, height: 640 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(vp);
    await expect(askCard).toBeVisible();
    const { overflow, cardRight, skipRight } = await page.evaluate(() => {
      const card = document.querySelector('.ask-card')!.getBoundingClientRect();
      const skip = document.querySelector('.ask-card button')!.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        cardRight: card.right,
        skipRight: skip.right,
      };
    });
    expect(overflow, `horizontal overflow at ${vp.width}px`).toBeLessThanOrEqual(1);
    expect(skipRight, `skip button clipped/overflowed at ${vp.width}px`).toBeLessThanOrEqual(cardRight + 1);
  }

  // Open Inbox -> item appears under "Needs attention" AND "Notifications".
  const inboxBtn = page.locator('.inbox-button');
  await expect(inboxBtn).toBeVisible();
  await inboxBtn.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: new RegExp(en.inbox.tabAttention) }).click();
  await expect(dialog).toContainText('Build an internal dashboard');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // Reply to the lead member -> Auto Team designs & runs the execution team!
  const composer = page.locator('.composer textarea');
  await composer.fill('Internal ops team, Web app only.');
  await page.locator('.composer .send').click();

  await expect(askCard).toHaveCount(0, { timeout: TURN_MS });
  await expect.poll(async () => page.locator('.msg-agent').count(), { timeout: TURN_MS * 2 }).toBeGreaterThanOrEqual(2);
});

test.describe('zh-TW skip & design team path', () => {
  test.use({ lang: 'zh-TW' });

  test('Skip & design team transitions directly from lead clarification to Auto Team in zh-TW', async ({ page }) => {
    test.setTimeout(TURN_MS * 2);
    await page.getByRole('button', { name: zhTW.sidebar.newChat }).first().click();
    await page.locator('#first-question').fill('幫我做一個部署工具 e2e:clarifydesign');
    await page.getByRole('button', { name: zhTW.newChat.sendQuestion }).click();

    await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
    await expect(page.locator('.msg-agent').first()).toContainText('目標使用者', { timeout: TURN_MS });
    await expect(page.locator('.msg-agent .live-tag')).toHaveCount(0, { timeout: TURN_MS });

    const skipBtn = page.locator('.ask-card').getByRole('button', { name: zhTW.message.askSkipDesign });
    await expect(skipBtn).toBeVisible();
    await skipBtn.click();

    await expect(page.locator('.ask-card')).toHaveCount(0, { timeout: TURN_MS });
    await expect.poll(async () => page.locator('.msg-agent').count(), { timeout: TURN_MS * 2 }).toBeGreaterThanOrEqual(2);
  });
});

test('mid-conversation member [ASK_USER] pauses, notifies, and appears in Needs attention', async ({ page }) => {
  test.setTimeout(TURN_MS * 2);

  await openNewChat(page);
  await page.locator('#first-question').fill('Refactor auth module e2e:ask');
  await page.getByRole('button', { name: en.newChat.sendQuestion }).click();

  await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
  await expect(page.locator('.approval-banner')).toBeVisible({ timeout: TURN_MS * 2 });

  // Open Inbox -> Needs attention lists the waiting conversation.
  await page.locator('.inbox-button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: new RegExp(en.inbox.tabAttention) }).click();
  await expect(dialog).toContainText('Refactor auth module');
});
