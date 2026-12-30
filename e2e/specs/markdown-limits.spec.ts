import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { composer, finishedReply, openTeamChat, send } from '../support/app';

/*
 * Replies the Markdown parser takes too long to read (`src/web/markdownGate.ts`): a long reply is read in a worker,
 * within its limit, and drawn from the tree it sends back, so a reply that takes minutes (`e2e:heavymarkdown`, `**_`
 * thirty thousand times: the worker's stack runs out) or seconds (`=strike`, `~~_` fifteen thousand times: the worker
 * is stopped at its limit and replaced) never holds the page up, and is shown as plain text with a note. Long ordinary
 * replies are still formatted, links and code highlighting included.
 */

const HEAVY = '**_'.repeat(30_000);
const STRIKE = '~~_'.repeat(15_000);
const NOTE = 'This text is too complex to format, so it is shown as plain text.';

/**
 * Watches the page's main thread from now on: `stop()` gives the longest time its timers could not run (a read
 * of Markdown on it, say, holds them all up).
 */
async function watchStalls(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { e2eStall: number; e2eLast: number; e2eTimer: number };
    w.e2eStall = 0;
    w.e2eLast = performance.now();
    w.e2eTimer = window.setInterval(() => {
      const now = performance.now();
      w.e2eStall = Math.max(w.e2eStall, now - w.e2eLast);
      w.e2eLast = now;
    }, 20);
  });
  return () =>
    page.evaluate(() => {
      const w = window as unknown as { e2eStall: number; e2eTimer: number };
      window.clearInterval(w.e2eTimer);
      return w.e2eStall;
    });
}

/** The reply's plain text (ending with `heavy`) and note, once its check has given up on it. */
async function expectPlain(reply: Locator, note: string, heavy = HEAVY): Promise<void> {
  await expect(reply.locator('.markdown-plain-note')).toHaveText(note, { timeout: 20_000 });
  const text = reply.locator('.markdown-plain-text');
  await expect(text).toContainText('The rest is hard to format.');
  expect(await text.textContent()).toContain(heavy);
  await expect(reply.locator('.markdown :is(strong, em, del)')).toHaveCount(0);
}

/** The long ordinary reply drawn as Markdown: heading, table, a link that opens elsewhere, code highlighted. */
async function expectFormatted(reply: Locator): Promise<void> {
  await expect(reply.getByRole('heading', { name: 'Fake findings' })).toBeVisible();
  await expect(reply.getByRole('table')).toContainText('Anthropic Claude Code');
  const link = reply.locator('li').getByRole('link', { name: 'the docs' });
  await expect(link).toHaveAttribute('href', 'https://example.com/docs');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(reply.locator('pre code.hljs .hljs-keyword')).toHaveText('const');
  await expect(reply.locator('.markdown-plain-note')).toHaveCount(0);
  await expect(reply.locator('.markdown-plain')).toHaveCount(0);
}

test.describe('replies too complex to format', () => {
  test('a reply too slow to read as Markdown is shown as plain text with a note, the page answering all along, and long ordinary replies are still formatted', async ({
    page,
    relay,
  }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    const stalls = await watchStalls(page);
    await send(page, 'Summarize e2e:heavymarkdown');
    await expectPlain(await finishedReply(page, 'Claude'), NOTE);
    await send(page, 'Summarize e2e:heavymarkdown=strike');
    await expectPlain(await finishedReply(page, 'Claude'), NOTE, STRIKE);

    // The page answers: typing shows at once, and its timers ran all along (the parser takes minutes on these texts).
    const typing = Date.now();
    await composer(page).pressSequentially('still typing');
    await expect(composer(page)).toHaveValue('still typing', { timeout: 2_000 });
    expect(Date.now() - typing).toBeLessThan(5_000);
    expect(await stalls()).toBeLessThan(2_000);
    await composer(page).fill('');

    // A long ordinary reply, past what is read at once, is read (by the worker that replaced the one stopped) and
    // drawn formatted: its heading, table, link and highlighted code.
    await send(page, 'Tell me everything e2e:long=80 e2e:markdown e2e:links\n[the docs](https://example.com/docs)');
    const ordinary = await finishedReply(page, 'Claude');
    expect((await ordinary.locator('.markdown').innerText()).length).toBeGreaterThan(2_000);
    await expectFormatted(ordinary);

    // Opened again, the same: no verdict is kept across a reload, the check runs again.
    await page.reload();
    await expectPlain(page.locator('.msg-agent').first(), NOTE);
    await expectPlain(page.locator('.msg-agent').nth(1), NOTE, STRIKE);
    await expectFormatted(page.locator('.msg-agent').last());
  });

  test.describe('on a narrow phone', () => {
    test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, lang: 'zh-TW' });
    test.skip(({ browserName }) => browserName === 'firefox', 'no mobile emulation in Firefox');

    test('the plain text and its note wrap within the reply, and nothing scrolls sideways', async ({ page, relay }) => {
      await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
      // On a touch screen Enter is a new line: sent with the button.
      await composer(page).fill('Summarize e2e:heavymarkdown');
      await page.getByRole('button', { name: '送出', exact: true }).tap();
      const reply = await finishedReply(page, 'Claude');
      await expectPlain(reply, '這段文字的格式太複雜，無法排版，因此以純文字顯示。');
      const note = await reply.locator('.markdown-plain-note').boundingBox();
      const box = await reply.boundingBox();
      expect(note!.x).toBeGreaterThanOrEqual(box!.x);
      expect(note!.x + note!.width).toBeLessThanOrEqual(box!.x + box!.width + 0.5);
      const wide = await page.evaluate(() => {
        const text = document.querySelector('.msg-agent .markdown-plain-text')!;
        return {
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          text: text.scrollWidth - text.clientWidth,
        };
      });
      expect(wide).toEqual({ page: 0, text: 0 });
    });
  });
});
