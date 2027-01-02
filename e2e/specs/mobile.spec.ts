import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devices, type Locator, type Page } from '@playwright/test';
import { PROVIDERS, SCHEDULE_KINDS, type Conversation, type ConversationGroup } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
import { zhTW } from '../../src/web/locales/zh-TW';
import { expect, test } from '../fixtures';
import {
  acceptNextDialog,
  browserSwipe,
  changeStep,
  composer,
  composerRowOffset,
  eventBlockLine,
  inLineTolerance,
  linesOverBoxRoom,
  finishedReply,
  flowNext,
  homePage,
  middle,
  openFlowMore,
  openTeamChat,
  openMoreSettings,
  openSettingsCategory,
  proposedTeam,
  replies,
  reviewCards,
  rowMenu,
  submitFirstQuestion,
  TURN_MS,
} from '../support/app';
import { logged, withClis } from '../support/clis';
import { toneWav } from '../support/media';
import { buildZip, sampleDocx, sampleIworkCover, samplePptx, sampleXlsx } from '../support/office';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

// A phone's screen, the way the chat is used over Tailscale (docs/remote-access.md).
const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];

/** Where the fingers are: for each, its identifier and its offset from the gesture's first point, [id, dx, dy]. */
type Fingers = [number, number, number][];

/** One step of a gesture: its event, the fingers on the screen after it, those it is about, and how long it waits first (ms). */
interface TouchStep {
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel';
  touches: Fingers;
  changed: Fingers;
  wait?: number;
}

/**
 * Touch events from the page (Playwright's touchscreen only taps), sent where a finger's go: to the
 * element under the gesture's first point, `at` (a fraction of `on`'s box, its middle by default),
 * which must be on `on`. In one go, so that the moves follow the touch as a real swipe's do, unless a
 * step waits. WebKit has no `Touch` constructor: there they are made as Playwright makes them.
 */
async function gesture(on: Locator, steps: TouchStep[], at: [number, number] = [0.5, 0.5]): Promise<void> {
  await on.evaluate(
    async (el, { steps, at }) => {
      const r = el.getBoundingClientRect();
      const [x0, y0] = [r.left + r.width * at[0], r.top + r.height * at[1]];
      const target = document.elementFromPoint(x0, y0);
      if (!target || !el.contains(target)) throw new Error(`(${x0}, ${y0}) is not on ${el.className || el.tagName}`);
      const legacy = document as Document & {
        createTouch(view: Window, target: EventTarget, id: number, pageX: number, pageY: number, screenX: number, screenY: number): Touch;
        createTouchList(...touches: Touch[]): TouchList;
      };
      let constructible = true;
      try {
        new Touch({ identifier: 0, target, clientX: x0, clientY: y0 });
      } catch {
        constructible = false;
      }
      const touch = ([id, dx, dy]: [number, number, number]) => {
        const [x, y] = [x0 + dx, y0 + dy];
        return constructible
          ? new Touch({ identifier: id, target, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y })
          : legacy.createTouch(window, target, id, x, y, x, y);
      };
      const list = (fingers: [number, number, number][]) => {
        const touches = fingers.map(touch);
        return (constructible ? touches : legacy.createTouchList(...touches)) as Touch[];
      };
      for (const step of steps) {
        if (step.wait) await new Promise((done) => setTimeout(done, step.wait));
        const [touches, changed] = [list(step.touches), list(step.changed)];
        target.dispatchEvent(
          new TouchEvent(step.type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            touches,
            targetTouches: touches,
            changedTouches: changed,
          }),
        );
      }
    },
    { steps, at },
  );
}

/** A finger's swipe by (dx, dy) from `at` on `on`, in six moves, then lifted (or cancelled). */
async function swipe(
  on: Locator,
  dx: number,
  dy = 0,
  { at, cancel = false }: { at?: [number, number]; cancel?: boolean } = {},
): Promise<void> {
  const moves: TouchStep[] = [1, 2, 3, 4, 5, 6].map((i) => ({
    type: 'touchmove',
    touches: [[0, (dx * i) / 6, (dy * i) / 6]],
    changed: [[0, (dx * i) / 6, (dy * i) / 6]],
  }));
  const last: TouchStep = cancel
    ? { type: 'touchcancel', touches: [], changed: [[0, dx, dy]] }
    : { type: 'touchend', touches: [], changed: [[0, dx, dy]] };
  await gesture(on, [{ type: 'touchstart', touches: [[0, 0, 0]], changed: [[0, 0, 0]] }, ...moves, last], at);
}

/**
 * Whether the sidebar drawer is open: its class, once two frames have passed, so that React has drawn
 * what the gesture set (no transition to wait for, and a wrong open shows).
 */
const drawerOpen = (page: Page) =>
  page.locator('.app').evaluate(async (el) => {
    for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(() => done(undefined)));
    return el.classList.contains('sidebar-open');
  });

/** Sends a message by touch: on a touch screen Enter is a new line, and the send button sends. */
async function tapSend(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await page.getByRole('button', { name: 'Send' }).tap();
}

/** A one-second grey WebM, 64×36, for a reply's video (made with ffmpeg; 534 bytes). */
const CLIP =
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAHmEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggEeTbuMU6uEHFO7a1OsggHQ7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAwV0GNTGF2ZjYwLjE2LjEwMESJiECPQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYhcf7hST/khzpyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhDuaygDgibCBQLqBJJqBAhJUw2f8c3OgY8CAZ8iaRaOHRU5DT0RFUkSHjUxhdmY2MC4xNi4xMDBzc9ZjwItjxYhcf7hST/khzmfIoUWjh0VOQ09ERVJEh5RMYXZjNjAuMzEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDEuMDAwMDAwMDAwAB9DtnWs54EAo6eBAACAsAIAnQEqQAAkAABHCIWFiJmEiAICAAaOT8zHm/FYAP7D4AAcU7trkbuPs4EAt4r3gQHxggGf8IED';

test('the desktop home links to pairing and follows a phone opening, closing, and signing out', async ({
  page,
  browser,
  relay,
  browserName,
}) => {
  test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
  const home = page.locator('.sidebar-bottom .phone-link');
  await expect(home).toContainText('Open on another device');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.locator('.home-phone-corner .phone-link').click();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  const card = page.locator('#settings-home-screen');
  await expect(card.getByRole('heading', { name: 'Open on another device', exact: true })).toBeInViewport();
  await expect(card.getByRole('button', { name: 'Sign in another device' })).toBeVisible();
  await expect(card.getByRole('heading', { name: 'Add to Home Screen' })).toBeVisible();
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  try {
    const tab = await phone.newPage();
    await tab.addInitScript(() => {
      localStorage.setItem('relay:onboarded', '999');
      localStorage.setItem('relay:lang', 'en');
    });
    await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
    await expect(tab.locator('.app main.main')).toBeVisible();
    await expect(tab.locator('.phone-link')).toHaveCount(0);
    const guideLink = tab.locator('.home-hero a[href="#/settings/home-screen"]');
    await guideLink.click();
    const guide = tab.locator('#settings-home-screen');
    await expect(guide.getByRole('button', { name: 'Android · Chrome' })).toHaveAttribute('aria-pressed', 'true');
    await expect(guide.locator('.guide-steps li')).toHaveCount(3);
    await guide.getByRole('button', { name: 'iOS/iPadOS · Safari' }).click();
    await expect(guide.locator('li').first()).toContainText(/Safari/);
    await expect(guide.locator('li').nth(1)).toContainText(/Open as Web App/i);
    await guide.locator('a[href="#/settings/notifications"]').click();
    await expect(tab.locator('#settings-notifications .section-title')).toBeInViewport();
    await expect(card.getByRole('heading', { name: 'Device connected' })).toBeVisible();
    await page.goto(relay.base + '/#/');
    await expect(home).toContainText('Device connected');
    await tab.close();
    await expect(home).toContainText('Device paired', { timeout: 20_000 });
    await home.click();
    page.once('dialog', (d) => d.accept());
    await openSettingsCategory(page, 'Advanced');
    await page
      .locator('#settings-browsers')
      .locator('.share-row')
      .filter({ hasText: /Android/ })
      .getByRole('button', { name: 'Sign out' })
      .click();
    await expect(home).toContainText('Open on another device');
  } finally {
    await phone.close();
  }
});

/** A member's name of 32 letters (NAME_RE's longest), with nowhere to wrap but within it, and a realistic one as long. */
const LONG_NAME = 'W'.repeat(32);
const OTHER_NAME = 'Senior_Backend_Engineer_Reviewer';

/**
 * Wherever the page shows a member's long name (each text holding a part of `LONG_NAME` or `OTHER_NAME`): neither the
 * page nor a box around it scrolls sideways, and none of its lines runs past the screen or out of a box around it.
 * Left out: the team status row and the header's chips, one line each that scrolls in its own box (design language,
 * a member's name), text cut with "…" on purpose, and a drawer off the screen.
 */
async function namesFit(page: Page, what: string): Promise<void> {
  const over = await page.evaluate(
    (marks) => {
      const width = document.documentElement.clientWidth;
      const found = new Set<string>();
      if (document.documentElement.scrollWidth > width + 1) found.add('the page scrolls sideways');
      const label = (el: Element) => [el.tagName.toLowerCase(), ...el.classList].join('.');
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!marks.some((m) => node.textContent?.includes(m))) continue;
        const el = node.parentElement!;
        if (el.closest('.team-status, .team-chips') || !el.checkVisibility()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()].filter((r) => r.width > 0);
        const boxes: Element[] = [];
        let left = lines.length === 0;
        for (let a: Element | null = el; a && a !== document.body && !left; a = a.parentElement) {
          const style = getComputedStyle(a);
          const r = a.getBoundingClientRect();
          // Off the screen (a drawer), hidden for screen readers only, or cut with "…" on purpose.
          left = r.right <= 0 || r.left >= width || r.width <= 2 || (style.textOverflow === 'ellipsis' && style.overflowX !== 'visible');
          if (left || style.display === 'inline' || style.display === 'contents') continue;
          boxes.push(a);
          if (style.overflowX !== 'visible' && a.scrollWidth > a.clientWidth + 1) found.add(`${label(a)} scrolls sideways`);
        }
        if (left) continue;
        for (const line of lines) {
          if (line.left < -1 || line.right > width + 1) found.add(`${label(el)} runs past the screen`);
          for (const box of boxes) {
            const r = box.getBoundingClientRect();
            if (line.left < r.left - 1 || line.right > r.right + 1) found.add(`${label(el)} runs out of ${label(box)}`);
          }
        }
      }
      return [...found];
    },
    [LONG_NAME.slice(0, 10), OTHER_NAME.slice(0, 14)],
  );
  expect(over, what).toEqual([]);
}

