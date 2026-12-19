import { devices, type Locator, type Page, type Request } from '@playwright/test';
import type { RelayServer } from '../support/relay';
import { expect, test } from '../fixtures';
import { openChatActions, openTeamChat } from '../support/app';

const {
  viewport: phoneViewport,
  userAgent: phoneUA,
  deviceScaleFactor: phoneDpr,
  isMobile: phoneMobile,
  hasTouch: phoneTouch,
} = devices['Pixel 7'];

/** A team chat with a meeting whose transcript was imported, and End & summarize's dialog open on it. */
async function openSummarize(page: Page, relay: RelayServer, lang: 'en' | 'zh-TW'): Promise<Locator> {
  const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Weekly sync');
  await relay.api(`/api/conversations/${id}/meeting`, { body: {} });
  await relay.api(`/api/conversations/${id}/meeting/import`, {
    body: { text: '[00:05] Alice: We ship the beta on Friday.\n[00:20] Bob: I will write the release notes.' },
  });
  await page.reload();
  const actions = await openChatActions(page);
  await actions.locator('.head-button-tip > button').click();
  await page
    .getByRole('button', { name: lang === 'en' ? 'Summarize now' : '開始整理' })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: lang === 'en' ? 'End recording & summarize' : '結束並整理會議筆記' });
  await expect(dialog).toBeVisible();
  return dialog;
}

const summarized = (page: Page): Promise<Request> => page.waitForRequest((r) => r.url().endsWith('/meeting/summarize'));

