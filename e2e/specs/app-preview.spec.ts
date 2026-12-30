import type { Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../fixtures';
import {
  chooseChatAction,
  openChatActions,
  composer,
  finishedReply,
  inLineTolerance,
  openTeamChat,
  previewControls,
  replies,
  send,
  wordsRoom,
} from '../support/app';
import { DEV_WEB_DIR } from '../support/paths';
import { en } from '../../src/web/locales/en';
import { zhTW } from '../../src/web/locales/zh-TW';
import type { VoiceStatus } from '../../src/shared/types';
import { withClis } from '../support/clis';
import { syntheticMicrophone } from '../support/voice';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

test('Files previews a static site, rebuilds edits, stops it and copies errors to an editable draft', async ({ page, relay }) => {
  const site = join(relay.workDir, 'site');
  mkdirSync(site);
  const html = (title: string) =>
    `<!doctype html><title>${title}</title><h1>${title}</h1><input aria-label="Try typing"><button>Test error</button><script type="module" src="./app.js"></script>`;
  writeFileSync(join(site, 'index.html'), html('First version'));
  writeFileSync(join(site, 'app.js'), "document.querySelector('button').onclick = () => { throw new Error('Button error'); }");
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  await composer(page).fill('My draft');
  await chooseChatAction(page, 'Files');
  const files = page.getByRole('dialog', { name: 'Files' });
  const dockerRequests: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/apps/docker/install')) dockerRequests.push(r.method());
  });
  await files.getByRole('button', { name: 'site', exact: true }).click();
  await files.getByRole('button', { name: 'Preview this folder' }).click();

  const panel = page.getByLabel('App preview', { exact: true });
  await previewControls(panel);
  await expect(panel).toContainText(site);
  await expect(panel.getByRole('combobox')).toHaveCount(0);
  const frame = panel.frameLocator('iframe');
  await expect(frame.getByRole('heading')).toHaveText('First version');
  // Its page open: the toolbar (Point & ask, Refresh, Open in new window, Publish), and the steps gone.
  await expect(panel.locator('.app-preview-toolbar').getByRole('button')).toHaveText([
    'Point & ask',
    'Refresh',
    'Open in new window',
    'Publish',
  ]);
  await expect(panel.locator('.preview-steps')).toHaveCount(0);
  const element = panel.locator('iframe');
  await expect(element).toHaveAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin');
  await expect(element).toHaveAttribute('referrerpolicy', 'no-referrer');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('dialog', { name: 'App preview' })).toBeFocused();
  await panel.getByRole('button', { name: 'Stop preview' }).focus();
  await page.keyboard.press('Tab');
  await expect(frame.getByRole('textbox', { name: 'Try typing' })).toBeFocused();
  await frame.getByRole('button', { name: 'Test error' }).click();
  await expect(panel.getByRole('log')).toContainText('Button error');
  writeFileSync(join(site, 'index.html'), html('Rebuilt version'));
  await panel.getByRole('button', { name: 'Rebuild preview' }).click();
  await expect(frame.getByRole('heading')).toHaveText('Rebuilt version');
  await frame.getByRole('button', { name: 'Test error' }).click();
  await expect(panel.getByRole('log')).toContainText('Button error');
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByRole('button', { name: 'Add errors to message' }).click();
  await expect(composer(page)).toHaveValue(/Button error[\s\S]*My draft/);
  await expect(composer(page)).toBeFocused();
  await page.getByRole('button', { name: 'Return to preview' }).click();
  await expect(frame.getByRole('heading')).toHaveText('Rebuilt version');
  await panel.getByRole('button', { name: 'Stop preview' }).click();
  await expect(element).toHaveCount(0);
  await expect(page.locator('.msg-user')).toHaveCount(0);
  expect(dockerRequests).toEqual([]);
});

for (const lang of ['en', 'zh-TW'] as const)
  test.describe(lang, () => {
    test.use({ lang });
    test(`"The preview is open." sits in the middle of its line, between the summary row's line and the page (${lang})`, async ({
      page,
      relay,
    }) => {
      const t = lang === 'en' ? en : zhTW;
      mkdirSync(join(relay.workDir, 'site'));
      writeFileSync(join(relay.workDir, 'site', 'index.html'), '<!doctype html><h1>Opened</h1>');
      // The line shows for two seconds: the page's clock held, it stays.
      await page.clock.install();
      await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
      await chooseChatAction(page, t.chat.files);
      const files = page.getByRole('dialog', { name: t.chat.files });
      await files.getByRole('button', { name: 'site', exact: true }).click();
      await files.getByRole('button', { name: t.appPreview.openFolder }).click();
      const line = page.locator('.app-preview-opened');
      await expect(line).toHaveText(t.appPreview.opened);
      // From the summary row's line to the page's, nothing else: the line is that whole room.
      const edges = await line.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const row = el.closest('.app-preview')!.querySelector('iframe')!.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, page: row.top, margins: getComputedStyle(el).margin };
      });
      expect(Math.abs(edges.bottom - edges.page)).toBeLessThanOrEqual(0.5);
      expect(edges.margins).toBe('0px');
      const { above, below } = await wordsRoom(line);
      expect(above, 'room over the words').toBeGreaterThan(8);
      expect(Math.abs(above - below), `${above} over, ${below} under its words`).toBeLessThanOrEqual(inLineTolerance());
    });
  });

test.describe("in the desktop app's window", () => {
  // Electron names itself in the user agent, as in the app's window (src/web/update.ts, isAppWindow).
  test.use({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HarnessRelay/2026.11.23 Chrome/142.0.0.0 Electron/39.2.0 Safari/537.36',
  });

  test('Open in new window hands the default browser the page’s address itself, with no blank page first, and it opens the page there', async ({
    page,
    relay,
    browser,
  }) => {
    mkdirSync(join(relay.workDir, 'site'));
    writeFileSync(join(relay.workDir, 'site', 'index.html'), '<!doctype html><h1>In the default browser</h1>');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    // The app's window refuses a blank page and opens a page off the server in the default browser, so
    // window.open() answers null there whatever it opened (desktop/src/lifecycle.ts, guardContents).
    await page.evaluate(() => {
      const opened: string[][] = [];
      Object.assign(window, { relayOpened: opened });
      window.open = (...args: unknown[]) => (opened.push(args.map(String)), null);
    });
    const opened = () => page.evaluate(() => (window as unknown as { relayOpened: string[][] }).relayOpened);
    await chooseChatAction(page, 'Files');
    const files = page.getByRole('dialog', { name: 'Files' });
    await files.getByRole('button', { name: 'site', exact: true }).click();
    await files.getByRole('button', { name: 'Preview this folder' }).click();
    const panel = page.getByLabel('App preview', { exact: true });
    await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('In the default browser');
    const button = panel.getByRole('button', { name: 'Open in new window' });
    await expect(button).toHaveAttribute('title', 'Open the page in a new tab of your default browser, the whole window for it');
    await button.click();
    await expect.poll(opened).toHaveLength(1);
    const [[url, target, features]] = (await opened()) as [[string, string, string]];
    expect(new URL(url).pathname).toMatch(/^\/\.relay-preview\/open\/[0-9a-f]{64}$/);
    expect([target, features]).toEqual(['_blank', 'noopener,noreferrer']);
    // No blocked popup said: the null was the app's.
    await expect(panel.getByRole('alert')).toHaveCount(0);
    // The default browser has no sign-in of Relay's: the single-use address alone opens the page there.
    const elsewhere = await browser.newContext();
    try {
      const tab = await elsewhere.newPage();
      await tab.goto(url);
      await expect(tab.getByRole('heading')).toHaveText('In the default browser');
    } finally {
      await elsewhere.close();
    }
  });
});

test('a page at the top of a working directory too large to copy whole opens with the files it names, and says so', async ({
  page,
  relay,
}) => {
  mkdirSync(join(relay.workDir, 'many'));
  for (let i = 0; i < 4097; i++) writeFileSync(join(relay.workDir, 'many', `n${i}.txt`), '');
  writeFileSync(
    join(relay.workDir, 'index.html'),
    '<!doctype html><title>Top</title><link rel="stylesheet" href="style.css"><h1>Top page</h1>',
  );
  writeFileSync(join(relay.workDir, 'style.css'), 'h1 { color: rgb(255, 0, 0) }');
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  await chooseChatAction(page, 'Files');
  await page.getByRole('dialog', { name: 'Files' }).getByRole('button', { name: 'Preview this folder' }).click();
  const panel = page.getByLabel('App preview', { exact: true });
  const heading = panel.frameLocator('iframe').getByRole('heading');
  await expect(heading).toHaveText('Top page');
  await expect(heading).toHaveCSS('color', 'rgb(255, 0, 0)'); // its stylesheet came along
  await expect(panel.locator('.app-preview-partial')).toHaveText(
    'This folder could not be copied whole (too large, or a folder in it unreadable), so the preview has only the page and the files it names: an address a script puts together may not load.',
  );
});