test.describe('on a phone', () => {
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
  // Firefox has no mobile emulation.
  test.skip(({ browserName }) => browserName === 'firefox', 'no mobile emulation in Firefox');

  test('pairs a phone after installing Tailscale, using a single-use sign-in link', async ({ page, browser, relay }) => {
    await page.goto(relay.base + '/?pair=1#code=' + (await relay.newSignInCode()));
    const card = page.locator('#settings-home-screen');
    await expect(page).toHaveURL(/#\/settings\/home-screen$/);
    await expect(page.locator('#settings-browsers').getByRole('button', { name: 'Sign in another device' })).toHaveCount(0);
    await card.locator('.guide-pairing > summary').click();
    await card.locator('.phone-setup summary').click();
    await expect(card.getByRole('img', { name: 'Need Tailscale on your other device?' })).toBeVisible();
    await expect(card.getByRole('link', { name: /official Tailscale/ })).toHaveAttribute('href', 'https://tailscale.com/download');
    await expect(card.locator('.browsers-code')).toHaveCount(0);
    // Stand in for the desktop's Serve address, retaining the actual code from the server.
    const origin = 'https://computer.example.ts.net:8443';
    await page.route('**/api/auth/codes', async (route) => {
      const reply = await route.fetch();
      await route.fulfill({ response: reply, json: { ...(await reply.json()), phoneUrl: origin } });
    });
    await card.getByRole('button', { name: 'Sign in another device' }).tap();
    await expect(card.getByRole('img', { name: 'Scan to sign in to Harness Relay' })).toBeVisible();
    const link = new URL((await card.locator('.browsers-code-link').innerText()).trim());
    expect(link.origin).toBe(origin);
    expect(link.hash).toMatch(/^#code=[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    const phone = await browser.newContext();
    try {
      const paired = await phone.newPage();
      // The offline fixture serves the same host at its loopback address.
      await paired.goto(relay.base + '/' + link.hash);
      await expect(paired.locator('.app main.main')).toBeVisible();
      await expect(paired).not.toHaveURL(/#code=/);
      const used = await phone.request.post(relay.base + '/api/auth/login', { data: { code: link.hash.slice(6) } });
      expect(used.status()).toBe(400);
    } finally {
      await phone.close();
    }
  });

  test('recovers a lost send response and a stale approval, then downloads the result', async ({ page, relay, context }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    const messages = '/api/conversations/' + id + '/messages';
    const text = 'Make the report e2e:approve e2e:write=report.md';
    await page.route(
      '**' + messages,
      async (route) => {
        const accepted = await route.fetch();
        expect(accepted.status()).toBe(202);
        await route.abort('connectionreset');
      },
      { times: 1 },
    );
    await composer(page).fill(text);
    await page.locator('.composer-row .send').tap();
    await expect(composer(page)).toHaveValue(text);
    await expect(page.locator('.approval-card')).toBeVisible();
    // An unrelated, refused draft must not replace the uncertain first delivery.
    await page.route('**' + messages, (route) => route.fulfill({ status: 409, json: { error: 'Draft refused' } }), { times: 1 });
    await composer(page).fill('A different draft');
    await page.locator('.composer-row .send').tap();
    await expect(page.getByRole('alert')).toContainText('Draft refused');
    await composer(page).fill(text);
    await page.locator('.composer-row .send').tap();
    await expect(composer(page)).toHaveValue('');
    await expect(page.locator('.msg-user')).toHaveCount(1);
    await expect(page.locator('.approval-card')).toHaveCount(1);
    const approval = (await page.locator('.approval-card').getAttribute('id'))!.slice('approval-'.length);
    await context.setOffline(true);
    // Another signed-in client answers while the phone cannot receive the result.
    await page.evaluate(() =>
      navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'relay:open', url: location.href } })),
    );
    await expect(page.locator('.approval-card button').first()).toBeDisabled();
    await relay.api('/api/conversations/' + id + '/approvals/' + approval, { body: { allow: true } });
    await context.setOffline(false);
    await expect(page.locator('.approval-done')).toContainText('Allowed');
    await expect(await finishedReply(page, 'Claude')).toContainText('I wrote report.md.');
    await expect(page.locator('.msg-user')).toHaveCount(1);
    await page.getByRole('button', { name: 'More', exact: true }).tap();
    await page.locator('.chat-head').getByRole('button', { name: 'Files' }).tap();
    const panel = page.getByRole('dialog', { name: 'Files' });
    await panel.getByTitle('report.md', { exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      panel.getByRole('link', { name: 'Download', exact: true }).click(),
    ]);
    expect(readFileSync(await download.path(), 'utf8')).toBe('Written by Claude (Anthropic Claude Code).\n');
  });

  for (const lang of ['en', 'zh-TW'] as const)
    test.describe(lang, () => {
      test.use({ lang });
      test(`the message box's text sits in the middle of its 44px buttons, empty, typed and while the team works (${lang})`, async ({
        page,
        relay,
      }) => {
        await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
        // By touch, Enter writes a new line: Send is tapped.
        const sendNow = async (text: string) => {
          await composer(page).fill(text);
          await page.locator('.composer .send').tap();
        };
        await sendNow('Hi');
        const reply = await finishedReply(page, 'Claude');
        await expect(page.locator('.composer .mic-button')).toHaveCSS('height', '44px');
        expect(await composerRowOffset(page)).toBeLessThanOrEqual(1);
        await composer(page).fill(lang === 'en' ? 'A follow-up question' : '想接著問的問題');
        expect(await composerRowOffset(page)).toBeLessThanOrEqual(1);
        await composer(page).fill('');

        // The private side follow-up input row must also center its text against its 44px touch buttons
        // on both phone and tablet viewports, empty (placeholder) and with one line typed.
        const copy = lang === 'en' ? en : zhTW;
        await reply.getByRole('button', { name: copy.message.followUp('Claude'), exact: true }).tap();
        const sidePanel = page.locator('.side-follow-up-panel');
        await expect(sidePanel).toBeVisible();
        const sideInput = sidePanel.locator('.side-follow-up-input-row textarea');
        const initialViewport = page.viewportSize()!;
        for (const [width, height] of [
          [320, 568],
          [390, 844],
          [768, 1024],
          [1024, 768],
        ] as const) {
          await page.setViewportSize({ width, height });
          await expect(sidePanel.locator('.side-follow-up-send')).toHaveCSS('height', '44px');
          expect(await composerRowOffset(page, '.side-follow-up-input-row'), `${lang} empty @ ${width}x${height}`).toBeLessThanOrEqual(1);
          const sample = width <= 320 ? (lang === 'en' ? 'Why?' : '為什麼？') : lang === 'en' ? 'Why this approach?' : '為什麼用這個做法？';
          await sideInput.fill(sample);
          expect(await composerRowOffset(page, '.side-follow-up-input-row'), `${lang} typed @ ${width}x${height}`).toBeLessThanOrEqual(1);
          await sideInput.fill('');
        }
        await page.setViewportSize(initialViewport);
        await sidePanel.locator('.side-follow-up-head > button').tap();
        await expect(sidePanel).toBeHidden();

        await sendNow('Go slowly e2e:slow=8');
        await expect(page.locator('.composer .stop')).toBeVisible();
        expect(await composerRowOffset(page)).toBeLessThanOrEqual(1);
      });
    });

  test('the sidebar opens from the menu, and a chat works by touch', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'On the go');
    // The sidebar is tucked away until the menu opens it.
    await expect(page.locator('.sidebar')).not.toBeInViewport();
    // The menu's three lines sit in the middle of its button (an icon, not a text glyph on a baseline; no
    // padding, which WebKit's default puts 1px more of below than above).
    const menu = page.getByRole('button', { name: 'Open menu' });
    const [box, icon] = [(await menu.boundingBox())!, (await menu.locator('svg').boundingBox())!];
    expect(Math.abs(icon.x + icon.width / 2 - (box.x + box.width / 2))).toBeLessThanOrEqual(0.1);
    expect(Math.abs(icon.y + icon.height / 2 - (box.y + box.height / 2))).toBeLessThanOrEqual(0.1);
    await menu.tap();
    await expect(page.locator('.conv-link', { hasText: 'On the go' })).toBeInViewport();
    // Going somewhere closes it again.
    await page.getByRole('button', { name: 'New chat' }).first().tap();
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    await expect(page.locator('.sidebar')).not.toBeInViewport();
    await page.getByRole('button', { name: 'Open menu' }).tap();
    await page.locator('.conv-link', { hasText: 'On the go' }).tap();
    await expect(page.locator('.sidebar')).not.toBeInViewport();

    await expect(composer(page)).toBeVisible();
    await composer(page).fill('Quick question');
    // On a touch screen Enter is a new line: the send button sends.
    await page.getByRole('button', { name: 'Send' }).tap();
    await expect(page.locator('.msg-user', { hasText: 'Quick question' })).toBeVisible();
    await expect(await finishedReply(page, 'Grok')).toContainText('You said: “Quick question”.');

    // The header's actions are under ⋯.
    await page.getByRole('button', { name: 'More', exact: true }).tap();
    await page.locator('.chat-head').getByRole('button', { name: 'Files' }).tap();
    await expect(page.getByRole('dialog', { name: 'Files' })).toBeVisible();
  });

  test('a swipe right opens the sidebar and a swipe left closes it; a scroll, a swipe in the message box or on a wide screen does not, and a wide screen closes it', async ({
    page,
    relay,
  }) => {
    await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Swiped open');
    const sidebar = page.locator('.sidebar');
    const messages = page.locator('.messages');
    await expect(sidebar).not.toBeInViewport();

    // Up and down is a scroll, also one that goes more than a swipe's distance sideways.
    await swipe(messages, 60, -150);
    expect(await drawerOpen(page)).toBe(false);
    // A swipe right anywhere on the chat, not only from the screen's edge.
    await swipe(messages, 150);
    await expect(page.locator('.conv-link', { hasText: 'Swiped open' })).toBeInViewport();
    // Wholly in view (it slides in) before a finger goes on it.
    await expect(sidebar).toBeInViewport({ ratio: 1 });
    // A swipe left on the sidebar closes it, and one on the dimmed page beside it (right of its 268px).
    await swipe(sidebar, -150);
    await expect(sidebar).not.toBeInViewport();
    await swipe(messages, 150);
    await expect(sidebar).toBeInViewport({ ratio: 1 });
    await swipe(page.locator('.sidebar-scrim'), -150, 0, { at: [0.85, 0.5] });
    await expect(sidebar).not.toBeInViewport();

    // In the message box the finger moves the caret.
    await swipe(composer(page), 150);
    expect(await drawerOpen(page)).toBe(false);

    // Once the screen is wide enough for it to be no drawer, it closes: narrow again, it is shut.
    await swipe(messages, 150);
    await expect(sidebar).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect.poll(() => drawerOpen(page)).toBe(false);
    // On a wide screen a swipe does nothing.
    await swipe(messages, 150);
    expect(await drawerOpen(page)).toBe(false);
    await page.setViewportSize(viewport);
    await expect(sidebar).not.toBeInViewport();
  });

  test('a quick flick opens the sidebar; a slow short drag, a cancelled touch, a long press, a second finger, a dialog or selected text do not', async ({
    page,
    relay,
    browserName,
  }) => {
    await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Flicked open');
    const messages = page.locator('.messages');
    const sidebar = page.locator('.sidebar');
    await tapSend(page, 'Quick question');
    await finishedReply(page, 'Grok');

    // 40px, short of a swipe's 50: lifted at once it is a flick, cancelled it is nothing.
    await swipe(messages, 40, 0, { cancel: true });
    expect(await drawerOpen(page)).toBe(false);
    await swipe(messages, 40);
    await expect(sidebar).toBeInViewport({ ratio: 1 });
    await swipe(page.locator('.sidebar-scrim'), -40, 0, { at: [0.85, 0.5] });
    await expect(sidebar).not.toBeInViewport();
    // The same 40px slowly, stopped a moment before it lifts.
    await gesture(messages, [
      { type: 'touchstart', touches: [[0, 0, 0]], changed: [[0, 0, 0]] },
      { type: 'touchmove', touches: [[0, 12, 0]], changed: [[0, 12, 0]], wait: 30 },
      { type: 'touchmove', touches: [[0, 25, 0]], changed: [[0, 25, 0]], wait: 150 },
      { type: 'touchmove', touches: [[0, 40, 0]], changed: [[0, 40, 0]], wait: 150 },
      { type: 'touchend', touches: [], changed: [[0, 40, 0]], wait: 150 },
    ]);
    expect(await drawerOpen(page)).toBe(false);
    // A long press (450ms) before the finger moves: it selects text.
    await gesture(messages, [
      { type: 'touchstart', touches: [[0, 0, 0]], changed: [[0, 0, 0]] },
      ...[1, 2, 3, 4, 5, 6].map((i): TouchStep => ({
        type: 'touchmove',
        touches: [[0, 25 * i, 0]],
        changed: [[0, 25 * i, 0]],
        wait: i === 1 ? 450 : 0,
      })),
      { type: 'touchend', touches: [], changed: [[0, 150, 0]] },
    ]);
    expect(await drawerOpen(page)).toBe(false);

    // A second finger on the screen: a pinch or a scroll, not a swipe.
    await gesture(messages, [
      { type: 'touchstart', touches: [[0, 0, 0]], changed: [[0, 0, 0]] },
      { type: 'touchmove', touches: [[0, 20, 0]], changed: [[0, 20, 0]] },
      {
        type: 'touchstart',
        touches: [
          [0, 20, 0],
          [1, 0, 120],
        ],
        changed: [[1, 0, 120]],
      },
      {
        type: 'touchmove',
        touches: [
          [0, 150, 0],
          [1, 130, 120],
        ],
        changed: [
          [0, 150, 0],
          [1, 130, 120],
        ],
      },
      { type: 'touchend', touches: [[1, 130, 120]], changed: [[0, 150, 0]] },
      { type: 'touchend', touches: [], changed: [[1, 130, 120]] },
    ]);
    expect(await drawerOpen(page)).toBe(false);

    // Text selected in a message: the finger may be dragging its handles.
    await page.locator('.msg-user', { hasText: 'Quick question' }).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
    });
    await swipe(messages, 150);
    expect(await drawerOpen(page)).toBe(false);
    await page.evaluate(() => document.getSelection()!.removeAllRanges());
    // Text selected in the message box is the box's own: a swipe on the chat still opens the sidebar.
    await composer(page).fill('Some words');
    await composer(page).evaluate((box: HTMLTextAreaElement) => {
      box.focus();
      box.select();
    });
    if (browserName === 'chromium') expect(await page.evaluate(() => document.getSelection()?.type)).toBe('Range');
    await swipe(messages, 150);
    await expect(sidebar).toBeInViewport({ ratio: 1 });
    await swipe(sidebar, -150);
    await expect(sidebar).not.toBeInViewport();
    // Also once the box has lost the focus, its selection kept (Chromium still calls it a Range then).
    await composer(page).evaluate((box: HTMLTextAreaElement) => box.blur());
    if (browserName === 'chromium') expect(await page.evaluate(() => document.getSelection()?.type)).toBe('Range');
    await swipe(messages, 150);
    await expect(sidebar).toBeInViewport({ ratio: 1 });
    await swipe(sidebar, -150);
    await expect(sidebar).not.toBeInViewport();

    // A dialog has the page; once it is closed, a swipe opens the sidebar again.
    await page.getByRole('button', { name: 'More', exact: true }).tap();
    await page.locator('.chat-head').getByRole('button', { name: 'Files' }).tap();
    const files = page.getByRole('dialog', { name: 'Files' });
    await expect(files).toBeVisible();
    await swipe(files, 150);
    expect(await drawerOpen(page)).toBe(false);
    // Beside it too, on its dimmed backdrop: an open dialog has the page.
    await swipe(page.locator('.modal-scrim'), 150, 0, { at: [0.01, 0.5] });
    expect(await drawerOpen(page)).toBe(false);
    await page.keyboard.press('Escape');
    await expect(files).toBeHidden();
    await swipe(messages, 150);
    await expect(sidebar).toBeInViewport({ ratio: 1 });
  });

  test("a swipe on a code block scrolled sideways is the code block's, and one on a video is the video's", async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'clip.webm'), Buffer.from(CLIP, 'base64'));
    await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Wide code');
    await tapSend(page, 'A clip ![clip](clip.webm) e2e:widecode');
    const reply = await finishedReply(page, 'Grok');
    const sidebar = page.locator('.sidebar');

    // The code block scrolls sideways (highlight.js's code element does).
    const code = reply.locator('pre code');
    expect(await code.evaluate((el) => [getComputedStyle(el).overflowX, el.scrollWidth > el.clientWidth + 100])).toEqual(['auto', true]);
    await code.evaluate((el) => {
      el.scrollLeft = 120;
    });
    await swipe(code, 150, 0, { at: [0.3, 0.5] });
    expect(await drawerOpen(page)).toBe(false);
    // Back at its start, the swipe is the sidebar's.
    await code.evaluate((el) => {
      el.scrollLeft = 0;
    });
    await swipe(code, 150, 0, { at: [0.3, 0.5] });
    await expect(sidebar).toBeInViewport({ ratio: 1 });
    await swipe(page.locator('.sidebar-scrim'), -150, 0, { at: [0.85, 0.5] });
    await expect(sidebar).not.toBeInViewport();

    // A video's seek bar moves with the finger: the video, controls and all, keeps the move.
    const video = reply.locator('video');
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
    await swipe(video, 150, 0, { at: [0.2, 0.9] });
    expect(await drawerOpen(page)).toBe(false);
  });

  test("with the browser's own touches, a swipe and a flick open and close the sidebar, and a code block scrolled sideways scrolls back instead", async ({
    page,
    relay,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', "the browser's own touches are sent through Chromium's DevTools protocol");
    await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Real touches');
    await tapSend(page, 'Show me e2e:widecode');
    const reply = await finishedReply(page, 'Grok');
    const sidebar = page.locator('.sidebar');
    const scrim = page.locator('.sidebar-scrim');
    const messages = page.locator('.messages');

    // A swipe right on the chat, and a swipe left beside the sidebar.
    await browserSwipe(page, ...(await middle(messages)), 150);
    await expect(sidebar).toBeInViewport({ ratio: 1 });
    await browserSwipe(page, ...(await middle(scrim, 0.85)), -150);
    await expect(sidebar).not.toBeInViewport();
    // A flick: 40px in 32ms (Chromium sends no move under 15px).
    await browserSwipe(page, ...(await middle(messages)), 40, { steps: 4 });
    await expect(sidebar).toBeInViewport({ ratio: 1 });
    await browserSwipe(page, ...(await middle(scrim, 0.85)), -40, { steps: 4 });
    await expect(sidebar).not.toBeInViewport();
    // Slowly, 40px in 400ms, it is no flick.
    await browserSwipe(page, ...(await middle(messages)), 40, { steps: 4, ms: 100 });
    expect(await drawerOpen(page)).toBe(false);

    // The browser scrolls the code block back with the finger, and the sidebar stays shut.
    const code = reply.locator('pre code');
    await code.evaluate((el) => {
      el.scrollLeft = 120;
    });
    await browserSwipe(page, ...(await middle(code, 0.3)), 150);
    await expect.poll(() => code.evaluate((el) => el.scrollLeft)).toBeLessThan(120);
    expect(await drawerOpen(page)).toBe(false);
    // Back at its start, the swipe is the sidebar's.
    await expect.poll(() => code.evaluate((el) => el.scrollLeft)).toBe(0);
    await browserSwipe(page, ...(await middle(code, 0.3)), 150);
    await expect(sidebar).toBeInViewport({ ratio: 1 });
  });

  test.describe('with the guided tour', () => {
    test.use({ tour: true });

    test('a swipe over the guided tour leaves the sidebar shut, and opens it once the tour is closed', async ({ page }) => {
      const tour = page.getByRole('dialog', { name: 'Guided tour' });
      // A first visit: the home page offers the tour.
      await page.locator('.home-actions').getByRole('button', { name: 'Take the tour' }).tap();
      await expect(tour).toBeVisible();
      await swipe(tour, 150);
      expect(await drawerOpen(page)).toBe(false);
      await tour.getByRole('button', { name: 'Close the tour' }).tap();
      await expect(tour).toBeHidden();
      await swipe(page.locator('.main'), 150);
      await expect(page.locator('.sidebar')).toBeInViewport({ ratio: 1 });
    });
  });

  test("the menu button tells of unread notifications; one opened from the drawer's bell closes the drawer, also for the chat on screen", async ({
    page,
    relay,
  }) => {
    await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'On the go');
    // As if the window were behind another: the chat on screen reads nothing of its own.
    await page.evaluate(() => void (document.hasFocus = () => false));
    await composer(page).fill('Quick question');
    await page.getByRole('button', { name: 'Send' }).tap();
    await finishedReply(page, 'Grok');
    const menu = page.getByRole('button', { name: 'Open menu (1 unread notification)' });
    await expect(menu).toBeVisible();
    await expect(menu.locator('.menu-dot')).toBeVisible();

    await menu.tap();
    const bell = page.locator('.sidebar .brand').getByRole('button', { name: 'Notifications (1 unread)' });
    await expect(bell).toBeInViewport();
    await expect(bell.locator('.inbox-badge')).toHaveText('1');
    await bell.tap();
    const dialog = page.getByRole('dialog', { name: 'Notifications' });
    const item = dialog.locator('.inbox-item');
    await expect(item).toHaveCount(1);
    await expect(item).toContainText('Grok finished replying');
    // The chat it opens is the one on screen: the address stays, the dialog and the drawer close.
    await item.tap();
    await expect(dialog).toBeHidden();
    await expect(page.locator('.sidebar')).not.toBeInViewport();
    await expect(page.getByRole('button', { name: 'Open menu', exact: true })).toBeVisible();
    await expect(page.locator('.menu-dot')).toHaveCount(0);
  });

  test('the menu button tells of a chat waiting for a decision with an amber dot; the drawer is 85% of the screen', async ({
    page,
    relay,
  }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Needs me');
    await composer(page).fill('Print a line e2e:approve');
    await page.getByRole('button', { name: 'Send' }).tap();
    const card = page.getByRole('region', { name: '@Claude wants to run a command' });
    await expect(card).toBeVisible();
    // Seen with the drawer closed: an amber dot, and its name says so.
    const menu = page.getByRole('button', { name: 'Open menu, 1 thing needs your decision' });
    await expect(menu.locator('.menu-dot.warn')).toBeVisible();
    await menu.tap();
    const drawer = page.locator('.sidebar');
    await expect(drawer).toBeInViewport({ ratio: 1 });
    const width = page.viewportSize()!.width;
    expect(Math.round((await drawer.boundingBox())!.width)).toBe(Math.round(Math.min(width * 0.85, 320)));
    await expect(page.locator('.conv-item', { hasText: 'Needs me' }).locator('.conv-status')).toHaveText('Needs your decision');
    await page.locator('.sidebar-scrim').tap({ position: { x: width - 10, y: 200 } });
    await expect(drawer).not.toBeInViewport();
    // Answered: the plain menu button again.
    await card.getByRole('button', { name: 'Allow', exact: true }).tap();
    await finishedReply(page, 'Claude');
    await expect(page.getByRole('button', { name: 'Open menu', exact: true })).toBeVisible();
    await expect(page.locator('.menu-dot')).toHaveCount(0);
  });

  test('the menu button dot shows amber for Needs attention, blue for unseen suggestions, and stays quiet once suggestions are seen', async ({
    page,
    relay,
  }) => {
    // 1. Project Needs-attention item with deciding === 0 -> amber dot + accurate "needs attention" label.
    const group = await relay.api<{ id: string }>('/api/groups', { body: { name: 'Mobile Ops' } });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Track mobile inbox', start: 'manual', review: 'manual' },
    });
    const convId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Mobile Ledger');
    await relay.api(`/api/conversations/${convId}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
    await composer(page).fill('Track mobile dot tone e2e:ledger=decision');
    await page.getByRole('button', { name: 'Send' }).tap();
    await finishedReply(page, 'Claude');
    // Settle the manual task-review hand-back so deciding === 0 while the pending ledger entry stays in Needs attention.
    await expect(page.locator('.msg-system').last()).toContainText('This task is done and waits for your review.', { timeout: TURN_MS });
    await relay.api(`/api/conversations/${convId}/task-review`, { method: 'POST', body: {} });
    await page.goto(`${relay.base}/#/`);
    await expect.poll(async () => (await relay.api<unknown[]>('/api/notifications')).length, { timeout: 10_000 }).toBeGreaterThan(0);
    await relay.api('/api/notifications/read', { method: 'POST', body: { all: true } });
    const attnMenu = page.getByRole('button', { name: 'Open menu (1 needs attention)' });
    await expect(attnMenu).toBeVisible({ timeout: 15_000 });
    await expect(attnMenu.locator('.menu-dot.warn')).toBeVisible();

    // Clear the attention item by approving the ledger entry -> menu button returns to plain state.
    const ledger = await relay.api<{ entries: { id: string }[] }>(`/api/groups/${group.id}/task/ledger`);
    await relay.api(`/api/groups/${group.id}/task/ledger/${ledger.entries[0]!.id}`, { method: 'PATCH', body: { state: 'active' } });
    await expect(page.getByRole('button', { name: 'Open menu', exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.menu-dot')).toHaveCount(0);

    // 2. Unseen suggestion from the answered chat -> blue info dot + accurate "1 suggestion" label.
    await relay.api('/api/suggestions/settings', { method: 'PUT', body: { enabled: true } });
    await relay.api('/api/suggestions/look', { method: 'POST', body: {} });
    await expect
      .poll(async () => (await relay.api<{ suggestions: { state: string }[] }>('/api/suggestions')).suggestions.length, {
        timeout: TURN_MS,
      })
      .toBe(1);
    const suggMenu = page.getByRole('button', { name: 'Open menu (1 suggestion)' });
    await expect(suggMenu).toBeVisible({ timeout: 15_000 });
    await expect(suggMenu.locator('.menu-dot.info')).toBeVisible();

    // 3. View Suggestions tab -> suggestion is marked seen -> mobile menu dot goes quiet while bell keeps calm idle badge "1".
    await suggMenu.tap();
    const bell = page.locator('.sidebar .brand').getByRole('button', { name: 'Notifications (1 suggestion)' });
    await expect(bell).toBeInViewport();
    await expect(bell.locator('.inbox-badge')).toHaveAttribute('data-tone', 'suggestions');
    await bell.tap();
    const dialog = page.getByRole('dialog', { name: 'Notifications' });
    await expect(dialog.getByRole('tab', { name: /Suggestions/ })).toHaveAttribute('aria-selected', 'true');
    await expect
      .poll(async () => (await relay.api<{ suggestions?: { unread: number } }>('/api/notifications/summary')).suggestions?.unread ?? 0, {
        timeout: 15_000,
      })
      .toBe(0);
    await dialog.getByRole('button', { name: 'Close' }).tap();
    await expect(bell.locator('.inbox-badge')).toHaveText('1');
    await expect(bell.locator('.inbox-badge')).toHaveAttribute('data-tone', 'idle');
    await page.locator('.sidebar-scrim').tap({ position: { x: 350, y: 200 } });
    await expect(page.getByRole('button', { name: 'Open menu', exact: true })).toBeVisible();
    await expect(page.locator('.menu-dot')).toHaveCount(0);
  });

  test("a conversation's ⋯ shows without hovering, 44 to tap, and its Pin lists it above the groups, its corner pin shown from then on", async ({
    page,
    relay,
  }) => {
    await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Pin me');
    // Somewhere else, so that a tap on the conversation opens it.
    await page.getByRole('button', { name: 'Open menu' }).tap();
    await page.getByRole('button', { name: 'New chat' }).first().tap();
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    await page.getByRole('button', { name: 'Open menu' }).tap();
    const item = page.locator('.conv-item', { hasText: 'Pin me' });
    await expect(item).toBeInViewport();
    // No hover on a touch screen: the ⋯ is shown all along, a finger's size; the corner pin only once pinned.
    const rowMore = item.getByRole('button', { name: 'More for "Pin me"' });
    await expect(rowMore).toHaveCSS('opacity', '1');
    const size = (await rowMore.boundingBox())!;
    expect(size.width).toBeGreaterThanOrEqual(44);
    expect(size.height).toBeGreaterThanOrEqual(44);
    await expect(item.getByRole('button', { name: 'Pin "Pin me"' })).toHaveCSS('opacity', '0');
    await (await rowMenu(page, item)).getByRole('menuitem', { name: 'Pin', exact: true }).tap();
    const pinned = page.getByRole('region', { name: 'Pinned', exact: true });
    await expect(pinned.locator('.conv-title-text')).toHaveText(['Pin me']);
    // The sections' heads as on a desktop, each title close to what it holds; only Groups', with its ⋯ a
    // finger's size, is as tall as the ⋯.
    const list = page.getByRole('navigation', { name: 'Conversations' });
    for (const name of ['Pinned', 'Projects', 'Chats']) {
      const head = (await list.getByLabel(name, { exact: true }).locator('.sidebar-section-head').boundingBox())!;
      expect(head.height).toBeLessThanOrEqual(28.5);
    }
    const groupsMore = (await list.getByRole('button', { name: 'More for "Groups"', exact: true }).boundingBox())!;
    expect(groupsMore.width).toBeGreaterThanOrEqual(44);
    expect(groupsMore.height).toBeGreaterThanOrEqual(44);
    const groupsHead = (await list.getByLabel('Groups', { exact: true }).locator('.sidebar-section-head').boundingBox())!;
    expect(groupsHead.height).toBeGreaterThanOrEqual(44);
    await expect(page.getByRole('button', { name: 'Unpin "Pin me"' })).toHaveCount(2);
    for (const corner of await page.getByRole('button', { name: 'Unpin "Pin me"' }).all()) await expect(corner).toHaveCSS('opacity', '1');
    // A tap on the conversation still opens it: the pin is over its corner only.
    await pinned.locator('.conv-link').tap();
    await expect(page.locator('.chat-title')).toHaveText('Pin me');
    await expect(page.locator('.sidebar')).not.toBeInViewport();
    const more = page.getByRole('button', { name: 'More', exact: true });
    await more.tap();
    await page.locator('.chat-head').getByRole('button', { name: 'Unpin', exact: true }).tap();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(more).toBeFocused();
    await page.getByRole('button', { name: 'Open menu' }).tap();
    await expect(pinned.locator('.conv-item')).toHaveCount(0);
    await expect(pinned.locator('.sidebar-section-empty')).toHaveText(
      'No pinned items yet. Choose Pin in a chat, group or project’s menu.',
    );
    await expect(rowMore).toBeInViewport();
    await expect(item.getByRole('button', { name: 'Pin "Pin me"' })).toHaveCSS('opacity', '0');
  });

  test('a long message keeps the page from scrolling sideways', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await composer(page).fill(`A very long word: ${'x'.repeat(300)} e2e:markdown`);
    await page.getByRole('button', { name: 'Send' }).tap();
    await finishedReply(page, 'Claude');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("Harness Relay's note in a reply that names a long path wraps inside the reply, on a narrow phone too", async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await composer(page).fill('Look around e2e:retry');
    await page.getByRole('button', { name: 'Send' }).tap();
    const reply = await finishedReply(page, 'Claude');
    const notice = reply.locator('.msg-notice');
    await expect(notice).toContainText("could not open 'runtime-cache/sglang/flashinfer/autotune/0.7.4/sm121/");
    for (const width of [viewport.width, 320]) {
      await page.setViewportSize({ width, height: viewport.height });
      // The path breaks where the line ends: none of the note runs past it, cut off at the reply's edge.
      expect(await notice.evaluate((el) => el.scrollWidth - el.clientWidth), `${width}px`).toBeLessThanOrEqual(1);
      const [note, box] = await Promise.all([notice.boundingBox(), reply.boundingBox()]);
      expect(note!.x + note!.width, `${width}px`).toBeLessThanOrEqual(box!.x + box!.width + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    }
  });

  test('an answered long command keeps to one line and opens to all of it, and nothing scrolls sideways', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await composer(page).fill('Print a line e2e:approve=long');
    await page.getByRole('button', { name: 'Send' }).tap();
    await page.getByRole('region', { name: '@Claude wants to run a command' }).getByRole('button', { name: 'Allow', exact: true }).tap();
    const line = (await finishedReply(page, 'Claude')).locator('.approval-fold');
    const summary = line.locator('summary');
    await expect(summary).toContainText('Allowed');
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    // The command's first line, cut where the line ends, and the answer beside it: one line.
    const head = line.locator('.approval-head-line');
    const [headBox, outcomeBox] = await Promise.all([head.boundingBox(), line.locator('.approval-outcome').boundingBox()]);
    expect(Math.abs(headBox!.y - outcomeBox!.y)).toBeLessThanOrEqual(2);
    expect(await sideways()).toBeLessThanOrEqual(1);
    await summary.tap();
    const full = line.locator('.approval-full');
    await expect(full).toBeVisible();
    // Its long line wraps inside the box.
    expect(await full.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await sideways()).toBeLessThanOrEqual(1);
  });

  test('grouped resolved approvals have a 44px touch target and never overflow at 320px', async ({ page, relay }) => {
    await page.setViewportSize({ width: 320, height: viewport.height });
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'read-only' });
    await composer(page).fill('Run four times e2e:approve=repeat');
    await page.getByRole('button', { name: 'Send' }).tap();
    await page
      .getByRole('region', { name: '@Claude wants to run a command' })
      .getByRole('button', { name: /^Always allow/ })
      .tap();
    const reply = await finishedReply(page, 'Claude');
    const group = reply.locator('.approval-group');
    const summary = group.locator('> summary');
    await expect(summary).toBeVisible();
    const box = await summary.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await summary.tap();
    await expect(group.locator('> ul > li')).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });

  test.describe("a member that ran out of its plan's usage", () => {
    // Its usage says the plan is used up, and when it resets.
    test.use({ serverEnv: { E2E_EXHAUSTED_CLIS: 'claude' } });

    test("its reply's Cancel of the answer after the reset is a 44px target, under the sentence at 320px, and takes it away", async ({
      page,
      relay,
    }) => {
      await page.setViewportSize({ width: 320, height: viewport.height });
      await openTeamChat(page, relay, [
        { name: 'Claude', provider: 'claude' },
        { name: 'Codex', provider: 'codex' },
      ]);
      await composer(page).fill('Compare the vendors e2e:usagelimit@claude');
      await page.getByRole('button', { name: 'Send' }).tap();
      await finishedReply(page, 'Codex');
      const line = replies(page, 'Claude').last().locator('.limit-retry');
      const cancel = line.getByRole('button', { name: "Cancel @Claude's answer once the limit resets" });
      await expect(cancel).toBeVisible();
      await cancel.scrollIntoViewIfNeeded();
      const [text, button] = await Promise.all([line.locator('.muted').boundingBox(), cancel.boundingBox()]);
      expect(button!.height).toBeGreaterThanOrEqual(44);
      expect(button!.y).toBeGreaterThanOrEqual(text!.y + text!.height - 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      await cancel.tap();
      await expect(line).toHaveCount(0);
    });
  });

  test.describe("a member's name of 32 letters with no spaces", () => {
    // Focus reading on, as by default for users: the round's digest names the members too.
    test.use({ serverEnv: { RELAY_FOCUS_READING: 'on' } });
    const long = LONG_NAME;
    const other = OTHER_NAME;

    test('wraps where a reply, a decision, the review, a question and the @ menu show it, and nothing scrolls sideways at 320px', async ({
      page,
      relay,
    }) => {
      test.setTimeout(TURN_MS * 3);
      await page.setViewportSize({ width: 320, height: viewport.height });
      const id = await openTeamChat(
        page,
        relay,
        [
          { name: long, provider: 'claude' },
          { name: other, provider: 'claude' },
        ],
        { leadReview: true },
      );
      const post = (text: string) => relay.api(`/api/conversations/${id}/messages`, { body: { text, attachments: [] } });

      // Each member asks to run a command: its card's title names it.
      await post(`Hi @${long} and @${other} e2e:approve`);
      for (const name of [long, other]) {
        const card = page.locator('.approval-card').first();
        await expect(card.locator('.approval-head > strong')).toContainText(`@${name}`, { timeout: TURN_MS });
        await namesFit(page, `@${name}'s approval`);
        await card.getByRole('button', { name: 'Allow', exact: true }).tap();
      }
      // Their replies' heads, the lead review's @name, and the round's digest: what needs the user names the member.
      await expect(reviewCards(page)).toHaveCount(1, { timeout: TURN_MS });
      await expect(reviewCards(page).locator('.review-reply-link').first()).toContainText(`@${long}`);
      await expect(page.locator('.msg-head strong').filter({ hasText: other })).toHaveCount(1);
      await expect(page.locator('.focus-digest .focus-need-text').first()).toContainText(`@${long}`);
      // A name that wraps there starts each line at the same edge, not centred as a button's words are.
      await expect(reviewCards(page).locator('.review-reply-link').first()).toHaveCSS('text-align', 'start');
      await namesFit(page, 'the replies, the review and the digest');
      // A question waits: its card, and the line over the message box.
      await post(`Which one @${long} e2e:ask`);
      await expect(page.locator('.approval-banner')).toContainText(`@${long}`, { timeout: TURN_MS });
      await expect(page.locator('.ask-card .muted').last()).toContainText(`@${long}`);
      await namesFit(page, 'a question waiting');
      // The @ menu.
      await composer(page).fill('@');
      await expect(page.locator('.mention-menu li > strong')).toHaveText([`@${long}`, `@${other}`]);
      await namesFit(page, 'the @ menu');
      // There the role gives way first, then the name: the program's name stays on one line, and the role, cut
      // with "…", gives its room to the name.
      const first = page.locator('.mention-menu li').first();
      const [program, role] = await Promise.all([
        first.locator('> .muted.small:not(.ellipsis)').boundingBox(),
        first.locator('> .ellipsis').boundingBox(),
      ]);
      expect(program!.height).toBeLessThan(30);
      expect(role?.width ?? 0).toBeLessThanOrEqual(1);
    });

    test("wraps in the team's design, its first card, its changes and checks, the line over the box, the user's tags, the preview card and the inbox at 320px", async ({
      page,
      relay,
    }) => {
      test.setTimeout(TURN_MS * 5);
      await page.setViewportSize({ width: 320, height: viewport.height });
      const team = [
        { name: long, provider: 'claude' as const },
        { name: other, provider: 'claude' as const },
      ];

      // The team the lead member designs from a template: its members.
      const template = await relay.api<{ id: string }>('/api/presets', {
        body: {
          name: 'Long names',
          agents: team.map((m, i) => ({ id: `m${i + 1}`, ...m, role: `You are ${m.name}.` })),
          settings: { mode: 'roundtable', rounds: 1, maxHops: 8, permission: 'read-only' },
        },
      });
      await page.goto(`${relay.base}/#/new`);
      await openMoreSettings(page);
      await page.getByRole('radio', { name: 'Wait for my confirmation' }).check();
      await submitFirstQuestion(page, `Plan it e2e:template=${template.id}`);
      const member = (await proposedTeam(page)).locator('.plan-member-head').first();
      await expect(member.locator('strong')).toHaveText(`@${long}`);
      await namesFit(page, "the team's design");
      // The name wraps beside its avatar, not under it.
      const [avatar, name] = await Promise.all([member.locator('.avatar').boundingBox(), member.locator('strong').boundingBox()]);
      expect(name!.x).toBeGreaterThan(avatar!.x + avatar!.width);
      expect(name!.y).toBeLessThan(avatar!.y + avatar!.height);

      // A team set by hand, before its first message: its card. Then, in parallel, each one's changes in its
      // own worktree (the branch, and View @X's full result), and the team checks they break.
      const id = await openTeamChat(
        page,
        relay,
        team,
        { permission: 'edit', mode: 'parallel', checks: { protectedPaths: ['result.txt'] } },
        'Both ways',
      );
      await expect(page.locator('.intro-head strong').first()).toHaveText(`@${long}`);
      await namesFit(page, "the team's first card");
      // As if the window were behind another: the inbox keeps the notification unread.
      await page.evaluate(() => void (document.hasFocus = () => false));
      await relay.api(`/api/conversations/${id}/messages`, { body: { text: 'Try it both ways e2e:write=result.txt', attachments: [] } });
      for (const name of [long, other])
        await expect(replies(page, name).locator('.changes-result')).toHaveText(`View @${name}'s full result`, { timeout: TURN_MS });
      await expect(replies(page, long).locator('.changes-where')).toContainText(long);
      await namesFit(page, "each member's changes");
      // Wrapped, a pill is a rounded box: its corners half its one-line height, not a long lozenge.
      await expect(replies(page, long).locator('.changes-where')).toHaveCSS('border-radius', '11px');
      await expect(replies(page, long).locator('.changes-result')).toHaveCSS('border-radius', '14px');
      await page.getByRole('button', { name: /^Open menu \(\d+: 1 needs attention, \d+ unread notifications?\)$/ }).tap();
      await page
        .locator('.sidebar .brand')
        .getByRole('button', { name: /^Notifications/ })
        .tap();
      const inbox = page.getByRole('dialog', { name: 'Notifications' });
      // The earlier unconfirmed team puts an item in Needs attention (which opens first); switch to Notifications to inspect the line naming a member.
      await inbox.getByRole('tab', { name: /^Notifications/ }).tap();
      // Its line names a member.
      await expect(
        inbox
          .locator('.inbox-line')
          .filter({ hasText: new RegExp(`${long}|${other}`) })
          .first(),
      ).toBeVisible();
      await namesFit(page, 'the inbox');
      await page.keyboard.press('Escape');
      await expect(inbox).toHaveCount(0);
      // The drawer it was opened from closes with a tap beside it.
      await page.locator('.sidebar-scrim').tap({ position: { x: 310, y: 400 } });
      await expect(page.locator('.sidebar-scrim')).toBeHidden();
      // A result applied is checked first: the card's head names whose; then the member asked to fix it.
      acceptNextDialog(page);
      await replies(page, long).getByRole('button', { name: 'Apply to folder' }).tap();
      const checks = page.locator('.checks-card').last();
      await expect(checks).toContainText(`Checked before applying: the folder with @${long}'s result in it`, { timeout: TURN_MS });
      await expect(checks.locator('.plan-head .checks-status')).toHaveText('Failed');
      await namesFit(page, 'the check before applying');
      await checks.getByRole('combobox', { name: 'Ask a member to fix it' }).selectOption({ label: `Ask @${long} to fix it` });
      await expect(checks).toContainText(`@${long} was asked to fix it`);
      await namesFit(page, "the checks card's note");

      // One member answers: the line over the box names it, and so does Ask @X instead once the whole team is
      // asked; a message sent to it alone says who answered it.
      const alone = await openTeamChat(page, relay, [{ name: long, provider: 'claude' }], { permission: 'edit' }, 'Alone');
      await relay.api(`/api/conversations/${alone}/messages`, { body: { text: 'Hi', attachments: [] } });
      const route = page.locator('.composer-context .follow-up-route');
      await expect(route).toContainText(`@${long} answers next`, { timeout: TURN_MS });
      await route.getByRole('button', { name: 'Ask the whole team' }).tap();
      await expect(route.locator('.route-choice')).toHaveText(`Ask @${long} instead`);
      await namesFit(page, 'Ask @X instead');
      await route.locator('.route-choice').tap();
      await composer(page).fill('And then?');
      await page.getByRole('button', { name: 'Send', exact: true }).tap();
      await expect(page.locator('.msg-user .queued-tag')).toHaveText(`Answered by @${long}`, { timeout: TURN_MS });
      await namesFit(page, "the tag under the user's message");
      await expect(page.locator('.msg-user .queued-tag')).toHaveCSS('border-radius', '11px');
      // An app it made that cannot run in a preview: Ask @X to fix it.
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: TURN_MS });
      await relay.api(`/api/conversations/${alone}/messages`, {
        body: { text: 'Make a snake game e2e:write=snake/main.py', attachments: [] },
      });
      const fix = page
        .getByRole('region', { name: "The app can't be previewed yet" })
        .getByRole('button', { name: `Ask @${long} to fix it` });
      await expect(fix).toBeVisible({ timeout: TURN_MS });
      await namesFit(page, 'the preview card');
      await expect(fix).toHaveCSS('border-radius', '19px');
    });
  });

  for (const lang of ['en', 'zh-TW'] as const)
    test.describe(lang, () => {
      test.use({ lang });
      test(`a file's actions in Files stay on one line, Copy contents among them, and ⋯'s Copy path opens on the screen (${lang})`, async ({
        page,
        relay,
      }) => {
        writeFileSync(join(relay.workDir, 'critic-final.md'), '# E1b review\n\nPassed.\n');
        // Two working folders: the head has the folder picker too, beside Back to the list (a file open) and Close.
        await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {
          extraCwds: [relay.addProject('website-redesign-assets')],
        });
        const files = lang === 'en' ? 'Files' : '檔案';
        await page
          .locator('.chat-head')
          .getByRole('button', { name: lang === 'en' ? 'More' : '更多' })
          .tap();
        await page.locator('.chat-head').getByRole('button', { name: files }).tap();
        const panel = page.getByRole('dialog', { name: files });
        await panel.getByTitle('critic-final.md', { exact: true }).tap();
        const actions = panel.locator('.preview-actions');
        // Edit, Rendered / Source, Copy contents, Download, refresh and ⋯: the most a file has.
        await expect(actions.locator('.segmented')).toBeVisible();
        await expect(actions.locator('.file-copy-button')).toBeVisible();
        // What Copy contents puts on the clipboard, caught as it is written.
        await page.evaluate(() => {
          const copied: string[] = [];
          (window as unknown as { e2eCopied: string[] }).e2eCopied = copied;
          navigator.clipboard.writeText = async (text: string) => void copied.push(text);
        });
        const copyName = lang === 'en' ? 'Copy contents' : '複製內容';
        for (const width of [412, 360, 320]) {
          await page.setViewportSize({ width, height: 844 });
          // The head: Back to the list in the title's place, the folder picker and Close on one line, Close inside the screen.
          const head = await panel.locator('.file-browser-head').evaluate((h) => {
            const kids = [...h.children].filter((c) => (c as HTMLElement).offsetParent).map((c) => c.getBoundingClientRect());
            return {
              lines: new Set(kids.map((b) => Math.round((b.top + b.height / 2) / 4))).size,
              shown: kids.length,
              right: Math.max(...kids.map((b) => b.right)),
              picker: h.querySelector('select') !== null,
            };
          });
          expect(head, `${width}px`).toMatchObject({ lines: 1, shown: 3, picker: true });
          expect(head.right, `${width}px`).toBeLessThanOrEqual(width);
          await expect(
            panel.locator('.file-browser-head').getByRole('button', { name: lang === 'en' ? 'Back to the list' : '返回列表' }),
          ).toBeVisible();
          await expect(panel.getByRole('heading', { name: files })).toBeHidden();
          await expect(panel.getByRole('button', { name: lang === 'en' ? 'Close' : '關閉', exact: true })).toBeInViewport({ ratio: 1 });
          const r = await actions.evaluate((row) => {
            const kids = [...row.children].filter((c) => (c as HTMLElement).offsetParent);
            // Their middles (they differ in height, centred on one line), to within 2px.
            const tops = new Set(
              kids.map((c) => {
                const b = c.getBoundingClientRect();
                return Math.round((b.top + b.height / 2) / 4);
              }),
            );
            return {
              lines: tops.size,
              right: row.getBoundingClientRect().right,
              fits:
                Math.round(Math.max(...kids.map((c) => c.getBoundingClientRect().right))) <= Math.round(row.getBoundingClientRect().right),
            };
          });
          expect(r.lines, `${width}px`).toBe(1);
          expect(r.fits, `${width}px`).toBe(true);
          // Rendered / Source whole, not cut.
          for (const b of await actions.locator('.segmented button').all())
            expect(await b.evaluate((el) => el.scrollWidth <= el.clientWidth), `${width}px`).toBe(true);
          // Named for a screen reader though shown as icons.
          await expect(actions.getByRole('button', { name: lang === 'en' ? 'Edit' : '編輯', exact: true })).toBeVisible();
          await expect(actions.getByRole('link', { name: lang === 'en' ? 'Download' : '下載', exact: true })).toBeVisible();
          const rowCopy = actions.locator('.file-copy-button');
          const menuCopy = actions.locator('.more-menu-list').getByRole('button', { name: copyName, exact: true });
          // Copy contents where the row has room for it, measured (whatever the language and font), else under ⋯:
          // one or the other, never both, never neither. A phone's usual width has room.
          const inRow = await rowCopy.isVisible();
          if (width === 412) expect(inRow, `${width}px`).toBe(true);
          if (inRow) {
            // An icon alone in the row, its name kept for a screen reader and its title; 36px at the least, as Download.
            await expect(rowCopy).toHaveAccessibleName(copyName);
            const label = await rowCopy.locator('.action-label').evaluate((el) => el.getBoundingClientRect().width);
            expect(label, `${width}px`).toBeLessThanOrEqual(1);
            await expect(rowCopy).toHaveAttribute(
              'title',
              lang === 'en' ? 'Copy everything in critic-final.md' : '複製 critic-final.md 的全部內容',
            );
            const b = (await rowCopy.boundingBox())!;
            expect(Math.min(b.width, b.height), `${width}px`).toBeGreaterThanOrEqual(36);
          }
          // ⋯ at the line's end: its menu opens inside the screen.
          await actions.locator('.more-menu-button').tap();
          const copy = actions.getByRole('button', { name: lang === 'en' ? 'Copy path' : '複製路徑' });
          await expect(copy).toBeVisible();
          const box = (await actions.locator('.more-menu-list').boundingBox())!;
          expect(box.x, `${width}px`).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, `${width}px`).toBeLessThanOrEqual(width);
          if (inRow) await expect(menuCopy).toBeHidden();
          else await expect(menuCopy).toBeVisible();
          await actions.locator('.more-menu-button').tap();
          await expect(copy).toBeHidden();
        }
        // Narrower than any phone's row has room for: under ⋯, named in full, copying the file as it is.
        await page.setViewportSize({ width: 300, height: 844 });
        await expect(actions.locator('.file-copy-button')).toBeHidden();
        await actions.locator('.more-menu-button').tap();
        const menuCopy = actions.locator('.more-menu-list').getByRole('button', { name: copyName, exact: true });
        await expect(menuCopy).toBeVisible();
        await expect(menuCopy).toContainText(copyName);
        const menu = (await actions.locator('.more-menu-list').boundingBox())!;
        expect(menu.x).toBeGreaterThanOrEqual(0);
        expect(menu.x + menu.width).toBeLessThanOrEqual(300);
        await menuCopy.tap();
        await expect
          .poll(() => page.evaluate(() => (window as unknown as { e2eCopied: string[] }).e2eCopied))
          .toEqual(['# E1b review\n\nPassed.\n']);
      });
    });

  test("a file in Files has the whole screen: Back beside Close in the head, its name and actions going up with its text, which runs edge to edge; a tablet's panel stays on the page", async ({
    page,
    relay,
  }) => {
    test.setTimeout(90_000);
    const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), `${what}: ${a} vs ${b}`).toBeLessThanOrEqual(1);
    // Where a tap lands on a button, up and down its middle.
    const tapHeight = (button: Locator) =>
      button.evaluate((b) => {
        const r = b.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const on = (y: number) => b.contains(document.elementFromPoint(x, y));
        let top = r.top + 1;
        while (on(top - 1)) top--;
        let bottom = r.bottom - 1;
        while (on(bottom + 1)) bottom++;
        return bottom - top + 1;
      });
    const overflow = (l: Locator) =>
      l.evaluate((el) => ({ down: el.scrollHeight - el.clientHeight, sideways: el.scrollWidth - el.clientWidth }));
    // A long name, which wraps whole: no tooltip shows it by touch.
    const doc = 'weekly-summary-of-what-the-team-decided-this-week-and-why-it-matters.md';
    const paragraphs = Array.from(
      { length: 40 },
      (_, i) => `Paragraph ${i + 1}: what the team decided this week, and why, long enough to wrap.`,
    );
    writeFileSync(join(relay.workDir, doc), `# Weekly summary\n\n${paragraphs.join('\n\n')}\n`);
    writeFileSync(
      join(relay.workDir, 'route.ts'),
      Array.from(
        { length: 60 },
        (_, i) => `export const line${i + 1} = compute(${i + 1}, { label: 'a value that runs past the edge of a phone' });`,
      ).join('\n'),
    );
    writeFileSync(
      join(relay.workDir, 'notes.ipynb'),
      JSON.stringify({
        nbformat: 4,
        metadata: {},
        cells: Array.from({ length: 30 }, (_, i) => ({ cell_type: 'markdown', source: `## Step ${i + 1}\n\nWhat it does.` })),
      }),
    );
    // A picture three times as tall as wide: it fits the pane, as a phone's own screenshot should.
    const tall = await page.evaluate(() => {
      const c = document.createElement('canvas');
      [c.width, c.height] = [600, 1800];
      const g = c.getContext('2d')!;
      g.fillStyle = '#3a7';
      g.fillRect(0, 0, c.width, c.height);
      return c.toDataURL('image/png').split(',')[1]!;
    });
    writeFileSync(join(relay.workDir, 'tall.png'), Buffer.from(tall, 'base64'));
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    await tapSend(page, 'Write the report e2e:pdf=report.pdf');
    await finishedReply(page, 'Claude');
    await page.getByRole('button', { name: 'More', exact: true }).tap();
    await page.locator('.chat-head').getByRole('button', { name: 'Files' }).tap();
    const panel = page.getByRole('dialog', { name: 'Files' });
    // The whole screen, its corners square (design language 10.3).
    expect(await panel.boundingBox()).toEqual({ x: 0, y: 0, ...viewport });
    expect(await panel.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe('0px');

    await panel.getByTitle(doc, { exact: true }).tap();
    const head = panel.locator('.file-browser-head');
    // Its name, without the arrow before it.
    const back = head.getByRole('button', { name: 'Back to the list', exact: true });
    // Back to the list in the head, in the title's place, on the line of Close; the focus on it, the row
    // tapped being hidden with the list.
    await expect(back).toBeVisible();
    await expect(back).toBeFocused();
    await expect(panel.getByRole('heading', { name: 'Files' })).toBeHidden();
    const close = panel.getByRole('button', { name: 'Close', exact: true });
    const [backBox, closeBox] = [(await back.boundingBox())!, (await close.boundingBox())!];
    near(backBox.y + backBox.height / 2, closeBox.y + closeBox.height / 2, 'Back and Close on one line');
    // A finger's reach, as Close has.
    expect(await tapHeight(back)).toBeGreaterThanOrEqual(43);
    expect(await tapHeight(close)).toBeGreaterThanOrEqual(43);
    // Its long name whole, on lines of its own.
    const name = panel.locator('.preview-title strong');
    expect(await overflow(name)).toEqual({ down: 0, sideways: 0 });
    expect((await name.boundingBox())!.height).toBeGreaterThan(30);
    const text = panel.locator('.preview-markdown');
    const title = text.getByRole('heading', { name: 'Weekly summary' });
    await expect(title).toBeVisible();
    // Its text from edge to edge of the panel, 12 from the screen's sides, not in a frame of its own.
    const textBox = (await text.boundingBox())!;
    near(textBox.x, 12, 'text from the left');
    near(textBox.x + textBox.width, viewport.width - 12, 'text to the right');
    near((await title.boundingBox())!.x, 12, 'its words from the left');
    expect(await text.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe('0px');
    // It does not scroll on its own: the pane does, from under the head to the foot of the screen.
    const pane = panel.locator('.preview-pane');
    expect((await overflow(text)).down).toBeLessThanOrEqual(1);
    expect((await overflow(pane)).down).toBeGreaterThan(1);
    const paneBox = (await pane.boundingBox())!;
    const headBox = (await head.boundingBox())!;
    expect(paneBox.y - (headBox.y + headBox.height)).toBeLessThanOrEqual(10);
    near(paneBox.y + paneBox.height, viewport.height, 'the pane to the foot of the screen');
    expect(paneBox.height / viewport.height).toBeGreaterThan(0.88);
    await expect(panel).not.toHaveClass(/\bscrolled\b/);
    expect(await pane.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe('rgba(0, 0, 0, 0)');
    await pane.evaluate((el) => el.scrollBy(0, 400));
    // Its name and actions went up with it; Back and Close stay, with a line under them.
    await expect(panel.locator('.preview-title')).not.toBeInViewport();
    await expect(panel.locator('.preview-actions')).not.toBeInViewport();
    await expect(back).toBeInViewport({ ratio: 1 });
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(panel).toHaveClass(/\bscrolled\b/);
    expect(await pane.evaluate((el) => getComputedStyle(el).borderTopColor)).not.toBe('rgba(0, 0, 0, 0)');

    // Back in the list, the file's row takes the focus, and the head shows the title again.
    await back.tap();
    await expect(panel.getByRole('button', { name: doc, exact: true })).toBeFocused();
    await expect(panel.getByRole('heading', { name: 'Files' })).toBeVisible();
    await expect(back).toHaveCount(0);
    // A code file opens at its top, down with the pane; nothing scrolls sideways: its long lines wrap under their
    // numbers.
    await panel.getByTitle('route.ts', { exact: true }).tap();
    const code = panel.locator('.code-view');
    await expect(code).toBeVisible();
    expect(await pane.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(panel).not.toHaveClass(/\bscrolled\b/);
    const codeOverflow = await overflow(code);
    expect(codeOverflow.sideways).toBeLessThanOrEqual(1);
    expect(codeOverflow.down).toBeLessThanOrEqual(1);
    expect(
      await code
        .locator('.code-line')
        .first()
        .evaluate((el) => el.getClientRects().length),
    ).toBeGreaterThan(1);
    expect((await overflow(pane)).down).toBeGreaterThan(1);
    expect((await overflow(pane)).sideways).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    // Editing: its text box fills the pane down to the foot, and the pane has nothing to scroll.
    await panel.getByRole('button', { name: 'Edit', exact: true }).tap();
    const editor = panel.getByRole('textbox', { name: 'Contents of route.ts' });
    await expect(editor).toBeVisible();
    expect((await overflow(pane)).down).toBeLessThanOrEqual(1);
    const editorBox = (await editor.boundingBox())!;
    near(editorBox.y + editorBox.height, viewport.height - 12, 'the editor to the foot');
    // Back to the list over what was typed asks first; staying keeps it, and discarding goes back.
    await editor.fill('draft');
    await back.tap();
    const asked = page.getByRole('alertdialog', { name: 'Discard what you typed?' });
    await asked.getByRole('button', { name: 'Keep editing' }).tap();
    await expect(asked).toHaveCount(0);
    await expect(editor).toHaveValue('draft');
    await back.tap();
    await asked.getByRole('button', { name: 'Discard', exact: true }).tap();
    await expect(panel.getByRole('button', { name: 'route.ts', exact: true })).toBeFocused();
    expect(readFileSync(join(relay.workDir, 'route.ts'), 'utf8')).toMatch(/^export const line1 /);

    // A notebook and a PDF read as a page too; a picture fits the pane, which has nothing to scroll.
    await panel.getByTitle('notes.ipynb', { exact: true }).tap();
    const notebook = panel.locator('.notebook-preview');
    await expect(notebook.getByRole('heading', { name: 'Step 30' })).toBeAttached();
    expect((await overflow(notebook)).down).toBeLessThanOrEqual(1);
    expect(await notebook.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe('0px');
    expect((await overflow(pane)).down).toBeGreaterThan(1);
    await back.tap();
    await panel.getByTitle('report.pdf', { exact: true }).tap();
    await expect(panel.locator('canvas.pdf-page')).toHaveCount(2);
    expect((await overflow(panel.locator('.pdf-preview'))).down).toBeLessThanOrEqual(1);
    expect((await overflow(pane)).down).toBeGreaterThan(1);
    await back.tap();
    await panel.getByTitle('tall.png', { exact: true }).tap();
    const picture = panel.locator('.preview-media img');
    await expect(picture).toBeVisible();
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalHeight)).toBe(1800);
    const [pictureBox, imagePane] = [(await picture.boundingBox())!, (await pane.boundingBox())!];
    expect(pictureBox.y).toBeGreaterThanOrEqual(imagePane.y);
    expect(pictureBox.y + pictureBox.height).toBeLessThanOrEqual(imagePane.y + imagePane.height + 1);
    expect((await overflow(pane)).down).toBeLessThanOrEqual(1);
    expect((await overflow(panel.locator('.preview-media'))).down).toBeLessThanOrEqual(1);
    await back.tap();

    // A tablet standing up: one column too, the file read as a page alike, its text from edge to edge of
    // the pane, but the panel stays on the page, and the file's name and actions share a line.
    await page.setViewportSize({ width: 768, height: 1024 });
    await panel.getByTitle('route.ts', { exact: true }).tap();
    await expect(code).toBeVisible();
    // Its name and actions on one line (a short name), which a long one leaves for a line of its own.
    const [nameBox, actionsBox] = [
      (await panel.locator('.preview-title').boundingBox())!,
      (await panel.locator('.preview-actions').boundingBox())!,
    ];
    near(nameBox.y + nameBox.height / 2, actionsBox.y + actionsBox.height / 2, "the file's name and actions on one line");
    await back.tap();
    await panel.getByTitle(doc, { exact: true }).tap();
    await expect(title).toBeVisible();
    expect((await panel.boundingBox())!.x).toBeGreaterThan(0);
    const [tabletText, tabletPane] = [(await text.boundingBox())!, (await pane.boundingBox())!];
    near(tabletText.x, tabletPane.x, 'text from the left of the pane');
    near(tabletText.x + tabletText.width, tabletPane.x + tabletPane.width, 'text to the right of the pane');
    expect((await overflow(text)).down).toBeLessThanOrEqual(1);
    await pane.evaluate((el) => el.scrollBy(0, 400));
    await expect(panel.locator('.preview-actions')).not.toBeInViewport();
    await expect(back).toBeInViewport({ ratio: 1 });
  });

  test('an instruction file a CLI reads opens with Rendered / Source and Close on one line, its name and path whole under them', async ({
    page,
    relay,
  }) => {
    mkdirSync(join(relay.home, '.claude'), { recursive: true });
    writeFileSync(join(relay.home, '.claude', 'CLAUDE.md'), '# Project rules\n\n- Keep the change small.\n');
    await page.goto(`${relay.base}/#/settings/claude`);
    const box = page.locator('#settings-claude details.native-setup');
    await box.locator('summary').tap();
    await box.getByRole('button', { name: 'Ask', exact: true }).tap();
    await box.getByRole('tab', { name: /^Instructions/ }).tap();
    // The file held back a while: Close alone on the head's first line, still at its right.
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route('**/api/providers/claude/native/file*', async (route) => {
      await held;
      await route.continue();
    });
    await box.locator('.native-file').tap();
    const dialog = page.getByRole('dialog', { name: 'CLAUDE.md' });
    const edges = async (l: Locator) => {
      const b = (await l.boundingBox())!;
      return { mid: b.y + b.height / 2, top: b.y, bottom: b.y + b.height, x: b.x, right: b.x + b.width };
    };
    const close = dialog.getByRole('button', { name: 'Close', exact: true });
    await expect(close).toBeVisible();
    expect(Math.abs((await edges(close)).right - (await edges(dialog.locator('.drawer-head'))).right)).toBeLessThanOrEqual(1);
    release();
    await expect(dialog.getByRole('heading', { name: 'Project rules' })).toBeVisible();
    const [toggle, closeEdges, title, head] = await Promise.all([
      edges(dialog.locator('.drawer-head .segmented')),
      edges(close),
      edges(dialog.locator('.preview-title')),
      edges(dialog.locator('.drawer-head')),
    ]);
    expect(Math.abs(toggle.mid - closeEdges.mid)).toBeLessThanOrEqual(1);
    expect(Math.abs(closeEdges.right - head.right)).toBeLessThanOrEqual(1);
    // Under them, from the head's left to its right, the name not cut.
    expect(title.top).toBeGreaterThanOrEqual(Math.max(toggle.bottom, closeEdges.bottom));
    expect(Math.abs(title.x - head.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(title.right - head.right)).toBeLessThanOrEqual(1);
    expect(await dialog.getByRole('heading', { name: 'CLAUDE.md' }).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test("Settings' categories stay at the top as the page scrolls, beside the menu button, and a card a link opens comes out below them", async ({
    page,
    relay,
  }) => {
    // Its settings loaded first: a category's page goes back to its top when they come.
    const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/settings');
    await page.goto(`${relay.base}/#/settings`);
    await loaded;
    const nav = page.getByRole('navigation', { name: 'Settings categories' });
    await expect(nav).toBeVisible();
    const place = () =>
      page.evaluate(() => {
        const band = document.querySelector('.settings-categories')!.getBoundingClientRect();
        const link = document.querySelector('.settings-categories a')!.getBoundingClientRect();
        const menu = document.querySelector('.menu-button')!.getBoundingClientRect();
        return {
          top: band.top,
          bottom: band.bottom,
          link: link.top + link.height / 2,
          linkLeft: link.left,
          menu: menu.top + menu.height / 2,
          menuRight: menu.right,
        };
      });
    // At the page's top they are under its title.
    expect((await place()).top).toBeGreaterThan(100);
    await expect(nav).not.toHaveClass(/stuck/);
    await expect
      .poll(async () => {
        await page.locator('.settings-page').evaluate((el) => el.scrollTo(0, 600));
        return nav.getAttribute('class');
      })
      .toMatch(/stuck/);
    // Scrolled: at the very top, in the middle of the menu button's height and beside it.
    await expect.poll(async () => (await place()).linkLeft - (await place()).menuRight).toBeGreaterThanOrEqual(4);
    const stuck = await place();
    expect(stuck.top).toBe(0);
    expect(Math.abs(stuck.link - stuck.menu)).toBeLessThanOrEqual(1);
    await nav.getByRole('link', { name: 'Advanced', exact: true }).tap();
    await expect(nav.getByRole('link', { name: 'Advanced', exact: true })).toHaveAttribute('aria-current', 'page');
    // A card a link opens, lower on its page: below them, not under them.
    await page.goto(`${relay.base}/#/settings/voice`);
    await expect(nav).toHaveClass(/stuck/);
    await expect
      .poll(async () => Math.round((await page.locator('#settings-voice').boundingBox())!.y - (await place()).bottom))
      .toBeGreaterThanOrEqual(8);
    // Come from New chat's draft: the link back to it is under the title, not in the band, which stays
    // as it was, the linked card below it.
    await page.goto(`${relay.base}/#/new`);
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    await page.evaluate(() => (location.hash = '#/settings/voice'));
    const back = page.getByRole('link', { name: en.newChat.returnToDraft });
    await expect(back).toHaveCount(1);
    await expect(nav.getByRole('link', { name: en.newChat.returnToDraft })).toHaveCount(0);
    await expect(nav).toHaveClass(/stuck/);
    expect(Math.round((await nav.boundingBox())!.height)).toBe(56);
    await expect
      .poll(async () => Math.round((await page.locator('#settings-voice').boundingBox())!.y - (await place()).bottom))
      .toBeGreaterThanOrEqual(8);
    await page.locator('.settings-page').evaluate((el) => {
      // Tell SettingsPage's deep-link ResizeObserver the reader took over scrolling, as a swipe would.
      el.dispatchEvent(new Event('touchstart', { bubbles: true }));
      el.scrollTop = 0;
    });
    await expect(back).toBeInViewport();
    await back.tap();
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
  });

  for (const lang of ['en', 'zh-TW'] as const)
    test.describe(lang, () => {
      test.use({ lang });
      test(`Settings' search sits under the title, 44 to tap; its results come under the categories and a tap opens one below them (${lang})`, async ({
        page,
        relay,
      }) => {
        const t = lang === 'en' ? en : zhTW;
        await page.goto(`${relay.base}/#/settings/advanced`);
        const field = page.getByRole('searchbox', { name: t.settings.search.label });
        const nav = page.getByRole('navigation', { name: t.settings.categoriesLabel });
        await expect(field).toBeVisible();
        for (const width of [320, 412]) {
          await page.setViewportSize({ width, height: 844 });
          await page.locator('.settings-page').evaluate((el) => (el.scrollTop = 0));
          const box = (await page.locator('.settings-search').boundingBox())!;
          // Under the title, above the band of categories, the page's width but its margins, 44 tall.
          expect(box.y, `${width}px`).toBeGreaterThan((await page.getByRole('heading', { level: 1 }).boundingBox())!.y);
          expect(box.y + box.height, `${width}px`).toBeLessThanOrEqual((await nav.boundingBox())!.y);
          expect(Math.round(box.height), `${width}px`).toBe(44);
          await field.tap();
          await field.fill(lang === 'en' ? 'notifications' : '通知');
          const results = page.getByRole('region', { name: t.settings.search.results });
          await expect(results).toBeVisible();
          // The clear button and each result 44 to tap at least; nothing scrolls sideways.
          const clear = page.getByRole('button', { name: t.settings.search.clear });
          const tap = await clear.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const before = getComputedStyle(el, '::before');
            return { width: r.width, height: r.height + parseFloat(before.top) * -1 + parseFloat(before.bottom) * -1 };
          });
          expect(tap.width, `${width}px`).toBeGreaterThanOrEqual(44);
          expect(tap.height, `${width}px`).toBeGreaterThanOrEqual(44);
          for (const row of await results.locator('.settings-result').all())
            expect((await row.boundingBox())!.height, `${width}px`).toBeGreaterThanOrEqual(44);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
          expect(await results.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
          await clear.tap();
          await expect(field).toHaveValue('');
        }
        // A result tapped: the page scrolled down to its card, below the band and not under it, the search cleared.
        await field.fill(lang === 'en' ? 'publish' : '發布');
        await page.getByRole('region', { name: t.settings.search.results }).getByRole('link').first().tap();
        await expect(page).toHaveURL(/#\/settings\/publish$/);
        await expect(field).toHaveValue('');
        await expect(nav).toHaveClass(/stuck/);
        await expect
          .poll(async () =>
            Math.round(
              (await page.locator('#settings-publish').boundingBox())!.y - (await nav.boundingBox())!.y - (await nav.boundingBox())!.height,
            ),
          )
          .toBeGreaterThanOrEqual(8);
      });
    });

  test('the lines over the message box run down to it, their words in the middle from the top edge of a line to the box, by touch', async ({
    page,
    relay,
  }) => {
    await page.clock.install();
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    const ask = async (text: string) => {
      await composer(page).fill(text);
      await page.locator('.composer .send').tap();
    };
    // A reply long enough that the messages reach the lines.
    await ask('Tell me everything e2e:long');
    await finishedReply(page, 'Claude');
    await expect(page.locator('.composer-context')).toContainText('@Claude answers next');
    const close = async (what: string) => {
      // From the last line's top edge to the box its words are in the middle, as the eye sees them: the line
      // runs down to the box, none of the lines has a margin (a browser's inspector outlines the same box), and
      // its words are in its middle (within inLineTolerance(): WebKit and Windows draw words lower).
      const { gap, inLine } = await linesOverBoxRoom(page);
      expect(gap, what).toBeLessThanOrEqual(0.5);
      const margins = await page.evaluate(() =>
        [...document.querySelectorAll('.composer-context, .still-working, .team-status')].map(
          (l) => `${getComputedStyle(l).marginTop} ${getComputedStyle(l).marginBottom}`,
        ),
      );
      expect(
        margins.every((m) => m === '0px 0px'),
        `${what}: ${margins.join(', ')}`,
      ).toBe(true);
      expect(Math.abs(inLine.above - inLine.below), `${what}: ${inLine.above} over, ${inLine.below} under its words`).toBeLessThanOrEqual(
        inLineTolerance(),
      );
      expect(inLine.below, `${what}: close to the box`).toBeLessThanOrEqual(12);
    };
    await close('who answers next');
    // A finger's size (44px) to tap "Ask the whole team" though the line is 24px: where a tap lands on it.
    const tapHeight = (button: Locator) =>
      button.evaluate((b) => {
        const r = b.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const on = (y: number) => b.contains(document.elementFromPoint(x, y));
        let top = r.top + 1;
        while (on(top - 1)) top--;
        let bottom = r.bottom - 1;
        while (on(bottom + 1)) bottom++;
        return bottom - top + 1;
      });
    expect(await tapHeight(page.locator('.composer-context .route-choice'))).toBeGreaterThanOrEqual(43);
    // A reply's icons too, without their row being taller.
    const icons = page.locator('.msg-agent').last().locator('.msg-actions .icon-action');
    for (const icon of await icons.all()) expect(await tapHeight(icon)).toBeGreaterThanOrEqual(43);
    // On a tablet's width the line's reach lies under the last reply's icons: a tap on them is theirs.
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.locator('.messages').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const theirs = await icons.evaluateAll((buttons) =>
      buttons.map((b) => {
        const r = b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 2));
      }),
    );
    expect(theirs.length).toBeGreaterThan(2);
    expect(theirs).not.toContain(false);
    await page.setViewportSize({ width: 390, height: 844 });
    await ask('Take your time e2e:slow=40');
    await expect(page.locator('.team-status')).toBeVisible();
    await page.clock.fastForward(11_000);
    await expect(page.locator('.still-working')).toBeVisible();
    await close('still working');
  });

  /** The team status row's members, and where it shows them, as a phone shows them (see the two tests below). */
  const teamRow = (page: Page) => {
    const row = page.getByRole('list', { name: 'Team progress' });
    // Who works, and where it shows: from the row's left edge, and whole; on how many lines the members are,
    // how tall the row is, whether it scrolls sideways, and which of its edges fade.
    const status = (name?: string) =>
      row.evaluate((el, name) => {
        const r = el.getBoundingClientRect();
        const member = [...el.querySelectorAll('.member-state')].find((m) =>
          name ? m.querySelector('b')?.textContent === name : m.classList.contains('work'),
        );
        const w = member?.getBoundingClientRect();
        return {
          work: el.querySelector('.member-state.work b')?.textContent ?? '',
          left: w ? w.left - r.left : NaN,
          whole: w ? w.left >= r.left - 0.5 && w.right <= r.right + 0.5 : false,
          lines: new Set([...el.querySelectorAll('.member-state .avatar')].map((a) => Math.round(a.getBoundingClientRect().top))).size,
          height: r.height,
          scrolls: el.scrollWidth > el.clientWidth + 1,
          scroll: el.scrollLeft,
          more: el.dataset.more ?? '',
          inset: parseFloat(getComputedStyle(el).getPropertyValue('--status-inset')),
        };
      }, name);
    // `name` at work, `left` from the row's edge, once the row has glided there; one line as tall as the other
    // lines over the box, scrolling, the member whole.
    const first = async (name: string, left: (inset: number) => number) => {
      await expect
        .poll(
          async () => {
            const s = await status();
            return s.work === name && s.inset > 0 && Math.abs(s.left - left(s.inset)) <= 1;
          },
          { timeout: TURN_MS, message: `${name} at the start of the row` },
        )
        .toBe(true);
      const s = await status();
      expect(s.lines, name).toBe(1);
      expect(Math.abs(s.height - 32), `${name}: the row is ${s.height}px tall`).toBeLessThanOrEqual(0.5);
      expect(s.scrolls, `${name}: the three do not fit on a phone`).toBe(true);
      expect(s.whole, name).toBe(true);
      return s;
    };
    return { row, status, first };
  };

  /**
   * Records where the team status row is scrolled at every frame from now on, with the frame's time (`frames()`,
   * from `from`; `scrolls()` the places alone).
   */
  const recordRowScrolls = async (page: Page) => {
    await page.evaluate(() => {
      const w = window as unknown as { rowScrolls: { at: number; t: number }[] };
      w.rowScrolls = [];
      const tick = (t: number) => {
        const row = document.querySelector('.team-status');
        if (row) w.rowScrolls.push({ at: row.scrollLeft, t });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const frames = (from = 0) =>
      page.evaluate((from) => (window as unknown as { rowScrolls: { at: number; t: number }[] }).rowScrolls.slice(from), from);
    const scrolls = async (from = 0) => (await frames(from)).map((f) => f.at);
    return Object.assign(scrolls, { frames });
  };

  /** A frame's time at 60 frames a second, in milliseconds. */
  const FRAME_MS = 1000 / 60;

  test('the team status row stays on one line, brings the member at work to its start each time the work passes on, and glides back to the one that failed', async ({
    page,
    relay,
  }) => {
    await openTeamChat(page, relay, [
      { name: 'Analyst', provider: 'claude' },
      { name: 'Critic', provider: 'codex' },
      { name: 'Synthesizer', provider: 'grok' },
    ]);
    const { row, status, first } = teamRow(page);
    const scrolls = await recordRowScrolls(page);
    // One after another (a round table): Analyst fails at once, the other two take a few seconds each.
    await composer(page).fill('Take your time e2e:error@claude e2e:slow=4@codex e2e:slow=4@grok');
    await page.locator('.composer .send').tap();
    // Each in its turn: past the faded edge, where the end of the one before it fades in.
    expect((await first('Critic', (inset) => inset)).more).toContain('start');
    // The last one too, with room after it: nothing past the right edge, which does not fade.
    const last = await first('Synthesizer', (inset) => inset);
    expect(last.more).toBe('start');
    const forward = await scrolls();
    // As the work went on, the row only went forward: never back for a moment as the widths changed.
    const back = forward.slice(1).map((at, i) => forward[i]! - at);
    expect(Math.max(...back), `went back while the work went forward: ${forward.join(' ')}`).toBeLessThanOrEqual(1);
    // The run over, Analyst failed: the row glides back to it, with Retry, its right edge faded.
    await expect(row.locator('.member-state.error').getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: TURN_MS });
    await expect.poll(async () => (await status('Analyst')).scroll, { timeout: TURN_MS }).toBe(0);
    expect((await status('Analyst')).more).toBe('end');
    // Gliding: no frame takes it most of the way at once (as when the room after the last member went first).
    // The frames are the page's, and a busy page (the run's end rendered) misses some while the browser glides
    // on: a step is measured by the frames' worth of time it took, so that a late frame is not taken for a jump.
    const frames = await scrolls.frames(forward.length);
    const moves = frames.filter((f, i, all) => i === 0 || f.at !== all[i - 1]!.at);
    const glide = moves.map((f) => `${f.at}@${Math.round(f.t - (moves[1] ?? f).t)}ms`).join(' ');
    // From one frame to the next, so that the wait before the glide is not counted in its first step.
    const steps = frames.slice(1).map((f, i) => ({ by: frames[i]!.at - f.at, frames: Math.max(1, (f.t - frames[i]!.t) / FRAME_MS) }));
    expect(Math.min(...steps.map((s) => s.by)), `went forward on its way back: ${glide}`).toBeGreaterThanOrEqual(-1);
    expect(Math.max(...steps.map((s) => s.by / s.frames)), `jumped on its way back: ${glide}`).toBeLessThan(0.4 * last.scroll);
  });

  test('in parallel, the team status row keeps the first member at work at its start as the others finish, unless the user scrolled it', async ({
    page,
    relay,
    browserName,
  }) => {
    await openTeamChat(
      page,
      relay,
      [
        { name: 'Analyst', provider: 'claude' },
        { name: 'Critic', provider: 'codex' },
        { name: 'Synthesizer', provider: 'grok' },
      ],
      { mode: 'parallel' },
    );
    const { row, status, first } = teamRow(page);
    const scrolls = await recordRowScrolls(page);
    // All at once: Analyst fails at once, Synthesizer (after Critic) is done before Critic.
    const ask = async () => {
      await composer(page).fill('All of you e2e:error@claude e2e:slow=7@codex e2e:slow=4@grok');
      await page.locator('.composer .send').tap();
    };
    await ask();
    const placed = await first('Critic', (inset) => inset);
    const since = (await scrolls()).length;
    // Synthesizer done, narrower: Critic stays where it is, not moved back for want of room after the last.
    await expect(row.locator('.member-state.done')).toHaveText(/Synthesizer/, { timeout: TURN_MS });
    await page.waitForTimeout(300);
    expect(Math.abs((await status('Critic')).left - placed.inset)).toBeLessThanOrEqual(1);
    const still = await scrolls(since);
    expect(Math.max(...still) - Math.min(...still), `moved: ${still.join(' ')}`).toBeLessThanOrEqual(1);
    // The run over: back to Analyst, which failed.
    await expect.poll(async () => (await status('Analyst')).scroll, { timeout: TURN_MS }).toBe(0);
    // Again, the user's finger scrolling the row back to its start before Synthesizer is done: it stays where
    // they put it, and the swipe was the row's, not the sidebar's. The browser's own touches in Chromium, which
    // scroll it; elsewhere the touch events, and the row scrolled as they would.
    await ask();
    await first('Critic', (inset) => inset);
    if (browserName === 'chromium') await browserSwipe(page, ...(await middle(row)), 300);
    else {
      await swipe(row, 150);
      await row.evaluate((el) => el.scrollTo({ left: 0, behavior: 'instant' }));
    }
    await expect.poll(async () => (await status()).scroll).toBe(0);
    expect(await drawerOpen(page)).toBe(false);
    await expect(row.locator('.member-state.done')).toHaveText(/Synthesizer/, { timeout: TURN_MS });
    await page.waitForTimeout(300);
    expect(await status()).toMatchObject({ work: 'Critic', scroll: 0, more: 'end' });
  });

  for (const lang of ['en', 'zh-TW'] as const)
    test.describe(lang, () => {
      test.use({ lang });
      test(`a team design folded once it answered keeps to one line, only its names cut (${lang})`, async ({ page, relay }) => {
        await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { autoTeam: true, autoConfirm: true });
        await composer(page).fill('Hello there');
        await page.locator('.composer .send').tap();
        await finishedReply(page, 'Claude', TURN_MS * 2);
        const folded = page.locator('.plan-card.plan-folded');
        const answered = lang === 'en' ? 'Answered:' : '已回答';
        await expect(folded).toContainText(answered);
        // A team of five on a narrow phone: the names give way, never "answered" nor View team.
        await folded.locator('.plan-folded-names').evaluate((el) => {
          el.textContent = ['@Comedian', '@Claude', '@Codex', '@Researcher', '@Critic'].join('、');
        });
        await page.setViewportSize({ width: 320, height: 700 });
        const line = await folded.evaluate((el) => {
          const kids = [...el.querySelectorAll(':scope > *, .plan-folded-text > *')].filter((c) => (c as HTMLElement).offsetParent);
          const middles = new Set(
            kids.map((c) => {
              const b = c.getBoundingClientRect();
              return Math.round((b.top + b.height / 2) / 4);
            }),
          );
          const cut = (s: string) => {
            const e = el.querySelector(s) as HTMLElement;
            return e.scrollWidth > e.clientWidth;
          };
          return {
            lines: middles.size,
            names: cut('.plan-folded-names'),
            unfold: cut('.plan-unfold'),
            inside:
              Math.round(Math.max(...kids.map((c) => c.getBoundingClientRect().right))) <= Math.round(el.getBoundingClientRect().right),
          };
        });
        expect(line).toEqual({ lines: 1, names: true, unfold: false, inside: true });
        const view = folded.getByRole('button', { name: lang === 'en' ? 'View team' : '查看團隊' });
        await expect(view).toBeVisible();
        // A finger's height to tap.
        expect((await view.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await expect(folded.locator('.plan-folded-text')).toContainText(answered);
      });

      test(`an expanded team design keeps Hide/收合 pinned to the top-right corner across phone and tablet widths (${lang})`, async ({
        page,
        relay,
      }) => {
        await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { autoTeam: true, autoConfirm: true });
        await composer(page).fill('Hello there');
        await page.locator('.composer .send').tap();
        await finishedReply(page, 'Claude', TURN_MS * 2);
        const folded = page.locator('.plan-card.plan-folded');
        await expect(folded).toBeVisible();
        await folded.getByRole('button', { name: lang === 'en' ? 'View team' : '查看團隊' }).tap();
        const card = page.locator('.plan-card:not(.plan-folded)').last();
        const hide = card.locator('.plan-head .plan-fold');
        await expect(hide).toHaveText(lang === 'en' ? 'Hide' : '收合');

        // Exercise a realistic long lead member + model label like "Google Antigravity · gemini-4-hydrogen".
        await card.locator('.plan-head-by').evaluate((el, isZh) => {
          el.textContent = isZh
            ? '首席成員：Google Antigravity · gemini-4-hydrogen'
            : 'Lead member: Google Antigravity · gemini-4-hydrogen';
        }, lang === 'zh-TW');

        for (const width of [320, 390, 412, 768, 1024]) {
          await page.setViewportSize({ width, height: 844 });
          await card.scrollIntoViewIfNeeded();
          const metrics = await card.evaluate((el) => {
            const head = el.querySelector<HTMLElement>('.plan-head')!;
            const title = el.querySelector<HTMLElement>('.plan-head-title')!;
            const by = el.querySelector<HTMLElement>('.plan-head-by')!;
            const btn = el.querySelector<HTMLElement>('.plan-fold')!;
            const cardRect = el.getBoundingClientRect();
            const headRect = head.getBoundingClientRect();
            const titleRect = title.getBoundingClientRect();
            const byRect = by.getBoundingClientRect();
            const btnRect = btn.getBoundingClientRect();

            // Measure effective coarse-pointer touch reach via hit testing (includes ::after).
            const cx = btnRect.left + btnRect.width / 2;
            const cy = btnRect.top + btnRect.height / 2;
            const hit = (x: number, y: number) => btn.contains(document.elementFromPoint(x, y));
            let top = btnRect.top + 1;
            while (hit(cx, top - 1) && top > cardRect.top - 30) top--;
            let bottom = btnRect.bottom - 1;
            while (hit(cx, bottom + 1) && bottom < cardRect.bottom + 30) bottom++;
            let left = btnRect.left + 1;
            while (hit(left - 1, cy) && left > cardRect.left) left--;
            let right = btnRect.right - 1;
            while (hit(right + 1, cy) && right < cardRect.right + 10) right++;

            const activitySummary = el.querySelector<HTMLElement>('.tool-group > summary');
            const activityClear = activitySummary
              ? (() => {
                  const ar = activitySummary.getBoundingClientRect();
                  const hitEl = document.elementFromPoint(btnRect.left + btnRect.width / 2, ar.top + ar.height / 2);
                  return Boolean(hitEl && !btn.contains(hitEl));
                })()
              : true;

            return {
              pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              cardOverflow: el.scrollWidth - el.clientWidth,
              cardInnerWidth: el.clientWidth - 32,
              headRight: headRect.right,
              titleTop: titleRect.top,
              titleBottom: titleRect.bottom,
              titleRight: titleRect.right,
              titleMidY: (titleRect.top + titleRect.bottom) / 2,
              byTop: byRect.top,
              byBottom: byRect.bottom,
              byMidY: (byRect.top + byRect.bottom) / 2,
              btnTop: btnRect.top,
              btnBottom: btnRect.bottom,
              btnLeft: btnRect.left,
              btnRight: btnRect.right,
              btnHeight: btnRect.height,
              btnMidY: (btnRect.top + btnRect.bottom) / 2,
              tapHeight: bottom - top + 1,
              tapWidth: right - left + 1,
              activityClear,
            };
          });

          expect(metrics.pageOverflow, `${lang} ${width}px page overflow`).toBeLessThanOrEqual(1);
          expect(metrics.cardOverflow, `${lang} ${width}px card overflow`).toBeLessThanOrEqual(1);
          expect(metrics.activityClear, `${lang} ${width}px PlanActivity summary not intercepted`).toBe(true);
          // Hide/收合 stays on the exact top row beside Team design, vertically centered and flush right.
          expect(Math.abs(metrics.btnTop - metrics.titleTop), `${lang} ${width}px top row`).toBeLessThanOrEqual(1.5);
          expect(Math.abs(metrics.btnMidY - metrics.titleMidY), `${lang} ${width}px vertical center`).toBeLessThanOrEqual(1);
          expect(Math.abs(metrics.btnRight - metrics.headRight), `${lang} ${width}px right aligned`).toBeLessThanOrEqual(1.5);
          expect(metrics.btnLeft, `${lang} ${width}px does not overlap title`).toBeGreaterThanOrEqual(metrics.titleRight - 0.5);
          expect(metrics.btnHeight, `${lang} ${width}px single line`).toBeLessThanOrEqual(28);
          // Coarse-pointer touch reach is >= 44x44 without stretching the visual row.
          expect(metrics.tapHeight, `${lang} ${width}px tap height`).toBeGreaterThanOrEqual(43);
          expect(metrics.tapWidth, `${lang} ${width}px tap width`).toBeGreaterThanOrEqual(43);

          if (metrics.cardInnerWidth <= 560) {
            // Narrow card: lead subtitle sits cleanly on row 2 below the title + Hide row.
            expect(metrics.byTop, `${lang} ${width}px lead below title`).toBeGreaterThanOrEqual(metrics.titleBottom - 0.5);
            expect(metrics.byTop, `${lang} ${width}px lead below Hide`).toBeGreaterThanOrEqual(metrics.btnBottom - 0.5);
          } else {
            // Wide card: title, lead subtitle, and Hide share row 1 vertically centered.
            expect(Math.abs(metrics.byMidY - metrics.titleMidY), `${lang} ${width}px wide single row`).toBeLessThanOrEqual(1);
          }
        }

        // Tapping Hide folds the card back cleanly.
        await hide.tap();
        await expect(folded).toBeVisible();
      });
    });

  for (const lang of ['en', 'zh-TW'] as const)
    test.describe(lang, () => {
      test.use({ lang });
      test(`a button beside long words keeps its label on one line: the words give way (${lang})`, async ({ page, relay }) => {
        const t = lang === 'en' ? en : zhTW;
        const folder = '/home/someone/kaggle-generalist-gaming-agent-with-a-longer-name';
        // Two computers, one of a folder with a long name; a Google account with a long address.
        await page.route('**/api/computer', (route) =>
          route.fulfill({
            json: {
              cua: { version: '0.36.39', own: true, path: '/x/cua' },
              installs: '0.36.39',
              image: { downloadedAt: Date.now() },
              computers: [
                { name: 'a', folder: '/home/someone/chats', chats: ['c1'], status: 'off' },
                { name: 'b', folder, chats: ['c2'], status: 'off' },
              ],
            },
          }),
        );
        await page.route('**/api/oauth', (route) =>
          route.fulfill({
            json: {
              clients: [
                { provider: 'google', clientId: 'relay.apps.googleusercontent.com', builtIn: false, secret: '••••', device: false },
              ],
              accounts: [
                {
                  id: 'g1',
                  provider: 'google',
                  email: 'finance.approvals.and.purchasing@example-industries.test',
                  uses: ['mail'],
                  status: 'connected',
                  connectedAt: Date.now(),
                },
              ],
              secretStorage: 'encrypted',
            },
          }),
        );
        // How many lines a control's words take (its icons left out).
        const lines = (control: Locator) =>
          control.evaluate((el) => {
            const tops = new Set<number>();
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              if (!n.textContent?.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(n);
              for (const r of range.getClientRects()) if (r.width > 0.5) tops.add(Math.round(r.top / 4));
            }
            return tops.size;
          });
        const oneLine = async (controls: Locator, what: string, width: number) => {
          const all = await controls.all();
          expect(all.length, what).toBeGreaterThan(0);
          for (const c of all) expect(await lines(c), `${what} at ${width}px: ${await c.textContent()}`).toBe(1);
        };
        // The words beside a button keep 12rem (192px) at least, or the button goes under them.
        const roomBeside = async (row: Locator, words: string, what: string, width: number) => {
          for (const r of await row.all()) {
            const { text, button } = await r.evaluate((el, words) => {
              const box = (e: Element) => e.getBoundingClientRect();
              return { text: box(el.querySelector(words)!), button: box(el.querySelector('button')!) };
            }, words);
            expect(
              text.width >= 191 || button.top >= text.bottom - 1,
              `${what} at ${width}px: ${Math.round(text.width)}px of words beside it`,
            ).toBe(true);
          }
        };
        // Nothing scrolls sideways: the page, nor any box in it (Settings' scroller is not the document), but for
        // the rows made to (Settings' categories).
        const sideways = (where: string) =>
          expect
            .poll(
              () =>
                page.evaluate(() =>
                  [document.documentElement, ...document.querySelectorAll<HTMLElement>('*')]
                    .filter(
                      (el) =>
                        !el.matches('.settings-categories > ul, .example-pills, textarea, pre') &&
                        el.scrollWidth > el.clientWidth + 1 &&
                        (el === document.documentElement || ['auto', 'scroll'].includes(getComputedStyle(el).overflowX)),
                    )
                    .map((el) => `${el.className || el.tagName} +${el.scrollWidth - el.clientWidth}`),
                ),
              { message: `${where} scrolls sideways` },
            )
            .toEqual([]);
        for (const width of [320, 390]) {
          await page.setViewportSize({ width, height: 844 });
          // Settings → Tools: the computers' Delete, beside the folder's name and path.
          await page.goto(`${relay.base}/#/settings/apps/computer`);
          const computers = page.locator('.computer-list .lib-row');
          await expect(computers).toHaveCount(2);
          await oneLine(computers.getByRole('button', { name: t.apps.computerRow.removeLabel(folder) }), 'Delete', width);
          await oneLine(computers.getByRole('button'), 'Delete', width);
          await roomBeside(computers, ':scope > div', 'A folder', width);
          // The sign-in settings' Disconnect account, beside the account's address, which does not break a few letters a line.
          const signIns = page.locator('#oauth-client-settings');
          if (!(await signIns.evaluate((d) => (d as HTMLDetailsElement).open))) await signIns.locator('summary').tap();
          await oneLine(signIns.getByRole('button', { name: t.connectors.oauth.disconnectAccount }), 'Disconnect account', width);
          await roomBeside(signIns.locator('.oauth-client-accounts .lib-row'), '.lib-row-main', 'An account', width);
          await sideways(`Computers and sign-ins at ${width}px`);
          // The browser's path: its Save stays inside the row, under the field where both do not fit beside each other.
          await page.goto(`${relay.base}/#/settings/apps/browser`);
          const browserPath = page.locator('details.browser-path');
          if (!(await browserPath.evaluate((d) => (d as HTMLDetailsElement).open))) await browserPath.locator('summary').tap();
          const save = browserPath.getByRole('button', { name: t.common.save, exact: true });
          await oneLine(save, 'Save', width);
          const browserRow = (await page.locator('.app-row').filter({ has: browserPath }).boundingBox())!;
          const saveBox = (await save.boundingBox())!;
          expect(saveBox.x + saveBox.width, `Save at ${width}px`).toBeLessThanOrEqual(browserRow.x + browserRow.width + 1);
          await sideways(`The browser's path at ${width}px`);
          // Slack's posting settings: its form stays inside its row.
          await page.goto(`${relay.base}/#/settings/apps/slack`);
          const posting = page.locator('.app-row details.app-secondary').filter({ hasText: t.apps.posting });
          if (!(await posting.evaluate((d) => (d as HTMLDetailsElement).open))) await posting.locator('summary').tap();
          await expect(posting.locator('form')).toBeVisible();
          await sideways(`Slack's posting settings at ${width}px`);
          // Notifications → Home screen: each platform's name.
          await page.goto(`${relay.base}/#/settings/notifications`);
          await oneLine(page.locator('.guide-platforms button'), 'Platform', width);
          await sideways(`Notifications at ${width}px`);
          // A CLI's card: each tab's name of what it loads by itself.
          await page.goto(`${relay.base}/#/settings/claude`);
          const native = page.locator('#settings-claude details.native-setup').first();
          if (!(await native.evaluate((d) => (d as HTMLDetailsElement).open))) await native.locator('summary').first().tap();
          await oneLine(native.locator('.native-tab-name'), 'Tab', width);
          // Its subagents' and workflows' badge goes under the summary's words rather than past the card's edge.
          const features = page.locator('#settings-claude details.cli-features').first();
          const badge = await features.evaluate((d) => {
            const b = d.querySelector('summary .badge')!.getBoundingClientRect();
            const r = d.getBoundingClientRect();
            return { right: b.right - r.right, left: r.left - b.left };
          });
          expect(Math.max(badge.right, badge.left), `The subagents' badge at ${width}px`).toBeLessThanOrEqual(1);
          await sideways(`A CLI's card at ${width}px`);
          // Signed-in browsers: this one's name and "· this browser" go on more lines rather than being cut.
          await page.goto(`${relay.base}/#/settings/browsers`);
          const mine = page.locator('#settings-browsers .browser-row-title').filter({ hasText: t.browsers.current });
          const marker = await mine.evaluate((title) => {
            const m = title.querySelector('.muted')!.getBoundingClientRect();
            return m.right - title.getBoundingClientRect().right;
          });
          expect(marker, `"${t.browsers.current}" at ${width}px`).toBeLessThanOrEqual(1);
          await roomBeside(page.locator('#settings-browsers .share-row'), '.share-row-text', 'A browser', width);
        }
      });

      test(`a member that failed keeps "Couldn't finish." and Retry on one line in the status row; a long name gives way (${lang})`, async ({
        page,
        relay,
      }) => {
        const t = lang === 'en' ? en : zhTW;
        const long = 'Synthesizer-with-a-long-name';
        await page.setViewportSize({ width: 320, height: 700 });
        await openTeamChat(page, relay, [
          { name: 'Claude', provider: 'claude' },
          { name: long, provider: 'claude' },
        ]);
        await composer(page).fill('Go e2e:error');
        await page.locator('.composer .send').tap();
        const row = page.getByRole('list', { name: t.chat.teamStatus });
        await expect(row.locator('.member-state.error')).toHaveCount(2, { timeout: TURN_MS * 2 });
        const member = row.locator('.member-state').filter({ hasText: long });
        await expect(member.getByRole('button', { name: t.message.retry })).toBeVisible();
        // The row on one line glides back to the first that failed once the run is over; the second is past
        // its right edge, as far as the user scrolls it.
        await expect.poll(() => row.evaluate((el) => el.scrollLeft)).toBe(0);
        await expect(row).toHaveAttribute('data-more', 'end');
        await row.evaluate((el) => el.scrollTo({ left: el.scrollWidth, behavior: 'instant' }));
        await expect(row).toHaveAttribute('data-more', 'start');
        const parts = await member.evaluate((el) => {
          const height = (s: string) => el.querySelector(s)!.getBoundingClientRect().height;
          const name = el.querySelector('b')!;
          const dot = el.querySelector('.member-state-dot')!.getBoundingClientRect();
          return {
            text: height('.member-state-text'),
            retry: height('.member-retry'),
            name: name.getBoundingClientRect().height,
            cut: name.scrollWidth > name.clientWidth,
            dot: [dot.width, dot.height],
            inside: Math.round(el.getBoundingClientRect().right) <= Math.round(el.parentElement!.getBoundingClientRect().right),
          };
        });
        // One line each (22px), the name cut with an ellipsis, the dot whole, all inside the row.
        expect(parts.text).toBeLessThanOrEqual(23);
        expect(parts.retry).toBeLessThanOrEqual(23);
        expect(parts.name).toBeLessThanOrEqual(23);
        expect(parts.cut).toBe(true);
        expect(parts.dot).toEqual([8, 8]);
        expect(parts.inside).toBe(true);
      });
    });

  test("Play beside a list's last link takes the tap over the reply's icons, and its player fits the phone", async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'heidi.wav'), toneWav(2));
    writeFileSync(join(relay.workDir, 'kate.wav'), toneWav(2));
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await composer(page).fill('Clips [Heidi](heidi.wav) [Kate](kate.wav) e2e:links');
    await page.getByRole('button', { name: 'Send' }).tap();
    const reply = await finishedReply(page, 'Claude');
    const last = reply.locator('.markdown > ul > li').last();
    const play = last.getByRole('button', { name: 'Play kate.wav' });
    // On the reply's last line, within the reach its icons have by touch (16px up from their row).
    const at = (await play.boundingBox())!;
    const icons = await reply
      .locator('.msg-actions .icon-action')
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
    expect(icons.some((i) => at.x < i.right && i.left < at.x + at.width && i.top - 16 < at.y + at.height)).toBe(true);
    await play.tap();
    const player = last.locator('.reply-player audio');
    await expect.poll(() => player.evaluate((a: HTMLAudioElement) => !a.paused && a.currentTime > 0), { timeout: 10_000 }).toBe(true);
    // The player under it, the reply's last thing, takes a tap at its foot over the icons' reach too.
    const iconsNow = await reply
      .locator('.msg-actions .icon-action')
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left + e.getBoundingClientRect().width / 2));
    const foot = await player.evaluate((a, xs) => {
      const r = a.getBoundingClientRect();
      return xs
        .filter((x) => r.left < x && x < r.right)
        .map((x) => {
          const hit = document.elementFromPoint(x, r.bottom - 1);
          return hit === a || a.contains(hit);
        });
    }, iconsNow);
    expect(foot.length).toBeGreaterThan(0);
    expect(foot).not.toContain(false);
    // The player stays inside the reply, and nothing scrolls sideways.
    const [box, body] = [(await player.boundingBox())!, (await reply.locator('.markdown').boundingBox())!];
    expect(box.x + box.width).toBeLessThanOrEqual(body.x + body.width + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await last.getByRole('button', { name: 'Hide player for kate.wav' }).tap();
    await expect(last.locator('.reply-player')).toHaveCount(0);
  });

  test('a row is added to a CSV file from Files by touch, and nothing scrolls sideways', async ({ page, relay }) => {
    writeFileSync(
      join(relay.workDir, 'queue.csv'),
      'date,text,approved\n2026-11-23,A post that is long enough to go past the edge of a phone,yes\n',
    );
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await page.getByRole('button', { name: 'More', exact: true }).tap();
    await page.locator('.chat-head').getByRole('button', { name: 'Files' }).tap();
    const panel = page.getByRole('dialog', { name: 'Files' });
    // The list offers a new file and uploads (Files… / Folder… on Chrome for Android 132+ with 44px touch targets).
    await expect(panel.getByRole('button', { name: 'New file' })).toBeVisible();
    const uploadBtn = panel.getByRole('button', { name: en.filesEdit.uploadFilesOrFolder });
    await expect(uploadBtn).toBeVisible();
    await uploadBtn.tap();
    const uploadMenu = panel.getByRole('menu', { name: en.filesEdit.uploadFilesOrFolder });
    await expect(uploadMenu).toBeInViewport({ ratio: 1 });
    for (const item of await uploadMenu.getByRole('menuitem').all()) {
      expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await uploadBtn.tap();
    await expect(uploadMenu).toHaveCount(0);
    await panel.getByTitle('queue.csv', { exact: true }).tap();
    // CSV opens as a table preview without sideways scroll on a phone.
    await expect(panel.locator('.table-preview')).toBeVisible();
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await sideways()).toBeLessThanOrEqual(1);
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await panel.getByRole('button', { name: 'Edit', exact: true }).tap();
    const box = panel.getByRole('textbox', { name: 'Contents of queue.csv' });
    await box.fill(
      'date,text,approved\n2026-11-23,A post that is long enough to go past the edge of a phone,yes\n2026-11-24,Added on the go,no\n',
    );
    expect(await sideways()).toBeLessThanOrEqual(1);
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await panel.getByRole('button', { name: 'Save', exact: true }).tap();
    await expect(box).toHaveCount(0);
    await expect(panel.locator('.table-preview')).toContainText('Added on the go');
    expect(await sideways()).toBeLessThanOrEqual(1);
    expect(readFileSync(join(relay.workDir, 'queue.csv'), 'utf8')).toContain('2026-11-24,Added on the go,no\n');
    await panel.getByRole('button', { name: 'Back to the list' }).tap();
    await expect(panel.getByTitle('queue.csv', { exact: true })).toBeVisible();
  });

  test('Office and Apple iWork files preview on a phone with explicit difference notices, stacked tables, 44px sheet tabs, and zero sideways scroll', async ({
    page,
    relay,
  }) => {
    writeFileSync(join(relay.workDir, 'report.docx'), sampleDocx());
    writeFileSync(
      join(relay.workDir, 'wide.docx'),
      buildZip([
        {
          name: 'word/document.xml',
          data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr>${[
            'Department',
            'Owner',
            'Milestone',
            'Quarter',
            'Region',
            'Verification',
          ]
            .map((h) => `<w:tc><w:p><w:r><w:t>${h}</w:t></w:r></w:p></w:tc>`)
            .join('')}</w:tr><w:tr>${['Engineering', 'Alice', 'Rollout', '2027-Q1', 'APAC', 'Confirmed']
            .map((v) => `<w:tc><w:p><w:r><w:t>${v}</w:t></w:r></w:p></w:tc>`)
            .join('')}</w:tr></w:tbl></w:body></w:document>`,
        },
      ]),
    );
    writeFileSync(join(relay.workDir, 'budget.xlsx'), sampleXlsx());
    writeFileSync(join(relay.workDir, 'deck.pptx'), samplePptx());
    writeFileSync(join(relay.workDir, 'proposal.pages'), sampleIworkCover());

    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await page.getByRole('button', { name: 'More', exact: true }).tap();
    await page.locator('.chat-head').getByRole('button', { name: 'Files' }).tap();
    const panel = page.getByRole('dialog', { name: 'Files' });
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const panelSideways = () => panel.evaluate((el) => el.scrollWidth - el.clientWidth);

    // .docx: notice visible, zero sideways scroll; a wide 6-column table stacks into labelled cards.
    await panel.getByTitle('report.docx', { exact: true }).tap();
    await expect(panel.locator('.office-notice')).toBeVisible();
    await expect(panel.locator('.office-doc h1')).toHaveText('Q4 Launch Summary');
    expect(await sideways()).toBeLessThanOrEqual(1);
    expect(await panelSideways()).toBeLessThanOrEqual(1);

    await panel.getByRole('button', { name: 'Back to the list' }).tap();
    await panel.getByTitle('wide.docx', { exact: true }).tap();
    await expect(panel.locator('.office-doc table')).toHaveClass(/\bstacked\b/);
    expect(await sideways()).toBeLessThanOrEqual(1);
    expect(await panelSideways()).toBeLessThanOrEqual(1);

    // .xlsx with 2 sheets: sheet tabs >= 44px tall for touch, switching sheets stays free of sideways scroll.
    await panel.getByRole('button', { name: 'Back to the list' }).tap();
    await panel.getByTitle('budget.xlsx', { exact: true }).tap();
    await expect(panel.locator('.office-notice')).toBeVisible();
    for (const tab of await panel.getByRole('tab').all()) {
      expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await panel.getByRole('tab', { name: 'Team' }).tap();
    await expect(panel.locator('.table-preview')).toContainText('Design Lead');
    expect(await sideways()).toBeLessThanOrEqual(1);
    expect(await panelSideways()).toBeLessThanOrEqual(1);

    // .pptx slide cards + .pages cover preview: notice visible, zero sideways scroll.
    await panel.getByRole('button', { name: 'Back to the list' }).tap();
    await panel.getByTitle('deck.pptx', { exact: true }).tap();
    await expect(panel.locator('.office-slide')).toHaveCount(2);
    expect(await sideways()).toBeLessThanOrEqual(1);
    expect(await panelSideways()).toBeLessThanOrEqual(1);

    await panel.getByRole('button', { name: 'Back to the list' }).tap();
    await panel.getByTitle('proposal.pages', { exact: true }).tap();
    await expect(panel.locator('.office-notice')).toContainText('Embedded cover preview only');
    await expect(panel.locator('.office-cover-image')).toBeVisible();
    expect(await sideways()).toBeLessThanOrEqual(1);
    expect(await panelSideways()).toBeLessThanOrEqual(1);
  });

  test("a folder is attached from the paperclip's menu, whose items are a finger's size, and reaches the agent; New chat's offers it too", async ({
    page,
    relay,
  }, testInfo) => {
    const notes = testInfo.outputPath('notes');
    mkdirSync(join(notes, 'trip'), { recursive: true });
    writeFileSync(join(notes, 'packing.md'), '- passport\n');
    writeFileSync(join(notes, 'trip', 'days.md'), '1. Taipei\n');
    // Chrome for Android picks folders from version 132 on: New chat's paperclip offers files or a folder,
    // its menu in view.
    await page.getByRole('main').getByRole('link', { name: en.home.start }).tap();
    await page.getByRole('button', { name: en.composer.attachFilesOrFolder }).tap();
    await expect(page.getByRole('menu', { name: en.composer.attachFilesOrFolder })).toBeInViewport({ ratio: 1 });
    // So does the chat's.
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    const clip = page.getByRole('button', { name: en.composer.attachFilesOrFolder });
    await clip.tap();
    const menu = page.getByRole('menu', { name: en.composer.attachFilesOrFolder });
    await expect(menu).toBeInViewport({ ratio: 1 });
    const items = menu.getByRole('menuitem');
    await expect(items).toHaveText([en.composer.attachFiles, en.composer.attachFolder]);
    for (const item of await items.all()) expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const chooser = page.waitForEvent('filechooser');
    await items.filter({ hasText: en.composer.attachFolder }).tap();
    await (await chooser).setFiles(notes);
    const chip = page.locator('.attach-tray .attach-folder');
    await expect(chip).toContainText('notes');
    await expect(chip).toContainText('2 files');
    await composer(page).fill('What is in the folder?');
    await page.getByRole('button', { name: 'Send' }).tap();
    await finishedReply(page, 'Claude');
    await logged(relay, (e) => e.cli === 'claude' && e.prompt?.includes('notes/ (a folder of 2 files'));
  });

  test.describe('in Safari on iOS 18.3, whose folder picker takes files only', () => {
    test.use({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
    });

    test('the paperclip picks files at once, with no folder in it', async ({ page, relay }, testInfo) => {
      const file = testInfo.outputPath('packing.md');
      writeFileSync(file, '- passport\n');
      await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
      await expect(page.locator('input[type=file][webkitdirectory]')).toHaveCount(0);
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: en.composer.attach, exact: true }).tap();
      await expect(page.getByRole('menu')).toHaveCount(0);
      const picker = await chooser;
      expect(picker.isMultiple()).toBe(true);
      await picker.setFiles(file);
      await expect(page.locator('.attach-tray')).toContainText('packing.md');

      // Files' upload button picks files directly too, with no folder picker.
      await page.getByRole('button', { name: 'More', exact: true }).tap();
      await page.locator('.chat-head').getByRole('button', { name: 'Files' }).tap();
      const panel = page.getByRole('dialog', { name: 'Files' });
      await expect(panel.locator('input[type=file][webkitdirectory]')).toHaveCount(0);
      const filesChooser = page.waitForEvent('filechooser');
      await panel.getByRole('button', { name: en.filesEdit.upload, exact: true }).tap();
      await expect(panel.getByRole('menu')).toHaveCount(0);
      expect((await filesChooser).isMultiple()).toBe(true);
    });
  });

  test('scrolled up, the arrow to the end sits in the middle above the message box, and a tap takes the chat there', async ({
    page,
    relay,
  }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await tapSend(page, 'Tell me everything e2e:long');
    await finishedReply(page, 'Claude');
    const list = page.locator('.messages');
    const fromEnd = () => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    const toEnd = page.getByRole('button', { name: 'Scroll to the latest message' });
    await expect.poll(fromEnd).toBeLessThanOrEqual(1);
    await expect(toEnd).toHaveCount(0);

    // As a finger's scroll up does (Playwright's touchscreen only taps).
    await list.evaluate((el) => el.scrollBy(0, -800));
    await expect(toEnd).toBeVisible();
    // At rest: it fades in from 6px lower.
    await toEnd.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const [arrow, box] = [(await toEnd.boundingBox())!, (await page.locator('.composer').boundingBox())!];
    expect(Math.abs(arrow.x + arrow.width / 2 - (box.x + box.width / 2))).toBeLessThanOrEqual(1);
    expect(arrow.y + arrow.height).toBeLessThan(box.y);
    // A finger's target of 48px around the 36px circle it shows: 5px outside the circle is still the button.
    expect(arrow.width).toBeGreaterThanOrEqual(48);
    expect(
      await toEnd.evaluate((el) => {
        const circle = getComputedStyle(el, '::before');
        return parseFloat(circle.width) + parseFloat(circle.borderLeftWidth) + parseFloat(circle.borderRightWidth);
      }),
    ).toBeCloseTo(36, 1); // WebKit reports fractional CSS pixels at a phone’s device scale.
    expect(
      await toEnd.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
        return [
          [x - 23, y],
          [x + 23, y],
          [x, y - 23],
          [x, y + 23],
        ].every(([px, py]) => el.contains(document.elementFromPoint(px!, py!)));
      }),
    ).toBe(true);
    // A tap leaves the keyboard as it was: shut, the message box does not take the focus…
    await composer(page).blur();
    await toEnd.tap();
    await expect.poll(fromEnd).toBeLessThanOrEqual(1);
    await expect(toEnd).toHaveCount(0);
    await expect(composer(page)).not.toBeFocused();
    // …and open, the message box keeps it.
    await composer(page).focus();
    await list.evaluate((el) => el.scrollBy(0, -800));
    await toEnd.tap();
    await expect.poll(fromEnd).toBeLessThanOrEqual(1);
    await expect(composer(page)).toBeFocused();
  });

  test("on a narrow phone, a template's editor and the team settings do not scroll sideways, and adding a member lists every CLI", async ({
    page,
    relay,
  }) => {
    /** How far a scrolling box scrolls sideways. */
    const sideways = (box: string) => page.locator(box).evaluate((el) => el.scrollWidth - el.clientWidth);
    // 320px: an iPhone SE (1st generation), or a mini with Display Zoom, narrower than a 290px member card
    // and its margins; 280px: a foldable's cover screen, where English's "hand-offs / message" goes on a
    // line of its own.
    // Seed a custom template so its top-right × delete button is verified for touch target size and clearance.
    await relay.api('/api/presets', {
      method: 'POST',
      body: {
        name: 'A long custom template name that must stay clear of delete',
        description: 'Custom team to check coarse-pointer delete target and layout.',
        agents: [{ name: 'Claude', provider: 'claude', role: 'Lead.' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: '' },
      },
    });
    const widths = [320, 280];
    await page.getByRole('button', { name: 'Open menu' }).tap();
    await page.getByRole('link', { name: 'Settings', exact: true }).tap();
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('link', { name: 'Teams', exact: true }).tap();
    await expect(page.locator('#settings-templates .preset-row')).toBeVisible();
    const customCard = page.locator('#settings-templates .preset-card', { hasText: 'A long custom template name' });
    await expect(customCard).toBeVisible();
    // Settings → Teams itself does not scroll sideways on narrow phones or tablets, and its delete button keeps >= 44px touch targets without overlapping text.
    for (const width of [320, 280, 390, 768, 1024]) {
      await page.setViewportSize({ width, height: 640 });
      expect(await sideways('.settings-page'), `Settings → Teams at ${width}px`).toBeLessThanOrEqual(1);
      const tourBtn = (await page.locator('#settings-tour').boundingBox())!;
      expect(tourBtn.height, `tour button touch height at ${width}px`).toBeGreaterThanOrEqual(44);
      const del = (await customCard.locator('.preset-delete').boundingBox())!;
      const nameBox = (await customCard.locator('.preset-name').boundingBox())!;
      const dotsBox = (await customCard.locator('.preset-dots').boundingBox())!;
      expect(del.width, `delete width at ${width}px`).toBeGreaterThanOrEqual(44);
      expect(del.height, `delete height at ${width}px`).toBeGreaterThanOrEqual(44);
      expect(nameBox.x + nameBox.width, `name clears delete at ${width}px`).toBeLessThanOrEqual(del.x + 1);
      expect(dotsBox.x + dotsBox.width, `dots clear delete at ${width}px`).toBeLessThanOrEqual(del.x + 1);
    }
    // Deep-linking to #/settings/tour on a narrow phone keeps the page at scrollTop 0 so #settings-tour stays clear of the floating menu button.
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(relay.base + '/#/settings/tour');
    await expect(page.locator('#settings-tour')).toBeVisible();
    expect(await page.locator('.settings-page').evaluate((el) => el.scrollTop)).toBe(0);
    const [menuBox, tourHeaderBox] = await Promise.all([
      page.getByRole('button', { name: 'Open menu' }).boundingBox(),
      page.locator('#settings-tour').boundingBox(),
    ]);
    const overlapsMenu =
      tourHeaderBox!.x < menuBox!.x + menuBox!.width &&
      tourHeaderBox!.x + tourHeaderBox!.width > menuBox!.x &&
      tourHeaderBox!.y < menuBox!.y + menuBox!.height &&
      tourHeaderBox!.y + tourHeaderBox!.height > menuBox!.y;
    expect(overlapsMenu, '#settings-tour stays clear of .menu-button at 320px').toBe(false);
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('link', { name: 'Teams', exact: true }).tap();
    await expect(page.locator('#settings-templates .preset-row')).toBeVisible();
    await page.setViewportSize(viewport);
    // A relay template: its rules have the hand-off limit, a number box with its unit.
    await page.locator('.preset-card', { hasText: 'Architect → Builder → Reviewer' }).locator('.preset-main').tap();
    const editor = page.getByRole('dialog');
    await expect(editor.locator('.flow-summary')).toContainText('@Architect');
    // Its members as rows, how they take turns under More settings, and every CLI to add a member on.
    await changeStep(editor, en.template.flow.who);
    await openFlowMore(editor);
    await expect(editor.getByText('hand-offs / message')).toBeAttached();
    await editor.getByRole('button', { name: '＋ Add a member' }).tap();
    await expect(editor.getByRole('group', { name: 'Add member' }).getByRole('button')).toHaveCount(PROVIDERS.length);
    for (const width of widths) {
      await page.setViewportSize({ width, height: 640 });
      expect(await sideways('.template-editor-body')).toBeLessThanOrEqual(1);
      expect(await sideways('.template-editor-foot')).toBeLessThanOrEqual(1);
    }
    await page.keyboard.press('Escape');

    await page.setViewportSize(viewport);
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { mode: 'relay' });
    await page.getByRole('button', { name: 'More', exact: true }).tap();
    await page.locator('.chat-head').getByRole('button', { name: 'Team settings' }).tap();
    await expect(page.getByRole('dialog', { name: 'Team settings' }).locator('input[value="Claude"]')).toBeVisible();
    /** The tops of a row's buttons: one value when they are on one line. */
    const tops = (row: Locator) =>
      row.locator('button').evaluateAll((bs) => [...new Set(bs.map((b) => Math.round(b.getBoundingClientRect().top)))]);
    const levels = page.locator('.drawer .segmented.levels');
    for (const width of widths) {
      await page.setViewportSize({ width, height: 640 });
      expect(await sideways('.drawer')).toBeLessThanOrEqual(1);
      expect(await page.locator('.drawer .add-card-list').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
      // The four permission levels stay on one row, which scrolls sideways inside itself.
      expect(await tops(levels)).toHaveLength(1);
      expect(await levels.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    }
  });

  test('Lead member CLI, Tool library memory scope, and voice recognition language use native dropdowns across all device sizes, in either language', async ({
    page,
    relay,
  }) => {
    const widths = [280, 320, 390, 768, 1024, 1280];
    const checkSelectFits = async (sel: Locator, desc: string) => {
      await expect(sel, desc).toBeVisible();
      const box = await sel.boundingBox();
      expect(box, desc).toBeTruthy();
      expect(box!.height, `${desc} touch height`).toBeGreaterThanOrEqual(44);
      expect(await sel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${desc} no self scroll`).toBe(true);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        `${desc} page no sideways scroll`,
      ).toBeLessThanOrEqual(1);
    };

    for (const [lang, theme] of [
      ['en', 'light'],
      ['zh-TW', 'dark'],
    ] as const) {
      await page.evaluate(
        ([l, th]) => {
          localStorage.setItem('relay:lang', l);
          localStorage.setItem('relay:theme', th);
        },
        [lang, theme] as const,
      );

      // 1. Settings → Members → Lead member CLI dropdown (`select.cli-picker`).
      await page.setViewportSize(viewport);
      await page.goto(`${relay.base}/#/settings/lead`);
      await page.reload();
      const leadSelect = page.locator('#settings-lead select.cli-picker');
      await expect(page.locator('#settings-lead .segmented.cli-picker')).toHaveCount(0);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 640 });
        await checkSelectFits(leadSelect, `Lead CLI (${lang}/${theme}) at ${width}px`);
        // Brand color dot sits vertically centered inside the dropdown wrapper.
        const dotDelta = await page.locator('#settings-lead .cli-picker-wrap').evaluate((wrap) => {
          const dot = wrap.querySelector<HTMLElement>('.cli-picker-dot')!.getBoundingClientRect();
          const sel = wrap.querySelector<HTMLElement>('select.cli-picker')!.getBoundingClientRect();
          return Math.abs(dot.top + dot.height / 2 - (sel.top + sel.height / 2));
        });
        expect(dotDelta, `Lead CLI dot vertical alignment at ${width}px`).toBeLessThanOrEqual(1);
      }

      // 2. Settings → Tools → Tool library → Memory scope dropdown (`select.memory-scopes`).
      await page.setViewportSize(viewport);
      await page.goto(`${relay.base}/#/settings/tools`);
      const memDetails = page.locator('#settings-tools details.library-category', {
        hasText: lang === 'en' ? en.tools.memory : zhTW.tools.memory,
      });
      if (!(await memDetails.evaluate((d) => (d as HTMLDetailsElement).open))) {
        await memDetails.locator('> summary').click();
      }
      const memSelect = memDetails.locator('select.memory-scopes');
      await expect(memDetails.locator('.segmented.memory-scopes')).toHaveCount(0);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 640 });
        await checkSelectFits(memSelect, `Memory scope (${lang}/${theme}) at ${width}px`);
        const memDotDelta = await memDetails.locator('.cli-picker-wrap').evaluate((wrap) => {
          const dot = wrap.querySelector<HTMLElement>('.cli-picker-dot')!.getBoundingClientRect();
          const sel = wrap.querySelector<HTMLElement>('select.memory-scopes')!.getBoundingClientRect();
          return Math.abs(dot.top + dot.height / 2 - (sel.top + sel.height / 2));
        });
        expect(memDotDelta, `Memory scope dot vertical alignment at ${width}px`).toBeLessThanOrEqual(1);
      }

      // 3. Settings → Advanced → Voice input → Recognition language dropdown (`select.voice-languages`).
      await page.setViewportSize(viewport);
      await page.goto(`${relay.base}/#/settings/voice`);
      const voiceSelect = page.locator('#settings-voice select.voice-languages');
      await expect(page.locator('#settings-voice .segmented.voice-languages')).toHaveCount(0);
      await expect(voiceSelect.locator('option')).toHaveCount(4);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 640 });
        await checkSelectFits(voiceSelect, `Voice language (${lang}/${theme}) at ${width}px`);
      }
    }

    // Verify selecting a language through the dropdown persists to the server.
    const voiceSelect = page.locator('#settings-voice select.voice-languages');
    await voiceSelect.selectOption('zh');
    await expect(voiceSelect).toHaveValue('zh');
    await page.reload();
    await expect(page.locator('#settings-voice select.voice-languages')).toHaveValue('zh');
  });

  test("on a narrow phone, a new schedule of any kind does not scroll sideways, in either language, nor does a chat's Automation", async ({
    page,
    relay,
  }) => {
    /** The boxes that scroll sideways, and how far: not the rows of kinds, permission levels and example pills, which do so where they must. */
    const sideways = () =>
      page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll<HTMLElement>('*')]
          .filter(
            (el) =>
              !el.matches('.schedule-kinds, .levels, .example-pills') &&
              el.scrollWidth > el.clientWidth + 1 &&
              (el === document.documentElement || ['auto', 'scroll'].includes(getComputedStyle(el).overflowX)),
          )
          .map((el) => `${el.className || el.tagName} +${el.scrollWidth - el.clientWidth}`),
      );
    /** How many rows the buttons in `box` take. */
    const rows = (box: string) =>
      page
        .locator(box)
        .evaluate((g) => new Set([...g.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().top))).size);
    /** Whether the chosen kind is wholly in the row's view. */
    const chosenInView = () =>
      page.locator('.schedule-kinds').evaluate((row) => {
        const box = row.getBoundingClientRect();
        const on = row.querySelector('button.on')!.getBoundingClientRect();
        return on.left >= box.left - 1 && on.right <= box.right + 1;
      });
    // The three choices are cards that wrap; the other times, under More settings, scroll sideways in a row.
    // The week's seven days need about 310px in English
    // and 276px in Chinese: below that they go onto two rows.
    const widths = [320, 280];
    const widthsOf = { en: [...widths, 400, 430], 'zh-TW': [...widths, 250, 360] };
    const dayRows = (lang: 'en' | 'zh-TW', width: number) => (lang === 'en' ? (width <= 320 ? 2 : 1) : width <= 280 ? 2 : 1);
    for (const [lang, messages] of [
      ['en', en],
      ['zh-TW', zhTW],
    ] as const) {
      const s = messages.schedule;
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.setViewportSize(viewport);
      await page.goto(`${relay.base}/#/schedule`);
      // Only the hash changes from one language to the next: load the page again in the new one.
      await page.reload();
      await page.setViewportSize({ width: 250, height: 640 });
      // The first step, with its examples.
      expect(await sideways(), `${lang}, the message`).toEqual([]);
      await page.getByRole('textbox', { name: messages.newSchedule.task }).fill('Check the build');
      await page.getByRole('button', { name: messages.flow.next, exact: true }).tap();
      // The second: each kind of time.
      for (const kind of SCHEDULE_KINDS) {
        await page.setViewportSize(viewport);
        const choice = kind === 'daily' || kind === 'weekly' || kind === 'event';
        if (!choice) await openFlowMore(page, messages.flow.more);
        const when = page.getByRole('radio', { name: choice ? s.flow.choices[kind].label : s.kinds[kind], exact: true });
        await when.tap();
        if (kind === 'interval') {
          // The interval's unit is only "hours", next to its box; its hint, a line of its own, still describes the box.
          await expect(page.locator('.schedule-form .field-with-unit .unit')).toHaveText(s.hoursUnit);
          await expect(page.locator('.schedule-form input[type="number"]')).toHaveAccessibleDescription(s.intervalHint);
        }
        for (const width of widthsOf[lang]) {
          await page.setViewportSize({ width, height: 640 });
          expect(await sideways(), `${lang}, ${kind}, ${width}px`).toEqual([]);
          await expect(when).toBeChecked();
          if (kind === 'weekly') expect(await rows('.day-picker'), `the days, ${lang}, ${width}px`).toBe(dayRows(lang, width));
        }
        // Waiting for several things: each in a box of its own, with its Remove, still within the page.
        if (kind === 'event') {
          await page.setViewportSize(viewport);
          await page.getByRole('button', { name: s.watch.add }).tap();
          await expect(page.getByRole('group', { name: s.watch.group(2) })).toBeVisible();
          for (const width of widthsOf[lang]) {
            await page.setViewportSize({ width, height: 640 });
            expect(await sideways(), `${lang}, two things to wait for, ${width}px`).toEqual([]);
          }
        }
      }
      // The third: the summary, and More settings without team templates (now in Settings → Teams).
      await page.setViewportSize(viewport);
      await page.getByRole('radio', { name: s.flow.choices.daily.label, exact: true }).tap();
      await page.getByRole('button', { name: messages.flow.next, exact: true }).tap();
      await page.setViewportSize({ width: 250, height: 640 });
      expect(await sideways(), `${lang}, the summary`).toEqual([]);
      await openFlowMore(page, messages.flow.more);
      await expect(page.locator('.creation-fields .template-library')).toHaveCount(0);
      expect(await sideways(), `${lang}, expanded more settings`).toEqual([]);
    }

    // A chat's Automation drawer, with the week's days.
    await page.evaluate(() => localStorage.setItem('relay:lang', 'en'));
    await page.setViewportSize(viewport);
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    // Only the hash changed: load the chat again in English.
    await page.reload();
    await expect(composer(page)).toBeVisible();
    await page.getByRole('button', { name: 'More', exact: true }).tap();
    await page.locator('.chat-head').getByRole('button', { name: 'Automation' }).tap();
    const drawer = page.getByRole('dialog', { name: 'Automation' });
    await drawer.getByRole('textbox', { name: 'Message to send the team' }).fill('Check the build');
    await flowNext(drawer).tap();
    await drawer.getByRole('radio', { name: 'On certain days', exact: true }).tap();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 640 });
      expect(await sideways(), `the drawer, ${width}px`).toEqual([]);
    }
    // Created as the last of the other times, the drawer's second step has it in the row's view, though the row scrolls.
    await openFlowMore(drawer);
    await drawer.getByRole('radio', { name: 'No set times', exact: true }).tap();
    await flowNext(drawer).tap();
    expect(await sideways(), 'the drawer, its summary').toEqual([]);
    await drawer.getByRole('button', { name: 'Create', exact: true }).tap();
    await expect(drawer).toBeHidden();
    await page.getByRole('button', { name: 'More', exact: true }).tap();
    await page.locator('.chat-head').getByRole('button', { name: 'Automation' }).tap();
    await changeStep(drawer, 'When');
    await expect(drawer.getByRole('radio', { name: 'No set times', exact: true })).toHaveAttribute('aria-checked', 'true');
    expect(await page.locator('.schedule-kinds').evaluate((row) => row.scrollWidth > row.clientWidth)).toBe(true);
    expect(await chosenInView()).toBe(true);
  });

  test("the home page's tagline is smaller, each of its lines on one line, and the logo closes the sidebar", async ({ page }) => {
    /** The tagline's size, how many lines it takes, and whether the page scrolls sideways. */
    const tagline = () =>
      page.locator('.home-line').evaluate((h) => {
        const style = getComputedStyle(h);
        return {
          size: parseFloat(style.fontSize),
          lines: Math.round(h.getBoundingClientRect().height / parseFloat(style.lineHeight)),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
    await expect(homePage(page)).toBeVisible();
    // English on one line, not wrapped.
    expect(await tagline()).toEqual({ size: expect.any(Number), lines: 1, overflow: expect.any(Number) });
    const en = await tagline();
    expect(en.size).toBeLessThan(22);
    expect(en.overflow).toBeLessThanOrEqual(1);

    // Tapping the logo closes the sidebar, also when the home page is open already.
    await page.getByRole('button', { name: 'Open menu' }).tap();
    await expect(page.locator('.sidebar')).toBeInViewport();
    await page.locator('.sidebar').getByRole('link', { name: 'Harness Relay', exact: true }).tap();
    await expect(page.locator('.sidebar')).not.toBeInViewport();

    // Chinese on one line.
    await page.evaluate(() => localStorage.setItem('relay:lang', 'zh-TW'));
    await page.reload();
    await expect(page.getByRole('heading', { name: '把任務交給一支 AI 團隊' })).toBeVisible();
    const zh = await tagline();
    expect(zh.lines).toBe(1);
    expect(zh.size).toBeLessThan(22);
    expect(zh.overflow).toBeLessThanOrEqual(1);
  });

  test('new group overlays New chat and search modal quick-switches threads on touch screens from 320px up', async ({ page, relay }) => {
    const askId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Needs answer');
    await composer(page).fill('Question e2e:ask');
    await page.getByRole('button', { name: 'Send', exact: true }).tap();
    await finishedReply(page, 'Claude');

    const runId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Still working');
    await composer(page).fill('Work e2e:slow=30');
    await page.getByRole('button', { name: 'Send', exact: true }).tap();

    // Open the sidebar drawer on touch.
    await page.getByRole('button', { name: /Open menu/ }).tap();
    const sidebar = page.locator('.sidebar');
    await expect(sidebar).toBeInViewport();

    // New group replaces the whole New chat row; Search stays in place below with >= 44px touch target.
    const rowBox = (await sidebar.locator('.new-row').boundingBox())!;
    const searchBtn = sidebar.getByRole('button', { name: 'Search', exact: true });
    const searchBefore = (await searchBtn.boundingBox())!;
    expect(rowBox.height).toBeGreaterThanOrEqual(44);
    expect(searchBefore.height).toBeGreaterThanOrEqual(44);

    await sidebar.getByRole('button', { name: 'More to create', exact: true }).tap();
    await page.getByRole('menuitem', { name: /^New group/ }).tap();
    await expect(sidebar.locator('.new-row')).toHaveCount(0);
    await expect(searchBtn).toBeVisible();
    const groupField = sidebar.locator('.sidebar-new-group .sidebar-field');
    const fieldBox = (await groupField.boundingBox())!;
    const searchAfter = (await searchBtn.boundingBox())!;
    expect(fieldBox.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(fieldBox.y - rowBox.y)).toBeLessThan(1.5);
    expect(Math.abs(searchAfter.y - searchBefore.y)).toBeLessThan(1.5);
    const cancelBtn = groupField.getByRole('button', { name: 'Cancel' });
    expect((await cancelBtn.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await cancelBtn.tap();
    await expect(sidebar.locator('.new-row')).toBeVisible();

    // Search opens a bottom-sheet modal dialog above the drawer, with touch-sized rows and no horizontal overflow at 320px, 390px, 768px and 1024px.
    await searchBtn.tap();
    const dialog = page.getByRole('dialog', { name: 'Search conversations' });
    await expect(dialog).toBeVisible();
    const sections = dialog.locator('.search-thread-section');
    await expect(sections).toHaveCount(2);
    await expect(sections.nth(0)).toHaveAttribute('data-section', 'running');
    await expect(sections.nth(0).locator('h3')).toHaveText('In progress');
    await expect(sections.nth(0)).toContainText('Still working');
    await expect(sections.nth(1)).toHaveAttribute('data-section', 'needsReply');
    await expect(sections.nth(1).locator('h3')).toHaveText('Needs your reply');
    await expect(sections.nth(1)).toContainText('Needs answer');
    const needsSection = sections.nth(1);

    for (const width of [320, 390, 768, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      const check = await dialog.evaluate((el) => {
        const link = el.querySelector<HTMLElement>('.conv-link')!;
        const field = el.querySelector<HTMLElement>('.search-dialog-field')!;
        return {
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          dialogOverflow: el.scrollWidth - el.clientWidth,
          linkHeight: link.getBoundingClientRect().height,
          fieldHeight: field.getBoundingClientRect().height,
        };
      });
      expect(check.pageOverflow, `${width}px page`).toBe(0);
      expect(check.dialogOverflow, `${width}px dialog`).toBe(0);
      expect(check.linkHeight, `${width}px link`).toBeGreaterThanOrEqual(44);
      expect(check.fieldHeight, `${width}px field`).toBeGreaterThanOrEqual(44);
    }
    await page.setViewportSize(viewport);

    // Tapping a thread closes both the search modal and the mobile sidebar drawer without bouncing focus into the hidden drawer.
    await needsSection.locator('.conv-link', { hasText: 'Needs answer' }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(sidebar).not.toBeInViewport();
    await expect(page.locator('.chat-title')).toHaveText('Needs answer');
    await expect(searchBtn).not.toBeFocused();

    // Verify zh-TW headings and zero horizontal overflow at 320px.
    await page.evaluate(() => localStorage.setItem('relay:lang', 'zh-TW'));
    await page.reload();
    await page.setViewportSize({ width: 320, height: 640 });
    await page.getByRole('button', { name: /開啟選單/ }).tap();
    await sidebar.getByRole('button', { name: '搜尋', exact: true }).tap();
    const zhDialog = page.getByRole('dialog', { name: '搜尋對話' });
    const zhSections = zhDialog.locator('.search-thread-section');
    await expect(zhSections).toHaveCount(2);
    await expect(zhSections.nth(0)).toHaveAttribute('data-section', 'running');
    await expect(zhSections.nth(0).locator('h3')).toHaveText('正在進行中');
    await expect(zhSections.nth(1)).toHaveAttribute('data-section', 'needsReply');
    await expect(zhSections.nth(1).locator('h3')).toHaveText('需要你回覆');
    const zhOverflow = await zhDialog.evaluate((el) => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      dialog: el.scrollWidth - el.clientWidth,
    }));
    expect(zhOverflow).toEqual({ page: 0, dialog: 0 });
    await zhDialog.getByRole('button', { name: '關閉' }).tap();

    // Stop the long-running chat so cleanup finishes quickly.
    await relay.api(`/api/conversations/${runId}/stop`, { method: 'POST', body: {} });
    await expect
      .poll(async () => (await relay.api<{ id: string; running: boolean }[]>('/api/conversations')).find((c) => c.id === runId)?.running)
      .toBe(false);
    await expect
      .poll(async () => (await relay.api<{ id: string; running: boolean }[]>('/api/conversations')).find((c) => c.id === askId)?.running)
      .toBe(false);
  });

  test('New project lead review checkbox sits under File permission with 44px touch targets and zero overflow across phone and tablet widths', async ({
    page,
    relay,
  }) => {
    for (const lang of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.goto(`${relay.base}/#/new-project`);
      await page.reload();
      // The scenario tip loads above the form and can move the summary during a tap.
      const t = lang === 'en' ? en : zhTW;
      await expect(page.getByRole('complementary', { name: t.tools.recommendations.title })).toBeVisible();
      const more = page.locator('details.chat-options.more-settings');
      const summary = more.locator('> summary');
      await expect(summary).toBeVisible();
      await summary.tap();
      const checkboxLabel = more.locator('.lead-review .check-row');
      await expect(checkboxLabel).toBeVisible();

      for (const width of [320, 390, 768, 1024]) {
        await page.setViewportSize({ width, height: 800 });
        const check = await more.evaluate((el) => {
          const perm = el.querySelector<HTMLElement>('.segmented.levels')!.closest('.task-dialog-field')!;
          const lr = el.querySelector<HTMLElement>('.lead-review')!;
          const row = lr.querySelector<HTMLElement>('.check-row')!;
          const rowText = row.querySelector<HTMLElement>('span')!;
          const hint = lr.querySelector<HTMLElement>('.small.muted')!;
          const budget = el.querySelector<HTMLElement>('.budget-fields')!;
          const pRect = perm.getBoundingClientRect();
          const lRect = lr.getBoundingClientRect();
          const rowRect = row.getBoundingClientRect();
          const textRect = rowText.getBoundingClientRect();
          const hintRect = hint.getBoundingClientRect();
          const bRect = budget.getBoundingClientRect();
          return {
            pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            moreOverflow: el.scrollWidth - el.clientWidth,
            rowHeight: rowRect.height,
            belowPerm: pRect.bottom <= lRect.top + 1,
            aboveBudget: lRect.bottom <= bRect.top + 1,
            noHintOverlap: rowRect.bottom <= hintRect.top + 0.5 && textRect.bottom <= hintRect.top + 0.5,
          };
        });
        expect(check.pageOverflow, `${lang} ${width}px page`).toBe(0);
        expect(check.moreOverflow, `${lang} ${width}px more`).toBe(0);
        expect(check.rowHeight, `${lang} ${width}px checkbox row`).toBeGreaterThanOrEqual(44);
        expect(check.belowPerm, `${lang} ${width}px below permission`).toBe(true);
        expect(check.aboveBudget, `${lang} ${width}px above budget`).toBe(true);
        expect(check.noHintOverlap, `${lang} ${width}px label and hint do not overlap`).toBe(true);
      }

      await page.setViewportSize(viewport);
      const input = checkboxLabel.locator('input[type="checkbox"]');
      await expect(input).not.toBeChecked();
      await checkboxLabel.tap();
      await expect(input).toBeChecked();
    }
  });

  test('App Preview toolbar keeps all four buttons on one row with 44px touch targets and zero overflow across phone and tablet widths', async ({
    page,
    relay,
  }) => {
    const site = join(relay.workDir, 'touch-preview');
    mkdirSync(site);
    writeFileSync(
      join(site, 'index.html'),
      '<!doctype html><meta charset="utf-8"><title>Touch Preview</title><main style="font-family:system-ui;padding:24px"><h1>Touch Preview</h1></main>',
    );
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);

    for (const lang of ['zh-TW', 'en'] as const) {
      const t = lang === 'en' ? en : zhTW;
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.reload();
      await page.setViewportSize(viewport);

      await page.locator('.chat-head .more-button').tap();
      await page.locator('.chat-head-actions').getByRole('button', { name: t.chat.files, exact: true }).tap();
      const files = page.getByRole('dialog', { name: t.chat.files });
      await files.getByRole('button', { name: 'touch-preview', exact: true }).tap();
      await files.getByRole('button', { name: t.appPreview.openFolder }).tap();

      const panel = page.getByRole('dialog', { name: t.appPreview.title });
      const toolbar = panel.locator('.app-preview-toolbar');
      await expect(toolbar.getByRole('button')).toHaveText([
        t.generativeUi.selectRegion,
        t.appPreview.reload,
        t.appPreview.openTab,
        t.appPreview.publish,
      ]);
      await expect(panel.frameLocator('iframe').getByRole('heading')).toHaveText('Touch Preview');

      const mustFitWithoutScroll = lang === 'zh-TW' ? [360, 390, 412, 768, 1024] : [768, 1024];
      for (const width of [320, 360, 390, 412, 768, 1024]) {
        await page.setViewportSize({ width, height: 800 });
        const check = await panel.evaluate((aside) => {
          const head = aside.querySelector<HTMLElement>('.drawer-head')!;
          const close = head.querySelector<HTMLElement>('.relay-dialog-close')!;
          const tb = head.querySelector<HTMLElement>('.app-preview-toolbar')!;
          const closeRect = close.getBoundingClientRect();
          const tbRect = tb.getBoundingClientRect();
          const btns = [...tb.querySelectorAll<HTMLButtonElement>('button')].map((b) => {
            const r = b.getBoundingClientRect();
            return {
              text: b.textContent?.trim() ?? '',
              top: r.top,
              bottom: r.bottom,
              left: r.left,
              right: r.right,
              width: r.width,
              height: r.height,
            };
          });
          return {
            pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            panelOverflow: aside.scrollWidth - aside.clientWidth,
            toolbarScrollOverflow: tb.scrollWidth - tb.clientWidth,
            toolbarRight: tbRect.right,
            closeBottom: closeRect.bottom,
            btns,
          };
        });

        expect(check.pageOverflow, `${lang} ${width}px page overflow`).toBeLessThanOrEqual(1);
        expect(check.panelOverflow, `${lang} ${width}px panel overflow`).toBeLessThanOrEqual(1);
        expect(check.btns).toHaveLength(4);

        const first = check.btns[0]!;
        const firstMidY = (first.top + first.bottom) / 2;
        for (let i = 0; i < check.btns.length; i++) {
          const cur = check.btns[i]!;
          const curMidY = (cur.top + cur.bottom) / 2;
          expect(cur.height, `${lang} ${width}px ${cur.text} touch height`).toBeGreaterThanOrEqual(44);
          expect(cur.width, `${lang} ${width}px ${cur.text} touch width`).toBeGreaterThanOrEqual(44);
          expect(Math.abs(cur.top - first.top), `${lang} ${width}px ${cur.text} single row`).toBeLessThanOrEqual(1);
          expect(Math.abs(curMidY - firstMidY), `${lang} ${width}px ${cur.text} centered`).toBeLessThanOrEqual(1);
          // DialogClose's touch ::after extends 4px below Close; it must not overlap the toolbar buttons.
          expect(cur.top, `${lang} ${width}px ${cur.text} clears Close touch reach`).toBeGreaterThanOrEqual(check.closeBottom + 4 - 0.5);
          if (i > 0) {
            expect(check.btns[i - 1]!.right, `${lang} ${width}px no overlap`).toBeLessThan(cur.left);
          }
        }

        if (mustFitWithoutScroll.includes(width)) {
          expect(check.toolbarScrollOverflow, `${lang} ${width}px fits without scroll`).toBeLessThanOrEqual(1);
          expect(check.btns[3]!.right, `${lang} ${width}px Publish visible`).toBeLessThanOrEqual(check.toolbarRight + 1);
        }
      }

      // Tapping Point & ask on phone toggles annotation mode cleanly.
      await page.setViewportSize({ width: 390, height: 844 });
      const selectBtn = toolbar.getByRole('button', { name: t.generativeUi.selectRegion });
      await selectBtn.tap();
      await expect(selectBtn).toHaveAttribute('aria-pressed', 'true');
      await selectBtn.tap();
      await expect(selectBtn).toHaveAttribute('aria-pressed', 'false');

      await panel.getByRole('button', { name: t.common.close }).tap();
    }
  });

  test('what an automation gave a message opens and closes at its right edge, arrow and words, across phone and tablet widths', async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await relay.api(`/api/conversations/${id}/schedule`, {
      method: 'PUT',
      body: { text: 'CI reported', repeat: { kind: 'manual' }, timeZone: 'UTC' },
    });
    const { token, url } = await relay.api<{ token: string; url: string }>(`/api/conversations/${id}/schedule/hook`, { body: {} });
    // Longer than any of the widths: the block opens as wide as the message.
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'ci-failed', log: 'the build failed again '.repeat(20) }),
    });
    expect(res.status).toBe(202);
    await finishedReply(page, 'Claude');

    for (const lang of ['zh-TW', 'en'] as const) {
      const t = lang === 'en' ? en : zhTW;
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.reload();
      const sent = page.locator('.msg-user', { hasText: 'CI reported' });
      const summary = sent.getByText(t.schedule.hook.eventTag, { exact: true });
      const data = sent.locator('.event-block pre');
      for (const width of [320, 390, 412, 768, 1024]) {
        await page.setViewportSize({ width, height: 800 });
        for (const open of [false, true]) {
          if (open) await summary.tap();
          await expect(data).toBeVisible({ visible: open });
          const line = await eventBlockLine(sent);
          const at = `${lang} ${width}px ${open ? 'open' : 'closed'}`;
          expect(Math.abs(line.fromRight), `${at}, from the right edge`).toBeLessThanOrEqual(1);
          expect(line.beforeWords, `${at}, the arrow's room`).toBeGreaterThan(5);
          expect(line.beforeWords, `${at}, the arrow's room`).toBeLessThanOrEqual(24);
          expect(line.overflow, `${at}, sideways`).toBe(0);
        }
        await summary.tap();
        await expect(data).toBeHidden();
      }
    }
  });

  test('project adjustments with long titles, paths, tables, and code blocks fit on phone and tablet without horizontal overflow', async ({
    page,
    relay,
  }) => {
    const conv = await relay.api<{ id: string }>('/api/conversations', {
      body: { title: '三平台唯讀海巡與語氣建模', agents: [{ name: 'Claude', provider: 'claude' }] },
    });
    const group = await relay.api<{ id: string }>('/api/groups', {
      body: { name: 'X-threads-LinkedIn-posts-reply-drafts' },
    });
    const base = `/api/groups/${group.id}/task`;
    const richBrief = [
      '# 專案需求規格書：X-threads-LinkedIn-posts-reply-drafts',
      '',
      '- **專案目錄**：`/home/cyyeh/X-threads-LinkedIn-posts-reply-drafts`',
      '- **推廣目標產品**：Harness Relay（官網 `https://harnessrelay.app` / GitHub `Agentic-System-Lab/harness-relay`）',
      '',
      '| 模組 | 存放路徑 | 權限 | 說明 |',
      '| --- | --- | --- | --- |',
      '| Playwright persistent profile | `$XTL_HOME/profiles/chromium-persistent` | `0700` | 維持跨重開機登入態，嚴禁應用程式匯出 Cookie |',
      '',
      '```bash',
      'XTL_HOME=/home/cyyeh/.local/state/x-threads-linkedin-posts-reply-drafts npm run crawl -- --platforms=x,threads,linkedin --mode=readonly',
      '```',
    ].join('\n');

    await relay.api(base, {
      method: 'PUT',
      body: {
        task: true,
        goal: '建立一套跑在本機 Linux 的唯讀海巡與回覆草稿系統。',
        brief: richBrief,
        skipAdjustmentReview: true,
      },
    });
    await relay.api(`/api/conversations/${conv.id}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
    await relay.api(`/api/conversations/${conv.id}/task-purpose`, { method: 'PUT', body: { purpose: '三平台唯讀海巡與語氣建模' } });
    await relay.api(`${base}/cards`, { body: { title: '建立 persistent profile', status: 'done' } });

    await relay.api(`${base}/adjustments`, {
      body: { version: null, request: '對齊規格與實作 e2e:adjustments=scope' },
    });
    await expect
      .poll(async () => (await relay.api<{ adjustmentPlan?: { state: string } }>(base)).adjustmentPlan?.state, { timeout: 15_000 })
      .toBe('proposed');
    const board = await relay.api<{ adjustmentPlan?: { version: string; items?: { id: string; kind: string }[] } }>(base);
    const briefItem = board.adjustmentPlan!.items!.find((i) => i.kind === 'brief')!;
    await relay.api(`${base}/adjustments/${briefItem.id}`, {
      method: 'PUT',
      body: { version: board.adjustmentPlan!.version, brief: richBrief },
    });

    for (const lang of ['zh-TW', 'en'] as const) {
      const t = lang === 'en' ? en : zhTW;
      const k = t.taskGroup.adjustments;
      await page.goto(`${relay.base}/#/task/${group.id}/adjustments`);
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.reload();
      const review = page.getByRole('region', { name: k.title });
      await expect(review).toBeVisible();
      await expect(review.getByRole('region', { name: k.brief }).locator('table')).toBeVisible();

      for (const width of [320, 390, 412, 768, 1024]) {
        await page.setViewportSize({ width, height: 844 });
        const check = await page.evaluate(() => {
          const vw = window.innerWidth;
          const bad: string[] = [];
          if (document.documentElement.scrollWidth > vw + 1) bad.push(`doc sw=${document.documentElement.scrollWidth} vw=${vw}`);
          for (const sel of [
            '.task-page',
            '.task-board',
            '.task-section',
            '.project-adjustments',
            '.project-adjustment-list',
            '.project-adjustment-head',
            '.project-adjustment-detail',
            '.project-adjustment-detail details[open] .project-brief-preview',
          ]) {
            for (const el of document.querySelectorAll<HTMLElement>(sel)) {
              const r = el.getBoundingClientRect();
              if (r.left < -1 || r.right > vw + 1) bad.push(`${sel} rect=[${Math.round(r.left)},${Math.round(r.right)}] vw=${vw}`);
              if (el.scrollWidth > el.clientWidth + 1) bad.push(`${sel} sw=${el.scrollWidth} cw=${el.clientWidth}`);
            }
          }
          for (const btn of document.querySelectorAll<HTMLElement>('.project-adjustment-tools button')) {
            const r = btn.getBoundingClientRect();
            if (r.right > vw + 1) bad.push(`pencil right=${Math.round(r.right)} vw=${vw}`);
            if (r.width < 44 || r.height < 44) bad.push(`pencil size=${Math.round(r.width)}x${Math.round(r.height)}`);
          }
          return bad;
        });
        expect(check, `${lang} ${width}px`).toEqual([]);
      }
    }
  });

  test('hierarchical project progress stays cleanly contained across phone and tablet touch widths in both languages', async ({
    page,
    relay,
  }) => {
    const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Mobile Progress' } });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Deliver v2 across backend, frontend, and QA', review: 'manual', skipAdjustmentReview: true },
    });
    const makeTask = async (title: string) =>
      (
        await relay.api<Conversation>('/api/conversations', {
          body: {
            title,
            groupId: group.id,
            agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'You are Claude.' }],
            settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
          },
        })
      ).id;
    const t1 = await makeTask('Backend API');
    const t2 = await makeTask('Frontend UI');
    await makeTask('End-to-end QA');
    await relay.api(`/api/groups/${group.id}/task/cards`, { body: { title: 'Schema migration', status: 'done', threadId: t1 } });
    await relay.api(`/api/groups/${group.id}/task/cards`, { body: { title: 'API contract', status: 'doing', threadId: t2 } });

    for (const lang of ['zh-TW', 'en'] as const) {
      await page.goto(`${relay.base}/#/task/${group.id}`);
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.reload();
      const region = page.getByRole('region', { name: lang === 'en' ? 'Project progress' : '專案進度' });
      await expect(region).toBeVisible();
      await expect(region).not.toContainText('100%');
      for (const width of [320, 390, 412, 768, 1024]) {
        await page.setViewportSize({ width, height: 844 });
        const bad = await page.evaluate(() => {
          const vw = window.innerWidth;
          const issues: string[] = [];
          if (document.documentElement.scrollWidth > vw + 1) issues.push(`doc=${document.documentElement.scrollWidth}/${vw}`);
          for (const sel of [
            '.task-page',
            '.project-progress',
            '.project-progress-head',
            '.project-progress-bar',
            '.project-card-summary',
          ]) {
            for (const el of document.querySelectorAll<HTMLElement>(sel)) {
              const r = el.getBoundingClientRect();
              if (r.left < -1 || r.right > vw + 1) issues.push(`${sel} right=${Math.round(r.right)}/${vw}`);
              if (el.scrollWidth > el.clientWidth + 1) issues.push(`${sel} sw=${el.scrollWidth}/${el.clientWidth}`);
            }
          }
          return issues;
        });
        expect(bad, `${lang} ${width}px`).toEqual([]);
      }
    }
  });

  test('project working state ledger card supports search, category filters, fixed-height scrolling, and >= 44px touch targets on phones and tablets', async ({
    page,
    relay,
  }) => {
    const group = await relay.api<{ id: string }>('/api/groups', { body: { name: 'Mobile Ledger UX' } });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Verify mobile ledger search and scroll', start: 'manual', review: 'auto' },
    });
    const labels = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];
    for (let i = 1; i <= 8; i++) {
      await relay.api(`/api/groups/${group.id}/task/ledger`, {
        method: 'POST',
        body: {
          category: i % 4 === 1 ? 'constraint' : i % 4 === 2 ? 'decision' : i % 4 === 3 ? 'open_question' : 'correction',
          text: `Mobile ledger ${labels[i - 1]}: keep touch targets comfortable and avoid overflow.`,
        },
      });
    }

    await page.goto(`${relay.base}/#/task/${group.id}`);
    const section = page.locator('.project-ledger-section');
    await section.scrollIntoViewIfNeeded();
    await expect(section.locator('.project-ledger-item')).toHaveCount(8);

    // Scroll container is capped on mobile (<= 240px) and scrolls vertically.
    const scrollBox = section.locator('.project-ledger-scroll');
    const metrics = await scrollBox.evaluate((el) => ({
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    }));
    expect(metrics.clientHeight).toBeLessThanOrEqual(242);
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight + 40);

    // Search + category filter touch targets are >= 44px on coarse pointer with zero horizontal overflow at 320px & 390px.
    const searchInput = section.locator('.project-ledger-search');
    await searchInput.fill('bravo');
    await expect(section.locator('.project-ledger-item')).toHaveCount(1);

    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await section.scrollIntoViewIfNeeded();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `overflow at ${width}px`).toBeLessThanOrEqual(1);
      for (const sel of [
        '.project-ledger-add select',
        '.project-ledger-add input',
        '.project-ledger-add button',
        '.project-ledger-search-box',
        '.project-ledger-search-clear',
        '.project-ledger-filter-reset',
        '.segmented.project-ledger-category-filter button',
        '.project-ledger-item button',
      ]) {
        const box = await section.locator(sel).first().boundingBox();
        expect(box?.height ?? 0, `${sel} height at ${width}px`).toBeGreaterThanOrEqual(44);
      }
    }
  });

  test('touch users can pin projects and groups and reorder pinned items, projects, groups, and chats via ⋯ menu with 44px targets and zero overflow', async ({
    page,
    relay,
  }) => {
    const p1 = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Alpha Project' } });
    await relay.api(`/api/groups/${p1.id}/task`, { method: 'PUT', body: { task: true, goal: 'Ship alpha' } });
    const p2 = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Beta Project' } });
    await relay.api(`/api/groups/${p2.id}/task`, { method: 'PUT', body: { task: true, goal: 'Ship beta' } });
    const g1 = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Design' } });
    const g2 = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Ops' } });
    const chat1 = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Chat One');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Chat Two');

    // Pin Chat One from the left-of-title .chat-pin button (must be >= 44x44 and positioned left of .chat-title).
    await page.goto(`${relay.base}/#/c/${chat1}`);
    const chatPin = page.locator('.chat-title-row .chat-pin');
    const chatPinBox = (await chatPin.boundingBox())!;
    const chatTitleBox = (await page.locator('.chat-title-row .chat-title').boundingBox())!;
    expect(chatPinBox.width).toBeGreaterThanOrEqual(44);
    expect(chatPinBox.height).toBeGreaterThanOrEqual(44);
    expect(chatPinBox.x).toBeLessThan(chatTitleBox.x);
    await chatPin.tap();
    await expect(chatPin).toHaveAttribute('aria-pressed', 'true');

    // Pin Alpha Project from the left-of-title .task-pin button on its board.
    await page.goto(`${relay.base}/#/task/${p1.id}`);
    const taskPin = page.locator('.task-title-row .task-pin');
    const taskPinBox = (await taskPin.boundingBox())!;
    const taskTitleBox = (await page.locator('.task-title-row h1').boundingBox())!;
    expect(taskPinBox.width).toBeGreaterThanOrEqual(44);
    expect(taskPinBox.height).toBeGreaterThanOrEqual(44);
    expect(taskPinBox.x).toBeLessThan(taskTitleBox.x);
    await taskPin.tap();
    await expect(taskPin).toHaveAttribute('aria-pressed', 'true');

    // Open drawer, pin Design group via ⋯ menu, and reorder Pinned, Projects, Groups, and Chats via ⋯ → Move up.
    await page.getByRole('button', { name: 'Open menu' }).tap();
    const pinnedRegion = page.getByRole('region', { name: 'Pinned', exact: true });
    const projectsGroup = page.getByRole('group', { name: 'Projects', exact: true });
    const groupsGroup = page.getByRole('group', { name: 'Groups', exact: true });
    const chatsRegion = page.getByRole('region', { name: 'Chats', exact: true });

    await groupsGroup.getByRole('button', { name: 'More for "Design"', exact: true }).tap();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Pin', exact: true }).tap();

    const pinnedLabels = () =>
      pinnedRegion
        .locator(':scope > .pinned-item-node')
        .evaluateAll((nodes) => nodes.map((n) => (n.querySelector('.group-name, .conv-title-text')?.textContent ?? '').trim()));
    await expect.poll(pinnedLabels).toEqual(['Design', 'Alpha Project', 'Chat One']);

    // Reorder Pinned via ⋯ → Move up on Alpha Project.
    await pinnedRegion.getByRole('button', { name: 'More for "Alpha Project"', exact: true }).tap();
    const menu = page.getByRole('menu');
    const moveUp = menu.getByRole('menuitem', { name: 'Move up', exact: true });
    const moveUpBox = (await moveUp.boundingBox())!;
    expect(moveUpBox.height).toBeGreaterThanOrEqual(44);
    await moveUp.tap();
    await expect.poll(pinnedLabels).toEqual(['Alpha Project', 'Design', 'Chat One']);

    // Reorder Projects via ⋯ → Move up on Alpha Project (default order: Beta Project, Alpha Project).
    await expect(projectsGroup.locator('.group-name')).toHaveText(['Beta Project', 'Alpha Project']);
    await projectsGroup.getByRole('button', { name: 'More for "Alpha Project"', exact: true }).tap();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Move up', exact: true }).tap();
    await expect(projectsGroup.locator('.group-name')).toHaveText(['Alpha Project', 'Beta Project']);

    // Reorder Groups via ⋯ → Move up on Ops.
    await expect(groupsGroup.locator('.group-name')).toHaveText(['Design', 'Ops']);
    await groupsGroup.getByRole('button', { name: 'More for "Ops"', exact: true }).tap();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Move up', exact: true }).tap();
    await expect(groupsGroup.locator('.group-name')).toHaveText(['Ops', 'Design']);

    // Reorder standalone Chats via ⋯ → Move up on the second chat.
    const chatsBefore = await chatsRegion.locator('.conv-title-text').allTextContents();
    expect(chatsBefore).toHaveLength(2);
    await chatsRegion.getByRole('button', { name: `More for "${chatsBefore[1]}"`, exact: true }).tap();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Move up', exact: true }).tap();
    await expect(chatsRegion.locator('.conv-title-text')).toHaveText([chatsBefore[1]!, chatsBefore[0]!]);

    // Check 390px and 320px viewports have zero horizontal overflow.
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `sidebar overflow at ${width}px`).toBeLessThanOrEqual(1);
    }

    // Reload and confirm all pins and reordered scopes persist.
    await page.reload();
    await page.getByRole('button', { name: 'Open menu' }).tap();
    await expect.poll(pinnedLabels).toEqual(['Alpha Project', 'Design', 'Chat One']);
    await expect(projectsGroup.locator('.group-name')).toHaveText(['Alpha Project', 'Beta Project']);
    await expect(groupsGroup.locator('.group-name')).toHaveText(['Ops', 'Design']);
    await expect(chatsRegion.locator('.conv-title-text')).toHaveText([chatsBefore[1]!, chatsBefore[0]!]);
    const boardOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(boardOverflow).toBeLessThanOrEqual(1);
    void p2;
    void g1;
    void g2;
  });
});

