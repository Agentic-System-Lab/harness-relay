import { expect, test, type Page } from '@playwright/test';
import { serveSite, SITE_URL } from '../support/share';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) => (route.request().url().startsWith(SITE_URL) ? serveSite(route) : route.abort()));
});

/** The page picker starts at the toolbar and owns the entire strip that otherwise opens this article's contents. */
async function checkPagesOverlay(page: Page) {
  const toggle = page.locator('.doc-toc-toggle');
  const pages = page.locator('[data-doc-nav-toggle]');
  const top = page.locator('[data-doc-nav]');
  const panel = page.locator('.doc-nav-list');
  const strip = await toggle.evaluate((el) => {
    const r = el.closest('nav')!.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, height: r.height };
  });
  await pages.press('Enter');
  await expect(pages).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toBeHidden();
  expect(await panel.evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(
    await top.evaluate((el) => el.getBoundingClientRect().bottom),
    0,
  );
  expect(
    await page.evaluate(({ left, right, top, height }) => {
      const y = top + height / 2;
      return [left + 2, (left + right) / 2, right - 2].every((x) => document.elementFromPoint(x, y)?.closest('.doc-nav-list'));
    }, strip),
  ).toBe(true);
  await pages.press('Tab');
  await expect(panel.locator('a').first()).toBeFocused();
  await toggle.evaluate((el) => el.focus());
  await expect(panel.locator('a').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(pages).toBeFocused();
  await expect(panel).toBeHidden();
  await expect(toggle).toBeVisible();
  expect(
    await page.evaluate(
      ({ left, right, top, height }) =>
        Boolean(document.elementFromPoint((left + right) / 2, top + height / 2)?.closest('.doc-toc-toggle')),
      strip,
    ),
  ).toBe(true);
}

test('a phone follows a deep link in the Chinese tools tree and lets the reader operate its branches by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(SITE_URL + 'zh-TW/docs/tools/#microsoft-oauth-setup');
  const toc = page.getByRole('navigation', { name: '本頁內容' });
  const toggle = toc.getByRole('button', { name: '本頁內容' });
  const active = toc.locator('a[aria-current="true"]');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(active).toBeHidden();
  await checkPagesOverlay(page);
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(active).toHaveAttribute('href', '#microsoft-oauth-setup');
  // The sign-in settings are in the page's Advanced fold, which the deep link opened, in the article and in the contents.
  await expect(toc.locator('details[open] > summary')).toHaveText(['進階', '登入設定（OAuth 2.0）']);
  await expect(page.locator('details.doc-advanced')).toHaveJSProperty('open', true);
  await expect(page.locator('#microsoft-oauth-setup-title')).toBeVisible();
  // Back to the apps, by keyboard: Common apps, then its messaging group.
  const common = toc.getByText('常用 App', { exact: true });
  await common.focus();
  await common.press('Enter');
  const messaging = toc.getByText('團隊通訊', { exact: true });
  await messaging.focus();
  await messaging.press('Enter');
  const teams = toc.locator('a[href="#microsoft-teams"]');
  await expect(teams).toBeVisible();
  await messaging.press('Tab');
  await expect(teams).toBeFocused();
  await teams.press('Enter');
  await expect(page).toHaveURL(/#microsoft-teams$/);
  await expect(active).toHaveAttribute('href', '#microsoft-teams');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#microsoft-teams')).toBeFocused();
  const barBottom = await toggle.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(await page.locator('#microsoft-teams').evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(barBottom);
  await toggle.press('Space');
  await messaging.focus();
  await messaging.press('Space');
  await expect(teams).toBeHidden();
  await toggle.press('Escape');
  await expect(toggle).toBeFocused();
  await page.goBack();
  await expect(active).toHaveAttribute('href', '#microsoft-oauth-setup');
  // Closing the reading branch and revealing a differently sized one must not move the text on a phone.
  const heading = page.locator('h2#default-team-checks-title');
  const top = await heading.evaluate((element) => {
    element.scrollIntoView({ block: 'start', behavior: 'instant' });
    return element.getBoundingClientRect().top;
  });
  await expect(active).toHaveAttribute('href', '#default-team-checks');
  // Common apps stays open: the reader opened it, so scrolling does not close it.
  await expect(toc.locator('details[open] > summary')).toHaveText(['常用 App', '進階', '工具庫']);
  expect(Math.abs((await heading.evaluate((element) => element.getBoundingClientRect().top)) - top)).toBeLessThanOrEqual(1);
});

test('a tablet keeps a single contents row below search, scrolls its list, and switches cleanly to desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.goto(SITE_URL + 'docs/tools/#mail');
  const toc = page.getByRole('navigation', { name: 'On this page' });
  const toggle = toc.getByRole('button', { name: 'On this page' });
  const list = toc.locator(':scope > ol');
  const nav = page.locator('[data-doc-nav]');
  const pages = nav.getByRole('button', { name: 'Docs Tools' });
  const search = nav.getByRole('searchbox');
  const box = async (loc: typeof toggle) =>
    loc.evaluate((el) => ({ top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom }));
  await expect(toggle).toBeVisible();
  expect((await box(toggle)).top).toBeCloseTo((await box(nav)).bottom, 0);
  await expect(list).toBeHidden();
  await toggle.press('Space');
  await toc.getByText('Advanced', { exact: true }).click();
  await toc.getByText('Tool library', { exact: true }).click();
  await toc.getByText('Related topics', { exact: true }).click();
  const pageScroll = await page.evaluate(() => window.scrollY);
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
  expect((await box(list)).bottom).toBeLessThanOrEqual(600);
  await checkPagesOverlay(page);
  await pages.click();
  await expect(list).toBeHidden();
  await expect(pages).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.doc-toc-toggle')).toBeHidden();
  await search.fill('calendar');
  const results = page.locator('[data-doc-search-panel]');
  await expect(results.getByRole('option').first()).toBeVisible();
  await expect(nav.locator('[data-doc-nav-toggle]')).toHaveAttribute('aria-expanded', 'false');
  expect((await box(results)).top).toBeGreaterThanOrEqual((await box(toggle)).bottom);
  await toggle.press('Enter');
  await expect(results).toBeHidden();
  await expect(list).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(toggle).toBeHidden();
  await expect(list).toBeVisible();
  expect(await toc.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(toggle).toBeFocused();
  await expect(list).toBeHidden();
  // The tablet row also works for a page without nested sections.
  await page.goto(SITE_URL + 'docs/troubleshooting/');
  await expect(toggle).toBeVisible();
  await expect(list).toBeHidden();
});

test('only focus on a disappearing documentation control moves when tablet styles take effect before the resize callback', async ({
  page,
}) => {
  await page.addInitScript(() => {
    // Hold the site's breakpoint callbacks so Chromium can apply the real media styles and run a paint first.
    const listen = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, callback, options) {
      if (!(this instanceof MediaQueryList) || !this.media.includes('1180px') || type !== 'change' || !callback) {
        return listen.call(this, type, callback, options);
      }
      listen.call(
        this,
        type,
        (event) => {
          document.documentElement.dataset.pendingDocsLayout = 'true';
          document.addEventListener(
            'release-docs-layout',
            () => {
              if (typeof callback === 'function') callback.call(this, event);
              else callback.handleEvent(event);
            },
            { once: true },
          );
        },
        options,
      );
    };
  });
  const resize = async (width: number) => {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('html')).toHaveAttribute('data-pending-docs-layout', 'true');
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      delete document.documentElement.dataset.pendingDocsLayout;
      document.dispatchEvent(new Event('release-docs-layout'));
    });
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(SITE_URL + 'docs/tools/#mail');
  const list = page.locator('.doc-toc > ol');
  const toggle = page.locator('.doc-toc-toggle');
  const chosen = list.locator('a[aria-current="true"]');
  await chosen.focus();
  await expect(chosen).toBeFocused();
  await resize(768);
  await expect(toggle).toBeFocused();
  await expect(list).toBeHidden();
  await resize(1440);
  await expect(list.locator('summary, a').first()).toBeFocused();

  const currentPage = page.locator('.doc-nav-list [aria-current="page"]');
  const pagesToggle = page.locator('[data-doc-nav-toggle]');
  await currentPage.focus();
  await resize(768);
  await expect(pagesToggle).toBeFocused();
  await resize(1440);
  await expect(currentPage).toBeFocused();

  const search = page.getByRole('searchbox');
  await search.focus();
  await resize(768);
  await expect(search).toBeFocused();
  await resize(1440);
  const articleLink = page.locator('.doc-body a[href]').first();
  await articleLink.focus();
  await resize(768);
  await expect(articleLink).toBeFocused();
  await resize(1440);
  const branch = list.locator(':scope > li > details > summary').first();
  await branch.focus();
  await expect(branch).toBeFocused();
  await branch.evaluate((el) => el.blur());
  await resize(768);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
});