test('a reply opens the author’s own file in parallel and the preview fits a phone', async ({ page, relay }) => {
  await openTeamChat(
    page,
    relay,
    [
      { name: 'Claude', provider: 'claude' },
      { name: 'Codex', provider: 'codex' },
    ],
    {
      permission: 'edit',
      mode: 'parallel',
    },
  );
  // On a phone the panel would cover the chat: the page the team made does not open by itself.
  await page.setViewportSize({ width: 320, height: 568 });
  await send(page, 'Make a page.\n[page](site/index.html) e2e:write=site/index.html');
  const claude = await finishedReply(page, 'Claude');
  const codex = await finishedReply(page, 'Codex');
  await expect(page.locator('.preview-ready')).toBeVisible();
  await expect(page.getByLabel('App preview', { exact: true })).toHaveCount(0);
  for (const [author, reply] of [
    ['Claude', claude],
    ['Codex', codex],
  ] as const) {
    await expect(reply.getByRole('link', { name: 'page' })).toHaveAttribute('download', 'index.html');
    await reply.getByRole('button', { name: 'Preview app' }).click();
    const panel = page.getByRole('dialog', { name: 'App preview' });
    await expect(panel).toContainText('@' + author);
    const content = panel.frameLocator('iframe').locator('body');
    await expect(content).toContainText('Written by ' + author);
    expect(await content.evaluate(() => window.innerWidth)).toBe(await panel.evaluate((el) => el.clientWidth));
    await expect(panel.locator('.app-preview-publish')).toBeVisible();
    expect((await panel.boundingBox())!.width).toBeLessThanOrEqual(320);
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(panel.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
    await panel.getByRole('button', { name: 'Close' }).click();
  }
});

test.describe('the app the team made', () => {
  test('a page the team writes opens by itself, folds its controls, and the card and the header bring it back', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    const actions = await openChatActions(page);
    const toggle = actions.getByRole('button', { name: 'Preview', exact: true });
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveAttribute('title', 'Nothing to preview yet: this works once the team makes a page or an app');
    await send(page, 'Make a page e2e:write=site/index.html');
    await finishedReply(page, 'Claude');
    // Opened and started by itself: a page runs offline. The message box keeps the focus.
    const panel = page.getByLabel('App preview', { exact: true });
    await expect(panel.frameLocator('iframe').locator('body')).toContainText('Written by Claude');
    await expect(composer(page)).toBeFocused();
    await openChatActions(page);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await panel.frameLocator('iframe').locator('body').click();
    await expect(actions).toBeHidden();
    // While it runs, what it runs from and its buttons are folded into one row.
    const summary = panel.locator('.app-preview-summary');
    await expect(summary).toHaveText('site · @Claude');
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(panel.getByRole('button', { name: 'Stop preview' })).toHaveCount(0);
    await summary.click();
    await expect(panel.getByRole('button', { name: 'Stop preview' })).toBeVisible();
    await expect(panel).toContainText(join(relay.workDir, 'site'));
    await summary.click();
    await expect(panel.getByRole('button', { name: 'Stop preview' })).toHaveCount(0);
    // Once the team has answered, a card offers it.
    const card = page.getByRole('region', { name: 'The app is ready to preview' });
    await expect(card).toContainText('site/index.html · @Claude');
    // Open in new window, in the row under the title: the page alone in a tab of its own, cut off from this one, and its own reload works.
    // In a browser, a blank tab opened on the click itself, before the server gives the address (one opened
    // after it is a blocked pop-up in Safari): window.open() is watched, and still opens the tab.
    const newTab = panel.getByRole('button', { name: 'Open in new window' });
    await expect(newTab).toHaveAttribute('title', 'Open the page in a new tab, the whole window for it');
    await page.evaluate(() => {
      const open = window.open.bind(window);
      const calls: unknown[][] = [];
      Object.assign(window, { relayOpened: calls });
      window.open = (...args: Parameters<typeof window.open>) => (calls.push(args), open(...args));
    });
    const [tab] = await Promise.all([page.context().waitForEvent('page'), newTab.click()]);
    await expect(tab.locator('body')).toContainText('Written by Claude');
    const calls = await page.evaluate(() => (window as unknown as { relayOpened: unknown[][] }).relayOpened);
    expect(calls.map((args) => args.slice(0, 2))).toEqual([['', '_blank']]);
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    await tab.reload();
    await expect(tab.locator('body')).toContainText('Written by Claude');
    await tab.close();
    // The header's button hides it without stopping it: shown again, it is the same run.
    const src = await panel.locator('iframe').getAttribute('src');
    await chooseChatAction(page, 'Preview');
    await expect(panel).toBeHidden();
    await expect(page.locator('.chat')).not.toHaveClass(/previewing/);
    await openChatActions(page);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await chooseChatAction(page, 'Preview');
    await expect(panel).toBeVisible();
    await expect(panel.locator('iframe')).toHaveAttribute('src', src!);
    // Closed, it stops; the card starts it again.
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect(panel).toHaveCount(0);
    await card.getByRole('button', { name: 'Preview app' }).click();
    await expect(panel.frameLocator('iframe').locator('body')).toContainText('Written by Claude');
    // What the conversation held when it was opened does not open by itself; the header's button opens it.
    await page.reload();
    await expect(composer(page)).toBeVisible();
    await expect(card).toBeVisible();
    await expect(panel).toHaveCount(0);
    await chooseChatAction(page, 'Preview');
    await expect(panel.frameLocator('iframe').locator('body')).toContainText('Written by Claude');
    // The next question puts the card away until the team has answered it.
    await send(page, 'Thanks');
    await expect(replies(page, 'Claude')).toHaveCount(2);
    await finishedReply(page, 'Claude');
    await expect(card).toHaveCount(0);
  });

  test('an app opens by itself once, and never over another preview', async ({ page, relay }) => {
    mkdirSync(join(relay.workDir, 'site'));
    writeFileSync(join(relay.workDir, 'site', 'index.html'), '<!doctype html><h1>Mine</h1>');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    const panel = page.getByLabel('App preview', { exact: true });
    // A preview the user opened stays: the page the team writes waits in the card.
    await chooseChatAction(page, 'Files');
    const files = page.getByRole('dialog', { name: 'Files' });
    await files.getByRole('button', { name: 'site', exact: true }).click();
    await files.getByRole('button', { name: 'Preview this folder' }).click();
    await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Mine');
    await send(page, 'Make a page e2e:write=app/index.html');
    await finishedReply(page, 'Claude');
    await expect(page.getByRole('region', { name: 'The app is ready to preview' })).toContainText('app/index.html');
    await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Mine');
    await panel.getByRole('button', { name: 'Close' }).click();
    // Another app opens by itself; closed, it does not open again when the next turn changes it.
    await send(page, 'Make another e2e:write=other/index.html');
    await expect(replies(page, 'Claude')).toHaveCount(2);
    await finishedReply(page, 'Claude');
    await expect(panel.frameLocator('iframe').locator('body')).toContainText('Written by Claude');
    await expect(panel.locator('.app-preview-summary')).toHaveText('other · @Claude');
    await panel.getByRole('button', { name: 'Close' }).click();
    // (Another page in it: the same text written again would change nothing.)
    await send(page, 'Change it e2e:write=other/about.html');
    await expect(replies(page, 'Claude')).toHaveCount(3);
    await finishedReply(page, 'Claude');
    await expect(page.getByRole('region', { name: 'The app is ready to preview' })).toContainText('other/about.html');
    await expect(panel).toHaveCount(0);
  });

  test('a Dockerfile the team writes opens by itself but waits for Start preview below full access', async ({ page, relay }) => {
    const docker: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/api/apps/docker/install') || (r.method() === 'POST' && r.url().endsWith('/preview'))) docker.push(r.url());
    });
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    await send(page, 'Package it e2e:write=api/Dockerfile');
    await finishedReply(page, 'Claude');
    const panel = page.getByLabel('App preview', { exact: true });
    await expect(panel).toContainText('Its build runs the project’s Dockerfile or compose file, which can reach the network');
    await expect(panel).toContainText(join(relay.workDir, 'api'));
    await expect(panel.getByRole('button', { name: 'Start preview' })).toBeEnabled();
    await expect(panel.locator('.app-preview-summary')).toHaveCount(0);
    // Nothing was built, nor Docker even asked about.
    expect(docker).toEqual([]);
  });

  test('an app the team made that cannot run in a preview says why, and asks its author to fix it', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    await send(page, 'Make a snake game e2e:write=snake/main.py');
    await finishedReply(page, 'Claude');
    const card = page.getByRole('region', { name: "The app can't be previewed yet" });
    await expect(card).toContainText('The app in snake cannot be previewed yet: It has no Dockerfile');
    await expect(page.getByLabel('App preview', { exact: true })).toHaveCount(0);
    await expect(page.locator('.chat-head .preview-head-button')).toBeDisabled();
    await card.getByRole('button', { name: 'Ask @Claude to fix it' }).click();
    await expect(composer(page)).toHaveValue(/^@Claude The app in snake cannot be previewed yet: .* Give it a Dockerfile/);
    // Sent: the card has done its part.
    await composer(page).press('Enter');
    await expect(card).toHaveCount(0);
  });

  test('the divider between the chat and the preview drags, moves with the arrow keys and is remembered', async ({ page, relay }) => {
    mkdirSync(join(relay.workDir, 'site'));
    writeFileSync(join(relay.workDir, 'site', 'index.html'), '<!doctype html><h1>Wide</h1>');
    await page.setViewportSize({ width: 1400, height: 900 });
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await relay.api(`/api/conversations/${id}/schedule`, {
      method: 'PUT',
      body: { text: 'Daily check', repeat: { kind: 'daily', time: '08:00' }, approvals: 'deny', missed: 'skip', enabled: true },
    });
    const panel = page.getByLabel('App preview', { exact: true });
    const open = async () => {
      await chooseChatAction(page, 'Files');
      const files = page.getByRole('dialog', { name: 'Files' });
      await files.getByRole('button', { name: 'site', exact: true }).click();
      await files.getByRole('button', { name: 'Preview this folder' }).click();
      await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Wide');
    };
    await open();
    const width = async () => (await panel.boundingBox())!.width;
    const main = (await page.locator('.main').boundingBox())!;
    const initial = await width();
    expect(Math.abs(initial - Math.min(main.width * 0.43, 760))).toBeLessThan(2);
    const divider = page.getByRole('separator', { name: 'Resize the preview' });
    const drag = async (dx: number) => {
      const box = (await divider.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 400);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + dx / 2, box.y + 400, { steps: 4 });
      await page.mouse.move(box.x + box.width / 2 + dx, box.y + 400, { steps: 4 });
      await page.mouse.up();
    };
    // To the right, over the page in its frame, which must not take the pointer: narrower.
    await drag(120);
    const narrower = await width();
    expect(Math.abs(narrower - (initial - 120))).toBeLessThan(3);
    // The chat gives way to the panel exactly.
    const chat = (await page.locator('.chat').boundingBox())!;
    expect(Math.abs(chat.x + chat.width - (main.x + main.width - narrower))).toBeLessThan(2);
    // The arrow keys: left widens.
    await divider.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(width).toBeCloseTo(narrower + 32, 0);
    // Drag past the 360px limit, releasing inside the window so the divider gets pointerup.
    await drag(-main.width / 2);
    await expect.poll(width).toBeCloseTo(main.width - 360, 0);
    await expect(page.locator('.schedule-badge')).toBeVisible();
    const actions = await openChatActions(page);
    await expect(actions.getByRole('button', { name: 'Pin', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await drag(400);
    const kept = await width();
    // Remembered on this browser.
    await page.reload();
    await open();
    expect(Math.abs((await width()) - kept)).toBeLessThan(2);
    // A double-click puts the default width back.
    await divider.dblclick();
    await expect.poll(width).toBeCloseTo(initial, 0);
  });
});

