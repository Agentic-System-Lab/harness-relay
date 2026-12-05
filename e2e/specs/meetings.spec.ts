import type { Locator, Page, Request } from '@playwright/test';
import type { RelayServer } from '../support/relay';
import { expect, test } from '../fixtures';
import { openChatActions, openTeamChat } from '../support/app';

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

    test('offers who summarizes and the format as cards, Auto-detect chosen, and sends them as they are on a narrow phone', async ({
      page,
      relay,
    }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      const dialog = await openSummarize(page, relay, 'zh-TW');
      const runner = dialog.getByRole('group', { name: '由誰整理' });
      const format = dialog.getByRole('group', { name: '摘要格式' });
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

      // Every card inside the dialog, nothing scrolling sideways.
      const panel = (await dialog.boundingBox())!;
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
  });

  test('sends the lead member alone and another format when the user picks them', async ({ page, relay }) => {
    const dialog = await openSummarize(page, relay, 'en');
    // Picked by its card's title or by what it says below it.
    await dialog.getByText('Lead member (fast)').click();
    await dialog.getByText('Decisions, their reasons, risks and open questions').click();
    await expect(dialog.getByRole('group', { name: 'Summary format' }).getByRole('radio', { name: /Decision log/ })).toBeChecked();
    await expect(dialog.getByRole('group', { name: 'Summary format' }).getByRole('radio', { name: /Auto-detect/ })).not.toBeChecked();

    const request = summarized(page);
    await dialog.getByRole('button', { name: 'Summarize now' }).click();
    expect((await request).postDataJSON()).toEqual({ runner: 'lead', template: 'decisions' });
  });
});