test('a non-tools guide reveals the active subsection after a fragment jump or ordinary scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 1024 });
  await page.goto(SITE_URL + 'docs/phone/#android');
  const toc = page.getByRole('navigation', { name: 'On this page' });
  const active = toc.locator('a[aria-current="true"]');
  await expect(toc.locator('.doc-toc-toggle')).toBeHidden();
  await expect(active).toHaveAttribute('href', '#android');
  await expect(active).toBeVisible();
  await page.locator('h3#keep-running-from-source').evaluate((heading) => heading.scrollIntoView());
  await expect(active).toHaveAttribute('href', '#keep-running-from-source');
  await expect(active).toBeVisible();
});

test('scrolling closes only automatic branches and preserves manual choices and keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(SITE_URL + 'docs/tools/#github');
  const toc = page.getByRole('navigation', { name: 'On this page' });
  const branch = (title: string) => toc.locator('details').filter({ has: page.locator(':scope > summary', { hasText: title }) });
  const common = branch('Common apps');
  const development = branch('Development and browsing');
  const notes = branch('Documents and notes');
  const mail = branch('Mail and calendar');
  const related = branch('Related topics');
  const advanced = branch('Advanced');
  const active = toc.locator('a[aria-current="true"]');
  await expect(development).toHaveJSProperty('open', true);
  await notes.locator(':scope > summary').hover();
  await expect(notes).toHaveJSProperty('open', false);
  await notes.locator(':scope > summary').click();
  await page.locator('#mail-title').evaluate((el) => el.scrollIntoView());
  await expect(active).toHaveAttribute('href', '#mail');
  await expect(development).toHaveJSProperty('open', false);
  await expect(notes).toHaveJSProperty('open', true);
  await mail.locator('a[href="#mail"]').focus();
  await page.locator('#outbox-title').evaluate((el) => el.scrollIntoView());
  await expect(active).toHaveAttribute('href', '#outbox');
  await expect(mail.locator('a[href="#mail"]')).toBeFocused();
  await expect(mail).toHaveJSProperty('open', true);
  await related.locator(':scope > summary').focus();
  await expect(mail).toHaveJSProperty('open', false);
  await expect(notes).toHaveJSProperty('open', true);
  await expect(common).toHaveJSProperty('open', true);
  await notes.locator(':scope > summary').click();
  await related.locator(':scope > summary').focus();
  await expect(notes).toHaveJSProperty('open', false);
  await expect(common).toHaveJSProperty('open', false);
  // The Advanced fold is closed in the article, so none of its headings is marked while reading the steps.
  await expect(page.locator('details.doc-advanced')).toHaveJSProperty('open', false);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(active).toHaveAttribute('href', '#trouble');
  await expect(advanced).toHaveJSProperty('open', false);
});

