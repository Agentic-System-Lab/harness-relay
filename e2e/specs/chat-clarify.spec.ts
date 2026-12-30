import { en } from '../../src/web/locales/en';
import { zhTW } from '../../src/web/locales/zh-TW';
import { expect, test } from '../fixtures';
import { finishedReply, openNewChat, send, TURN_MS } from '../support/app';

/*
 * Standalone single-chat "Clarify requirements with the lead member first" workflow:
 * opt-in checkbox on New chat, read-only lead clarification bar across responsive viewports
 * (320px, 390px, 768px, 1280px), editable specification review modal, and handoff to Auto Team.
 */

test('New chat with Clarify first runs read-only clarification, synthesizes an editable spec, and launches Auto Team', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 3);
  await openNewChat(page);

  const clarifyBox = page.getByRole('checkbox', { name: new RegExp(en.newChat.clarifyFirst) });
  await expect(clarifyBox).toBeVisible();
  await expect(clarifyBox).not.toBeChecked();
  await clarifyBox.check();
  await expect(page.locator('details.chat-options.more-settings > summary')).toContainText(en.newChat.clarifyFirstSummary);
  await expect(page.getByRole('button', { name: en.newChat.startClarify })).toBeVisible();

  await page.locator('#first-question').fill('Build an internal status page for our weekly releases');
  await page.getByRole('button', { name: en.newChat.startClarify }).click();

  await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
  await finishedReply(page, 'Lead member');

  // Follow-up routing bar is omitted for a single-lead clarification chat.
  await expect(page.locator('.follow-up-route')).toHaveCount(0);

  // Clarification bar is visible; Summarize is disabled until the user replies, while Skip is enabled.
  const bar = page.getByRole('region', { name: en.chatClarify.barLabel });
  await expect(bar).toBeVisible();
  await expect(bar).toContainText(en.chatClarify.barNeedAnswerHint);
  await expect(bar.getByRole('button', { name: en.chatClarify.summarizeAction })).toBeDisabled();
  await expect(bar.getByRole('button', { name: en.chatClarify.skipAction })).toBeEnabled();

  // Check responsive layout (zero horizontal overflow & all bar buttons stay within card bounds across 320–1280).
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow, `clarify bar overflow at ${width}px`).toBe(false);
    const barBox = await bar.boundingBox();
    const skipBox = await bar.getByRole('button', { name: en.chatClarify.skipAction }).boundingBox();
    const sumBox = await bar.getByRole('button', { name: en.chatClarify.summarizeAction }).boundingBox();
    expect(barBox && skipBox && sumBox).toBeTruthy();
    expect(skipBox!.x + skipBox!.width, `skip button inside bar at ${width}px`).toBeLessThanOrEqual(barBox!.x + barBox!.width + 1);
    expect(sumBox!.x + sumBox!.width, `summarize button inside bar at ${width}px`).toBeLessThanOrEqual(barBox!.x + barBox!.width + 1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // User answers the lead member -> Summarize button becomes enabled.
  await send(page, 'Static HTML page, dark mode toggle, show last 10 releases, p95 load under 100ms.');
  await finishedReply(page, 'Lead member');
  await expect(bar.getByRole('button', { name: en.chatClarify.summarizeAction })).toBeEnabled();

  // Click Summarize spec & start team -> opens the editable spec review dialog.
  await bar.getByRole('button', { name: en.chatClarify.summarizeAction }).click();
  const dialog = page.getByRole('dialog', { name: en.chatClarify.dialogTitle });
  await expect(dialog).toBeVisible({ timeout: TURN_MS });
  const textarea = dialog.getByRole('textbox', { name: en.chatClarify.briefLabel });
  await expect(textarea).toHaveValue(/Confirmed Specification/);

  // Verify the spec review dialog has zero horizontal overflow at narrow & tablet widths too.
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow, `clarify dialog overflow at ${width}px`).toBe(false);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // Edit the brief and launch the execution team.
  await textarea.fill('# Confirmed Specification\n- Static status page with dark mode\n- Show latest 10 releases');
  await dialog.getByRole('button', { name: en.chatClarify.launch }).click();
  await expect(dialog).toHaveCount(0);

  // Clarification bar disappears once launched, and Auto Team designs & runs the execution team.
  await expect(bar).toHaveCount(0, { timeout: TURN_MS });
  await expect.poll(async () => page.locator('.msg-agent').count(), { timeout: TURN_MS * 2 }).toBeGreaterThanOrEqual(3);
  expect(relay.base).toBeTruthy();
});

test.describe('zh-TW skip path', () => {
  test.use({ lang: 'zh-TW' });

  test('Skip & start team transitions directly out of single-chat clarification in zh-TW', async ({ page }) => {
    test.setTimeout(TURN_MS * 2);
    await page.getByRole('button', { name: zhTW.sidebar.newChat }).first().click();
    await expect(page.getByRole('heading', { name: zhTW.newChat.title })).toBeVisible();

    await page.getByRole('checkbox', { name: new RegExp(zhTW.newChat.clarifyFirst) }).check();
    await page.locator('#first-question').fill('幫我設計一份輕量發版檢查清單');
    await page.getByRole('button', { name: zhTW.newChat.startClarify }).click();

    await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
    await finishedReply(page, '首席成員');

    const bar = page.getByRole('region', { name: zhTW.chatClarify.barLabel });
    await expect(bar).toBeVisible();
    await bar.getByRole('button', { name: zhTW.chatClarify.skipAction }).click();

    await expect(bar).toHaveCount(0, { timeout: TURN_MS });
    await expect.poll(async () => page.locator('.msg-agent').count(), { timeout: TURN_MS * 2 }).toBeGreaterThanOrEqual(2);
  });
});

test('shows failure banner on synthesis failure (e2e:brieffail) and lets user retry after follow-up', async ({ page }) => {
  test.setTimeout(TURN_MS * 2);
  await page.getByRole('button', { name: en.sidebar.newChat }).first().click();
  await page.getByRole('checkbox', { name: new RegExp(en.newChat.clarifyFirst) }).check();
  await page.locator('#first-question').fill('Build a status page');
  await page.getByRole('button', { name: en.newChat.startClarify }).click();

  await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
  await finishedReply(page, 'Lead member');

  // Answer with e2e:brieffail so fake-cli triggers a synthesis failure.
  const composer = page.locator('.composer textarea');
  await composer.fill('Include uptime graph e2e:brieffail');
  await page.locator('.composer .send').click();
  await expect.poll(async () => page.locator('.msg-agent').count(), { timeout: TURN_MS }).toBeGreaterThanOrEqual(2);
  await expect(page.locator('.msg-agent .msg-running')).toHaveCount(0, { timeout: TURN_MS });

  const bar = page.getByRole('region', { name: en.chatClarify.barLabel });
  await bar.getByRole('button', { name: en.chatClarify.summarizeAction }).click();

  // Failure banner renders Retry button.
  await expect(bar.getByRole('button', { name: en.chatClarify.retryAction })).toBeVisible({ timeout: TURN_MS });
});
