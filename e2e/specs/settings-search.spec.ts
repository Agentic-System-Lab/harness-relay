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
    /** The count as a screen reader hears it: a live region always on the page, by the field. */
    status: page.getByRole('search', { name: en ? 'Search settings' : '搜尋設定' }).getByRole('status'),
    /** The count as the results show it. */
    count: results.locator('.settings-search-count'),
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
  // The live region is there before anything is typed, empty, so that the first count is read out too.
  await expect(s.status).toHaveText('');

  // A word it is also called by: the result in place of the category, the word marked, where it is beside it.
  await s.field.fill('night mode');
  await expect(s.results).toBeVisible();
  await expect(page.locator('#settings-category-members')).toBeHidden();
  await expect(s.status).toHaveText('1 setting found');
  await expect(s.count).toHaveText('1 setting found');
  // Other entries can match parts of both words (e.g. LaunchDarkly). Appearance should still rank first.
  await s.field.fill('dark mode');
  await expect(s.rows.first().locator('.settings-result-title')).toHaveText('Appearance');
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

  // The same result again, its address the one shown: it still goes there (from the header tour button).
  await page.locator('#settings-tour').focus();
  await s.field.fill('theme');
  await s.result('Appearance').click();
  await expect(page.locator('#settings-theme .section-title a')).toBeFocused();

  // Enter opens the first result: a row of the tool library, unfolded at its own address, its title focused.
  await s.field.fill('mcp');
  await expect(s.rows.first()).toContainText('MCP servers');
  await expect(s.rows.first()).toContainText('Tools › Tool library');
  await s.field.press('Enter');
  await expect(page).toHaveURL(/#\/settings\/tools\/mcp$/);
  await expect(page.locator('#settings-tools-mcp')).toHaveAttribute('open', '');
  await expect(page.locator('#settings-tools-mcp > summary')).toBeFocused();
  await expect(s.category('Tools')).toHaveAttribute('aria-current', 'page');

  // ↓ moves to the results, End and Home to the last and the first.
  await s.field.fill('memory');
  await expect(s.rows).toHaveCount(6);
  await s.field.press('ArrowDown');
  await expect(s.rows.nth(0).getByRole('link')).toBeFocused();
  await page.keyboard.press('End');
  await expect(s.rows.nth(5).getByRole('link')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(s.rows.nth(5).getByRole('link')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(s.rows.nth(0).getByRole('link')).toBeFocused();

  // ↑ and Escape back to the field; a folded row of the lead member opens in its card.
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

  // Guided tour lives in Settings' header: its button takes focus directly.
  await s.field.fill('guided tour');
  await expect(s.rows.first().locator('.settings-result-where')).toHaveText('Settings');
  await s.field.press('Enter');
  await expect(page).toHaveURL(/#\/settings\/tour$/);
  await expect(page.locator('#settings-tour')).toBeFocused();

  // Team templates live under Settings → Teams and open directly from Search settings.
  await s.field.fill('team templates');
  await expect(s.rows.first().locator('.settings-result-title')).toHaveText('Team templates');
  await expect(s.rows.first().locator('.settings-result-where')).toHaveText('Teams');
  await s.field.press('Enter');
  await expect(page).toHaveURL(/#\/settings\/templates$/);
  await expect(s.category('Teams')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#settings-templates .section-title a')).toBeFocused();
  await expect(page.locator('#settings-templates .preset-row')).toBeVisible();

  // Every word must match: none here, which says so and how to go on.
  await s.field.fill('mail zzzz');
  await expect(s.status).toHaveText('No settings match “mail zzzz”. Try another word, or pick a category.');
  await expect(s.count).toHaveText('No settings match “mail zzzz”. Try another word, or pick a category.');
  await expect(s.rows).toHaveCount(0);
  // Escape in the field clears it: the category shown before comes back.
  await s.field.press('Escape');
  await expect(s.field).toHaveValue('');
  await expect(s.results).toHaveCount(0);
  await expect(s.status).toHaveText('');
  await expect(s.category('Teams')).toHaveAttribute('aria-current', 'page');

  // A category clicked while searching shows that category, the search cleared; so does the one shown before.
  await s.field.fill('voice');
  await s.category('Tools').click();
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
  // Searching from down the category, then clearing the search: the category as it was scrolled.
  const scroller = page.locator('.settings-page');
  // Once the settings came (a category goes back to its top when they do): the work history shows with them.
  await expect(page.locator('#settings-sessions')).toBeVisible();
  await scroller.evaluate((el) => (el.scrollTop = 400));
  await s.field.fill('labs');
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await s.field.press('Escape');
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(400);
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
  // Whether it rings again: its first ring taken off, then each time it is put on recorded (it is off again in
  // 1.6s, so a look at the card later could miss it).
  await page.evaluate(() => {
    const card = document.getElementById('settings-labs')!;
    card.classList.remove('settings-item-flash');
    const w = window as unknown as { rang: boolean };
    w.rang = false;
    new MutationObserver(() => (w.rang ||= card.classList.contains('settings-item-flash'))).observe(card, { attributeFilter: ['class'] });
  });
  await page.evaluate(() => (location.hash = '#/settings/labs'));
  await expect(page.locator('#settings-labs')).toBeInViewport();
  await expect(page.locator('#settings-labs .section-title a')).not.toBeFocused();
  // Two frames: a ring is put on in the frame after the card is shown.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await page.evaluate(() => (window as unknown as { rang: boolean }).rang)).toBe(false);
});

test.describe('on a touch tablet', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1024, height: 768 }, lang: 'zh-TW' });
  // Firefox has no mobile emulation.
  test.skip(({ browserName }) => browserName === 'firefox', 'no mobile emulation in Firefox');

  test('the field keeps its column beside the categories, 44 to tap, with room for the words, and a tap opens a result', async ({
    page,
    relay,
  }) => {
    await page.goto(relay.base + '/#/settings');
    const s = settings(page, 'zh-TW');
    const box = (selector: string) => page.locator(selector).evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
    for (const width of [1024, 834]) {
      await page.setViewportSize({ width, height: 768 });
      await s.field.fill('長期記憶');
      await expect(s.rows.first().locator('.settings-result-title')).toHaveText('長期記憶');
      // The wide layout: the field above the categories, on the left of the results.
      const [field, nav, results, clear, input] = await Promise.all(
        [
          '.settings-search',
          '.settings-categories',
          '#settings-search-results',
          '.settings-search .icon-button',
          '.settings-search input',
        ].map(box),
      );
      expect(field.height, `${width}`).toBe(44);
      expect(nav.top, `${width}`).toBeGreaterThanOrEqual(field.bottom);
      expect(results.left, `${width}`).toBeGreaterThan(field.right);
      expect(input.width, `${width}: room for the words`).toBeGreaterThanOrEqual(100);
      // The clear button's reach: its ::before, a pixel over the field's border above and below.
      expect(clear.width, `${width}`).toBeGreaterThanOrEqual(44);
      expect(clear.height + 2, `${width}`).toBeGreaterThanOrEqual(44);
      expect(await page.locator('.settings-page').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const row = await s.rows
        .first()
        .getByRole('link')
        .evaluate((el) => el.getBoundingClientRect().height);
      expect(row).toBeGreaterThanOrEqual(44);
    }
    await s.rows.first().getByRole('link').tap();
    await expect(page).toHaveURL(/#\/settings\/lead$/);
    await expect(page.locator('#settings-lead-memory')).toHaveAttribute('open', '');
    await expect(s.field).toHaveValue('');
  });
});

test.describe('in Chinese', () => {
  test.use({ lang: 'zh-TW' });

  test('finds settings by Chinese words and the English ones people type, the name that matches first', async ({ page, relay }) => {
    await page.goto(relay.base + '/#/settings');
    const s = settings(page, 'zh-TW');
    // Both memories: the tool library's and the lead member's, each saying where it is (plus the lead member's agent config and Ollama's memory-related entries).
    await s.field.fill('記憶');
    await expect(s.status).toHaveText('找到 6 項設定');
    await expect(s.rows.nth(0).locator('.settings-result-title')).toHaveText('記憶');
    await expect(s.rows.nth(0).locator('.settings-result-where')).toHaveText('工具 › 工具庫');
    await expect(s.rows.nth(1).locator('.settings-result-title')).toHaveText('長期記憶');
    await expect(s.rows.nth(1).locator('.settings-result-where')).toHaveText('成員 › 首席成員');
    // An update is the version's first, before the members (whose cards also update their CLI).
    await s.field.fill('更新');
    await expect(s.rows.first().locator('.settings-result-title')).toHaveText('版本');
    // English words people type in a Chinese interface.
    await s.field.fill('dark');
    await expect(s.rows.first().locator('.settings-result-title')).toHaveText('外觀');
    await s.field.fill('管理團隊範本');
    await expect(s.rows.first().locator('.settings-result-title')).toHaveText('團隊範本');
    await expect(s.rows.first().locator('.settings-result-where')).toHaveText('團隊');
    await s.field.fill('Gmail');
    await expect(s.rows.first().locator('.settings-result-title')).toHaveText('郵件');
    await expect(s.rows.first().locator('.settings-result-where')).toHaveText('工具 › 郵件與行事曆');
    await s.rows.first().getByRole('link').click();
    await expect(page).toHaveURL(/#\/settings\/apps\/mail$/);
    await expect(page.locator('#settings-apps-mail > details')).toHaveAttribute('open', '');
    // Nothing matches.
    await s.field.fill('不存在的設定');
    await expect(s.status).toHaveText('沒有符合「不存在的設定」的設定。換個詞，或選一個分類。');
  });
});