/** Verify the three stacked sticky bars (.site-header, .doc-nav, .doc-toc) sit flush with zero exposed gap while scrolled. */
async function checkStickyBarsSeamless(page: Page, label: string) {
  await page.evaluate(() => window.scrollTo(0, 600));
  const m = await page.evaluate(() => {
    const header = document.querySelector('.site-header')!.getBoundingClientRect();
    const nav = document.querySelector('[data-doc-nav]')!.getBoundingClientRect();
    const toc = document.querySelector('.doc-toc')!.getBoundingClientRect();
    const xs = [Math.ceil(nav.left) + 16, Math.floor((nav.left + nav.right) / 2), Math.floor(nav.right) - 16];
    const leaked: { x: number; y: number; hit: string }[] = [];
    for (let y = 0; y < Math.floor(toc.bottom); y += 1) {
      for (const x of xs) {
        const el = document.elementFromPoint(x, y);
        if (!el || !el.closest('.site-header, [data-doc-nav], .doc-toc')) {
          leaked.push({ x, y, hit: el ? `${el.tagName}.${el.className}` : 'null' });
        }
      }
    }
    return {
      scrollY: window.scrollY,
      headerBottom: header.bottom,
      navLeft: nav.left,
      navRight: nav.right,
      navTop: nav.top,
      navBottom: nav.bottom,
      tocLeft: toc.left,
      tocRight: toc.right,
      tocTop: toc.top,
      tocBottom: toc.bottom,
      leaked,
    };
  });
  expect(m.scrollY, `${label}: page must be scrolled so sticky clamping engages`).toBeGreaterThan(8);
  expect(m.navTop, `${label}: doc-nav top must not leave a gap below site-header`).toBeLessThanOrEqual(m.headerBottom);
  expect(m.headerBottom - m.navTop, `${label}: doc-nav should tuck only behind the 1px header border`).toBeLessThanOrEqual(1.5);
  expect(Math.abs(m.tocTop - m.navBottom), `${label}: doc-toc must sit flush below doc-nav`).toBeLessThanOrEqual(0.5);
  expect(Math.abs(m.tocLeft - m.navLeft), `${label}: doc-toc left aligns with doc-nav`).toBeLessThanOrEqual(1);
  expect(Math.abs(m.tocRight - m.navRight), `${label}: doc-toc right aligns with doc-nav`).toBeLessThanOrEqual(1);
  expect(m.leaked, `${label}: scrolled content must not peek between sticky bars`).toEqual([]);
}

test('sticky docs navbars stay flush with zero gap across all compact viewport widths, languages, themes and search focus', async ({
  page,
}) => {
  const widths = [280, 320, 360, 390, 412, 480, 640, 641, 768, 1024, 1180];
  for (const path of ['docs/avatars/', 'zh-TW/docs/avatars/']) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(SITE_URL + path);
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        await checkStickyBarsSeamless(page, `${path} ${width}px (${theme})`);
      }
    }
    // Focusing search expands it to 100% width and hides the page picker; sticky alignment must still hold.
    await page.setViewportSize({ width: 390, height: 844 });
    const searchInput = page.locator('[data-doc-search-input]');
    await searchInput.focus();
    await checkStickyBarsSeamless(page, `${path} 390px (search focused)`);
    await searchInput.blur();
    // Returning to desktop (> 1180px, fine pointer) restores the three-column layout.
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.locator('.doc-toc-toggle')).toBeHidden();
    expect(await page.locator('.site-header').evaluate((el) => el.getBoundingClientRect().height)).toBeCloseTo(65, 0);
  }
});

test.describe('on a high-DPR Android phone viewport (fractional DPR)', () => {
  test.use({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, hasTouch: true });

  test('sticky docs navbars stay flush with zero gap at fractional DPR', async ({ page }) => {
    await page.goto(SITE_URL + 'zh-TW/docs/avatars/');
    await checkStickyBarsSeamless(page, 'zh-TW/docs/avatars/ 412px@2.625x');
  });
});