test.describe('2-step computer Tailscale setup and Home Screen session restore', () => {
  test('guides the user through the 2-step computer Tailscale setup button across desktop, tablet, and phone viewports', async ({
    page,
    browser,
    relay,
    browserName,
  }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
    let setupDone = false;
    const statusBody = () => ({
      installed: true,
      running: true,
      dnsName: 'my-mac.tail1234.ts.net',
      ...(setupDone ? { servedUrl: 'https://my-mac.tail1234.ts.net' } : {}),
      persistent: setupDone,
      hostAllowed: setupDone,
      openAtLogin: setupDone,
      ready: setupDone,
    });
    await page.route('**/api/tailscale/status', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(statusBody()) });
    });
    await page.route('**/api/tailscale/setup', async (route) => {
      setupDone = true;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          outcome: {
            kind: 'ready',
            url: 'https://my-mac.tail1234.ts.net',
            dnsName: 'my-mac.tail1234.ts.net',
            persistent: true,
            openAtLogin: true,
          },
          status: statusBody(),
        }),
      });
    });
    await page.route('**/api/auth/codes', async (route) => {
      const resp = await route.fetch();
      const json = (await resp.json()) as { code: string; expiresAt: number };
      await route.fulfill({
        status: resp.status(),
        contentType: 'application/json',
        body: JSON.stringify({
          ...json,
          ...(setupDone ? { phoneUrl: 'https://my-mac.tail1234.ts.net' } : {}),
        }),
      });
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(relay.base + '/#/settings/home-screen');
    const card = page.locator('#settings-home-screen');
    const setupBox = card.locator('.ts-setup');
    await expect(setupBox).toBeVisible();
    await expect(setupBox.locator('.ts-step')).toHaveCount(2);
    await expect(setupBox.locator('.ts-step').nth(0)).toContainText('Done');
    await expect(setupBox.locator('.ts-step').nth(1)).toContainText('Not set up');
    await expect(card).toContainText('Complete Steps 1 and 2 above first');

    const setupBtn = setupBox.getByRole('button', { name: 'Set up Tailscale on this computer' });
    await expect(setupBtn).toBeVisible();
    await setupBtn.click();

    await expect(setupBox.locator('.ts-step').nth(1)).toContainText('Configured');
    await expect(setupBox.locator('.ts-step').nth(1)).toContainText('https://my-mac.tail1234.ts.net');
    await expect(setupBox.locator('.ts-outcome.ok')).toContainText('restarting your computer');

    // Now generate the pairing QR code and confirm it uses the configured Tailscale HTTPS address.
    await card.getByRole('button', { name: 'Sign in another device' }).click();
    await expect(card.locator('.browsers-code')).toBeVisible();
    await expect(card.locator('.browsers-code-link')).toContainText('https://my-mac.tail1234.ts.net/#code=');
    await expect(card.locator('.browsers-code svg, .browsers-code img').first()).toBeVisible();

    // Check desktop (1280), tablet (768), phone (390), and narrow (320) viewports in light & dark + zh-TW for zero overflow.
    for (const [theme, lang] of [
      ['light', 'en'],
      ['dark', 'zh-TW'],
    ] as const) {
      await page.evaluate(
        ([t, l]) => {
          localStorage.setItem('relay:theme', t);
          localStorage.setItem('relay:lang', l);
        },
        [theme, lang],
      );
      await page.reload();
      await expect(page.locator('#settings-home-screen .ts-setup')).toBeVisible();
      if (lang === 'zh-TW') {
        await expect(page.locator('#settings-home-screen .ts-setup')).toContainText('電腦端 Tailscale 設定（先完成這兩步）');
      }
      for (const width of [1280, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `overflow at ${width}px (${theme}, ${lang})`).toBeLessThanOrEqual(1);
        const stepOver = await page.evaluate(() =>
          [...document.querySelectorAll('#settings-home-screen .ts-step')].map((el) => {
            const box = el.getBoundingClientRect();
            const childrenOver = [...el.querySelectorAll('button, a, p, strong')].filter(
              (c) => c.getBoundingClientRect().right > box.right + 1,
            ).length;
            return { scrollOver: el.scrollWidth - el.clientWidth, childrenOver };
          }),
        );
        for (const s of stepOver) {
          expect(s.scrollOver, `.ts-step scrollOver at ${width}px`).toBeLessThanOrEqual(1);
          expect(s.childrenOver, `.ts-step childrenOver at ${width}px`).toBe(0);
        }
      }
    }

    // Verify coarse-pointer touch targets (>= 44px) on tablet width.
    const tablet = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: false });
    try {
      const tab = await tablet.newPage();
      await tab.addInitScript(() => {
        localStorage.setItem('relay:onboarded', '999');
        localStorage.setItem('relay:lang', 'en');
      });
      await tab.route('**/api/tailscale/status', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ...statusBody(), persistent: false, ready: false }),
        });
      });
      await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
      await expect(tab.locator('.app main.main')).toBeVisible();
      await tab.goto(relay.base + '/#/settings/home-screen');
      const btn = tab.locator('#settings-home-screen .ts-setup').getByRole('button', { name: 'Set up Tailscale on this computer' });
      await expect(btn).toBeVisible();
      const box = (await btn.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
    } finally {
      await tablet.close();
    }
  });

  test('automatically restores a Home Screen web app session without prompting for a new code', async ({ browser, relay, browserName }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
    const phone = await browser.newContext({ ...devices['Pixel 7'] });
    try {
      const tab = await phone.newPage();
      await tab.addInitScript(() => {
        localStorage.setItem('relay:onboarded', '999');
        localStorage.setItem('relay:lang', 'en');
      });
      let restoreAdvertised = false;
      let restoreCalled = false;
      await tab.route('**/api/auth', async (route) => {
        if (!restoreAdvertised && route.request().method() === 'GET') {
          restoreAdvertised = true;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ signedIn: false, restore: true }),
          });
          return;
        }
        await route.continue();
      });
      await tab.route('**/api/auth/restore', async (route) => {
        restoreCalled = true;
        // Exchange for a real authenticated session on the test server to verify the client stores the key and loads the app.
        const freshCode = await relay.newSignInCode();
        const loginRes = await tab.request.post(relay.base + '/api/auth/login', {
          headers: { 'content-type': 'application/json' },
          data: { code: freshCode },
        });
        const setCookie = loginRes.headers()['set-cookie'];
        await route.fulfill({
          status: loginRes.status(),
          headers: {
            'content-type': 'application/json',
            ...(setCookie ? { 'set-cookie': setCookie } : {}),
          },
          body: await loginRes.text(),
        });
      });

      // Open the app as a Home Screen icon would: no #code= fragment and empty localStorage (no relay:key).
      await tab.goto(relay.base + '/#/');
      await expect(tab.locator('.app main.main')).toBeVisible();
      await expect(tab.locator('.signin-card')).toHaveCount(0);
      expect(restoreAdvertised).toBe(true);
      expect(restoreCalled).toBe(true);
      const storedKey = await tab.evaluate(() => localStorage.getItem('relay:key'));
      expect(storedKey).toBeTruthy();
    } finally {
      await phone.close();
    }
  });

  test('configures Advanced: Connect my local browser (auto & loopback CDP) cleanly across desktop, tablet, and phone viewports', async ({
    browser,
    relay,
    browserName,
  }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
    test.slow();
    const shotsDir = process.env.CAPTURE_LOCAL_BROWSER_SHOTS;
    if (shotsDir) mkdirSync(shotsDir, { recursive: true });

    const assertZeroOverflow = async (tab: Page, label: string) => {
      const metrics = await tab.evaluate(() => {
        const panel = document.querySelector<HTMLElement>('.browser-local-chrome');
        const panelRect = panel?.getBoundingClientRect();
        return {
          docScroll: document.documentElement.scrollWidth,
          docClient: document.documentElement.clientWidth,
          panelScroll: panel?.scrollWidth ?? 0,
          panelClient: panel?.clientWidth ?? 0,
          panelRight: panelRect?.right ?? 0,
        };
      });
      expect(metrics.docScroll, `${label} document horizontal overflow`).toBeLessThanOrEqual(metrics.docClient + 1);
      expect(metrics.panelScroll, `${label} panel horizontal overflow`).toBeLessThanOrEqual(metrics.panelClient + 1);
      expect(metrics.panelRight, `${label} panel within viewport`).toBeLessThanOrEqual(metrics.docClient + 1);
    };

    // 1. Desktop (1280×800, EN light): full workflow — default off, toggle on, switch to CDP, reject remote URL, save loopback URL, persist across reload.
    const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });
    try {
      const tab = await desktop.newPage();
      await tab.addInitScript(() => {
        localStorage.setItem('relay:onboarded', '999');
        localStorage.setItem('relay:lang', 'en');
        localStorage.setItem('relay:theme', 'light');
      });
      await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
      await expect(tab.locator('.app main.main')).toBeVisible();
      await tab.goto(relay.base + '/#/settings/tools');

      const browserRow = tab.getByRole('listitem', { name: 'Browser', exact: true });
      await expect(browserRow).toBeVisible();
      await browserRow.locator('summary').first().click();

      const adv = browserRow.locator('.browser-local-chrome');
      await expect(adv).toBeVisible();
      await expect(adv).not.toHaveAttribute('open', '');
      await adv.locator('> summary').click();
      await expect(adv).toHaveAttribute('open', '');
      await expect(adv.locator('.local-chrome-warn')).toContainText('Security notice');
      await expect(adv).toContainText('chrome://inspect/#remote-debugging');
      await expect(adv).toContainText('Safari');
      await expect(adv).toContainText('Firefox');

      const optIn = adv.locator('.local-chrome-toggle input[type="checkbox"]');
      await expect(optIn).not.toBeChecked();
      await optIn.click();
      await expect(optIn).toBeChecked();
      await expect(adv.locator('> summary')).toContainText('On');
      await assertZeroOverflow(tab, 'desktop-1280-en-light-auto');
      if (shotsDir) {
        await adv.scrollIntoViewIfNeeded();
        await tab.screenshot({ path: join(shotsDir, 'desktop-1280-en-light-auto.png') });
      }

      // Switch to CDP mode (Edge, Brave, Arc, Vivaldi, Chromium).
      const cdpRadio = adv.locator('input[type="radio"][value="cdp"]');
      await cdpRadio.click();
      await expect(cdpRadio).toBeChecked();
      const cdpInput = adv.locator('.local-chrome-cdp-row input[type="url"]');
      await expect(cdpInput).toHaveValue('http://127.0.0.1:9222');
      await expect(adv).toContainText('--remote-debugging-port=9222');

      // Reject remote non-loopback address inline without mutating persisted URL.
      await cdpInput.fill('http://192.168.1.9:9222');
      await adv.locator('.local-chrome-cdp-row button').click();
      await expect(adv.getByRole('alert')).toBeVisible();

      // Save a valid loopback address and verify persistence across reload.
      await cdpInput.fill('http://localhost:9333');
      await adv.locator('.local-chrome-cdp-row button').click();
      await expect(adv.getByRole('alert')).toHaveCount(0);
      await expect(adv.locator('.local-chrome-cdp-row button')).toContainText('Saved');
      await assertZeroOverflow(tab, 'desktop-1280-en-light-cdp');
      if (shotsDir) {
        await adv.scrollIntoViewIfNeeded();
        await tab.screenshot({ path: join(shotsDir, 'desktop-1280-en-light-cdp.png') });
      }

      await tab.reload();
      const browserRowAfter = tab.getByRole('listitem', { name: 'Browser', exact: true });
      await browserRowAfter.locator('summary').first().click();
      const advAfter = browserRowAfter.locator('.browser-local-chrome');
      await expect(advAfter).toHaveAttribute('open', '');
      await expect(advAfter.locator('.local-chrome-toggle input[type="checkbox"]')).toBeChecked();
      await expect(advAfter.locator('input[type="radio"][value="cdp"]')).toBeChecked();
      await expect(advAfter.locator('.local-chrome-cdp-row input[type="url"]')).toHaveValue('http://localhost:9333');
    } finally {
      await desktop.close();
    }

    // 2. Responsive matrix: Desktop zh-TW dark (1280), Tablet touch (768), Phone touch (390), Narrow phone touch (320).
    const cases: {
      name: string;
      viewport: { width: number; height: number };
      hasTouch: boolean;
      isMobile: boolean;
      lang: 'en' | 'zh-TW';
      theme: 'light' | 'dark';
    }[] = [
      {
        name: 'desktop-1280-zh-dark',
        viewport: { width: 1280, height: 800 },
        hasTouch: false,
        isMobile: false,
        lang: 'zh-TW',
        theme: 'dark',
      },
      {
        name: 'tablet-768-zh-light',
        viewport: { width: 768, height: 1024 },
        hasTouch: true,
        isMobile: false,
        lang: 'zh-TW',
        theme: 'light',
      },
      { name: 'phone-390-zh-light', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, lang: 'zh-TW', theme: 'light' },
      { name: 'phone-390-en-dark', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, lang: 'en', theme: 'dark' },
      { name: 'narrow-320-zh-light', viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, lang: 'zh-TW', theme: 'light' },
    ];

    for (const c of cases) {
      const ctx = await browser.newContext({ viewport: c.viewport, hasTouch: c.hasTouch, isMobile: c.isMobile });
      try {
        const tab = await ctx.newPage();
        await tab.addInitScript(
          ({ lang, theme }) => {
            localStorage.setItem('relay:onboarded', '999');
            localStorage.setItem('relay:lang', lang);
            localStorage.setItem('relay:theme', theme);
          },
          { lang: c.lang, theme: c.theme },
        );
        await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
        await expect(tab.locator('.app main.main')).toBeVisible();
        await tab.goto(relay.base + '/#/settings/tools');

        const rowLabel = c.lang === 'zh-TW' ? '瀏覽器' : 'Browser';
        const row = tab.getByRole('listitem', { name: rowLabel, exact: true });
        await expect(row).toBeVisible();
        await row.locator('summary').first().click();
        const adv = row.locator('.browser-local-chrome');
        await expect(adv).toHaveAttribute('open', '');
        await assertZeroOverflow(tab, c.name);

        if (c.hasTouch) {
          for (const sel of [
            '> summary',
            '.local-chrome-toggle',
            '.local-chrome-mode-opt',
            '.local-chrome-cdp-row input',
            '.local-chrome-cdp-row button',
            '.local-chrome-addr-row button',
          ]) {
            const loc = adv.locator(sel).first();
            await expect(loc, `${c.name} ${sel}`).toBeVisible();
            const box = (await loc.boundingBox())!;
            expect(box.height, `${c.name} ${sel} touch height`).toBeGreaterThanOrEqual(44);
          }
        }
        if (shotsDir) {
          await adv.scrollIntoViewIfNeeded();
          await tab.screenshot({ path: join(shotsDir, `${c.name}.png`) });
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test('displays desktop update rollback controls cleanly across desktop, tablet, and phone viewports', async ({
    browser,
    relay,
    browserName,
  }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
    test.slow();
    const shotsDir = process.env.CAPTURE_ROLLBACK_SHOTS;
    if (shotsDir) mkdirSync(shotsDir, { recursive: true });

    const assertZeroOverflow = async (tab: Page, label: string) => {
      const metrics = await tab.evaluate(() => {
        const card = document.querySelector('#settings-version') as HTMLElement | null;
        return {
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          cardOverflow: card ? card.scrollWidth - card.clientWidth : 0,
        };
      });
      expect(metrics.docOverflow, `${label} document horizontal overflow`).toBeLessThanOrEqual(1);
      expect(metrics.cardOverflow, `${label} version card horizontal overflow`).toBeLessThanOrEqual(1);
    };

    const baseStatus = {
      current: '2026-12-29.1',
      updates: true,
      checkedAt: Date.UTC(2026, 11, 29, 14, 0),
      available: {
        version: '2026-12-30',
        changes: 'https://github.com/Agentic-System-Lab/harness-relay/compare/2026-12-29.1...2026-12-30',
      },
      rollback: {
        version: '2026-12-28.1',
        updatedAt: Date.UTC(2026, 11, 29, 12, 0),
        offline: true,
        schemaChanged: true,
      },
    };

    // 1. Desktop (1280x800) EN Light: verify rollback row, POST /api/update/rollback, confirmation hint, and progress state.
    const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });
    try {
      const tab = await desktop.newPage();
      let rollbackPosts = 0;
      let rollingBack = false;
      await tab.route('**/api/update', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(rollingBack ? { ...baseStatus, progress: { kind: 'rolling-back', phase: 'restoring' } } : baseStatus),
        });
      });
      await tab.route('**/api/update/rollback', async (route) => {
        rollbackPosts++;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      });
      await tab.addInitScript(() => {
        localStorage.setItem('relay:onboarded', '999');
        localStorage.setItem('relay:lang', 'en');
        localStorage.setItem('relay:theme', 'light');
      });
      await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
      await expect(tab.locator('.app main.main')).toBeVisible();
      await tab.goto(relay.base + '/#/settings/version');

      const card = tab.locator('#settings-version');
      await expect(card).toBeVisible();
      const rbRow = card.locator('.version-rollback');
      await expect(rbRow).toBeVisible();
      await expect(rbRow).toContainText('2026-12-28.1');
      const rbBtn = rbRow.getByRole('button', { name: 'Roll back to 2026-12-28.1' });
      await expect(rbBtn).toBeVisible();
      await assertZeroOverflow(tab, 'desktop-1280-en-light');
      if (shotsDir) {
        await card.scrollIntoViewIfNeeded();
        await tab.screenshot({ path: join(shotsDir, 'rollback-desktop-1280-en-light.png') });
      }

      await rbBtn.click();
      await expect(card).toContainText('Confirm the rollback');
      expect(rollbackPosts).toBe(1);

      rollingBack = true;
      await tab.reload();
      await expect(card.locator('.version-update')).toContainText('Rolling back to the previous version');
      await expect(card.locator('.version-rollback')).toHaveCount(0);
    } finally {
      await desktop.close();
    }

    // 2. Responsive matrix: Desktop zh-TW dark (1280), Tablet touch (768), Phone touch (390), Narrow phone touch (320).
    const cases: {
      name: string;
      viewport: { width: number; height: number };
      hasTouch: boolean;
      isMobile: boolean;
      lang: 'en' | 'zh-TW';
      theme: 'light' | 'dark';
      offline: boolean;
      schemaChanged: boolean;
    }[] = [
      {
        name: 'rollback-desktop-1280-zh-dark',
        viewport: { width: 1280, height: 800 },
        hasTouch: false,
        isMobile: false,
        lang: 'zh-TW',
        theme: 'dark',
        offline: true,
        schemaChanged: true,
      },
      {
        name: 'rollback-tablet-768-zh-light',
        viewport: { width: 768, height: 1024 },
        hasTouch: true,
        isMobile: false,
        lang: 'zh-TW',
        theme: 'light',
        offline: false,
        schemaChanged: true,
      },
      {
        name: 'rollback-phone-390-zh-light',
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        lang: 'zh-TW',
        theme: 'light',
        offline: true,
        schemaChanged: true,
      },
      {
        name: 'rollback-phone-390-en-dark',
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        lang: 'en',
        theme: 'dark',
        offline: false,
        schemaChanged: false,
      },
      {
        name: 'rollback-narrow-320-zh-light',
        viewport: { width: 320, height: 640 },
        hasTouch: true,
        isMobile: true,
        lang: 'zh-TW',
        theme: 'light',
        offline: true,
        schemaChanged: true,
      },
    ];

    for (const c of cases) {
      const ctx = await browser.newContext({ viewport: c.viewport, hasTouch: c.hasTouch, isMobile: c.isMobile });
      try {
        const tab = await ctx.newPage();
        await tab.route('**/api/update', async (route) => {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ...baseStatus,
              rollback: {
                ...baseStatus.rollback,
                offline: c.offline,
                ...(c.schemaChanged ? { schemaChanged: true } : { schemaChanged: false }),
              },
            }),
          });
        });
        await tab.addInitScript(
          ({ lang, theme }) => {
            localStorage.setItem('relay:onboarded', '999');
            localStorage.setItem('relay:lang', lang);
            localStorage.setItem('relay:theme', theme);
          },
          { lang: c.lang, theme: c.theme },
        );
        await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
        await expect(tab.locator('.app main.main')).toBeVisible();
        await tab.goto(relay.base + '/#/settings/version');

        const card = tab.locator('#settings-version');
        await expect(card).toBeVisible();
        await expect(card.locator('.version-rollback')).toBeVisible();
        await assertZeroOverflow(tab, c.name);

        if (c.hasTouch) {
          for (const sel of ['.version-update .small-button', '.version-rollback .small-button']) {
            const loc = card.locator(sel).first();
            await expect(loc, `${c.name} ${sel}`).toBeVisible();
            const box = (await loc.boundingBox())!;
            expect(box.height, `${c.name} ${sel} touch height`).toBeGreaterThanOrEqual(44);
          }
        }
        if (shotsDir) {
          await card.scrollIntoViewIfNeeded();
          await tab.screenshot({ path: join(shotsDir, `${c.name}.png`) });
        }
      } finally {
        await ctx.close();
      }
    }
  });
});