test('an interactive view expanded beside the chat takes the preview’s width: the chat gives way to it, its divider drags it as far, and on a narrow screen it is a dialog', async ({
  page,
  relay,
}) => {
  // Wide enough that the chat's 360 pixels leave the panel more than half the window, past the 55vw the
  // interactive view once stopped at while the chat gave way all the same.
  await page.setViewportSize({ width: 1600, height: 900 });
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  await send(page, 'Draw it e2e:canvas');
  const expand = async () => {
    const reply = await finishedReply(page, 'Claude');
    await reply.getByRole('region', { name: 'Fake canvas' }).getByRole('button', { name: 'Expand to panel' }).click();
    await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Fake canvas');
  };
  // The panel, not the reply's card of the same name.
  const panel = page.locator('aside[aria-label="Fake canvas"]');
  await expand();
  await expect(page.getByRole('region', { name: 'Fake canvas' }).and(panel)).toBeVisible();
  const main = (await page.locator('.main').boundingBox())!;
  const box = async () => (await panel.boundingBox())!;
  const width = async () => (await box()).width;
  // The panel and the chat meet: no gap between them, nothing under the panel.
  const meets = async () => {
    const chat = (await page.locator('.chat').boundingBox())!;
    return Math.round(chat.x + chat.width - (await box()).x);
  };
  // The preview's own default width.
  const initial = await width();
  expect(Math.abs(initial - Math.min(main.width * 0.43, 760))).toBeLessThan(2);
  expect(Math.abs(await meets())).toBeLessThan(2);
  const divider = page.getByRole('separator', { name: 'Resize the preview' });
  // Along the message box's line: no frame on the way there (WebKit hands a sandboxed frame the moves
  // over it, the reply card's included, which then selects its text instead).
  const drag = async (dx: number) => {
    const handle = (await divider.boundingBox())!;
    const box = (await composer(page).boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(handle.x + handle.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + dx / 2, y, { steps: 4 });
    await page.mouse.move(handle.x + handle.width / 2 + dx, y, { steps: 4 });
    await page.mouse.up();
  };
  // Dragged past the chat's 360 pixels: the panel takes all the rest, more than 55vw, and the divider
  // stays on its edge.
  await drag(-main.width / 2);
  await expect.poll(width).toBeCloseTo(main.width - 360, 0);
  expect(main.width - 360).toBeGreaterThan(1600 * 0.55 + 20);
  expect(Math.abs(await meets())).toBeLessThan(2);
  const edge = (await divider.boundingBox())!;
  expect(Math.abs(edge.x + edge.width / 2 - (await box()).x)).toBeLessThan(3);
  // Back to the right, from where the divider now is: narrower by as much, the chat following.
  await drag(300);
  await expect.poll(async () => Math.abs((await width()) - (main.width - 360 - 300))).toBeLessThan(3);
  expect(Math.abs(await meets())).toBeLessThan(2);
  // The arrow keys: left widens.
  const dragged = await width();
  await divider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(width).toBeCloseTo(dragged + 32, 0);
  expect(Math.abs(await meets())).toBeLessThan(2);
  // The width is the one this browser keeps for the panels beside the chat: still so after a reload.
  const kept = await width();
  await page.reload();
  await expand();
  expect(Math.abs((await width()) - kept)).toBeLessThan(2);
  expect(Math.abs(await meets())).toBeLessThan(2);
  // A double-click puts the default width back.
  await divider.dblclick();
  await expect.poll(width).toBeCloseTo(initial, 0);
  // Below 1100 pixels it takes the whole window, as the preview does, the chat behind it: a dialog with
  // no divider, which Escape closes.
  await page.setViewportSize({ width: 800, height: 900 });
  const dialog = page.getByRole('dialog', { name: 'Fake canvas' });
  await expect(dialog).toBeVisible();
  await expect.poll(async () => JSON.stringify(await box())).toBe(JSON.stringify({ x: 0, y: 0, width: 800, height: 900 }));
  await expect(divider).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('the artifact side panel supports Preview/Code, version history with auto-follow, SVG switching, header reopen, and runtime error feedback', async ({
  page,
  relay,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);

  // 1. First canvas auto-opens in the side panel on a wide desktop screen.
  await send(page, 'Draw v1 e2e:canvas');
  await finishedReply(page, 'Claude');
  const panel = page.locator('aside.ui-widget-panel');
  await expect(panel).toBeVisible();
  await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Fake canvas');

  // Toggle Preview -> Code (syntax highlighted CodeView) -> Preview.
  await panel.getByRole('radio', { name: 'View code' }).click();
  await expect(panel.locator('.code-view')).toContainText('<h1>Fake canvas</h1>');
  await panel.getByRole('radio', { name: 'Preview' }).click();
  await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Fake canvas');

  // Switch responsive viewport widths (Tablet / Mobile / Fit) without moving the panel width.
  await panel.getByRole('radio', { name: 'Mobile' }).click();
  await expect(panel.locator('.ui-widget-stage.framed')).toBeVisible();
  await panel.getByRole('radio', { name: 'Fit' }).click();

  // 2. Second iteration of the same canvas auto-follows to v2 and offers v1/v2 navigation.
  await send(page, 'Update it e2e:canvas=v2');
  await finishedReply(page, 'Claude');
  await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Fake canvas v2');
  const versionSelect = panel.getByRole('combobox', { name: 'Select version' });
  await expect(versionSelect).toBeVisible();
  await panel.getByRole('button', { name: 'Previous version' }).click();
  await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Fake canvas');
  await panel.getByRole('button', { name: 'Next version' }).click();
  await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Fake canvas v2');

  // 3. Standalone SVG block renders safely as an image and joins the side-panel switcher.
  await send(page, 'Also draw an illustration e2e:svg');
  const svgReply = await finishedReply(page, 'Claude');
  await expect(svgReply.locator('.svg-block img')).toBeVisible();
  const switcher = panel.getByRole('combobox', { name: 'Switch interactive views and diagrams' });
  await expect(switcher).toBeVisible();
  await switcher.selectOption({ label: 'Fake badge' });
  await expect(panel.locator('.ui-widget-diagram-img')).toBeVisible();

  // Close panel and reopen from the chat header's Views button.
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
  await (await openChatActions(page)).locator('.artifacts-head-button').click();
  await expect(panel).toBeVisible();

  // 4. Runtime error inside a canvas is captured and Ask @Claude to fix fills the composer (never auto-sends).
  // WebKit masks synchronous ErrorEvent.message as "Script error." in opaque-origin srcdoc iframes; both report cleanly.
  await send(page, 'Try broken script e2e:canvas=err');
  await finishedReply(page, 'Claude');
  await switcher.selectOption({ label: 'Broken canvas' });
  const alert = panel.getByRole('alert');
  await expect(alert).toContainText(/Fake canvas boom|Script error/);
  await alert.getByRole('button', { name: 'Ask @Claude to fix' }).click();
  await expect(composer(page)).toHaveValue(/@Claude[\s\S]*(?:Fake canvas boom|Script error)/);
});

test('users can manually edit an artifact live and select a region inside it to tag a team member', async ({ page, relay }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openTeamChat(
    page,
    relay,
    [
      { name: 'Claude', provider: 'claude' },
      { name: 'Codex', provider: 'codex' },
    ],
    { permission: 'edit' },
  );

  await send(page, '@Claude Draw v1 e2e:canvas');
  await finishedReply(page, 'Claude');
  const panel = page.locator('aside.ui-widget-panel');
  await expect(panel).toBeVisible();
  await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Fake canvas');

  // 1. Direct manual edit -> live preview updates -> reset restores original.
  await panel.getByRole('radio', { name: 'Edit' }).click();
  const editor = panel.getByRole('textbox', { name: 'Edit content' });
  await editor.fill('<!doctype html><h1 id="hero">Hand edited</h1><p>Custom text</p>');
  await expect(panel.locator('.ui-status-chip')).toHaveText('Edited');
  await panel.getByRole('button', { name: 'Apply & preview' }).click();
  await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Hand edited');

  // Hand off manual edit to @Codex via composer prefill.
  await panel.getByRole('radio', { name: 'Edit' }).click();
  await panel.getByRole('button', { name: '@Codex' }).click();
  await panel.getByRole('button', { name: 'Fill input box' }).click();
  await expect(composer(page)).toHaveValue(/@Codex[\s\S]*<artifact_edit[\s\S]*Hand edited/);

  // Reset restores original HTML.
  await panel.getByRole('button', { name: 'Reset' }).click();
  await panel.getByRole('button', { name: 'Apply & preview' }).click();
  await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Fake canvas');

  // 2. Pinpoint an element inside the HTML canvas, verify Reselect clears all selection boxes and no Fill input box button exists.
  await panel.getByRole('button', { name: 'Point & ask' }).click();
  await panel.frameLocator('iframe').getByRole('heading').click();
  const annotForm = panel.getByRole('form', { name: 'Select a region to ask a member a question or request a change' });
  await expect(annotForm).toBeVisible();
  await expect(annotForm).toContainText('h1');
  await expect(annotForm.locator('.ui-annotate-thumb')).toBeVisible();
  await expect(annotForm.locator('.mic-button')).toBeVisible();
  await expect(annotForm.getByRole('button', { name: 'Fill input box' })).toHaveCount(0);
  await expect(panel.frameLocator('iframe').locator('#__relay_annot_box')).toBeVisible();

  // Reselect clears both the annotation form and all highlight/selection boxes inside the iframe.
  await annotForm.getByRole('button', { name: 'Reselect' }).click();
  await expect(annotForm).toHaveCount(0);
  await expect(panel.frameLocator('iframe').locator('#__relay_annot_box')).toBeHidden();
  await expect(panel.frameLocator('iframe').locator('#__relay_annot_drag')).toBeHidden();

  // Re-select, tag @Codex, and send a request that yields v2 -> right panel auto-syncs to v2!
  await panel.frameLocator('iframe').getByRole('heading').click();
  await expect(annotForm).toBeVisible();
  await annotForm.getByRole('button', { name: '@Claude' }).click();
  await annotForm.getByRole('button', { name: '@Codex' }).click();
  await annotForm.getByRole('textbox').fill('Make this heading bold blue e2e:canvas=v2');
  await annotForm.getByRole('button', { name: 'Send' }).click();
  await expect(annotForm).toHaveCount(0);
  // The chat stream directly renders the Point & ask question paired with the selected-region screenshot card (not duplicated in .msg-attachments).
  const userMsg = page.locator('.msg-user').last();
  await expect(userMsg.locator('.msg-annotation')).toBeVisible();
  await expect(userMsg.locator('.msg-annotation-question')).toContainText('@Codex Make this heading bold blue');
  const shotImg = userMsg.locator('.msg-annotation-shot img');
  await expect(shotImg).toBeVisible();
  await expect.poll(() => shotImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await expect(userMsg.locator('.msg-attachments')).toHaveCount(0);
  // Codex receives the tagged annotation, replies with v2, and the right side panel advances to v2 / 2 in sync.
  const codexReply = await finishedReply(page, 'Codex');
  await expect(codexReply).toContainText('Make this heading bold blue');
  await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Fake canvas v2');
  await expect(panel.getByRole('combobox', { name: 'Select version' }).locator('option:checked')).toContainText('v2 / 2');
  await expect(panel.getByRole('button', { name: 'Next version' })).toBeDisabled();
});

function writeLockfile(folder: string) {
  writeFileSync(join(folder, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }));
}

test('a package link reports a missing lockfile before checking Docker and releases a canceled start', async ({ page, relay }) => {
  writeFileSync(join(relay.workDir, 'package.json'), JSON.stringify({ scripts: { start: 'node server.cjs' } }));
  let dockerChecks = 0;
  await page.route('**/api/apps/docker/install', (route) => {
    dockerChecks++;
    return route.fulfill({ json: { state: 'ready', available: true, canInstall: false } });
  });
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  await send(page, 'Check the project.\n[project](package.json)');
  const reply = await finishedReply(page, 'Claude');
  await reply.getByRole('button', { name: 'Preview app' }).click();
  const panel = page.getByLabel('App preview', { exact: true });
  // Which step did not finish, then Retry, and the reason under Details; Prepare marked on the steps.
  const failed = panel.getByRole('alert');
  await expect(failed).toContainText("Preparing didn't finish.");
  await expect(failed.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(failed.getByText('package-lock.json')).toBeHidden();
  await failed.getByText('Details', { exact: true }).click();
  await expect(failed.getByText(/package-lock\.json/)).toBeVisible();
  await expect(panel.locator('.preview-steps li.failed')).toHaveText('Prepare');
  expect(dockerChecks).toBe(0);
  expect(existsSync(join(relay.dataDir, 'preview-runtime-used'))).toBe(false);
  await expect(panel.locator('iframe')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Add errors to message' }).click();
  await expect(composer(page)).toHaveValue(/^@Claude /);
  await panel.getByRole('button', { name: 'Close' }).click();
  writeLockfile(relay.workDir);
  // This transport finishes after Close, as can happen if the response races a cancellation.
  // Check both the abort signal and the deletion of that late result, by its own session id.
  let started!: () => void;
  const starting = new Promise<void>((resolve) => (started = resolve));
  await page.exposeFunction('previewStartReceived', started);
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (typeof input === 'string' && input.endsWith('/preview') && init?.method === 'POST') {
        void (window as unknown as { previewStartReceived(): void }).previewStartReceived();
        return new Promise<Response>((resolve) => {
          init.signal!.addEventListener(
            'abort',
            () =>
              resolve(
                Response.json({
                  id: 'late-result',
                  origin: 'http://late.localhost',
                  url: 'http://late.localhost/',
                }),
              ),
            { once: true },
          );
        });
      }
      return original(input, init);
    };
  });
  await reply.getByRole('button', { name: 'Preview app' }).click();
  await starting;
  await previewControls(panel);
  await expect(panel.getByRole('button', { name: 'Stop preview' })).toBeVisible();
  const cleanup = page.waitForRequest((request) => request.url().endsWith('/preview/late-result') && request.method() === 'DELETE');
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
  await cleanup;
});

/** Only Docker and the container it would start are simulated. Relay resolves the selected files on disk. */
async function mockDocker(page: Page) {
  const docker = {
    state: 'missing' as 'missing' | 'unavailable' | 'ready',
    job: undefined as 'running' | 'failed' | 'success' | undefined,
    installs: 0,
    starts: [] as string[],
  };
  await page.route('**/api/apps/docker/install', async (route) => {
    if (route.request().method() === 'POST') {
      docker.installs++;
      docker.job = 'running';
    }
    await route.fulfill({
      json: {
        state: docker.state,
        available: docker.state === 'ready',
        canInstall: docker.state === 'missing' && docker.job !== 'running',
        detail: docker.state === 'unavailable' ? 'Local Linux container engine is stopped.' : undefined,
        job: docker.job && {
          state: docker.job,
          startedAt: 1,
          error: docker.job === 'failed' ? 'Installer failed' : undefined,
          log: docker.job === 'failed' ? 'The installer requires more disk space.' : '',
        },
      },
    });
  });
  const preview = new URL(page.url());
  preview.hostname = 'p-test.localhost';
  await page.route(preview.origin + '/app', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>App is running</h1>' }));
  await page.route('**/api/conversations/*/preview', async (route) => {
    docker.starts.push(route.request().postDataJSON().mode);
    await route.fulfill({ json: { id: 'docker-preview', origin: preview.origin, url: preview.origin + '/app' } });
  });
  await page.route('**/preview/docker-preview', (route) => route.fulfill({ json: { ok: true } }));
  return docker;
}

test.describe('Docker setup for previews', () => {
  // Opening a preview must start it once even when React's StrictMode repeats the initial effects.
  test.use({ serverEnv: { RELAY_WEB_DIR: DEV_WEB_DIR } });

  test('canceling a missing Docker prompt keeps the build on hold until a successful installation', async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'package.json'), JSON.stringify({ scripts: { build: 'node build.cjs' } }));
    writeLockfile(relay.workDir);
    const docker = await mockDocker(page);
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await chooseChatAction(page, 'Files');
    const files = page.getByRole('dialog', { name: 'Files' });
    await files.getByRole('button', { name: 'Preview this folder' }).click();

    const panel = page.getByLabel('App preview', { exact: true });
    const setup = page.getByRole('dialog', { name: 'Set up Docker' });
    await expect(setup.getByRole('button', { name: 'Install Docker' })).toBeVisible();
    await setup.getByRole('button', { name: 'Cancel' }).click();
    await expect(setup).toHaveCount(0);
    // Said in place, with the way to set it up beside it.
    await expect(panel.locator('.app-preview-docker')).toContainText('This preview needs Docker.');
    await expect(panel.getByRole('button', { name: 'Start preview' })).toBeDisabled();
    await expect(panel.locator('iframe')).toHaveCount(0);
    expect(docker.installs).toBe(0);
    expect(docker.starts).toEqual([]);

    await panel.getByRole('button', { name: 'Set up Docker' }).click();
    await setup.getByRole('button', { name: 'Install Docker' }).click();
    await expect.poll(() => docker.installs).toBe(1);
    expect(docker.starts).toEqual([]);
    docker.job = 'failed';
    await expect(setup.getByRole('alert')).toHaveText('Installer failed');
    await setup.getByText('Installation log', { exact: true }).click();
    await expect(setup.getByText('The installer requires more disk space.')).toBeVisible();
    await setup.getByRole('button', { name: 'Install Docker' }).click();
    await expect.poll(() => docker.installs).toBe(2);
    expect(docker.starts).toEqual([]);
    docker.state = 'ready';
    docker.job = 'success';
    await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('App is running');
    await expect(setup).toHaveCount(0);
    await previewControls(panel);
    await panel.getByRole('button', { name: 'Stop preview' }).click();
    await expect(panel.locator('iframe')).toHaveCount(0);
    expect(docker.starts).toEqual(['build']);
    expect(docker.installs).toBe(2);
  });

  test('an npm project the team makes opens by itself and waits for Docker without opening its setup', async ({ page, relay }) => {
    mkdirSync(join(relay.workDir, 'web'));
    writeFileSync(join(relay.workDir, 'web', 'package.json'), JSON.stringify({ scripts: { build: 'node build.cjs' } }));
    writeLockfile(join(relay.workDir, 'web'));
    const docker = await mockDocker(page);
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    // The page it writes belongs to the project above it.
    await send(page, 'Add the page e2e:write=web/public/index.html');
    await finishedReply(page, 'Claude');
    const panel = page.getByLabel('App preview', { exact: true });
    await expect(panel).toContainText(join(relay.workDir, 'web'));
    await expect(panel.getByRole('button', { name: 'Set up Docker' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Set up Docker' })).toHaveCount(0);
    expect(docker.starts).toEqual([]);
    await panel.getByRole('button', { name: 'Set up Docker' }).click();
    await expect(page.getByRole('dialog', { name: 'Set up Docker' }).getByRole('button', { name: 'Install Docker' })).toBeVisible();
  });

  test('an installed engine can be checked again and the pending backend opens once when it becomes ready', async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'package.json'), JSON.stringify({ scripts: { build: 'node build.cjs', start: 'node server.cjs' } }));
    writeLockfile(relay.workDir);
    const docker = await mockDocker(page);
    docker.state = 'unavailable';
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Try the app.\n[Project](package.json)');
    const reply = await finishedReply(page, 'Claude');
    await reply.getByRole('button', { name: 'Preview app' }).click();

    const panel = page.getByLabel('App preview', { exact: true });
    const setup = page.getByRole('dialog', { name: 'Set up Docker' });
    await expect(setup).toContainText('Local Linux container engine is stopped.');
    await expect(setup.getByRole('button', { name: 'Install Docker' })).toHaveCount(0);
    const rechecked = page.waitForResponse((r) => r.url().endsWith('/api/apps/docker/install') && r.request().method() === 'GET');
    await setup.getByRole('button', { name: 'Check again' }).click();
    await rechecked;
    expect(docker.starts).toEqual([]);
    docker.state = 'ready';
    await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('App is running');
    await expect(setup).toHaveCount(0);
    expect(docker.installs).toBe(0);
    expect(docker.starts).toEqual(['server']);
  });
});