test.describe('on a large landscape touch tablet', () => {
  test.use({ hasTouch: true, viewport: { width: 1366, height: 1024 } });

  test('uses the compact contents and search rows even at desktop width', async ({ page }) => {
    await page.goto(SITE_URL + 'docs/phone/#android');
    const toc = page.getByRole('navigation', { name: 'On this page' });
    const toggle = toc.getByRole('button', { name: 'On this page' });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await checkPagesOverlay(page);
    const position = await page.locator('#android').evaluate((el) => el.getBoundingClientRect().top);
    await toggle.tap();
    await expect(toc.locator('a[aria-current="true"]')).toHaveAttribute('href', '#android');
    expect(await page.locator('#android').evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(position, 0);
    await toggle.tap();
    await checkStickyBarsSeamless(page, 'docs/phone/ 1366px touch');
  });
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('native disclosure and ordinary links reach an account guide', async ({ page }) => {
    await page.goto(SITE_URL + 'docs/tools/');
    const toc = page.getByRole('navigation', { name: 'On this page' });
    await expect(toc.locator(':scope > ol > li > details > summary')).toHaveText(['Common apps', 'Related topics', 'Advanced']);
    await toc.getByText('Advanced', { exact: true }).press('Enter');
    await toc.getByText('Sign-in settings (OAuth 2.0)', { exact: true }).press('Space');
    const google = toc.getByRole('link', { name: 'Set up Google OAuth 2.0', exact: true });
    await expect(google).toBeVisible();
    await google.click();
    await expect(page).toHaveURL(/#google-oauth-setup$/);
    await expect(page.getByRole('heading', { name: 'Set up Google OAuth 2.0' })).toBeInViewport();
  });
});

test.describe("the landing page's preview of the app", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('each example plays its own chat as the app shows it: the team at work, its replies and files, and the card waiting for a decision', async ({
    page,
  }) => {
    await page.goto(SITE_URL + 'zh-TW/');
    const preview = page.locator('[data-ask-preview]');
    await expect(preview).toBeHidden();
    const send = page.getByRole('button', { name: '送出問題' });
    const mock = preview.locator('.app-mock');
    const status = mock.getByRole('list', { name: '團隊進度' });
    for (const [example, title, members, file, card, confirm] of [
      ['整理會議筆記', '本週會議摘要', ['Claude'], '本週會議摘要.pdf', '寄給 team@example.com：「本週會議摘要」', '確認寄出'],
      ['比較三家報價', '三家報價比較', ['Claude', 'Codex'], '報價比較.pdf', '寄給 buy@example.com：「三家報價比較」', '確認寄出'],
      ['幫我寫週報', '本週週報', ['Claude'], '本週週報.md', '發到 Slack #週報：「本週週報」', '確認送出'],
    ] as const) {
      await page.getByRole('button', { name: example }).click();
      await send.click();
      await expect(preview).toBeVisible();
      await expect(mock.locator('.app-mock-head')).toContainText(title);
      await expect(mock.locator('.app-mock-you')).toHaveText(await page.locator('[data-ask-input]').inputValue());
      // The team at work first, then each member's reply, in the app's words.
      await expect(status.locator('.app-mock-member b')).toHaveText([...members]);
      await expect(status.locator('.app-mock-member.is-done')).toHaveCount(members.length);
      await expect(status).toContainText('已完成');
      await expect(mock.locator('.app-mock-who b')).toHaveText(members.map((m) => `@${m}`));
      await expect(mock.locator('.result-file')).toHaveText(file);
      const decision = mock.locator('.decision-card');
      await expect(decision.locator('.decision-title')).toHaveText(card);
      await expect(decision.locator('.decision-tag')).toHaveText('需要你決定');
      await expect(mock.getByRole('button', { name: '還有 1 件事等你決定 ›' })).toBeVisible();
      await expect(decision.getByRole('button', { name: confirm })).toBeEnabled();
    }
    // The reminder goes back to the card; answered, the card says so and the route line returns.
    await mock.getByRole('button', { name: '還有 1 件事等你決定 ›' }).click();
    await expect(mock.locator('.decision-card')).toBeFocused();
    await mock.getByRole('button', { name: '確認送出' }).click();
    await expect(mock.locator('.decision-card')).toContainText('已送出');
    await expect(mock.getByRole('button', { name: '還有 1 件事等你決定 ›' })).toBeHidden();
    await expect(mock.locator('.app-mock-route')).toContainText('接下來由 @Claude 回答 · 改問全隊');
    // A question of one's own: a reply saying this is a preview, nothing waiting.
    await page.locator('[data-ask-input]').fill('幫我查一下明天的天氣');
    await send.click();
    await expect(mock.locator('.app-mock-you')).toHaveText('幫我查一下明天的天氣');
    await expect(mock.locator('.app-mock-text')).toContainText('這是預覽，不會真的送出');
    await expect(mock.locator('.decision-card')).toHaveCount(0);
  });

  test('in English too, and at once with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(SITE_URL);
    await page.getByRole('button', { name: 'Compare three quotes' }).click();
    await page.getByRole('button', { name: 'Send question' }).click();
    const mock = page.locator('[data-ask-preview] .app-mock');
    await expect(mock.locator('.app-mock-who b')).toHaveText(['@Claude', '@Codex']);
    await expect(mock.locator('.decision-title')).toHaveText('Mail to buy@example.com: "Three quotes compared"');
    await expect(mock.getByRole('button', { name: '1 thing needs your decision ›' })).toBeVisible();
    await mock.getByRole('button', { name: 'Not now' }).click();
    await expect(mock.locator('.decision-card')).toContainText('Kept on this computer');
    await expect(mock.locator('.app-mock-route')).toContainText('The whole team answers next · Ask the whole team');
  });

  test('the three examples stay on one line on every page that has them, scrolling sideways where they do not fit', async ({ page }) => {
    for (const path of ['', 'zh-TW/', 'docs/first-chat/', 'zh-TW/docs/first-chat/'])
      for (const width of [320, 390, 820, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(SITE_URL + path);
        const r = await page
          .locator('.ask-examples')
          .first()
          .evaluate((el) => ({
            lines: new Set([...el.querySelectorAll('.ask-example')].map((b) => Math.round(b.getBoundingClientRect().top))).size,
            fits: el.scrollWidth <= el.clientWidth + 1,
            page: document.documentElement.scrollWidth <= innerWidth,
          }));
        expect(r.lines, `${path} at ${width}px`).toBe(1);
        expect(r.page, `${path} at ${width}px: no sideways scroll of the page`).toBe(true);
        if (width >= 820) expect(r.fits, `${path} at ${width}px`).toBe(true);
      }
  });
});

test('opens Projects from Work with your team and follows an old project bookmark', async ({ page }) => {
  for (const [path, category, projects] of [
    ['docs/', 'Work with your team', 'Projects'],
    ['zh-TW/docs/', '和團隊一起工作', '專案'],
  ]) {
    const phone = path.startsWith('zh-TW');
    await page.setViewportSize({ width: phone ? 390 : 1360, height: 844 });
    await page.goto(SITE_URL + path + 'teams/');
    if (phone) await page.locator('[data-doc-nav-toggle]').click();
    const group = page.locator('.doc-nav-title').filter({ hasText: category });
    const link = group.locator('+ ul').getByRole('link', { name: projects, exact: true });
    await link.click();
    await expect(page).toHaveURL(SITE_URL + path + 'projects/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(projects);
    await expect(page.locator('.doc-nav-list [aria-current="page"]')).toHaveText(projects);
    await page.goto(SITE_URL + path + 'teams/');
    await page.getByRole('searchbox').fill(phone ? '檢視與調整分工' : 'Review the division of work');
    await page
      .getByRole('option', { name: new RegExp(projects) })
      .first()
      .click();
    await expect(page).toHaveURL(SITE_URL + path + 'projects/#review');
    await page.goto(SITE_URL + path + 'conversations/#task-groups');
    await page.locator('#task-groups + p a').click();
    await expect(page).toHaveURL(SITE_URL + path + 'projects/');
  }
});

test('characters and outfits docs page supports matrix, filtering, dialog preview, jump links and zero overflow across viewports', async ({
  page,
}) => {
  for (const [langPath, heading, cardsTab, filterMember, searchTerm, emptyQuery] of [
    ['docs/', 'Characters and outfits', 'Filter cards', 'claude', 'regalia', 'zzzz-no-match'],
    ['zh-TW/docs/', '角色與服裝', '篩選卡片瀏覽', 'claude', '首席', 'zzzz-不存在'],
  ] as const) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(SITE_URL + langPath + 'agents/#character-avatars');
    await page.locator('#character-avatars a[href="../avatars/"]').click();
    await expect(page).toHaveURL(SITE_URL + langPath + 'avatars/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);

    // Matrix shows all 12 × 9 = 108 sprites and loads them with natural dimensions.
    const matrixCells = page.locator('[data-avatar-panel="matrix"] [data-avatar-open]');
    await expect(matrixCells).toHaveCount(108);
    const firstImg = matrixCells.first().locator('img');
    await expect.poll(() => firstImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(256);

    // Clicking a matrix cell opens the detail dialog; Escape closes and restores focus.
    const leadCell = page.locator('[data-avatar-panel="matrix"] [data-avatar-open="claude:lead"]');
    await leadCell.click();
    const dialog = page.locator('[data-avatar-dialog]');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[data-avatar-dialog-title]')).toContainText('Anthropic Claude Code');
    await expect(dialog.locator('[data-avatar-dialog-chips] .chip')).toHaveCount(4);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(leadCell).toBeFocused();

    // Keyboard tab navigation switches from Matrix to Filter cards.
    const matrixTab = page.locator('[data-avatar-tab="matrix"]');
    await matrixTab.focus();
    await page.keyboard.press('ArrowRight');
    const cardsTabBtn = page.getByRole('tab', { name: cardsTab });
    await expect(cardsTabBtn).toBeFocused();
    await expect(cardsTabBtn).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-avatar-cards] .avatar-card')).toHaveCount(108);

    // Filter by member, outfit, search (including Enter without reload), empty state and reset.
    await page.locator('[data-avatar-member]').selectOption(filterMember);
    await expect(page.locator('[data-avatar-cards] .avatar-card')).toHaveCount(9);
    await page.locator('[data-avatar-outfit]').selectOption('security');
    await expect(page.locator('[data-avatar-cards] .avatar-card')).toHaveCount(1);
    await page.locator('[data-avatar-member]').selectOption('');
    await expect(page.locator('[data-avatar-cards] .avatar-card')).toHaveCount(12);
    await page.locator('[data-avatar-outfit]').selectOption('');
    await page.locator('[data-avatar-member]').selectOption(filterMember);
    const searchBox = page.locator('[data-avatar-search]');
    await searchBox.fill(searchTerm);
    await expect(page.locator('[data-avatar-cards] .avatar-card')).toHaveCount(1);
    // Pressing Enter inside the search form must not reload the page or reset the active cards view.
    await searchBox.press('Enter');
    await expect(page).toHaveURL(SITE_URL + langPath + 'avatars/');
    await expect(cardsTabBtn).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-avatar-cards] .avatar-card')).toHaveCount(1);

    // Open detail dialog from a Filter card and close via the close button and backdrop click.
    const cardTrigger = page.locator('[data-avatar-cards] .avatar-card').first();
    await cardTrigger.click();
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-avatar-dialog-close]').click();
    await expect(dialog).toBeHidden();
    await expect(cardTrigger).toBeFocused();
    await cardTrigger.click();
    await expect(dialog).toBeVisible();
    await dialog.evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await expect(dialog).toBeHidden();

    await searchBox.fill(emptyQuery);
    await expect(page.locator('[data-avatar-cards] .avatar-card')).toHaveCount(0);
    await expect(page.locator('[data-avatar-empty]')).toBeVisible();
    await page.locator('[data-avatar-reset]').click();
    await expect(page.locator('[data-avatar-cards] .avatar-card')).toHaveCount(108);
    await expect(page.locator('[data-avatar-empty]')).toBeHidden();

    // Jump buttons from #members and #outfits tables filter cards cleanly.
    await page.locator('[data-avatar-jump-member="codex"]').click();
    await expect(page.locator('[data-avatar-member]')).toHaveValue('codex');
    await expect(page.locator('[data-avatar-cards] .avatar-card')).toHaveCount(9);
    await page.locator('[data-avatar-jump-outfit="security"]').click();
    await expect(page.locator('[data-avatar-member]')).toHaveValue('');
    await expect(page.locator('[data-avatar-outfit]')).toHaveValue('security');
    await expect(page.locator('[data-avatar-cards] .avatar-card')).toHaveCount(12);

    // No horizontal page overflow at 280px..1280px, in light and dark themes; detail dialog fits without overflow at 280px & 390px.
    for (const width of [280, 320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
        expect(fits, `${langPath}avatars/ at ${width}px (${theme})`).toBe(true);
      }
    }

    // On a 390px phone, jumping from #members clears the sticky header, search bar and "On this page" bar.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('[data-avatar-jump-member="claude"]').click();
    const stickyBottom = await page.locator('.doc-toc-toggle').evaluate((el) => el.getBoundingClientRect().bottom);
    await expect
      .poll(() => page.locator('#browse').evaluate((el) => el.getBoundingClientRect().top), {
        message: `${langPath}avatars/ jump clears sticky bars`,
      })
      .toBeGreaterThanOrEqual(stickyBottom - 1);

    // On narrow phones (280px & 390px), the detail dialog (with longest animation chip) has zero horizontal overflow.
    for (const width of [280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.locator('[data-avatar-cards] [data-avatar-open="claude:reviewer"]').click();
      await expect(dialog).toBeVisible();
      const dialogFits = await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
      expect(dialogFits, `${langPath}avatars/ dialog fits at ${width}px`).toBe(true);
      const closeBox = await dialog.locator('[data-avatar-dialog-close]').boundingBox();
      expect(closeBox && closeBox.x + closeBox.width <= width, `${langPath}avatars/ close button on screen at ${width}px`).toBe(true);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  }
});

test.describe('characters and outfits docs page without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('renders the complete 108-sprite static matrix and hides JS-only controls', async ({ page }) => {
    await page.goto(SITE_URL + 'zh-TW/docs/avatars/');
    await expect(page.locator('.avatar-toolbar')).toBeHidden();
    await expect(page.locator('[data-avatar-panel="matrix"] [data-avatar-open]')).toHaveCount(108);
    await expect(page.locator('#members table.doc-table tbody tr')).toHaveCount(12);
    await expect(page.locator('#outfits table.doc-table tbody tr')).toHaveCount(9);
  });
});