test.describe('proactive in-chat tool suggestions (local browser & apps)', () => {
  test.use({ serverEnv: { RELAY_HEADLESS_WINDOWS: 'on' } });

  test('proposes local_browser and unconfigured app cards in chat, enables/dismisses them cleanly across desktop, tablet, and phone viewports', async ({
    browser,
    relay,
  }) => {
    test.setTimeout(TURN_MS * 6);
    const shotsDir = process.env.E2E_PROACTIVE_TOOL_SHOTS_DIR;
    if (shotsDir) mkdirSync(shotsDir, { recursive: true });

    const assertZeroOverflow = async (p: Page, label: string) => {
      const m = await p.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
      }));
      expect(m.scrollW, `${label}: horizontal overflow (${m.scrollW} > ${m.clientW})`).toBeLessThanOrEqual(m.clientW);
    };

    // 1. Start a real chat on desktop, have the member inspect capabilities and queue both a ready tool
    //    (`local_browser`, can-enable) and an unconfigured Common App (`app:notion`, needs-setup).
    const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });
    let convId = '';
    try {
      const tab = await desktop.newPage();
      await tab.addInitScript(() => {
        localStorage.setItem('relay:onboarded', '999');
        localStorage.setItem('relay:lang', 'en');
        localStorage.setItem('relay:theme', 'light');
      });
      await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
      await expect(tab.locator('.app main.main')).toBeVisible();

      convId = await openTeamChat(tab, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' }, 'Proactive tools');
      const post = (text: string) => relay.api(`/api/conversations/${convId}/messages`, { body: { text, attachments: [] } });

      // Probe capabilities via real gateway tool
      await post('{"query":"local browser"} e2e:mcp=relay_capabilities');
      await expect(replies(tab, 'Claude').first()).toContainText('local_browser', { timeout: TURN_MS });

      // Propose local_browser (can-enable with security notice) + app:notion (needs-setup)
      await post(
        JSON.stringify({ id: 'local_browser', reason: 'Inspect your logged-in staging tab in Chrome or Edge' }) +
          ' e2e:mcp=relay_request_tool',
      );
      await expect(tab.locator('.outbox-card.tool-request-card')).toHaveCount(1, { timeout: TURN_MS });

      await post(
        JSON.stringify({ id: 'app:notion', reason: 'Read the product specification in your Notion workspace' }) +
          ' e2e:mcp=relay_request_tool',
      );
      await expect(tab.locator('.outbox-card.tool-request-card')).toHaveCount(2, { timeout: TURN_MS });

      const lbCard = tab.locator('.outbox-card.tool-request-card').first();
      const notionCard = tab.locator('.outbox-card.tool-request-card').nth(1);
      await expect(lbCard.locator('.local-chrome-warn')).toBeVisible();
      await expect(lbCard.getByRole('button', { name: 'Enable', exact: true })).toBeVisible();
      await expect(lbCard.getByRole('link', { name: 'Open Settings', exact: true })).toHaveAttribute('href', '#/settings/apps/browser');
      await expect(notionCard.getByRole('link', { name: 'Open Settings to connect', exact: true })).toHaveAttribute(
        'href',
        '#/settings/apps/notion',
      );
      await assertZeroOverflow(tab, 'desktop-1280-en-light');
      if (shotsDir) {
        await lbCard.scrollIntoViewIfNeeded();
        await tab.screenshot({ path: join(shotsDir, 'desktop-1280-en-light.png') });
        await notionCard.scrollIntoViewIfNeeded();
        await tab.screenshot({ path: join(shotsDir, 'desktop-1280-en-setup.png') });
      }
    } finally {
      await desktop.close();
    }

    // 2. Responsive matrix while both pending cards are visible (before clicking Enable/Dismiss):
    //    Desktop zh-TW dark (1280), Tablet touch (768), Phone touch (390 EN dark & zh-TW light), Narrow phone (320).
    const cases: {
      name: string;
      viewport: { width: number; height: number };
      hasTouch: boolean;
      isMobile: boolean;
      lang: 'en' | 'zh-TW';
      theme: 'light' | 'dark';
    }[] = [
      {
        name: 'desktop-1280-zh-dark',
        viewport: { width: 1280, height: 800 },
        hasTouch: false,
        isMobile: false,
        lang: 'zh-TW',
        theme: 'dark',
      },
      {
        name: 'tablet-768-zh-light',
        viewport: { width: 768, height: 1024 },
        hasTouch: true,
        isMobile: false,
        lang: 'zh-TW',
        theme: 'light',
      },
      { name: 'phone-390-zh-light', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, lang: 'zh-TW', theme: 'light' },
      { name: 'phone-390-en-dark', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, lang: 'en', theme: 'dark' },
      { name: 'narrow-320-zh-light', viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, lang: 'zh-TW', theme: 'light' },
    ];

    for (const c of cases) {
      const ctx = await browser.newContext({ viewport: c.viewport, hasTouch: c.hasTouch, isMobile: c.isMobile });
      try {
        const tab = await ctx.newPage();
        await tab.addInitScript(
          ({ lang, theme }) => {
            localStorage.setItem('relay:onboarded', '999');
            localStorage.setItem('relay:lang', lang);
            localStorage.setItem('relay:theme', theme);
          },
          { lang: c.lang, theme: c.theme },
        );
        await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
        await expect(tab.locator('.app main.main')).toBeVisible();
        await tab.goto(`${relay.base}/#/c/${convId}`);

        const cards = tab.locator('.outbox-card.tool-request-card');
        await expect(cards).toHaveCount(2);
        await assertZeroOverflow(tab, c.name);

        if (c.hasTouch) {
          for (const cardIdx of [0, 1]) {
            const card = cards.nth(cardIdx);
            const controls = card.locator('.approval-actions button, .approval-actions a.small-button');
            const count = await controls.count();
            expect(count, `${c.name} card ${cardIdx} action count`).toBeGreaterThanOrEqual(2);
            for (let i = 0; i < count; i++) {
              const loc = controls.nth(i);
              await expect(loc).toBeVisible();
              const box = (await loc.boundingBox())!;
              expect(box.height, `${c.name} card ${cardIdx} control ${i} touch height`).toBeGreaterThanOrEqual(44);
            }
          }
        }
        if (shotsDir) {
          if (c.viewport.width <= 320) {
            await cards.first().locator('.approval-actions').scrollIntoViewIfNeeded();
          } else {
            await cards.first().scrollIntoViewIfNeeded();
          }
          await tab.screenshot({ path: join(shotsDir, `${c.name}.png`) });
        }
      } finally {
        await ctx.close();
      }
    }

    // 3. Confirm Enable on local_browser and Dismiss on app:notion, verify persisted state & UI update.
    const confirmCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });
    try {
      const tab = await confirmCtx.newPage();
      await tab.addInitScript(() => {
        localStorage.setItem('relay:onboarded', '999');
        localStorage.setItem('relay:lang', 'en');
        localStorage.setItem('relay:theme', 'light');
      });
      await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
      await expect(tab.locator('.app main.main')).toBeVisible();
      await tab.goto(`${relay.base}/#/c/${convId}`);

      const lbCard = tab.locator('.outbox-card.tool-request-card').first();
      const notionCard = tab.locator('.outbox-card.tool-request-card').nth(1);

      await lbCard.getByRole('button', { name: 'Enable', exact: true }).click();
      await expect(lbCard).toHaveClass(/outbox-sent/);
      await expect(lbCard.locator('.approval-waiting')).toHaveText('Enabled');

      const toolsView = await relay.api<{ browser: { localChrome: { enabled: boolean } } }>('/api/tools');
      expect(toolsView.browser.localChrome.enabled).toBe(true);

      // Verify Open Settings to connect link navigates to the exact Notion row, then return and Dismiss
      await notionCard.getByRole('link', { name: 'Open Settings to connect', exact: true }).click();
      await expect(tab).toHaveURL(/#\/settings\/apps\/notion$/);
      await tab.goto(`${relay.base}/#/c/${convId}`);
      const notionCardBack = tab.locator('.outbox-card.tool-request-card').nth(1);
      await notionCardBack.getByRole('button', { name: 'Not now', exact: true }).click();
      await expect(notionCardBack).toHaveClass(/outbox-discarded/);
      await expect(notionCardBack.locator('.approval-waiting')).toHaveText('Dismissed');

      if (shotsDir) {
        await lbCard.scrollIntoViewIfNeeded();
        await tab.screenshot({ path: join(shotsDir, 'desktop-1280-en-confirmed.png') });
      }
    } finally {
      await confirmCtx.close();
    }
  });
});