test.describe('container previews', () => {
  /** Docker ready, the start answered as a container preview, its terminal stream played once from `events`. */
  async function mockContainer(page: Page, events: object[], gone = false) {
    const runs: unknown[] = [];
    const typed: unknown[] = [];
    await page.route('**/api/apps/docker/install', (route) =>
      route.fulfill({ json: { state: 'ready', available: true, canInstall: false } }),
    );
    const preview = new URL(page.url());
    preview.hostname = 'p-container.localhost';
    await page.route(preview.origin + '/app', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>Served from a container</h1>' }),
    );
    await page.route('**/api/conversations/*/preview', (route) =>
      route.fulfill({ json: { id: 'container-preview', origin: preview.origin, url: preview.origin + '/app', terminal: true } }),
    );
    let streams = 0;
    await page.route('**/preview/container-preview/terminal', async (route) => {
      if (route.request().method() === 'POST') {
        typed.push(route.request().postDataJSON());
        return route.fulfill({ json: { ok: true } });
      }
      // The first stream plays the events; a reconnection waits, as a live stream does, or finds
      // the preview gone.
      if (streams++) return gone ? route.fulfill({ status: 404, json: { error: 'The preview entry is missing' } }) : new Promise(() => {});
      return route.fulfill({
        contentType: 'text/event-stream',
        body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''),
      });
    });
    await page.route('**/preview/container-preview/run', (route) => {
      runs.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    await page.route('**/preview/container-preview', (route) => route.fulfill({ json: { ok: true } }));
    return { runs, typed };
  }
  const output = (text: string, replay?: boolean) => ({
    type: 'output',
    data: Buffer.from(text).toString('base64'),
    ...(replay ? { replay } : {}),
  });

  test('a Dockerfile shows the build in a terminal, opens the page when the app serves one, and runs again', async ({
    page,
    relay,
    browserName,
  }) => {
    mkdirSync(join(relay.workDir, 'api'));
    writeFileSync(join(relay.workDir, 'api', 'Dockerfile'), 'FROM python:3.13-slim\nCMD ["python", "app.py"]\n');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    const container = await mockContainer(page, [
      output('#1 building\r\n', true),
      { type: 'phase', phase: 'running', command: 'python app.py' },
      output('serving on 8000\r\n'),
      { type: 'page' },
    ]);
    // The panel never messages a frame that has not loaded the page: Chromium logs that itself (not
    // through the page's console, which Playwright's console event reports), so its log is read.
    const misdirected: string[] = [];
    if (browserName === 'chromium') {
      const cdp = await page.context().newCDPSession(page);
      cdp.on('Log.entryAdded', ({ entry }) => {
        if (entry.text.includes('postMessage')) misdirected.push(entry.text);
      });
      await cdp.send('Log.enable');
    }
    await send(page, 'Try the API.\n[API](api/Dockerfile)');
    await (await finishedReply(page, 'Claude')).getByRole('button', { name: 'Preview app' }).click();
    const panel = page.getByLabel('App preview', { exact: true });
    await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Served from a container');
    expect(misdirected).toEqual([]);
    await expect(panel.getByRole('radio', { name: 'Page' })).toBeChecked();
    await panel.getByRole('radio', { name: 'Terminal' }).click();
    await expect(panel.locator('.xterm-rows')).toContainText('#1 building');
    await expect(panel.locator('.xterm-rows')).toContainText('serving on 8000');
    await previewControls(panel);
    await expect(panel).toContainText('The app runs in a Docker container with no network.');
    await expect(panel.getByRole('textbox', { name: 'Command' })).toHaveValue('python app.py');
    await panel.locator('.xterm-screen').click();
    await page.keyboard.type('hi');
    const typedText = () => container.typed.map((body) => (body as { input?: string }).input ?? '').join('');
    await expect.poll(typedText).toBe('hi');
    // Escape and Tab belong to the app's terminal, even on a phone, where the panel is a dialog.
    await page.setViewportSize({ width: 390, height: 844 });
    await panel.locator('.xterm-screen').click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'App preview' })).toBeVisible();
    await expect.poll(typedText).toBe('hi\x1b');
    await panel.getByRole('button', { name: 'Run again' }).click();
    await expect.poll(() => container.runs).toEqual([{}]);
    await panel.getByRole('textbox', { name: 'Command' }).fill('python app.py --debug');
    await panel.getByRole('button', { name: 'Run this command' }).click();
    await panel.getByRole('button', { name: 'Open a shell' }).click();
    await expect.poll(() => container.runs).toEqual([{}, { command: 'python app.py --debug' }, { command: '/bin/sh' }]);
  });

  test('switching back from Page to a scrolled Terminal keeps the latest output in view', async ({ page, relay }) => {
    mkdirSync(join(relay.workDir, 'longbuild'));
    writeFileSync(join(relay.workDir, 'longbuild', 'Dockerfile'), 'FROM python:3.13-slim\nCMD ["python", "app.py"]\n');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    const buildLines = Array.from(
      { length: 45 },
      (_, i) => `#${i + 1} exporting manifest sha256:${String(i).padStart(64, 'a')} done\r\n`,
    ).join('');
    await mockContainer(page, [
      output(buildLines, true),
      { type: 'phase', phase: 'running', command: 'python app.py' },
      output(' Container relay-preview-1234567890abcdef-app-1 Starting \r\n Container relay-preview-1234567890abcdef-app-1 Started \r\n'),
      output('serving on 8000\r\n'),
      { type: 'page' },
    ]);
    await send(page, 'Try it.\n[Long build](longbuild/Dockerfile)');
    await (await finishedReply(page, 'Claude')).getByRole('button', { name: 'Preview app' }).click();
    const panel = page.getByLabel('App preview', { exact: true });
    await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Served from a container');
    await expect(panel.getByRole('radio', { name: 'Page' })).toBeChecked();
    await panel.getByRole('radio', { name: 'Terminal' }).click();
    await expect(panel.locator('.xterm-rows')).toContainText('serving on 8000');
  });

  test('a failed build says so and its terminal goes into the report to the agent', async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'compose.yaml'), 'services:\n  app:\n    build: .\n');
    writeFileSync(join(relay.workDir, 'Dockerfile'), 'FROM python:3.13-slim\nRUN pip install nothing-here\n');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await mockContainer(page, [
      output('\x1b[1m#5 RUN pip install nothing-here\x1b[0m\r\nERROR: No matching distribution found for nothing-here\r\n', true),
      { type: 'phase', phase: 'failed', error: 'Building the image of app failed.' },
    ]);
    await composer(page).fill('My draft');
    await chooseChatAction(page, 'Files');
    await page.getByRole('dialog', { name: 'Files' }).getByRole('button', { name: 'Preview this folder' }).click();
    const panel = page.getByLabel('App preview', { exact: true });
    await expect(panel.locator('.app-preview-status')).toHaveText('The preview failed. The terminal says why.');
    await previewControls(panel);
    await expect(panel.getByRole('button', { name: 'Run again' })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Add errors to message' }).click();
    await expect(composer(page)).toHaveValue(
      /#5 RUN pip install nothing-here\n\s+ERROR: No matching distribution found for nothing-here[\s\S]*My draft/,
    );
  });

  test('a terminal that finds its preview gone stops offering to run it', async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'Dockerfile'), 'FROM python:3.13-slim\n');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await mockContainer(page, [output('Your name? ', true), { type: 'phase', phase: 'running', command: 'python app.py' }], true);
    await chooseChatAction(page, 'Files');
    await page.getByRole('dialog', { name: 'Files' }).getByRole('button', { name: 'Preview this folder' }).click();
    const panel = page.getByLabel('App preview', { exact: true });
    await expect(panel.locator('.xterm-rows')).toContainText('Your name?');
    // The stream ended and its reconnection found nothing: no Run again, nothing reconnecting.
    await previewControls(panel);
    await expect(panel.getByRole('button', { name: 'Run again' })).toHaveCount(0);
    await expect(panel.getByText('Reconnecting')).toHaveCount(0);
  });

  test('Preview this folder appears only for eligible folders, and an unrunnable package.json still offers to ask for a Dockerfile', async ({
    page,
    relay,
  }) => {
    // Folders without index.html, package.json, Dockerfile, or compose file hide "Preview this folder".
    mkdirSync(join(relay.workDir, 'go-only'));
    writeFileSync(join(relay.workDir, 'go-only', 'main.go'), 'package main\nfunc main() {}\n');
    mkdirSync(join(relay.workDir, 'other-html'));
    writeFileSync(join(relay.workDir, 'other-html', 'about.html'), '<!doctype html><title>About</title><h1>About page</h1>');
    mkdirSync(join(relay.workDir, 'dir-named', 'Dockerfile'), { recursive: true });
    // A folder with a bare package.json (no start/build script) shows the button and still offers Ask for a Dockerfile.
    mkdirSync(join(relay.workDir, 'tool'));
    writeFileSync(join(relay.workDir, 'tool', 'main.go'), 'package main\nfunc main() {}\n');
    writeFileSync(join(relay.workDir, 'tool', 'package.json'), JSON.stringify({ name: 'tool' }));

    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await chooseChatAction(page, 'Files');
    const files = page.getByRole('dialog', { name: 'Files' });
    const previewFolderBtn = files.getByRole('button', { name: 'Preview this folder' });
    // Root folder has only subdirectories and README.md: no Preview this folder button.
    await expect(previewFolderBtn).toHaveCount(0);

    for (const ineligible of ['go-only', 'dir-named']) {
      await files.getByRole('button', { name: ineligible, exact: true }).click();
      await expect(files.locator('.file-crumbs')).toContainText(ineligible);
      await expect(previewFolderBtn).toHaveCount(0);
      await files.getByRole('button', { name: 'Up one level' }).click();
    }

    // A folder with only a non-index HTML file hides "Preview this folder", while the HTML file itself still offers Preview app.
    await files.getByRole('button', { name: 'other-html', exact: true }).click();
    await expect(previewFolderBtn).toHaveCount(0);
    await files.getByRole('button', { name: 'about.html', exact: true }).click();
    await expect(files.getByRole('button', { name: 'Preview app', exact: true })).toBeVisible();
    await files.getByRole('button', { name: 'Up one level' }).click();

    // Entering `tool` (which has package.json) shows "Preview this folder" even when the filter hides package.json, and still triggers the Dockerfile helper when unrunnable.
    await files.getByRole('button', { name: 'tool', exact: true }).click();
    await expect(previewFolderBtn).toBeVisible();
    await files.getByRole('searchbox', { name: 'Filter this folder' }).fill('zzznomatch');
    await expect(previewFolderBtn).toBeVisible();
    await files.getByRole('searchbox', { name: 'Filter this folder' }).fill('');
    await previewFolderBtn.click();
    const panel = page.getByLabel('App preview', { exact: true });
    await expect(panel.getByRole('alert')).toContainText('package.json');
    await panel.getByRole('button', { name: 'Ask the member for a Dockerfile' }).click();
    await expect(composer(page)).toHaveValue(/^Please add a Dockerfile to .*tool \(and a compose\.yaml/);
    // Once it has a way to run (here a page of its own), Retry in the same panel starts it.
    writeFileSync(join(relay.workDir, 'tool', 'index.html'), '<!doctype html><title>Tool</title><h1>Tool page</h1>');
    await panel.getByRole('button', { name: 'Retry' }).click();
    await expect(panel.frameLocator('iframe').getByRole('heading', { name: 'Tool page' })).toBeVisible();
  });
});