test('landing hero peeks four distinct outfitted agents (top-left & top-right) cleanly across viewports, themes, languages, and zero CLS', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { __heroCls: number }).__heroCls = 0;
    if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('layout-shift')) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
          if (!shift.hadRecentInput && typeof shift.value === 'number') {
            (window as unknown as { __heroCls: number }).__heroCls += shift.value;
          }
        }
      }).observe({ type: 'layout-shift', buffered: true });
    }
  });

  for (const path of ['', 'zh-TW/'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(SITE_URL + path, { waitUntil: 'load' });
    await expect(page.locator('.hero-peek')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('.hero-peek-left .hero-peek-img')).toHaveCount(2);
    await expect(page.locator('.hero-peek-right .hero-peek-img')).toHaveCount(2);

    // Wait for all 4 WebP sprites to decode cleanly with distinct species & outfits.
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLImageElement>('.hero-peek-img')].map((img) => ({
            src: img.getAttribute('src') ?? '',
            loaded: img.complete && img.naturalWidth > 0,
            decoding: img.getAttribute('decoding'),
            fetchpriority: img.getAttribute('fetchpriority'),
          })),
        ),
      )
      .toEqual([
        { src: expect.stringMatching(/assets\/avatars\/claude\/lead\.webp$/), loaded: true, decoding: 'async', fetchpriority: 'low' },
        { src: expect.stringMatching(/assets\/avatars\/grok\/researcher\.webp$/), loaded: true, decoding: 'async', fetchpriority: 'low' },
        { src: expect.stringMatching(/assets\/avatars\/codex\/builder\.webp$/), loaded: true, decoding: 'async', fetchpriority: 'low' },
        {
          src: expect.stringMatching(/assets\/avatars\/antigravity\/designer\.webp$/),
          loaded: true,
          decoding: 'async',
          fetchpriority: 'low',
        },
      ]);

    // Zero layout shift from peeking sprites/animation; allow a tiny (< 0.005) initial shift if
    // `Bricolage Grotesque` (`font-display: swap`) arrives after first paint on slower runners.
    await page.evaluate(() =>
      (document.fonts?.ready ?? Promise.resolve()).then(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      ),
    );
    const clsAfterLoad = await page.evaluate(() => (window as unknown as { __heroCls: number }).__heroCls);
    expect(clsAfterLoad, `${path || '/'} CLS`).toBeLessThan(0.005);
    await page.waitForTimeout(150);
    const clsAfterAnim = await page.evaluate(() => (window as unknown as { __heroCls: number }).__heroCls);
    expect(clsAfterAnim - clsAfterLoad, `${path || '/'} post-font CLS`).toBe(0);

    // Compositor animations are attached when motion is allowed.
    const animNames = await page.evaluate(() => ({
      img: getComputedStyle(document.querySelector('.hero-peek-claude .hero-peek-img')!).animationName,
    }));
    expect(animNames.img, `${path || '/'} img animation`).toBe('hero-peek-play-l');

    // Geometry, non-overlap, tuck behind ask box, and zero horizontal overflow across all device widths and themes.
    for (const width of [320, 360, 390, 412, 640, 641, 768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        const layout = await page.evaluate(() => {
          const ask = document.querySelector('.hero .ask')!.getBoundingClientRect();
          const left = document.querySelector('.hero-peek-left')!.getBoundingClientRect();
          const right = document.querySelector('.hero-peek-right')!.getBoundingClientRect();
          const story = document.querySelector('.hero-story');
          const above = (
            story && getComputedStyle(story).display !== 'none' ? story : document.querySelector('#hero-title')!
          ).getBoundingClientRect();
          const hitTopAsk = document.elementFromPoint(ask.left + ask.width / 2, ask.top + 8);
          return {
            overflowX: document.documentElement.scrollWidth - window.innerWidth,
            aboveBottom: above.bottom,
            peekTop: Math.min(left.top, right.top),
            peekBottom: Math.max(left.bottom, right.bottom),
            askTop: ask.top,
            leftInside: left.left >= ask.left - 1 && left.right <= ask.right + 1,
            rightInside: right.left >= ask.left - 1 && right.right <= ask.right + 1,
            centerGap: right.left - left.right,
            hitInsideAsk: Boolean(hitTopAsk?.closest('.ask')),
            hitPeek: Boolean(hitTopAsk?.closest('.hero-peek')),
          };
        });
        const label = `${path || '/'} @ ${width}px (${theme})`;
        expect(layout.overflowX, `${label} overflowX`).toBeLessThanOrEqual(0);
        expect(layout.peekTop, `${label} clears text above`).toBeGreaterThanOrEqual(layout.aboveBottom);
        expect(layout.peekTop, `${label} peeks above ask top`).toBeLessThan(layout.askTop);
        expect(layout.peekBottom, `${label} tucks behind ask top`).toBeGreaterThan(layout.askTop);
        expect(layout.leftInside, `${label} left pair within ask width`).toBe(true);
        expect(layout.rightInside, `${label} right pair within ask width`).toBe(true);
        expect(layout.centerGap, `${label} positive center gap`).toBeGreaterThan(10);
        expect(layout.hitInsideAsk && !layout.hitPeek, `${label} ask box remains interactive on top`).toBe(true);
      }
    }

    // Example pill interaction and submission still work seamlessly with the peeking stage wrapper,
    // and submitting must not snap peeking characters back to opacity: 0 or restart their entrance animation.
    await page.setViewportSize({ width: 1280, height: 844 });
    // Wait until the initial ~0.8s entrance has settled so all four images are fully visible before submitting.
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLImageElement>('.hero-peek-img')].every(
            (el) => parseFloat(getComputedStyle(el).opacity) >= 0.99,
          ),
        ),
      )
      .toBe(true);
    const firstExample = page.locator('.hero .ask-example').first();
    await firstExample.click();
    await expect(page.locator('[data-ask-send]')).toBeEnabled();
    await page.locator('[data-ask-send]').click();
    await expect(page.locator('[data-ask-preview]')).toHaveClass(/is-open/);
    const afterSubmit = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLImageElement>('.hero-peek-img')].map((el) => {
        const s = getComputedStyle(el);
        const anim = el.getAnimations()[0];
        return {
          opacity: parseFloat(s.opacity),
          currentTime: typeof anim?.currentTime === 'number' ? anim.currentTime : null,
        };
      }),
    );
    for (const entry of afterSubmit) {
      expect(entry.opacity, `${path || '/'} stays visible after submit`).toBeGreaterThanOrEqual(0.99);
      if (entry.currentTime !== null) {
        expect(entry.currentTime, `${path || '/'} entrance does not restart from 0 after submit`).toBeGreaterThan(800);
      }
    }
  }
});