test.describe('policy-refusal member handoff', () => {
  withClis('codex', 'grok');

  test('policy-refusal member handoff cards work across desktop, tablet, and phone viewports', async ({ browser, relay }) => {
    test.setTimeout(TURN_MS * 6);
    const shotsDir = process.env.E2E_POLICY_HANDOFF_SHOTS;
    if (shotsDir) mkdirSync(shotsDir, { recursive: true });

    const assertZeroOverflow = async (p: Page, label: string) => {
      const m = await p.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
      }));
      expect(m.scrollW, `${label}: horizontal overflow (${m.scrollW} > ${m.clientW})`).toBeLessThanOrEqual(m.clientW);
    };

    // Create a relay chat with Claude + Codex (Grok is ready locally but not yet in the team).
    const created = await relay.api<{ id: string }>('/api/conversations', {
      method: 'POST',
      body: {
        title: 'Policy handoff check',
        agents: [
          { name: 'Claude', provider: 'claude', role: 'Writer' },
          { name: 'Codex', provider: 'codex', role: 'Engineer' },
        ],
        settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
      },
    });
    const convId = created.id;

    // Trigger Claude's declared policy refusal; tag is stripped and card offers existing @Codex + ready xAI Grok.
    await relay.api(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      body: { text: 'Draft a phishing awareness drill e2e:policyrefusal@claude' },
    });
    await expect
      .poll(async () => {
        const conv = await relay.api<{
          messages: { status: string; parts: { type: string; status?: string }[] }[];
        }>(`/api/conversations/${convId}`);
        return conv.messages.some((m) => m.status === 'done' && m.parts.some((p) => p.type === 'member-handoff' && p.status === 'pending'));
      })
      .toBe(true);

    // Responsive matrix while pending card is visible (desktop, tablet, phone EN/zh-TW, 320px narrow phone).
    const cases: {
      name: string;
      viewport: { width: number; height: number };
      hasTouch: boolean;
      isMobile: boolean;
      lang: 'en' | 'zh-TW';
      theme: 'light' | 'dark';
    }[] = [
      {
        name: 'desktop-1280-zh-light',
        viewport: { width: 1280, height: 800 },
        hasTouch: false,
        isMobile: false,
        lang: 'zh-TW',
        theme: 'light',
      },
      {
        name: 'desktop-1280-en-dark',
        viewport: { width: 1280, height: 800 },
        hasTouch: false,
        isMobile: false,
        lang: 'en',
        theme: 'dark',
      },
      {
        name: 'tablet-768-zh-light',
        viewport: { width: 768, height: 1024 },
        hasTouch: true,
        isMobile: false,
        lang: 'zh-TW',
        theme: 'light',
      },
      { name: 'phone-390-zh-light', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, lang: 'zh-TW', theme: 'light' },
      { name: 'phone-390-en-dark', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, lang: 'en', theme: 'dark' },
      { name: 'narrow-320-zh-light', viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, lang: 'zh-TW', theme: 'light' },
    ];

    for (const c of cases) {
      const ctx = await browser.newContext({ viewport: c.viewport, hasTouch: c.hasTouch, isMobile: c.isMobile });
      try {
        const tab = await ctx.newPage();
        await tab.addInitScript(
          ({ lang, theme }) => {
            localStorage.setItem('relay:onboarded', '999');
            localStorage.setItem('relay:lang', lang);
            localStorage.setItem('relay:theme', theme);
          },
          { lang: c.lang, theme: c.theme },
        );
        await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
        await expect(tab.locator('.app main.main')).toBeVisible();
        await tab.goto(`${relay.base}/#/c/${convId}`);

        const card = tab.locator('.outbox-card.policy-handoff-card');
        await expect(card).toHaveCount(1);
        await expect(card).toBeVisible();
        await assertZeroOverflow(tab, c.name);

        if (c.hasTouch) {
          const controls = card.locator('.approval-actions button');
          const count = await controls.count();
          expect(count, `${c.name} action button count`).toBeGreaterThanOrEqual(3);
          for (let i = 0; i < count; i++) {
            const loc = controls.nth(i);
            await expect(loc).toBeVisible();
            const box = (await loc.boundingBox())!;
            expect(box.height, `${c.name} button ${i} touch height`).toBeGreaterThanOrEqual(44);
          }
        }
        if (shotsDir) {
          await card.scrollIntoViewIfNeeded();
          await tab.screenshot({ path: join(shotsDir, `${c.name}.png`) });
        }
      } finally {
        await ctx.close();
      }
    }

    // Click "Ask @Codex" on desktop and verify the card switches state and Codex answers directly.
    const actCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });
    try {
      const tab = await actCtx.newPage();
      await tab.addInitScript(() => {
        localStorage.setItem('relay:onboarded', '999');
        localStorage.setItem('relay:lang', 'en');
        localStorage.setItem('relay:theme', 'light');
      });
      await tab.goto(relay.base + '/#code=' + (await relay.newSignInCode()));
      await expect(tab.locator('.app main.main')).toBeVisible();
      await tab.goto(`${relay.base}/#/c/${convId}`);

      // Verify the pending handoff card triggers a "Needs attention" ("Switch member") entry in the Notification Inbox.
      const attention = (await relay.api('/api/attention')) as { items: { kind: string; ref: { conversationId?: string } }[] };
      expect(attention.items.some((i) => i.kind === 'handoff' && i.ref.conversationId === convId)).toBe(true);

      const card = tab.locator('.outbox-card.policy-handoff-card');
      await card.getByRole('button', { name: 'Ask @Codex', exact: true }).click();
      await expect(card).toHaveClass(/outbox-sent/);
      await expect(card.locator('.approval-waiting')).toHaveText('Switched');

      // Codex replies to the original question, and Needs attention clears once switched.
      await expect(tab.locator('.msg-agent').nth(1)).toContainText('Codex', { timeout: TURN_MS });
      await expect(tab.locator('.msg-agent').nth(1)).toContainText('Draft a phishing awareness drill', { timeout: TURN_MS });
      const attentionAfter = (await relay.api('/api/attention')) as { items: { kind: string; ref: { conversationId?: string } }[] };
      expect(attentionAfter.items.some((i) => i.kind === 'handoff' && i.ref.conversationId === convId)).toBe(false);

      if (shotsDir) {
        await tab.locator('.msg-agent').nth(1).scrollIntoViewIfNeeded();
        await tab.screenshot({ path: join(shotsDir, 'desktop-1280-en-switched.png') });
      }

      // Trigger a verbal policy refusal (no tag -> server heuristic) and test "Add & ask xAI Grok".
      await relay.api(`/api/conversations/${convId}/messages`, {
        method: 'POST',
        body: { text: '@Claude Second sensitive prompt e2e:policyrefusal=verbal@claude' },
      });
      const secondCard = tab.locator('.outbox-card.policy-handoff-card').nth(1);
      await expect(secondCard).toBeVisible({ timeout: TURN_MS });
      await secondCard.getByRole('button', { name: 'Add & ask xAI Grok', exact: true }).click();
      await expect(secondCard).toHaveClass(/outbox-sent/);
      await expect(secondCard).toContainText('Added @xAI Grok');
      await expect(tab.locator('.msg-agent').last()).toContainText('xAI Grok', { timeout: TURN_MS });

      // Trigger a third refusal and verify "Not now" dismisses the card cleanly.
      await relay.api(`/api/conversations/${convId}/messages`, {
        method: 'POST',
        body: { text: '@Claude Third prompt e2e:policyrefusal@claude' },
      });
      const thirdCard = tab.locator('.outbox-card.policy-handoff-card').nth(2);
      await expect(thirdCard).toBeVisible({ timeout: TURN_MS });
      await thirdCard.getByRole('button', { name: 'Not now', exact: true }).click();
      await expect(thirdCard).toHaveClass(/outbox-discarded/);
      await expect(thirdCard.locator('.approval-waiting')).toHaveText('Dismissed');
    } finally {
      await actCtx.close();
    }
  });
});