test.describe('End & summarize', () => {
  test.describe('in Chinese', () => {
    test.use({ lang: 'zh-TW' });

    test('offers who summarizes, the format cards, and optional instructions below them, and sends defaults on a narrow phone', async ({
      page,
      relay,
    }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      const dialog = await openSummarize(page, relay, 'zh-TW');
      const runner = dialog.getByRole('group', { name: '由誰整理' });
      const format = dialog.getByRole('group', { name: '摘要格式' });
      const extra = dialog.getByRole('textbox', { name: '其他整理需求（選填）' });
      await expect(runner.getByRole('radio')).toHaveCount(2);
      await expect(runner.getByRole('radio', { name: /整個團隊協作整理/ })).toBeChecked();
      // Auto-detect first, chosen, with what it does on the card.
      const names = await format
        .getByRole('radio')
        .evaluateAll((inputs) => inputs.map((i) => i.closest('label')!.querySelector('strong')!.textContent));
      expect(names).toEqual(['自動偵測', '一頁摘要', '決策紀錄', '客戶跟進']);
      const auto = format.getByRole('radio', { name: /自動偵測/ });
      await expect(auto).toBeChecked();
      await expect(format.locator('.choice-card').first()).toContainText('由成員依目前已知的內容，判斷最適合的格式');
      await expect(extra).toBeVisible();
      await expect(extra).toHaveValue('');
      await expect(extra).toHaveAttribute('placeholder', /簡報/);

      // Optional instructions sit directly below Summary format and fit inside the dialog without sideways scroll.
      const panel = (await dialog.boundingBox())!;
      const formatBox = (await format.boundingBox())!;
      const extraBox = (await extra.boundingBox())!;
      expect(extraBox.y).toBeGreaterThanOrEqual(formatBox.y + formatBox.height - 1);
      expect(extraBox.x).toBeGreaterThanOrEqual(panel.x);
      expect(extraBox.x + extraBox.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      for (const card of await dialog.locator('.choice-card').all()) {
        const box = (await card.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(panel.x);
        expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

      const request = summarized(page);
      await dialog.getByRole('button', { name: '開始整理' }).click();
      expect((await request).postDataJSON()).toEqual({ runner: 'team', template: 'auto' });
      await expect(dialog).toBeHidden();
    });

    test('sends optional instructions when filled and guards unsaved input on close', async ({ page, relay }) => {
      const dialog = await openSummarize(page, relay, 'zh-TW');
      const extra = dialog.getByRole('textbox', { name: '其他整理需求（選填）' });
      await extra.fill('最後用簡報呈現');

      // Closing while text is entered asks before discarding; keeping it preserves the input.
      await dialog.getByRole('button', { name: '關閉' }).click();
      const confirm = page.getByRole('alertdialog', { name: '要放棄剛輸入的內容嗎？' });
      await expect(confirm).toBeVisible();
      await confirm.getByRole('button', { name: '繼續編輯' }).click();
      await expect(confirm).toBeHidden();
      await expect(extra).toHaveValue('最後用簡報呈現');

      // Confirming discard closes the dialog and resets the field when opened again.
      await dialog.getByRole('button', { name: '關閉' }).click();
      await expect(confirm).toBeVisible();
      await confirm.getByRole('button', { name: '放棄' }).click();
      await expect(dialog).toBeHidden();

      await page.getByRole('button', { name: '開始整理' }).first().click();
      await expect(dialog).toBeVisible();
      await expect(extra).toHaveValue('');

      // Whitespace-only input is not considered dirty on close, and is omitted on submit.
      await extra.fill('   ');
      await dialog.getByRole('button', { name: '關閉' }).click();
      await expect(dialog).toBeHidden();
      await expect(confirm).toBeHidden();

      await page.getByRole('button', { name: '開始整理' }).first().click();
      await expect(dialog).toBeVisible();
      await extra.fill('   ');
      const blankRequest = summarized(page);
      await dialog.getByRole('button', { name: '開始整理' }).click();
      expect((await blankRequest).postDataJSON()).toEqual({ runner: 'team', template: 'auto' });
      await expect(dialog).toBeHidden();

      // Reopen and submit with real instructions.
      await page.getByRole('button', { name: '開始整理' }).first().click();
      await expect(dialog).toBeVisible();
      await extra.fill('最後用簡報呈現');
      const request = summarized(page);
      await dialog.getByRole('button', { name: '開始整理' }).click();
      expect((await request).postDataJSON()).toEqual({ runner: 'team', template: 'auto', instructions: '最後用簡報呈現' });
      await expect(dialog).toBeHidden();
    });
  });

  test('sends the lead member alone, another format, and trimmed optional instructions when the user enters them', async ({
    page,
    relay,
  }) => {
    const dialog = await openSummarize(page, relay, 'en');
    // Picked by its card's title or by what it says below it.
    await dialog.getByText('Lead member (fast)').click();
    await dialog.getByText('Decisions, their reasons, risks and open questions').click();
    await expect(dialog.getByRole('group', { name: 'Summary format' }).getByRole('radio', { name: /Decision log/ })).toBeChecked();
    await expect(dialog.getByRole('group', { name: 'Summary format' }).getByRole('radio', { name: /Auto-detect/ })).not.toBeChecked();

    const extra = dialog.getByRole('textbox', { name: 'Additional instructions (optional)' });
    await expect(extra).toHaveAttribute('placeholder', /slides/i);
    await extra.fill('  Present as slides at the end  ');

    const request = summarized(page);
    await dialog.getByRole('button', { name: 'Summarize now' }).click();
    expect((await request).postDataJSON()).toEqual({
      runner: 'lead',
      template: 'decisions',
      instructions: 'Present as slides at the end',
    });
  });

  test.describe('touch target on mobile', () => {
    test.use({ viewport: phoneViewport, userAgent: phoneUA, deviceScaleFactor: phoneDpr, isMobile: phoneMobile, hasTouch: phoneTouch });

    test('gives the optional instructions input a 44px touch target and no overflow', async ({ page, relay }) => {
      const dialog = await openSummarize(page, relay, 'en');
      const extra = dialog.getByRole('textbox', { name: 'Additional instructions (optional)' });
      await expect(extra).toBeVisible();
      const box = (await extra.boundingBox())!;
      const panel = (await dialog.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(panel.x);
      expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  });
});