test.describe('landing hero peeking characters on touch devices', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('does not leave peeking groups stuck lifted after tapping Send question', async ({ page }) => {
    await page.goto(SITE_URL + 'zh-TW/', { waitUntil: 'load' });
    await page.locator('.hero .ask-example').first().tap();
    await page.locator('[data-ask-send]').tap();
    await expect(page.locator('[data-ask-preview]')).toHaveClass(/is-open/);
    // Focus moved to .hero-preview; on hover:none devices :hover must not keep .hero-peek-group translated upward.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const t = getComputedStyle(document.querySelector('.hero-peek-left')!).transform;
          return t === 'none' || t === 'matrix(1, 0, 0, 1, 0, 0)';
        }),
      )
      .toBe(true);
  });
});

test('landing hero peeking characters disable all motion under prefers-reduced-motion: reduce', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto(SITE_URL + 'zh-TW/', { waitUntil: 'load' });
  const state = await page.evaluate(() => {
    const item = getComputedStyle(document.querySelector('.hero-peek-claude')!);
    const img = getComputedStyle(document.querySelector('.hero-peek-claude .hero-peek-img')!);
    const group = getComputedStyle(document.querySelector('.hero-peek-left')!);
    return {
      itemAnim: item.animationName,
      imgAnim: img.animationName,
      groupTransitionMs: parseFloat(group.transitionDuration) * 1000,
      opacity: img.opacity,
    };
  });
  expect(state.itemAnim).toBe('none');
  expect(state.imgAnim).toBe('none');
  expect(state.groupTransitionMs).toBeLessThanOrEqual(0.02);
  expect(state.opacity).toBe('1');
});

