import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

/** Settings' search field, its results and the categories, as a screen reader finds them. */
function settings(page: Page, lang: 'en' | 'zh-TW' = 'en') {
  const en = lang === 'en';
  const field = page.getByRole('searchbox', { name: en ? 'Search settings' : '搜尋設定' });
  const results = page.getByRole('region', { name: en ? 'Search results' : '搜尋結果' });
  const nav = page.getByRole('navigation', { name: en ? 'Settings categories' : '設定分類' });
  return {
    field,
    results,
    nav,
    status: results.getByRole('status'),
    rows: results.getByRole('listitem'),
    /** A result by its name (the first line of its link). */
    result: (name: string) => results.getByRole('link').filter({ has: page.locator('.settings-result-title', { hasText: name }) }),
    category: (name: string) => nav.getByRole('link', { name, exact: true }),
  };
}

test('Settings’ search finds a setting by its name or other words and opens it where its own link does', async ({ page, relay }) => {
  await page.goto(relay.base + '/#/settings');
  const s = settings(page);
  await expect(s.category('Members')).toHaveAttribute('aria-current', 'page');
  await expect(s.results).toHaveCount(0);

  // A word it is also called by: the result in place of the category, the word marked, where it is beside it.
  await s.field.fill('dark mode');
  await expect(s.results).toBeVisible();
  await expect(page.locator('#settings-category-members')).toBeHidden();
  await expect(s.status).toHaveText('1 setting found');
  const theme = s.result('Appearance');
  await expect(theme).toHaveAttribute('href', '#/settings/theme');
  await expect(theme.locator('mark').first()).toHaveText('dark');
  await expect(theme.locator('.settings-result-where')).toHaveText('Appearance');
  // No category is the current one while searching.
  await expect(s.nav.locator('[aria-current]')).toHaveCount(0);

  // A click: its card, in its category, at the top of the view, its title focused; the search cleared.
  await theme.click();
  await expect(page).toHaveURL(/#\/settings\/theme$/);
  await expect(s.field).toHaveValue('');
  await expect(s.results).toHaveCount(0);
  await expect(s.category('Appearance')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#settings-theme .section-title a')).toBeFocused();
  await expect(page.locator('#settings-theme')).toBeInViewport();

  // The same result again, its address the one shown: it still goes there (from the next card's title).
  await page.locator('#settings-tour button').focus();
  await s.field.fill('theme');
  await s.result('Appearance').click();
  await expect(page.locator('#settings-theme .section-title a')).toBeFocused();

  // Enter opens the first result: a row of the tool library, unfolded at its own address, its title focused.
  await s.field.fill('mcp');
  await expect(s.rows.first()).toContainText('MCP servers');
  await expect(s.rows.first()).toContainText('Advanced › Tool library');
  await s.field.press('Enter');
  await expect(page).toHaveURL(/#\/settings\/tools\/mcp$/);
  await expect(page.locator('#settings-tools-mcp')).toHaveAttribute('open', '');
  await expect(page.locator('#settings-tools-mcp > summary')).toBeFocused();
  await expect(s.category('Advanced')).toHaveAttribute('aria-current', 'page');

  // ↓ moves to the results, ↑ and Escape back to the field; a folded row of the lead member opens in its card.
  await s.field.fill('long-term memory');
  await s.field.press('ArrowDown');
  const memory = s.result('Long-term memory');
  await expect(memory).toBeFocused();
  await expect(memory.locator('.settings-result-where')).toHaveText('Members › Lead member');
  await page.keyboard.press('ArrowUp');
  await expect(s.field).toBeFocused();
  await s.field.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(s.field).toBeFocused();
  await expect(s.field).toHaveValue('long-term memory');
  await s.field.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/settings\/lead$/);
  const row = page.locator('#settings-lead-memory');
  await expect(row).toHaveAttribute('open', '');
  await expect(row.locator(':scope > summary')).toBeFocused();
  await expect(row).toBeInViewport();

  // The sign-in settings at the bottom of Apps, which has no address of its own: opened there.
  await s.field.fill('oauth');
  await s.result('Sign-in settings (OAuth 2.0)').click();
  await expect(page).toHaveURL(/#\/settings\/apps$/);
  await expect(page.locator('#oauth-client-settings')).toHaveAttribute('open', '');
  await expect(page.locator('#oauth-client-settings')).toBeInViewport();

  // Every word must match: none here, which says so and how to go on.
  await s.field.fill('mail zzzz');
  await expect(s.status).toHaveText('No settings match “mail zzzz”. Try another word, or pick a category.');
  await expect(s.rows).toHaveCount(0);
  // Escape in the field clears it: the category shown before comes back.
  await s.field.press('Escape');
  await expect(s.field).toHaveValue('');
  await expect(s.results).toHaveCount(0);
  await expect(s.category('Apps')).toHaveAttribute('aria-current', 'page');

  // A category clicked while searching shows that category, the search cleared; so does the one shown before.
  await s.field.fill('voice');
  await s.category('Apps').click();
  await expect(s.field).toHaveValue('');
  await expect(page.getByRole('region', { name: 'Common apps' })).toBeVisible();
  await s.field.fill('voice');
  await s.category('Notifications').click();
  await expect(page).toHaveURL(/#\/settings\/notifications$/);
  await expect(s.field).toHaveValue('');
  // The × clears it too, the focus kept in the field.
  await s.field.fill('voice');
  await page.getByRole('button', { name: 'Clear the search' }).click();
  await expect(s.field).toHaveValue('');
  await expect(s.field).toBeFocused();
  await expect(s.category('Notifications')).toHaveAttribute('aria-current', 'page');
});

test('a result opened with a modifier key keeps the search, and a card a link reaches later is not marked again', async ({
  page,
  relay,
}) => {
  await page.goto(relay.base + '/#/settings/advanced');
  const s = settings(page);
  await s.field.fill('labs');
  // Ctrl or ⌘ + click: the browser's own (a new tab, where it opens one); this page keeps its search and address.
  await s.result('Labs').click({ modifiers: ['ControlOrMeta'] });
  await expect(s.field).toHaveValue('labs');
  await expect(s.results).toBeVisible();
  await expect(page).toHaveURL(/#\/settings\/advanced$/);
  for (const other of page.context().pages()) if (other !== page) await other.close();
  // Chosen, then left: a link back to that card later only shows it.
  await s.result('Labs').click();
  await expect(page.locator('#settings-labs .section-title a')).toBeFocused();
  await s.category('Members').click();
  await expect(page.locator('#settings-labs')).toBeHidden();
  await page.evaluate(() => (location.hash = '#/settings/labs'));
  await expect(page.locator('#settings-labs')).toBeInViewport();
  await expect(page.locator('#settings-labs')).not.toHaveClass(/settings-item-flash/);
  await expect(page.locator('#settings-labs .section-title a')).not.toBeFocused();
});

test.describe('in Chinese', () => {
  test.use({ lang: 'zh-TW' });

  test('finds settings by Chinese words and the English ones people type, the name that matches first', async ({ page, relay }) => {
    await page.goto(relay.base + '/#/settings');
    const s = settings(page, 'zh-TW');
    // Both memories: the tool library's and the lead member's, each saying where it is.
    await s.field.fill('記憶');
    await expect(s.status).toHaveText('找到 3 項設定');
    await expect(s.rows.nth(0).locator('.settings-result-title')).toHaveText('記憶');
    await expect(s.rows.nth(0).locator('.settings-result-where')).toHaveText('進階 › 工具庫');
    await expect(s.rows.nth(1).locator('.settings-result-title')).toHaveText('長期記憶');
    await expect(s.rows.nth(1).locator('.settings-result-where')).toHaveText('成員 › 首席成員');
    // An update is the version's first, before the members (whose cards also update their CLI).
    await s.field.fill('更新');
    await expect(s.rows.first().locator('.settings-result-title')).toHaveText('版本');
    // English words people type in a Chinese interface.
    await s.field.fill('dark');
    await expect(s.rows.first().locator('.settings-result-title')).toHaveText('外觀');
    await s.field.fill('Gmail');
    await expect(s.rows.first().locator('.settings-result-title')).toHaveText('郵件');
    await expect(s.rows.first().locator('.settings-result-where')).toHaveText('App 連線 › 郵件與行事曆');
    await s.rows.first().getByRole('link').click();
    await expect(page).toHaveURL(/#\/settings\/apps\/mail$/);
    await expect(page.locator('#settings-apps-mail > details')).toHaveAttribute('open', '');
    // Nothing matches.
    await s.field.fill('不存在的設定');
    await expect(s.status).toHaveText('沒有符合「不存在的設定」的設定。換個詞，或選一個分類。');
  });
});
