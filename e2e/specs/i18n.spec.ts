import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { countPages, finishedReply, homePage, proposedTeam } from '../support/app';

test.describe('in Traditional Chinese', () => {
  test.use({ lang: 'zh-TW' });

  test('the app, its templates and the lead agent’s card are in Chinese; the agents get English prompts', async ({ page, relay }) => {
    await expect(page.getByRole('heading', { name: '把任務交給一支 AI 團隊' })).toBeVisible();
    await page.getByRole('button', { name: '新對話' }).first().click();
    await expect(page.getByRole('heading', { name: '新對話' })).toBeVisible();
    await page.getByRole('link', { name: '更換首席成員 →' }).click();
    await expect(page.locator('#settings-lead').getByRole('heading', { name: /首席成員/ })).toBeVisible();
    await expect(page.getByRole('navigation', { name: '設定分類' }).getByRole('link', { name: '成員', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // Team templates live under 設定 → 團隊, in Traditional Chinese.
    await page.getByRole('navigation', { name: '設定分類' }).getByRole('link', { name: '團隊', exact: true }).click();
    await expect(page.locator('#settings-templates .preset-card', { hasText: '三方辯論' })).toBeVisible();
    await page.getByRole('link', { name: '返回新對話草稿' }).click();
    // Folder and confirmation wait under 更多設定 (templates are only in Settings → 團隊).
    await page.locator('.chat-options > summary').filter({ hasText: '更多設定' }).click();
    await expect(page.locator('.template-library')).toHaveCount(0);
    // Lead review, ticked in every new chat, is not what this test is about.
    await expect(page.getByRole('checkbox', { name: '團隊回答後，請首席成員審閱回覆' })).not.toBeChecked();
    // The team waits to be confirmed (a first new chat answers right away).
    await page.getByRole('radio', { name: '等我確認團隊' }).check();

    const submit = page.getByRole('button', { name: '送出問題' });
    await expect(submit).toBeDisabled();
    await page.getByRole('textbox', { name: '想請團隊幫你做什麼？' }).fill('這個專案在做什麼？');
    await submit.click();
    const plan = await proposedTeam(page);
    await expect(plan).toContainText('自訂團隊「E2E team」');
    await plan.getByRole('button', { name: '確認團隊' }).click();
    await expect(await finishedReply(page, 'Claude')).toContainText('You said: “這個專案在做什麼？”.');

    // The prompts stay in English whatever the UI language (AGENTS.md, "Prompts and languages").
    const prompts = relay.fakeLog().filter((e) => e.prompt);
    expect(prompts.some((e) => e.prompt!.includes("Roundtable: it's your turn, @Claude."))).toBe(true);
  });
});

test.describe("the page's words", () => {
  /** The languages whose words the page has fetched, in order (`src/web/locales/*.ts`, one file each). */
  const fetchedLanguages = (page: Page) => {
    const fetched: string[] = [];
    page.on('request', (r) => {
      const lang = /\/assets\/(en|zh-TW)-[^/]*\.js$/.exec(new URL(r.url()).pathname)?.[1];
      if (lang) fetched.push(lang);
    });
    return fetched;
  };
  const languages = (page: Page, name: string) => page.getByRole('radiogroup', { name, exact: true });
  const openSettings = (page: Page) => page.evaluate(() => (location.hash = '#/settings/language'));

  test("only the language shown is fetched, with the page's own files; the other once it is chosen", async ({ page }) => {
    const fetched = fetchedLanguages(page);
    await page.reload();
    await expect(homePage(page)).toBeVisible();
    // Asked for by the page's head (vite.config.ts, languagePreload), not only once its script runs.
    await expect(page.locator('head link[rel="modulepreload"][href*="/assets/en-"]')).toHaveCount(1);
    await expect(page.locator('head link[rel="modulepreload"][href*="/assets/zh-TW-"]')).toHaveCount(0);
    expect(fetched).toEqual(['en']);

    await openSettings(page);
    await languages(page, 'Language').getByRole('radio', { name: '繁體中文' }).click();
    await expect(page.getByRole('heading', { name: '設定', exact: true, level: 1 })).toBeVisible();
    expect(fetched).toEqual(['en', 'zh-TW']);
    await page.reload();
    await expect(page.getByRole('heading', { name: '設定', exact: true, level: 1 })).toBeVisible();
    await expect(page.locator('head link[rel="modulepreload"][href*="/assets/zh-TW-"]')).toHaveCount(1);
    expect(fetched).toEqual(['en', 'zh-TW', 'zh-TW']);
  });

  test('a language chosen whose words cannot be loaded: the page reloads once for them, then says so and stays as it was', async ({
    page,
  }) => {
    await page.route('**/assets/zh-TW-*.js', (route) => route.fulfill({ status: 404, body: '' }));
    await openSettings(page);
    const pages = await countPages(page);
    const chinese = languages(page, 'Language').getByRole('radio', { name: '繁體中文' });
    await chinese.click();
    await expect.poll(pages).toBe(1);
    // Missing again so soon after: no reload this time.
    await chinese.click();
    await expect(page.getByRole('alert').filter({ hasText: 'Could not load 繁體中文. Reload the page to try again.' })).toBeVisible();
    await expect(languages(page, 'Language').getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'true');
    expect(await pages()).toBe(1);

    await page.unroute('**/assets/zh-TW-*.js');
    await page.reload();
    await chinese.click();
    await expect(languages(page, '介面語言').getByRole('radio', { name: '繁體中文' })).toHaveAttribute('aria-checked', 'true');
  });
});

test.describe("the desktop app's menus", () => {
  /** What the page tells the desktop app of its language (`PUT /api/desktop/lang`), and the server's answers. */
  const toldLanguages = (page: Page) => {
    const told: { lang: unknown; status: number }[] = [];
    page.on('response', (r) => {
      if (r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/desktop/lang') {
        told.push({ lang: (r.request().postDataJSON() as { lang?: unknown }).lang, status: r.status() });
      }
    });
    return told;
  };
  const languages = (page: Page, name: string) => page.getByRole('radiogroup', { name, exact: true });

  test.describe("in the app's own window", () => {
    // Electron names itself in the user agent, as in the app's window (src/web/update.ts, isAppWindow).
    // Signed in here, so that the page's first load is the one heard.
    test.use({
      signIn: false,
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HarnessRelay/2026.11.17 Chrome/142.0.0.0 Electron/39.2.0 Safari/537.36',
    });

    test('the page tells the app the language it shows, as it opens and at each pick', async ({ page, relay }) => {
      const told = toldLanguages(page);
      await page.goto(`${relay.base}/#code=${await relay.newSignInCode()}`);
      await expect(homePage(page)).toBeVisible();
      await expect.poll(() => told).toEqual([{ lang: 'en', status: 200 }]);

      await page.evaluate(() => (location.hash = '#/settings/language'));
      await languages(page, 'Language').getByRole('radio', { name: '繁體中文' }).click();
      await expect(page.getByRole('heading', { name: '設定', exact: true, level: 1 })).toBeVisible();
      await expect
        .poll(() => told)
        .toEqual([
          { lang: 'en', status: 200 },
          { lang: 'zh-TW', status: 200 },
        ]);
      await languages(page, '介面語言').getByRole('radio', { name: 'English' }).click();
      await expect.poll(() => told.map((t) => t.lang)).toEqual(['en', 'zh-TW', 'en']);
    });
  });

  test('another browser, such as a phone’s, never tells the app', async ({ page }) => {
    // Requests as they are sent, not their answers: one still on its way counts too.
    const told: unknown[] = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/desktop/lang') told.push(r.postDataJSON());
    });
    await page.reload();
    await expect(homePage(page)).toBeVisible();
    await page.evaluate(() => (location.hash = '#/settings/language'));
    await languages(page, 'Language').getByRole('radio', { name: '繁體中文' }).click();
    await expect(page.getByRole('heading', { name: '設定', exact: true, level: 1 })).toBeVisible();
    // The page's next poll for the conversations (every 3 s) is sent after the pick's effect ran: a
    // request telling the app would have been sent before it.
    await page.waitForRequest((r) => new URL(r.url()).pathname === '/api/conversations');
    expect(told).toEqual([]);
  });
});

test.describe("the page's own words, missing from its first load", () => {
  // The tab's first page: one that had them before could take them from its memory cache, which
  // Playwright's WebKit does not route, and get them after all.
  test.use({ signIn: false });

  test('a page whose own words cannot be loaded reloads once for them, then says so in both languages', async ({ page, relay }) => {
    await page.route('**/assets/en-*.js', (route) => route.fulfill({ status: 404, body: '' }));
    const pages = await countPages(page);
    await page.goto(`${relay.base}/#code=${await relay.newSignInCode()}`);
    const note = page.getByRole('alert');
    await expect(note).toHaveText(/Harness Relay 無法載入這個頁面。Harness Relay could not load this page\./);
    // The page asked for, then the one it reloaded for its words.
    expect(await pages()).toBe(2);

    // Once they are there, the button brings the page back, signing the browser in with the link's code.
    await page.unroute('**/assets/en-*.js');
    await note.getByRole('button', { name: '重新載入 · Reload' }).click();
    await expect(homePage(page)).toBeVisible();
  });
});

test.describe('signing in, in Chinese', () => {
  test.use({ lang: 'zh-TW', signIn: false });

  test("the sign-in page and the server's own messages follow the language", async ({ page, relay }) => {
    await page.goto(relay.base);
    await expect(page.getByRole('heading', { name: '在這台裝置繼續' })).toBeVisible();
    await page.getByLabel('貼上連結或代碼').fill('AAAA-BBBB');
    const answer = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/login');
    await page.getByRole('button', { name: '繼續', exact: true }).click();
    // The server answers in the page's language; the page says it in its own words, without 代碼過期.
    expect(((await (await answer).json()) as { error?: string }).error).toBe('代碼錯誤或已過期。');
    await expect(page.getByRole('alert')).toHaveText(
      '這個連結已經用過或過期了。回到電腦上的 Harness Relay，再取一次連結。每個連結只能用一次。',
    );
  });
});