test.describe('landing hero peeking characters without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('renders all four peeking sprites cleanly without JavaScript', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto(SITE_URL, { waitUntil: 'load' });
    await expect(page.locator('.hero-peek-img')).toHaveCount(4);
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLImageElement>('.hero-peek-img')].every((i) => i.complete && i.naturalWidth > 0),
        ),
      )
      .toBe(true);
    // Extended section peeking sprites are present in the static HTML and decode cleanly when scrolled into view without JS.
    await expect(page.locator('.section-peek-img')).toHaveCount(8);
    for (const sel of ['#kits .section-peek-img', '#agents .section-peek-img', '#teams .section-peek-img', '#start .section-peek-img']) {
      await page.locator(sel).first().scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          page.evaluate((s) => [...document.querySelectorAll<HTMLImageElement>(s)].every((i) => i.complete && i.naturalWidth > 0), sel),
        )
        .toBe(true);
    }
    await page.goto(SITE_URL + 'use-cases/', { waitUntil: 'load' });
    await expect(page.locator('.uc-cta .section-peek-img')).toHaveCount(2);
    await page.locator('.uc-cta').scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLImageElement>('.uc-cta .section-peek-img')].every((i) => i.complete && i.naturalWidth > 0),
        ),
      )
      .toBe(true);
  });
});