test('preview ignores proxy-injected Cloudflare beacon scripts while reporting real failed resources with their URL', async ({
  page,
  relay,
}) => {
  const slides = join(relay.workDir, 'slides');
  mkdirSync(slides);
  const cfBeacon =
    '<script defer src="https://static.cloudflareinsights.com/beacon.min.js/vce70182" data-cf-beacon=\'{"token":"test"}\' onerror="document.documentElement.dataset.beaconFailed=\'1\'"></script>';
  writeFileSync(join(slides, 'index.html'), `<!doctype html><title>Slides</title><h1>Slide 1</h1>${cfBeacon}`);

  const cacheControls: string[] = [];
  page.on('response', (res) => {
    const u = new URL(res.url());
    if (u.hostname.startsWith('p-') && u.hostname.endsWith('.localhost') && u.pathname === '/')
      cacheControls.push(res.headers()['cache-control'] ?? '');
  });

  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  await chooseChatAction(page, 'Files');
  const files = page.getByRole('dialog', { name: 'Files' });
  await files.getByRole('button', { name: 'slides', exact: true }).click();
  await files.getByRole('button', { name: 'Preview this folder' }).click();

  const panel = page.getByLabel('App preview', { exact: true });
  const frame = panel.frameLocator('iframe');
  await expect(frame.getByRole('heading')).toHaveText('Slide 1');
  // Wait until the CSP-blocked beacon script has actually fired its error event and the frame finished loading.
  await expect(frame.locator('html')).toHaveAttribute('data-beacon-failed', '1');
  await expect(panel.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  expect(cacheControls).toContain('no-store, no-transform');
  await expect(panel.getByRole('log')).toHaveCount(0);

  // A genuine blocked external script or missing local image is still reported with details, while the beacon stays ignored.
  writeFileSync(
    join(slides, 'index.html'),
    `<!doctype html><title>Slides</title><h1>Slide 2</h1><script src="https://cdn.example.invalid/deck.js"></script><img src="./missing.png" alt="x">${cfBeacon}`,
  );
  await previewControls(panel);
  await panel.getByRole('button', { name: 'Rebuild preview' }).click();
  await expect(frame.getByRole('heading')).toHaveText('Slide 2');
  await expect(frame.locator('html')).toHaveAttribute('data-beacon-failed', '1');
  const log = panel.getByRole('log');
  await expect(log.locator('li')).toHaveCount(2);
  await expect(log).toContainText('Resource failed to load: <script> https://cdn.example.invalid/deck.js');
  await expect(log).toContainText('Resource failed to load: <img> ./missing.png');
  await expect(log).not.toContainText('cloudflareinsights');
});

test('user can edit files live inside App Preview and select a region to tag a team member', async ({ page, relay }) => {
  const site = join(relay.workDir, 'live-site');
  mkdirSync(site);
  writeFileSync(join(site, 'index.html'), '<!doctype html><title>Live</title><h1 id="hero">Hello v1</h1><button id="cta">Launch</button>');
  writeFileSync(join(site, 'style.css'), 'h1 { color: teal; }');

  await openTeamChat(
    page,
    relay,
    [
      { name: 'Claude', provider: 'claude' },
      { name: 'Codex', provider: 'codex' },
    ],
    { permission: 'edit' },
  );

  await chooseChatAction(page, 'Files');
  const files = page.getByRole('dialog', { name: 'Files' });
  await files.getByRole('button', { name: 'live-site', exact: true }).click();
  await files.getByRole('button', { name: 'Preview this folder' }).click();

  const panel = page.getByLabel('App preview', { exact: true });
  const frame = panel.frameLocator('iframe');
  await expect(frame.locator('#hero')).toHaveText('Hello v1');

  // 1. Live manual file edit: switch to Edit, modify index.html, save & refresh preview.
  await panel.getByRole('radio', { name: 'Edit' }).click();
  const editor = panel.locator('textarea.ui-widget-editor');
  await expect(editor).toBeVisible();
  await expect(editor).toHaveValue(/Hello v1/);
  await editor.fill('<!doctype html><title>Live</title><h1 id="hero">Hello Edited</h1><button id="cta">Launch</button>');
  await panel.getByRole('button', { name: 'Save & refresh' }).click();

  // Preview refreshes automatically with the edited content and switches back to Page.
  await expect(frame.locator('#hero')).toHaveText('Hello Edited');
  expect(readFileSync(join(site, 'index.html'), 'utf8')).toContain('Hello Edited');

  // 2. Pinpoint region selection + @Member tagging inside the App Preview iframe.
  const selectBtn = panel.getByRole('button', { name: 'Point & ask' });
  await expect(selectBtn).toBeEnabled();
  await selectBtn.click();
  await expect(selectBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('.ui-annotate-hint')).toBeVisible();

  await frame.locator('#cta').click();
  const annotBar = panel.locator('.ui-annotate-bar');
  await expect(annotBar).toBeVisible();
  await expect(annotBar).toContainText('button#cta');
  await expect(annotBar.locator('.ui-annotate-thumb')).toBeVisible();
  await expect(annotBar.locator('.mic-button')).toBeVisible();
  // No "Fill input box" button in the region selection bar.
  await expect(annotBar.getByRole('button', { name: 'Fill input box' })).toHaveCount(0);

  // Clicking Reselect clears both the bar and every highlight box inside the preview iframe.
  await annotBar.getByRole('button', { name: 'Reselect' }).click();
  await expect(annotBar).toHaveCount(0);
  await expect(frame.locator('#__relay_annot_box')).toBeHidden();
  await expect(frame.locator('#__relay_annot_drag')).toBeHidden();

  // Pick again, tag @Codex to update live-site/index.html, and send directly to the member.
  await frame.locator('#cta').click();
  await expect(annotBar).toBeVisible();
  await annotBar.getByRole('button', { name: '@Codex' }).click();
  await annotBar.locator('input.ui-input').fill('Make this CTA wider e2e:write=live-site/index.html');
  await annotBar.getByRole('button', { name: 'Send', exact: true }).click();

  // The routed message tags @Codex with <preview_annotation ...> and renders question + region screenshot UI in chat;
  // only Codex replies, and the already-open App Preview automatically refreshes with Codex's updated page.
  const sentMsg = page.locator('.msg-user').last();
  await expect(sentMsg.locator('.msg-annotation')).toBeVisible();
  await expect(sentMsg.locator('.msg-annotation-question')).toContainText('@Codex Make this CTA wider');
  await expect(sentMsg.locator('.msg-annotation-target')).toContainText('button#cta');
  const sentShot = sentMsg.locator('.msg-annotation-shot img');
  await expect(sentShot).toBeVisible();
  await expect.poll(() => sentShot.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await expect(sentMsg.locator('.msg-attachments')).toHaveCount(0);
  await expect(replies(page, 'Codex')).toHaveCount(1);
  await finishedReply(page, 'Codex');
  await expect(replies(page, 'Claude')).toHaveCount(0);
  await expect(frame.locator('body')).toContainText('Written by Codex');
});

test.describe('zh-TW Point & ask', () => {
  test.use({ lang: 'zh-TW' });
  test('zh-TW App Preview shows 圈選提問 and supports asking a question across desktop and 320px mobile', async ({ page, relay }) => {
    const site = join(relay.workDir, 'demo-zh');
    mkdirSync(site);
    writeFileSync(
      join(site, 'index.html'),
      `<!doctype html><meta charset="utf-8"><title>Demo</title><style>body{font-family:system-ui;padding:24px;background:#f8fafc;color:#0f172a}h1{margin:0 0 12px}button{padding:10px 18px;border-radius:8px;border:0;background:#2563eb;color:#fff;font-size:15px}</style><h1 id="hero">系統架構總覽</h1><p>點選任何區塊即可向成員提問或提出調整。</p><button id="cta">立即開始</button>`,
    );
    await openTeamChat(page, relay, [
      { name: 'Claude', provider: 'claude' },
      { name: 'Codex', provider: 'codex' },
    ]);
    await chooseChatAction(page, '檔案');
    const files = page.getByRole('dialog', { name: '檔案' });
    await files.getByRole('button', { name: 'demo-zh', exact: true }).click();
    await files.getByRole('button', { name: '預覽這個資料夾' }).click();

    const panel = page.getByLabel('應用程式預覽', { exact: true });
    await previewControls(panel);
    const frame = panel.frameLocator('iframe');
    await expect(frame.locator('#hero')).toHaveText('系統架構總覽');

    const selectBtn = panel.getByRole('button', { name: '圈選提問' });
    await expect(selectBtn).toBeVisible();
    await selectBtn.click();
    await expect(panel.locator('.ui-annotate-hint')).toContainText('提問或請成員調整');

    await frame.locator('#cta').click();
    const annotBar = panel.locator('.ui-annotate-bar');
    await expect(annotBar).toBeVisible();
    await expect(annotBar.locator('input.ui-input')).toHaveAttribute('placeholder', zhTW.generativeUi.annotatePlaceholder);
    await expect(annotBar.locator('.ui-annotate-thumb')).toBeVisible();
    await expect(annotBar.locator('.mic-button')).toBeVisible();

    // Check 320px narrow mobile fits without horizontal page overflow.
    await page.setViewportSize({ width: 320, height: 640 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1280, height: 800 });

    // Send a pure question (not an edit request) to @Claude.
    await annotBar.getByRole('button', { name: '@Claude' }).click();
    await annotBar.locator('input.ui-input').fill('這個按鈕的點擊事件預計連到哪個 API？先說明就好不用改檔');
    await annotBar.getByRole('button', { name: '送出給成員', exact: true }).click();
    const zhMsg = page.locator('.msg-user').last();
    await expect(zhMsg.locator('.msg-annotation')).toBeVisible();
    await expect(zhMsg.locator('.msg-annotation-badge')).toHaveText('圈選提問');
    await expect(zhMsg.locator('.msg-annotation-question')).toContainText('@Claude 這個按鈕的點擊事件預計連到哪個 API？');
    const zhShot = zhMsg.locator('.msg-annotation-shot img');
    await expect(zhShot).toBeVisible();
    await expect.poll(() => zhShot.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    await finishedReply(page, 'Claude');
  });
});

test('App Preview toolbar keeps all four buttons on one aligned row across desktop, tablet, and phone widths in English and zh-TW', async ({
  page,
  relay,
}) => {
  const site = join(relay.workDir, 'toolbar-row');
  mkdirSync(site);
  writeFileSync(
    join(site, 'index.html'),
    '<!doctype html><meta charset="utf-8"><title>Toolbar Row</title><main style="font-family:system-ui;padding:24px"><h1>Toolbar Row</h1><p>Preview body.</p></main>',
  );
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);

  for (const lang of ['zh-TW', 'en'] as const) {
    const t = lang === 'en' ? en : zhTW;
    await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
    await page.reload();
    await page.setViewportSize({ width: 1280, height: 800 });

    await chooseChatAction(page, t.chat.files);
    const files = page.getByRole('dialog', { name: t.chat.files });
    await files.getByRole('button', { name: 'toolbar-row', exact: true }).click();
    await files.getByRole('button', { name: t.appPreview.openFolder }).click();

    const panel = page.getByLabel(t.appPreview.title, { exact: true });
    await previewControls(panel);
    await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Toolbar Row');

    const expectedLabels = [t.generativeUi.selectRegion, t.appPreview.reload, t.appPreview.openTab, t.appPreview.publish];
    const buttons = panel.locator('.app-preview-toolbar').getByRole('button');
    await expect(buttons).toHaveText(expectedLabels);

    const mustFitWithoutScroll = lang === 'zh-TW' ? [360, 390, 412, 768, 1024, 1280] : [768, 1024, 1280];
    for (const width of [1280, 1024, 768, 412, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const metrics = await panel.evaluate((aside) => {
        const head = aside.querySelector<HTMLElement>('.drawer-head')!;
        const title = head.querySelector<HTMLElement>('h2')!;
        const close = head.querySelector<HTMLElement>('.relay-dialog-close')!;
        const toolbar = head.querySelector<HTMLElement>('.app-preview-toolbar')!;
        const btns = [...toolbar.querySelectorAll<HTMLButtonElement>('button')];
        const titleRect = title.getBoundingClientRect();
        const closeRect = close.getBoundingClientRect();
        const toolbarRect = toolbar.getBoundingClientRect();
        const rects = btns.map((b) => {
          const r = b.getBoundingClientRect();
          return {
            text: b.textContent?.trim() ?? '',
            top: r.top,
            bottom: r.bottom,
            left: r.left,
            right: r.right,
            height: r.height,
            width: r.width,
          };
        });
        return {
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          panelOverflow: aside.scrollWidth - aside.clientWidth,
          toolbarScrollOverflow: toolbar.scrollWidth - toolbar.clientWidth,
          toolbarLeft: toolbarRect.left,
          toolbarRight: toolbarRect.right,
          headRowBottom: Math.max(titleRect.bottom, closeRect.bottom),
          titleMidY: (titleRect.top + titleRect.bottom) / 2,
          closeMidY: (closeRect.top + closeRect.bottom) / 2,
          titleRight: titleRect.right,
          closeLeft: closeRect.left,
          rects,
        };
      });

      expect(metrics.pageOverflow, `${lang} ${width}px page horizontal overflow`).toBeLessThanOrEqual(1);
      expect(metrics.panelOverflow, `${lang} ${width}px panel horizontal overflow`).toBeLessThanOrEqual(1);
      expect(metrics.titleRight, `${lang} ${width}px title stays left of Close`).toBeLessThanOrEqual(metrics.closeLeft + 0.5);
      expect(metrics.rects).toHaveLength(4);

      const first = metrics.rects[0]!;
      const firstMidY = (first.top + first.bottom) / 2;
      for (let i = 0; i < metrics.rects.length; i++) {
        const cur = metrics.rects[i]!;
        const curMidY = (cur.top + cur.bottom) / 2;
        expect(Math.abs(cur.top - first.top), `${lang} ${width}px button ${cur.text} same top`).toBeLessThanOrEqual(1);
        expect(Math.abs(cur.height - first.height), `${lang} ${width}px button ${cur.text} equal height`).toBeLessThanOrEqual(1);
        expect(Math.abs(curMidY - firstMidY), `${lang} ${width}px button ${cur.text} centered`).toBeLessThanOrEqual(1);
        expect(cur.top, `${lang} ${width}px button ${cur.text} sits below title row`).toBeGreaterThanOrEqual(metrics.headRowBottom - 0.5);
        if (i > 0) {
          const prev = metrics.rects[i - 1]!;
          expect(prev.right, `${lang} ${width}px ${prev.text} left of ${cur.text}`).toBeLessThan(cur.left);
        }
      }

      if (mustFitWithoutScroll.includes(width)) {
        expect(metrics.toolbarScrollOverflow, `${lang} ${width}px fits without scrolling`).toBeLessThanOrEqual(1);
        const last = metrics.rects[3]!;
        expect(last.right, `${lang} ${width}px Publish fits inside toolbar`).toBeLessThanOrEqual(metrics.toolbarRight + 1);
      }
    }

    // At 320px in English, scrolling the toolbar in place brings Publish into view while keeping one row.
    if (lang === 'en') {
      await page.setViewportSize({ width: 320, height: 800 });
      const publishBtn = panel.locator('.app-preview-toolbar .app-preview-publish');
      await publishBtn.scrollIntoViewIfNeeded();
      const scrolled = await panel.locator('.app-preview-toolbar').evaluate((tb) => {
        const tbRect = tb.getBoundingClientRect();
        const btns = [...tb.querySelectorAll<HTMLButtonElement>('button')].map((b) => b.getBoundingClientRect());
        return {
          sameRow: btns.every((r) => Math.abs(r.top - btns[0]!.top) <= 1),
          publishVisible: btns[3]!.right <= tbRect.right + 1 && btns[3]!.left >= tbRect.left - 1,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(scrolled.sameRow).toBe(true);
      expect(scrolled.publishVisible).toBe(true);
      expect(scrolled.pageOverflow).toBeLessThanOrEqual(1);

      // Narrowing the split panel to its 320px minimum at 1280px desktop still triggers the container query
      // and scrolls the single-row toolbar in place without overflowing the page or panel.
      await page.setViewportSize({ width: 1280, height: 800 });
      const divider = page.getByRole('separator', { name: t.appPreview.resize });
      await divider.focus();
      for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
      await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBeLessThanOrEqual(324);
      await publishBtn.scrollIntoViewIfNeeded();
      const narrowDesktop = await panel.evaluate((aside) => {
        const tb = aside.querySelector<HTMLElement>('.app-preview-toolbar')!;
        const tbRect = tb.getBoundingClientRect();
        const btns = [...tb.querySelectorAll<HTMLButtonElement>('button')];
        const rects = btns.map((b) => b.getBoundingClientRect());
        return {
          fontSize: parseFloat(getComputedStyle(btns[0]!).fontSize),
          sameRow: rects.every((r) => Math.abs(r.top - rects[0]!.top) <= 1),
          publishVisible: rects[3]!.right <= tbRect.right + 1 && rects[3]!.left >= tbRect.left - 1,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          panelOverflow: aside.scrollWidth - aside.clientWidth,
        };
      });
      expect(narrowDesktop.fontSize).toBeLessThanOrEqual(12.1);
      expect(narrowDesktop.sameRow).toBe(true);
      expect(narrowDesktop.publishVisible).toBe(true);
      expect(narrowDesktop.pageOverflow).toBeLessThanOrEqual(1);
      expect(narrowDesktop.panelOverflow).toBeLessThanOrEqual(1);
      await divider.dblclick();
    }

    await panel.getByRole('button', { name: t.common.close }).click();
  }
});

test('project board Files previews static HTML directly in App preview without chat-only controls', async ({ page, relay }) => {
  const projectDir = join(relay.workDir, 'board-site');
  mkdirSync(join(projectDir, 'notes'), { recursive: true });
  writeFileSync(join(projectDir, 'index.html'), '<!doctype html><title>Board Demo</title><h1>Hello from Project Board</h1>');
  writeFileSync(join(projectDir, 'metrics.csv'), 'metric,value\nlatency_ms,42\n');
  writeFileSync(join(projectDir, 'notes', 'readme.txt'), 'Just plain notes.\n');

  const group = await relay.api<{ id: string }>('/api/groups', { method: 'POST', body: { name: 'Board Site' } });
  await relay.api(`/api/groups/${group.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Preview static HTML from the project board', root: projectDir, start: 'manual' },
  });

  await page.goto(`${relay.base}/#/task/${group.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Board Site' })).toBeVisible();

  // Open Files on the project board and verify CSV table preview and HTML direct preview.
  await page.getByRole('button', { name: 'Files of “Board Site”' }).click();
  const files = page.getByRole('dialog', { name: 'Files' });
  await expect(files.getByRole('button', { name: 'Preview this folder' })).toBeVisible();
  // Subfolder without index.html/package.json/Dockerfile/compose hides "Preview this folder" and leaves no empty actions row.
  await files.getByRole('button', { name: 'notes', exact: true }).click();
  await expect(files.locator('.file-crumbs')).toContainText('notes');
  await expect(files.getByRole('button', { name: 'Preview this folder' })).toHaveCount(0);
  await expect(files.locator('.file-actions')).toHaveCount(0);
  await files.getByRole('button', { name: 'Up one level' }).click();
  await expect(files.getByRole('button', { name: 'Preview this folder' })).toBeVisible();
  await files.locator('.file-list').getByTitle('metrics.csv', { exact: true }).click();
  await expect(files.locator('.table-preview tbody')).toContainText('latency_ms');
  await files.locator('.file-list').getByTitle('index.html', { exact: true }).click();
  await files.getByRole('button', { name: 'Preview app', exact: true }).click();

  // Files closes and App preview opens beside the project board.
  await expect(files).toHaveCount(0);
  const panel = page.getByLabel('App preview', { exact: true });
  await expect(panel).toBeVisible();
  const frame = panel.frameLocator('iframe');
  await expect(frame.getByRole('heading')).toHaveText('Hello from Project Board');
  // Project board has no chat: toolbar offers Refresh and Open in new window only (no Point & ask, Publish, or Edit tab).
  await expect(panel.locator('.app-preview-toolbar').getByRole('button')).toHaveText(['Refresh', 'Open in new window']);
  await expect(panel.getByRole('radio', { name: 'Edit' })).toHaveCount(0);
  await expect(panel.locator('.app-preview-views')).toHaveCount(0);
  await expect(frame.getByRole('heading')).toHaveText('Hello from Project Board');
  // Mobile viewport opens App preview as a full-screen dialog without horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('dialog', { name: 'App preview' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
});

test('Point & ask supports voice input (Escape cancels recording without exiting) and sends question with selected-region screenshot UI', async ({
  page,
  relay,
}) => {
  const site = join(relay.workDir, 'voice-preview');
  mkdirSync(site);
  writeFileSync(
    join(site, 'index.html'),
    '<!doctype html><meta charset="utf-8"><title>Voice Preview</title><style>body{font-family:system-ui;padding:24px;background:#ffffff;color:#111827}button{padding:10px 18px;border-radius:8px;border:0;background:#2563eb;color:#fff;font-size:15px}</style><h1 id="title">Checkout Card</h1><button id="pay-btn">Pay Now</button>',
  );
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  const voiceStatus = await relay.api<VoiceStatus>('/api/voice');
  await syntheticMicrophone(page, voiceStatus);
  let transcript = 'Why is this button blue?';
  await page.route('**/api/voice/transcribe', (route) => route.fulfill({ json: { text: transcript } }));

  try {
    // 1. Interactive view (HtmlWidgetPanel): voice recording, Escape cancels recording while preserving selection, then dictate & send.
    await send(page, 'Draw canvas e2e:canvas');
    await finishedReply(page, 'Claude');
    const widgetPanel = page.locator('aside.ui-widget-panel');
    await expect(widgetPanel).toBeVisible();
    await widgetPanel.getByRole('button', { name: 'Point & ask' }).click();
    await widgetPanel.frameLocator('iframe').getByRole('heading').click();
    const widgetForm = widgetPanel.getByRole('form', { name: en.generativeUi.annotatePanelLabel });
    await expect(widgetForm).toBeVisible();
    await expect(widgetForm.locator('.ui-annotate-thumb')).toBeVisible();

    const widgetMic = widgetForm.getByRole('button', { name: en.voice.start, exact: true });
    await expect(widgetMic).toBeVisible();
    await widgetMic.click();
    const widgetStop = widgetForm.getByRole('button', { name: en.voice.stop, exact: true });
    await expect(widgetStop).toBeVisible();

    // Pressing Escape while recording cancels ONLY the voice recording — Point & ask and selection stay open!
    await page.keyboard.press('Escape');
    await expect(widgetMic).toBeVisible();
    await expect(widgetForm).toBeVisible();

    // Record again, wait > 350ms so synthetic tone passes silence gate, stop to transcribe into input, then send.
    await widgetMic.click();
    await expect(widgetStop).toBeVisible();
    await page.waitForTimeout(450);
    await widgetStop.click();
    await expect(widgetForm.locator('input.ui-input')).toHaveValue('Why is this button blue?');
    await widgetForm.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(widgetForm).toHaveCount(0);

    const widgetMsg = page.locator('.msg-user').last();
    await expect(widgetMsg.locator('.msg-annotation')).toBeVisible();
    await expect(widgetMsg.locator('.msg-annotation-question')).toContainText('Why is this button blue?');
    const widgetShot = widgetMsg.locator('.msg-annotation-shot img');
    await expect(widgetShot).toBeVisible();
    await expect.poll(() => widgetShot.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    await finishedReply(page, 'Claude');
    await widgetPanel.getByRole('button', { name: 'Close' }).click();

    // 2. App Preview: voice recording, Escape guard, dictation insertion, and question + screenshot UI in chat.
    await chooseChatAction(page, 'Files');
    const files = page.getByRole('dialog', { name: 'Files' });
    await files.getByRole('button', { name: 'voice-preview', exact: true }).click();
    await files.getByRole('button', { name: 'Preview this folder' }).click();
    const previewPanel = page.getByLabel('App preview', { exact: true });
    await previewControls(previewPanel);
    const frame = previewPanel.frameLocator('iframe');
    await expect(frame.locator('#pay-btn')).toBeVisible();

    await previewPanel.getByRole('button', { name: 'Point & ask' }).click();
    await frame.locator('#pay-btn').click();
    const previewBar = previewPanel.locator('.ui-annotate-bar');
    await expect(previewBar).toBeVisible();
    await expect(previewBar.locator('.ui-annotate-thumb')).toBeVisible();

    transcript = 'Make the Pay Now button green';
    const previewMic = previewBar.getByRole('button', { name: en.voice.start, exact: true });
    await previewMic.click();
    const previewStop = previewBar.getByRole('button', { name: en.voice.stop, exact: true });
    await expect(previewStop).toBeVisible();
    // Escape cancels voice recording without exiting App Preview Point & ask.
    await page.keyboard.press('Escape');
    await expect(previewMic).toBeVisible();
    await expect(previewBar).toBeVisible();

    await previewMic.click();
    await expect(previewStop).toBeVisible();
    await page.waitForTimeout(450);
    await previewStop.click();
    await expect(previewBar.locator('input.ui-input')).toHaveValue('Make the Pay Now button green');
    await previewBar.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(previewBar).toHaveCount(0);

    const previewMsg = page.locator('.msg-user').last();
    await expect(previewMsg.locator('.msg-annotation')).toBeVisible();
    await expect(previewMsg.locator('.msg-annotation-question')).toContainText('Make the Pay Now button green');
    await expect(previewMsg.locator('.msg-annotation-target')).toContainText('button#pay-btn');
    const previewShot = previewMsg.locator('.msg-annotation-shot img');
    await expect(previewShot).toBeVisible();
    await expect.poll(() => previewShot.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    await expect(previewMsg.locator('.msg-attachments')).toHaveCount(0);
    await finishedReply(page, 'Claude');
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('App preview streams live startup progress bar without overflow at 320px and loads tokens.css', async ({ page, relay }) => {
  const dir = join(relay.workDir, 'progress-preview');
  mkdirSync(join(dir, 'styles'), { recursive: true });
  writeFileSync(join(dir, 'styles', 'tokens.css'), ':root { --brand: #1d4ed8; } body { color: var(--brand); }');
  writeFileSync(
    join(dir, 'index.html'),
    '<!doctype html><link rel="stylesheet" href="styles/tokens.css"><main id="ok">Tokens loaded</main>',
  );

  await page.setViewportSize({ width: 320, height: 640 });
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  // Wrap POST .../preview SSE fetch on the active page with a controllable ReadableStream
  // that forwards the real server's SSE response while pausing between determinate progress chunks.
  await page.evaluate(() => {
    const origFetch = window.fetch.bind(window);
    let finished = false;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (!finished && method === 'POST' && /\/api\/conversations\/[^/]+\/preview$/.test(url)) {
        const realRes = await origFetch(input, init);
        const realSse = await realRes.text();
        if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              enc.encode(`data: ${JSON.stringify({ type: 'progress', stage: 'packages', step: 'prepare', done: 12, total: 24 })}\n\n`),
            );
            (window as unknown as Record<string, () => void>).__advancePreviewStage = () => {
              controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'progress', stage: 'build', step: 'build' })}\n\n`));
            };
            (window as unknown as Record<string, () => void>).__finishPreviewStream = () => {
              finished = true;
              controller.enqueue(enc.encode(realSse));
              controller.close();
            };
          },
        });
        return new Response(stream, {
          status: realRes.status,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        });
      }
      return origFetch(input, init);
    };
  });
  await chooseChatAction(page, 'Files');
  const files = page.getByRole('dialog', { name: 'Files' });
  await files.getByRole('button', { name: 'progress-preview', exact: true }).click();
  await files.getByRole('button', { name: 'Preview this folder' }).click();

  const previewPanel = page.getByLabel('App preview', { exact: true });
  const bar = previewPanel.locator('.preview-progress');
  await expect(bar).toBeVisible();
  await expect(bar).toHaveAttribute('role', 'progressbar');
  await expect(bar).toHaveAttribute('aria-valuenow', '34');
  await expect(previewPanel.locator('.app-preview-status')).toContainText('Downloading packages (12/24)…');
  // No horizontal overflow at 320px while showing the step rail, determinate progress bar, and stage label.
  const overflow320 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow320).toBeLessThanOrEqual(1);

  await page.evaluate(() => (window as unknown as Record<string, () => void>).__advancePreviewStage?.());
  await expect(bar).toHaveAttribute('aria-valuenow', '76');
  await expect(previewPanel.locator('.app-preview-status')).toContainText('Building app…');

  await page.evaluate(() => (window as unknown as Record<string, () => void>).__finishPreviewStream?.());
  const frame = previewPanel.frameLocator('iframe');
  await expect(frame.locator('#ok')).toHaveText('Tokens loaded');
  // Verify styles/tokens.css was NOT stripped by secret filtering.
  const color = await frame.locator('#ok').evaluate((el) => getComputedStyle(el).color);
  expect(color).toBe('rgb(29, 78, 216)');
});

test('Remote preview domain error guides directly to Settings → Advanced and site docs, saves and clears domain across 320px/768px/1280px', async ({
  page,
  relay,
}) => {
  const dir = join(relay.workDir, 'remote-guide-preview');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<!doctype html><main>Hello remote</main>');

  await page.setViewportSize({ width: 320, height: 640 });
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);

  await page.route(/\/api\/conversations\/[^/]+\/preview$/, async (route) => {
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({
        error:
          'Opening app previews from a phone or another device needs a dedicated HTTPS domain. Set one in Settings → Advanced → Remote app previews (or RELAY_PREVIEW_DOMAIN), or open Relay on your computer.',
        code: 'preview-remote-domain',
      }),
    });
  });

  try {
    await chooseChatAction(page, 'Files');
    const files = page.getByRole('dialog', { name: 'Files' });
    await files.getByRole('button', { name: 'remote-guide-preview', exact: true }).click();
    await files.getByRole('button', { name: 'Preview this folder' }).click();

    const previewPanel = page.getByLabel('App preview', { exact: true });
    const card = previewPanel.locator('.app-preview-remote');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Set up a dedicated domain to preview from this device');
    // Prerequisite setup state hides the scary failed step rail and agent error-feedback footer.
    await expect(previewPanel.locator('.preview-steps')).toHaveCount(0);
    await expect(previewPanel.locator('.app-preview-problems')).toHaveCount(0);

    const docsLink = card.getByRole('link', { name: 'Read setup guide' });
    await expect(docsLink).toHaveAttribute('href', 'https://harnessrelay.app/docs/phone/#app-previews');

    const overflowPanel320 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflowPanel320).toBeLessThanOrEqual(1);

    // Clicking Open Advanced settings closes the preview panel and lands directly on Settings → Advanced → Remote app previews.
    await card.getByRole('link', { name: 'Open Advanced settings' }).click();
    await expect(previewPanel).toHaveCount(0);
    await expect(page).toHaveURL(/#\/settings\/remote-preview$/);

    const settingsCard = page.locator('#settings-remote-preview');
    await expect(settingsCard).toBeVisible();
    await expect(settingsCard.getByRole('link', { name: 'Read the remote preview guide' }).first()).toHaveAttribute(
      'href',
      'https://harnessrelay.app/docs/phone/#app-previews',
    );

    const input = settingsCard.getByLabel('Dedicated preview domain');
    const saveBtn = settingsCard.getByRole('button', { name: 'Save', exact: true });

    // Invalid URL format shows inline error and disables Save.
    await input.fill('https://preview.example.net');
    await expect(settingsCard.locator('.error-line')).toBeVisible();
    await expect(saveBtn).toBeDisabled();

    // Valid separate domain saves via real PUT /api/settings/preview-domain, normalizes to lowercase, and shows reload prompt.
    await input.fill('Preview.Example.Net');
    await expect(saveBtn).toBeEnabled();
    await saveBtn.click();
    await expect(settingsCard.locator('.runtime-limit-source')).toHaveText('Custom');
    await expect(input).toHaveValue('preview.example.net');
    await expect(settingsCard.getByRole('button', { name: 'Reload page' })).toBeVisible();

    // Expand checklist and verify zero horizontal overflow across 320px, 768px, and 1280px.
    await settingsCard.locator('.remote-preview-steps > summary').click();
    for (const width of [320, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `settings width=${width}`).toBeLessThanOrEqual(1);
    }

    // Clear reverts back to unset.
    await settingsCard.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(settingsCard.locator('.runtime-limit-source')).toHaveText('Not set');
    await expect(input).toHaveValue('');
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test.describe('Remote preview domain in zh-TW on touch', () => {
  test.use({ lang: 'zh-TW', hasTouch: true, viewport: { width: 390, height: 844 } });

  test('Remote preview guidance and Advanced settings card in zh-TW link to zh-TW site docs with 44px touch targets and zero overflow at 320px and 390px', async ({
    page,
    relay,
  }) => {
    const dir = join(relay.workDir, 'remote-guide-zh');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<!doctype html><main>你好</main>');

    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);

    await page.route(/\/api\/conversations\/[^/]+\/preview$/, async (route) => {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          error:
            '從手機或其他裝置開啟應用程式預覽需要專用的 HTTPS 網域。請到「設定 → 進階 → 遠端應用程式預覽」設定（或設定 RELAY_PREVIEW_DOMAIN），或在執行 Relay 的電腦上本機開啟。',
          code: 'preview-remote-domain',
        }),
      });
    });

    try {
      await chooseChatAction(page, '檔案');
      const files = page.getByRole('dialog', { name: '檔案' });
      await files.getByRole('button', { name: 'remote-guide-zh', exact: true }).click();
      await files.getByRole('button', { name: '預覽這個資料夾' }).click();

      const previewPanel = page.getByLabel('應用程式預覽', { exact: true });
      const card = previewPanel.locator('.app-preview-remote');
      await expect(card).toBeVisible();
      await expect(card).toContainText('在手機或其他裝置上預覽，需要先設定專用網域');

      const docsLink = card.getByRole('link', { name: '查看設定說明' });
      const settingsLink = card.getByRole('link', { name: '前往進階設定' });
      const retryBtn = card.getByRole('button', { name: '重試' });
      await expect(docsLink).toHaveAttribute('href', 'https://harnessrelay.app/zh-TW/docs/phone/#app-previews');
      await expect(previewPanel.locator('.app-preview-problems')).toHaveCount(0);

      for (const control of [settingsLink, docsLink, retryBtn]) {
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }

      await settingsLink.click();
      await expect(page).toHaveURL(/#\/settings\/remote-preview$/);
      const settingsCard = page.locator('#settings-remote-preview');
      await expect(settingsCard).toBeVisible();
      await expect(settingsCard).toContainText('遠端應用程式預覽');
      const cardDocsLink = settingsCard.getByRole('link', { name: '查看遠端預覽設定說明' }).first();
      await expect(cardDocsLink).toHaveAttribute('href', 'https://harnessrelay.app/zh-TW/docs/phone/#app-previews');

      const saveBtn = settingsCard.getByRole('button', { name: '儲存', exact: true });
      const stepsSummary = settingsCard.locator('.remote-preview-steps > summary');
      for (const control of [saveBtn, cardDocsLink, stepsSummary]) {
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }

      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `zh-TW width=${width}`).toBeLessThanOrEqual(1);
      }
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });
});

test('Remote preview one-click DuckDNS/Cloudflare auto-setup and 3-step verification work cleanly across 320px/768px/1280px', async ({
  page,
  relay,
}) => {
  let state: Record<string, unknown> = {
    source: 'unset',
    tailscaleRunning: true,
    detectedTailscaleIp: '100.101.20.30',
  };

  await page.route(/\/api\/settings\/preview-domain$/, async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
    } else {
      await route.continue();
    }
  });
  await page.route(/\/api\/settings\/preview-domain\/auto$/, async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as { provider: 'duckdns' | 'cloudflare'; domain: string; port?: number };
      const domain = body.provider === 'duckdns' && !body.domain.endsWith('.duckdns.org') ? `${body.domain}.duckdns.org` : body.domain;
      const port = body.port ?? 8444;
      state = {
        effective: domain,
        saved: domain,
        httpsPort: port,
        source: 'saved',
        tailscaleRunning: true,
        detectedTailscaleIp: '100.101.20.30',
        auto: {
          provider: body.provider,
          domain,
          port,
          targetIp: '100.101.20.30',
          hasToken: true,
          tokenMasked: '••••abcd',
          certExpiresAt: Date.now() + 80 * 24 * 60 * 60 * 1000,
          listenerActive: true,
        },
      };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
    } else if (route.request().method() === 'DELETE') {
      state = { source: 'unset', tailscaleRunning: true, detectedTailscaleIp: '100.101.20.30' };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
    } else {
      await route.continue();
    }
  });
  await page.route(/\/api\/settings\/preview-domain\/check$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        domain: 'my-relay.duckdns.org',
        port: 8444,
        checkedAt: Date.now(),
        steps: [
          { id: 'dns', ok: true, detail: 'Wildcard DNS resolves (p-check-abc.my-relay.duckdns.org → 100.101.20.30).' },
          { id: 'tls', ok: true, detail: 'Wildcard HTTPS certificate for *.my-relay.duckdns.org is valid (expires 2027-03-30).' },
          { id: 'proxy', ok: true, detail: 'Reached Harness Relay over p-check-abc.my-relay.duckdns.org:8444 with Host preserved.' },
        ],
      }),
    });
  });

  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${relay.base}/#/settings/remote-preview`);
    const card = page.locator('#settings-remote-preview');
    await expect(card).toBeVisible();

    // When Tailscale is connected, card opens on One-click auto setup and displays the detected private Tailscale IP.
    await expect(card.locator('.remote-preview-ts-banner')).toContainText('100.101.20.30');

    // Switching to Cloudflare and back to DuckDNS updates labels cleanly.
    await card.getByRole('radio', { name: /Cloudflare/ }).click();
    await expect(card.getByLabel('Cloudflare preview domain')).toBeVisible();
    await card.getByRole('radio', { name: /DuckDNS/ }).click();
    await expect(card.getByLabel('DuckDNS subdomain')).toBeVisible();

    // Fill DuckDNS subdomain + token and trigger one-click setup.
    await card.getByLabel('DuckDNS subdomain').fill('my-relay');
    await card.getByLabel(/API Token/).fill('mock-duckdns-token-1234567890abcd');
    await card.getByRole('button', { name: 'Set up automatically' }).click();

    await expect(card.locator('.remote-preview-active-url')).toContainText('https://*.my-relay.duckdns.org:8444');
    await expect(card.locator('.remote-preview-listener-pill.is-on')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Reload page' })).toBeVisible();

    // Run 3-step automated verification and verify all 3 steps pass.
    await card.getByRole('button', { name: 'Test 3-step setup' }).click();
    const checkBox = card.locator('.remote-preview-check.is-ok');
    await expect(checkBox).toBeVisible();
    await expect(checkBox.locator('.remote-preview-check-item.is-ok')).toHaveCount(3);

    // Expand checklist and verify recommended domain registrar links and zero horizontal overflow across 320px/768px/1280px.
    await card.locator('.remote-preview-steps > summary').click();
    await expect(card.locator('.remote-preview-registrars a[href="https://www.duckdns.org/"]')).toBeVisible();
    await expect(card.locator('.remote-preview-registrars a[href="https://www.cloudflare.com/products/registrar/"]')).toBeVisible();
    await expect(card.locator('.remote-preview-registrars a[href="https://porkbun.com/"]')).toBeVisible();

    for (const width of [320, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `auto-setup width=${width}`).toBeLessThanOrEqual(1);
    }

    // Turn off & remove clears the auto card cleanly.
    await card.getByRole('button', { name: 'Turn off & remove' }).click();
    await expect(card.locator('.remote-preview-active-box')).toHaveCount(0);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});