test('extended section peeking characters render cleanly across viewports, themes, languages, lazy load, and kit-apply hop', async ({
  page,
}) => {
  for (const path of ['', 'zh-TW/'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(SITE_URL + path, { waitUntil: 'load' });
    await expect(page.locator('.section-peek-img')).toHaveCount(8);

    // Below-the-fold sprites far down the page (#start) remain lazy-deferred on the initial cold load.
    if (path === '') {
      const startDeferred = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLImageElement>('#start .section-peek-img')].every(
          (img) => img.getAttribute('loading') === 'lazy' && img.naturalWidth === 0,
        ),
      );
      expect(startDeferred, '/ #start sprites lazy-deferred on initial load').toBe(true);
    }

    // Scroll each placement into view and verify every sprite decodes with expected distinct species/outfits and attributes.
    const expectedPaths = [
      { sel: '#kits .section-peek-img', patterns: [/copilot\/architect\.webp$/, /muse\/writer\.webp$/] },
      { sel: '#agents .section-peek-img', patterns: [/cline\/builder\.webp$/, /acp\/default\.webp$/] },
      { sel: '#teams .section-peek-img', patterns: [/goose\/reviewer\.webp$/, /pi\/designer\.webp$/] },
      { sel: '#start .section-peek-img', patterns: [/opencode\/security\.webp$/, /openhands\/researcher\.webp$/] },
    ] as const;

    for (const { sel, patterns } of expectedPaths) {
      await page.locator(sel).first().scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          page.evaluate(
            (s) =>
              [...document.querySelectorAll<HTMLImageElement>(s)].map((img) => ({
                src: img.getAttribute('src') ?? '',
                loaded: img.complete && img.naturalWidth > 0,
                loading: img.getAttribute('loading'),
                decoding: img.getAttribute('decoding'),
                fetchpriority: img.getAttribute('fetchpriority'),
              })),
            sel,
          ),
        )
        .toEqual(
          patterns.map((pattern) => ({
            src: expect.stringMatching(pattern),
            loaded: true,
            loading: 'lazy',
            decoding: 'async',
            fetchpriority: 'low',
          })),
        );
    }

    // Geometry, non-overlap, tuck behind cards, flush horizon clip, hit-testing, and zero horizontal overflow across viewports & themes.
    for (const width of [320, 390, 640, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        const label = `${path || '/'} @ ${width}px (${theme})`;
        const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflowX, `${label} overflowX`).toBeLessThanOrEqual(0);

        for (const [stageSel, cardSel] of [
          ['.section-peek-kits', '#kits .kits-stage'],
          ['.section-peek-backends', '#agents .ui-backends'],
          ['.section-peek-teams', '#teams .picker'],
        ] as const) {
          const box = await page.evaluate(
            ({ s, c }) => {
              const stage = document.querySelector(s)!;
              const top = stage.getBoundingClientRect().top + window.scrollY - 120;
              window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
              const group = document.querySelector(`${s} .section-peek-group`)!.getBoundingClientRect();
              const card = document.querySelector(c)!.getBoundingClientRect();
              const hit = document.elementFromPoint(
                Math.min(card.right - 16, Math.max(card.left + 16, group.left + group.width / 2)),
                card.top + 10,
              );
              return {
                peekTop: group.top,
                peekBottom: group.bottom,
                cardTop: card.top,
                withinCardX: group.left >= card.left - 1 && group.right <= card.right + 1,
                hitCard: Boolean(hit?.closest(c)),
                hitPeek: Boolean(hit?.closest('.section-peek')),
              };
            },
            { s: stageSel, c: cardSel },
          );
          expect(box.peekTop, `${label} ${stageSel} peeks above card`).toBeLessThan(box.cardTop);
          expect(box.peekBottom, `${label} ${stageSel} tucks behind card`).toBeGreaterThan(box.cardTop);
          expect(box.withinCardX, `${label} ${stageSel} stays within card horizontally`).toBe(true);
          expect(box.hitCard && !box.hitPeek, `${label} ${stageSel} card remains interactive on top`).toBe(true);
        }

        // Kits peeking characters clear the section heading/lead text above.
        const kitsClear = await page.evaluate(() => {
          const head = document.querySelector('#kits .section-head')!.getBoundingClientRect();
          const group = document.querySelector('.section-peek-kits .section-peek-group')!.getBoundingClientRect();
          return group.top >= head.bottom - 1;
        });
        expect(kitsClear, `${label} #kits clears section head`).toBe(true);

        // Quick start horizon peek sits flush on the top seam of #start and clears #faq text above.
        await page.locator('#start').scrollIntoViewIfNeeded();
        const startBox = await page.evaluate(() => {
          const start = document.querySelector('#start')!.getBoundingClientRect();
          const horizon = document.querySelector('#start .section-peek-horizon')!.getBoundingClientRect();
          const group = document.querySelector('#start .section-peek-group')!.getBoundingClientRect();
          const faqLast = document.querySelector('#faq .faq > div:last-child')!.getBoundingClientRect();
          return {
            flushDelta: Math.abs(horizon.bottom - start.top),
            clearsFaq: horizon.top >= faqLast.bottom - 1,
            withinViewport: group.left >= 0 && group.right <= window.innerWidth + 1,
            tucksAtSeam: group.top < start.top && group.bottom > start.top,
          };
        });
        expect(startBox.flushDelta, `${label} #start horizon flush`).toBeLessThanOrEqual(1.5);
        expect(startBox.clearsFaq, `${label} #start clears #faq`).toBe(true);
        expect(startBox.withinViewport, `${label} #start within viewport`).toBe(true);
        expect(startBox.tucksAtSeam, `${label} #start tucks at seam`).toBe(true);
      }
    }

    // Applying a scenario kit triggers the finite compositor-only hop on .section-peek-kits .section-peek.
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.locator('#kits .kit-apply').first().scrollIntoViewIfNeeded();
    await page.locator('#kits .kit-apply').first().click();
    const hopAnim = await page.evaluate(() => getComputedStyle(document.querySelector('.section-peek-kits .section-peek')!).animationName);
    expect(hopAnim, `${path || '/'} kit apply triggers hop`).toBe('hero-peek-hop');
  }

  // Use-cases page CTA horizon peek (EN & zh-TW) across desktop and phone widths.
  for (const path of ['use-cases/', 'zh-TW/use-cases/'] as const) {
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto(SITE_URL + path, { waitUntil: 'load' });
    await page.locator('.uc-cta').scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLImageElement>('.uc-cta .section-peek-img')].map((img) => ({
            src: img.getAttribute('src') ?? '',
            loaded: img.complete && img.naturalWidth > 0,
            loading: img.getAttribute('loading'),
          })),
        ),
      )
      .toEqual([
        { src: expect.stringMatching(/acp\/lead\.webp$/), loaded: true, loading: 'lazy' },
        { src: expect.stringMatching(/muse\/designer\.webp$/), loaded: true, loading: 'lazy' },
      ]);
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const check = await page.evaluate(() => {
        const cta = document.querySelector('.uc-cta')!.getBoundingClientRect();
        const horizon = document.querySelector('.uc-cta .section-peek-horizon')!.getBoundingClientRect();
        const group = document.querySelector('.uc-cta .section-peek-group')!.getBoundingClientRect();
        return {
          ctaWithinViewport: cta.left >= -1 && cta.right <= window.innerWidth + 1,
          groupWithinViewport: group.left >= 0 && group.right <= window.innerWidth + 1,
          flushDelta: Math.abs(horizon.bottom - cta.top),
          tucksAtSeam: group.top < cta.top && group.bottom > cta.top,
        };
      });
      expect(check.ctaWithinViewport, `${path} @ ${width}px cta within viewport`).toBe(true);
      expect(check.groupWithinViewport, `${path} @ ${width}px peek within viewport`).toBe(true);
      expect(check.flushDelta, `${path} @ ${width}px flush`).toBeLessThanOrEqual(1.5);
      expect(check.tucksAtSeam, `${path} @ ${width}px tucks at seam`).toBe(true);
    }
  }
});

test('extended section peeking characters disable motion under prefers-reduced-motion: reduce', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto(SITE_URL + 'zh-TW/', { waitUntil: 'load' });
  await page.locator('#kits .kit-apply').first().scrollIntoViewIfNeeded();
  await page.locator('#kits .kit-apply').first().click();
  const state = await page.evaluate(() => {
    const peek = getComputedStyle(document.querySelector('.section-peek-kits .section-peek')!);
    const group = getComputedStyle(document.querySelector('.section-peek-kits .section-peek-group')!);
    const img = getComputedStyle(document.querySelector('.section-peek-kits .section-peek-img')!);
    return {
      peekAnim: peek.animationName,
      groupTransitionMs: parseFloat(group.transitionDuration) * 1000,
      opacity: img.opacity,
    };
  });
  expect(state.peekAnim).toBe('none');
  expect(state.groupTransitionMs).toBeLessThanOrEqual(0.02);
  expect(state.opacity).toBe('1');
});
