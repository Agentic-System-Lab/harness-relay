import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { devices, type Download, type Locator, type Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import {
  TURN_MS,
  chooseChatAction,
  acceptNextDialog,
  composer,
  confirmTeam,
  expectLinkAffordance,
  finishedReply,
  openTeamChat,
  replies,
  send,
  settled,
  startChat,
} from '../support/app';
import type { RelayServer } from '../support/relay';
import { toneWav } from '../support/media';
import { FAKE_OWNER, fakeGithub, openShared, rawFetcher, writeGist } from '../support/share';
import { handle } from '../../share-link/link';
import { shareViewerUrl } from '../../src/shared/share';
import { withClis } from '../support/clis';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

/** A share's link: Harness Relay's share links, naming the gist the fake gh made (its owner, relay-e2e, and id) in the path. */
const SHARE_LINK = /^https:\/\/share\.harnessrelay\.app\/relay-e2e\/[0-9a-f]{32}$/;

/** The gist a share's link names. */
const gistOfLink = (link: string) => link.split('/').pop()!;

/** Opens the share dialog of the whole conversation, from the chat's header. */
async function shareChat(page: Page) {
  await chooseChatAction(page, 'Share');
  const dialog = page.getByRole('dialog', { name: 'Share this conversation' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * The gists the fake gh has made, each counted once its gist.json is written whole (it makes the folder
 * first, then writes the file: read at once, a slow disk's gist had no gist.json yet, or not all of it,
 * as on Windows' runners).
 */
function madeGists(relay: RelayServer): string[] {
  const root = join(fakeGithub(relay), 'gists');
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((id) => {
    try {
      JSON.parse(readFileSync(join(root, id, 'gist.json'), 'utf8'));
      return true;
    } catch {
      return false;
    }
  });
}

/** What the fake gh keeps of a gist it made (`e2e/fake-cli/fake-gh.cjs`): its gist.json, and its files' folder. */
function fakeGist(relay: RelayServer, id: string) {
  const dir = join(relay.root, 'fake-github', 'gists', id);
  const meta = JSON.parse(readFileSync(join(dir, 'gist.json'), 'utf8')) as { description: string; public: boolean; files: string[] };
  return { dir, meta };
}

/** Gist operations and sign-ins are independent of the app picker's GitHub account checks. */
const ghCalls = (relay: RelayServer, command: 'gist' | 'auth') =>
  relay
    .fakeLog()
    .filter((e) => e.cli === 'gh')
    .map((e) => e.args ?? [])
    .filter((args) => args[0] === command);

test.describe('copying', () => {
  test.beforeEach(async ({ context, browserName }) => {
    // Only Chromium lets a page read the clipboard without asking (Firefox and WebKit have no such permission).
    test.skip(browserName !== 'chromium', 'reading the clipboard needs Chromium');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  });

  // Windows' clipboard holds text with CRLF line ends, whatever was written to it.
  const clipboard = async (page: Page) => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');

  test("a reply's copy button copies its Markdown, not the text on screen", async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Codex', provider: 'codex' }]);
    await send(page, 'Sum it up e2e:markdown');
    const reply = await finishedReply(page, 'Codex');
    await expect(reply.getByRole('heading', { name: 'Fake findings' })).toBeVisible();
    await settled(relay, id);

    await reply.hover();
    const copy = reply.getByRole('button', { name: 'Copy', exact: true });
    await copy.click();
    await expect(reply.getByRole('button', { name: 'Copied' })).toBeVisible();
    const text = await clipboard(page);
    expect(text).toMatch(/^Hello from Codex \(OpenAI Codex\)\. You said: “Sum it up”\./);
    // The source: a heading with its ##, the table's pipes, the code block's fence.
    expect(text).toContain('\n\n## Fake findings\n\n- first point\n- second point\n');
    expect(text).toContain('| OpenAI Codex | yes |');
    expect(text).toContain('```js\nconst answer = 42;\n```');
  });

  test('the share dialog copies the whole conversation, or up to a reply, as Markdown', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Copy me');
    await send(page, 'First question');
    await finishedReply(page, 'Claude');
    await settled(relay, id);
    await send(page, 'Second question');
    await expect(replies(page, 'Claude')).toHaveCount(2);
    await finishedReply(page, 'Claude');
    await settled(relay, id);

    const first = [
      '# Copy me',
      '**User**',
      'First question',
      '---',
      '**@Claude** · Anthropic Claude Code',
      'Hello from Claude (Anthropic Claude Code). You said: “First question”.',
    ];
    const second = [
      '---',
      '**User**',
      'Second question',
      '---',
      '**@Claude** · Anthropic Claude Code',
      'Hello from Claude (Anthropic Claude Code). You said: “Second question”.',
    ];

    const dialog = await shareChat(page);
    await expect(dialog).toContainText('The whole conversation');
    // From the chat's header: no choice of what to share, so the focus is on its main button.
    await expect(dialog.getByRole('radio')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Create share link' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Copy as Markdown' }).click();
    await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await clipboard(page)).toBe(`${[...first, ...second].join('\n\n')}\n`);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);

    // From the first reply: only what came up to it, by default; the focus on that choice.
    const reply = replies(page, 'Claude').first();
    await reply.hover();
    await reply.getByRole('button', { name: 'Share', exact: true }).click();
    const upTo = page.getByRole('dialog', { name: 'Share this conversation' });
    await expect(upTo).toContainText("up to and including @Claude's reply");
    const upToChoice = upTo.getByRole('radio', { name: /Up to @Claude's reply/ });
    await expect(upToChoice).toBeChecked();
    await expect(upToChoice).toBeFocused();
    await upTo.getByRole('button', { name: 'Copy as Markdown' }).click();
    await expect(upTo.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await clipboard(page)).toBe(`${first.join('\n\n')}\n`);

    // Or the whole conversation, picked there.
    await upTo.getByRole('radio', { name: /The whole conversation/ }).check();
    await upTo.getByRole('button', { name: 'Copy as Markdown' }).click();
    await expect.poll(() => clipboard(page)).toBe(`${[...first, ...second].join('\n\n')}\n`);
    // Cancel closes it, nothing typed to lose.
    await upTo.getByRole('button', { name: 'Cancel' }).click();
    await expect(upTo).toHaveCount(0);
  });
});

test.describe('copying a message on iOS', () => {
  test.use({ userAgent: devices['iPhone 13'].userAgent });

  test('a URL followed by a Chinese paragraph pastes back as the complete message', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Codex', provider: 'codex' }]);
    const url = 'https://example.com/a%20b?x=1&y=2';
    const message = `${url}\n\n幫我看這個網站做得如何？ 行銷做得如何？`;
    await send(page, message);
    await settled(relay, id);
    const bubble = page.locator('.msg-user');
    await expect(bubble.getByRole('link')).toHaveAttribute('href', url);
    await bubble.hover();
    const copy = bubble.getByRole('button', { name: 'Copy', exact: true });
    // Only the browser's default selection copy avoids the additional URL type on iOS.
    const nativeCopy = await page.evaluateHandle(() => {
      const observed = { used: false };
      window.addEventListener('copy', (event) => (observed.used = !event.defaultPrevented), { once: true });
      return observed;
    });
    await copy.click();
    await expect(bubble.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect((await nativeCopy.jsonValue()).used).toBe(true);
    await composer(page).press('ControlOrMeta+v');
    await expect(composer(page)).toHaveValue(message);
  });
});

test.describe('sharing as a secret gist', () => {
  test('a chat with an app preview card shares the whole conversation or up to an earlier reply', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    await send(page, 'Outline the slides');
    await finishedReply(page, 'Claude');
    await settled(relay, id);
    await send(page, 'Build the deck.\n[Slides](slides.html) e2e:write=slides.html');
    const card = page.getByRole('region', { name: 'The app is ready to preview' });
    await expect(card).toContainText('slides.html');

    const sharedBody = async (dialog: Locator) => {
      await dialog.getByRole('button', { name: 'Create share link' }).click();
      const link = dialog.getByRole('textbox', { name: 'Public link' });
      await expect(link).toHaveValue(SHARE_LINK);
      const gist = fakeGist(relay, gistOfLink(await link.inputValue()));
      const html = readFileSync(join(gist.dir, 'index.html'), 'utf8');
      return html.slice(html.indexOf('<body'));
    };
    const whole = await shareChat(page);
    const slides = whole.getByRole('checkbox', { name: /slides\.html/ });
    await expect(slides).toBeChecked();
    await slides.uncheck();
    const body = await sharedBody(whole);
    expect(body).toContain('Outline the slides');
    expect(body).toContain('Build the deck');
    expect(body).not.toContain('preview-ready');
    await whole.getByRole('button', { name: 'Close' }).click();

    const first = replies(page, 'Claude').first();
    await first.hover();
    await first.getByRole('button', { name: 'Share', exact: true }).click();
    const earlier = page.getByRole('dialog', { name: 'Share this conversation' });
    const prefix = await sharedBody(earlier);
    await expect(earlier.getByRole('region', { name: 'Attach the files the replies link to' })).toHaveCount(0);
    expect(prefix).toContain('Hello from Claude (Anthropic Claude Code). You said: “Outline the slides”.');
    expect(prefix).not.toContain('Build the deck');
  });

  test('audio leaves a note on the shared page, and a player opened from a link is left out, its link kept', async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'voice.wav'), toneWav(1));
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Hear it\n![Voice](voice.wav) and [Take two](voice.wav)');
    const reply = await finishedReply(page, 'Claude');
    await expect(reply.locator('audio.chat-audio')).toHaveCount(1);
    await reply.getByRole('button', { name: 'Play voice.wav' }).click();
    await expect(reply.locator('.reply-player audio')).toHaveCount(1);

    const dialog = await shareChat(page);
    await dialog.getByRole('checkbox', { name: /voice\.wav/ }).uncheck();
    await dialog.getByRole('button', { name: 'Create share link' }).click();
    const link = dialog.getByRole('textbox', { name: 'Public link' });
    await expect(link).toHaveValue(SHARE_LINK);
    const html = readFileSync(join(fakeGist(relay, gistOfLink(await link.inputValue())).dir, 'index.html'), 'utf8');
    const body = html.slice(html.indexOf('<body'));
    expect(body).toContain('(Audio not included: Voice)');
    expect(body).toContain('Take two');
    expect(body).not.toContain('<audio');
    expect(body).not.toContain('reply-player');
    expect(body).not.toContain('reply-play-button');
  });

  test("LaTeX math is typeset in the chat, money left alone, and goes on the shared page as MathML, without KaTeX's fonts", async ({
    page,
    relay,
  }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Explain compound interest e2e:math');
    const reply = await finishedReply(page, 'Claude');
    // `$r$`, `\(n\)` and a mean inline; a `$$…$$` line and a `\[ … \]` block displayed, each on a line of its own.
    await expect(reply.locator('.math-inline .katex')).toHaveCount(3);
    await expect(reply.locator('.markdown > .math-display .katex-display')).toHaveCount(2);
    await expect(reply.locator('.math-source')).toHaveCount(0);
    await expect(reply.getByText('periods, and it costs $5 and $10.')).toBeVisible();
    await expect(reply.getByText('Prices written 100$ or 80$ stay, and so does array[0].', { exact: true })).toBeVisible();
    // Each part of an inline formula draws only in its own place on the line.
    expect(
      await reply.locator('.math-inline .katex-base').evaluateAll((els) => els.map((el) => getComputedStyle(el).clipPath)),
    ).not.toContain('none');
    expect(await page.evaluate(() => document.fonts.ready.then(() => document.fonts.check('16px KaTeX_Math')))).toBe(true);
    const mean = reply.locator('.math-inline').nth(2);
    await expect(mean).not.toHaveClass(/math-wide/);
    // On a narrow phone, a formula wider than the reply scrolls in its own box, never the chat or the page:
    // a displayed one, and the inline mean, which has no place to break, on a line of its own.
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(mean).toHaveClass(/math-wide/);
    const sideways = () =>
      page.evaluate(() => [document.documentElement, document.querySelector('.messages')!].map((el) => el.scrollWidth - el.clientWidth));
    await expect.poll(sideways).toEqual([0, 0]);
    expect(
      await reply
        .locator('.math-display')
        .first()
        .evaluate((el) => getComputedStyle(el).overflowX),
    ).toBe('auto');
    expect(await mean.evaluate((el) => [getComputedStyle(el).overflowX, el.scrollWidth > el.clientWidth])).toEqual(['auto', true]);
    // Back on a wide screen, the mean is inline again.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(mean).not.toHaveClass(/math-wide/);

    const dialog = await shareChat(page);
    await dialog.getByRole('button', { name: 'Create share link' }).click();
    const link = dialog.getByRole('textbox', { name: 'Public link' });
    await expect(link).toHaveValue(SHARE_LINK);
    const html = readFileSync(join(fakeGist(relay, gistOfLink(await link.inputValue())).dir, 'index.html'), 'utf8');
    const body = html.slice(html.indexOf('<body'));
    expect(body.match(/<math\b/g)).toHaveLength(5);
    expect(body.match(/<math [^>]*display="block"/g)).toHaveLength(2);
    expect(body).toContain('<annotation encoding="application/x-tex">A = P\\left(1+\\frac{r}{n}\\right)^{nt}</annotation>');
    expect(body).toContain('it costs $5 and $10.');
    expect(body).toContain('<p>Prices written 100$ or 80$ stay, and so does array[0].</p>');
    // KaTeX's HTML, styles and fonts stay behind: the browser draws MathML itself, and the page may load no font.
    expect(html).not.toMatch(/class="katex|\.katex\b|KaTeX_|\.woff2/);
    // The mean, long enough not to fit a phone, may wrap to a line of its own and scroll there, as the page
    // runs no script to measure it: on a phone it does, and neither the page nor the frame scrolls sideways.
    expect(body.match(/class="math math-inline math-long"/g)).toHaveLength(1);
    expect(body).not.toContain('math-wide');
    const shared = await openShared(page.context(), fakeGithub(relay), shareViewerUrl(FAKE_OWNER, gistOfLink(await link.inputValue())));
    await shared.page.setViewportSize({ width: 320, height: 640 });
    const long = shared.frame.locator('.math-long');
    await expect(long.locator('math')).toBeVisible();
    // An inline formula draws only in its own place there too.
    const clips = await shared.frame.locator('.math-inline math').evaluateAll((els) => els.map((el) => getComputedStyle(el).clipPath));
    expect(clips).toHaveLength(3);
    expect(clips).not.toContain('none');
    await expect
      .poll(() =>
        long.evaluate((el) => [
          getComputedStyle(el).overflowX,
          el.scrollWidth > el.clientWidth,
          el.getBoundingClientRect().right <= document.documentElement.clientWidth,
          document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ]),
      )
      .toEqual(['auto', true, true, 0]);
  });

  test('a team design folded into one line still opens on the shared page, from its line, with no script', async ({ page, relay }) => {
    await startChat(page, 'Plan the trip');
    await confirmTeam(page);
    await finishedReply(page, 'Claude', TURN_MS);
    await expect(page.locator('.plan-card.plan-folded')).toBeVisible();

    const dialog = await shareChat(page);
    await dialog.getByRole('button', { name: /^Create (share )?link$/ }).click();
    const gists = () => madeGists(relay);
    await expect.poll(gists).toHaveLength(1);
    const firstGist = gists()[0]!;
    const shared = await openShared(page.context(), fakeGithub(relay), shareViewerUrl(FAKE_OWNER, firstGist));
    const fold = shared.frame.locator('details.plan-share-fold');
    const line = fold.locator('summary');
    // Folded, as the app showed it: the line, and View team.
    await expect(line).toContainText('Answered: @Claude');
    // As the app shows it: a "·" before View team, which opens it here too.
    await expect(line.locator('.plan-fold-sep')).toHaveText('·');
    await expect(line).toContainText('View team', { useInnerText: true });
    await expect(line).not.toContainText('Hide', { useInnerText: true });
    await expect(fold.locator('.plan-members')).toBeHidden();
    // Opened from its line: the whole design, its members and roles; Hide folds it again.
    await line.click();
    await expect(fold.locator('.plan-members')).toContainText('@Claude');
    await expect(line).toContainText('Hide', { useInnerText: true });
    await expect(line).not.toContainText('View team', { useInnerText: true });
    await line.click();
    await expect(fold.locator('.plan-members')).toBeHidden();
    // Nothing of the app's to press inside it.
    await expect(fold.getByRole('button')).toHaveCount(0);
    await expect(fold.getByRole('checkbox')).toHaveCount(0);
    await shared.page.close();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);

    // Expanded on screen before sharing: the shared page starts open and still folds and unfolds from its line.
    await page.locator('.plan-card.plan-folded .plan-unfold').click();
    await expect(page.locator('.plan-card.plan-folded')).toHaveCount(0);
    await expect(page.locator('.plan-card .plan-members')).toBeVisible();
    const openDialog = await shareChat(page);
    await openDialog.getByRole('button', { name: /^Create (share )?link$/ }).click();
    await expect.poll(gists).toHaveLength(2);
    const secondGist = gists().find((id) => id !== firstGist)!;
    const sharedOpen = await openShared(page.context(), fakeGithub(relay), shareViewerUrl(FAKE_OWNER, secondGist));
    const openFold = sharedOpen.frame.locator('details.plan-share-fold');
    const openLine = openFold.locator('summary');
    await expect(openFold.locator('.plan-members')).toContainText('@Claude');
    await expect(openLine).toContainText('Hide', { useInnerText: true });
    await expect(openLine).not.toContainText('View team', { useInnerText: true });
    await openLine.click();
    await expect(openFold.locator('.plan-members')).toBeHidden();
    await expect(openLine).toContainText('View team', { useInnerText: true });
    await openLine.click();
    await expect(openFold.locator('.plan-members')).toContainText('@Claude');
    await expect(openFold.getByRole('button')).toHaveCount(0);
    await sharedOpen.page.close();
  });

  test('a card still waiting for a decision goes into the copy grey, with its buttons disabled and nothing it held, under the copy’s info bar', async ({
    page,
    relay,
  }) => {
    // An Obsidian note a member proposes waits in the outbox for Create note (as in app-confirmation.spec.ts).
    const vault = join(relay.root, 'Personal notes');
    mkdirSync(join(vault, '.obsidian'), { recursive: true });
    await relay.api('/api/apps/obsidian', { method: 'PUT', body: { path: vault } });
    await relay.api('/api/tools', { method: 'PUT', body: { relayTools: { obsidian: ['claude'] } } });
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'full' }, 'Project notes');
    await send(page, JSON.stringify({ path: 'Plans.md', content: '# Plans\nWords only the app shows.\n' }) + ' e2e:mcp=obsidian_create');
    await expect(page.locator('.outbox-card.decision-card')).toBeVisible();
    await finishedReply(page, 'Claude');
    await settled(relay, id);

    const dialog = await shareChat(page);
    await dialog.getByRole('button', { name: /^Create (share )?link$/ }).click();
    const gists = () => madeGists(relay);
    await expect.poll(gists).toHaveLength(1);
    const gistId = gists()[0]!;
    const html = readFileSync(join(fakeGist(relay, gistId).dir, 'index.html'), 'utf8');
    // At the top, the title, the day and that it is a copy: no link to start a team of one's own.
    const info = html.slice(html.indexOf('<div class="share-info">'), html.indexOf('</div>', html.indexOf('<div class="share-info">')));
    expect(info).toContain('<strong class="share-info-title">Project notes</strong>');
    expect(info).toMatch(/<span class="share-info-date">Shared on \w+ \d{1,2}, \d{4}<\/span>/);
    expect(info).toContain('<span class="share-info-copy">This is a shared copy</span>');
    expect(info).not.toContain('<a');
    // The card: grey, its kind and "Was waiting for a decision", its buttons disabled; not what it held.
    const at = html.indexOf('<section class="share-decision"');
    expect(at).toBeGreaterThan(0);
    const card = html.slice(at, html.indexOf('</section>', at));
    expect(card).toContain('<span class="approval-waiting">Was waiting for a decision</span>');
    expect(card).toContain('<button type="button" class="primary small-button" disabled="">Create note</button>');
    expect(card).toContain('<button type="button" class="ghost small-button" disabled="">Not now</button>');
    expect(card).toContain('<span class="share-copy-note">This is a shared copy</span>');
    // (The page's styles are the app's, which name its cards: its body has none of them.)
    const body = html.slice(html.indexOf('<body'));
    expect(body).not.toContain('Needs your decision');
    expect(body).not.toContain('decision-card');
    // What the card held (the note and its path; the question itself names them, as the user wrote it).
    expect(card).not.toContain('Words only the app shows.');
    expect(card).not.toContain('Plans.md');

    // On the website's viewer, under its top bar: the same, and nothing to press.
    const shared = await openShared(page.context(), fakeGithub(relay), shareViewerUrl(FAKE_OWNER, gistId));
    await expect(shared.page.getByRole('link', { name: 'Download free', exact: true })).toBeVisible();
    await expect(shared.frame.locator('.share-info')).toContainText('This is a shared copy');
    await expect(shared.frame.locator('.share-info a')).toHaveCount(0);
    const copy = shared.frame.locator('.share-decision');
    await expect(copy).toContainText('Was waiting for a decision');
    await expect(copy.getByRole('button', { name: 'Create note' })).toBeDisabled();
    await expect(copy.getByRole('button', { name: 'Not now' })).toBeDisabled();
    await shared.page.close();
  });

  test("a shared chat is a secret gist of the page the browser made, opened on Harness Relay's website, listed in Settings until removed", async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Pelican facts');
    await send(page, 'What do pelicans eat? e2e:think e2e:tool');
    const reply = await finishedReply(page, 'Claude');
    // On screen, the reply shows its thinking and its tool call (folded).
    await expect(reply.locator('details.tool-group')).not.toHaveCount(0);
    await settled(relay, id);

    const dialog = await shareChat(page);
    await dialog.getByRole('button', { name: 'Create share link' }).click();
    // The link is Harness Relay's viewer of the gist gh made, on its website, shown in the dialog itself.
    const link = dialog.getByRole('textbox', { name: 'Public link' });
    await expect(link).toHaveValue(SHARE_LINK);
    await expect(dialog.getByRole('status').filter({ hasText: 'Link created.' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Create share link' })).toHaveCount(0);
    const url = await link.inputValue();
    const gistId = gistOfLink(url);
    await expect(dialog.getByRole('link', { name: 'View the gist on GitHub' })).toHaveAttribute(
      'href',
      `https://gist.github.com/relay-e2e/${gistId}`,
    );

    // gh made a secret gist (its default: no --public) of one index.html, the page read from stdin.
    const create = ['gist', 'create', '--filename', 'index.html', '--desc', 'Pelican facts · Harness Relay', '-'];
    expect(ghCalls(relay, 'gist')).toEqual([create]);
    const gist = fakeGist(relay, gistId);
    expect(gist.meta).toMatchObject({ description: 'Pelican facts · Harness Relay', public: false, files: ['index.html'] });
    // The page the browser made of the chat on screen: a page of its own, with the question and the
    // reply, without the thinking and the tool call.
    const html = readFileSync(join(gist.dir, 'index.html'), 'utf8');
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain('<title>Pelican facts · Harness Relay</title>');
    // What link previews show of it, before its styles: who answered and how it began, and its card.
    expect(html).toContain('<meta name="description" content="Anthropic Claude Code answered: What do pelicans eat? e2e:think e2e:tool">');
    expect(html).toMatch(/<meta name="share-card" content="data:image\/png;base64,[A-Za-z0-9+/]+={0,2}">/);
    expect(html.indexOf('name="share-card"')).toBeLessThan(html.indexOf('<style>'));
    const body = html.slice(html.indexOf('<body'));
    expect(body).toContain('What do pelicans eat?');
    expect(body).toContain('Hello from Claude (Anthropic Claude Code). You said: “What do pelicans eat?”.');
    expect(body).not.toContain('tool-group');
    expect(body).not.toContain('is thinking about');
    expect(body).not.toContain('README.md');

    // Opened as its reader opens it: its link goes on to the viewer, which reads the gist's raw file (never
    // GitHub's API, 60 times an hour for each reader), says whose gist it is, and shows the page in a frame
    // that runs nothing.
    const shared = await openShared(page.context(), fakeGithub(relay), url);
    await expect(shared.page).toHaveURL(shareViewerUrl(FAKE_OWNER, gistId));
    await expect(shared.page.locator('#share-bar')).toHaveText(/Shared by @relay-e2e as a GitHub gist\s*View on GitHub/);
    await expect(shared.page.getByRole('link', { name: 'View on GitHub' })).toHaveAttribute(
      'href',
      `https://gist.github.com/relay-e2e/${gistId}`,
    );
    await expect(shared.page).toHaveTitle('Pelican facts · Harness Relay');
    await expect(shared.frame.getByText('Hello from Claude (Anthropic Claude Code). You said: “What do pelicans eat?”.')).toBeVisible();
    expect(await shared.page.locator('#share-frame').getAttribute('sandbox')).toBe(
      'allow-downloads allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation',
    );
    expect(shared.rawCalls).toEqual([`https://gist.githubusercontent.com/relay-e2e/${gistId}/raw/index.html`]);
    expect(shared.apiCalls).toEqual([]);
    // The link read the start of the same raw file, once, for its title (its Worker, not the reader's browser).
    expect(shared.linkCalls).toEqual([`https://gist.githubusercontent.com/relay-e2e/${gistId}/raw/index.html`]);
    await shared.page.close();

    // Settings lists it; removing it there deletes the gist.
    await dialog.getByRole('link', { name: 'Manage in Settings' }).click();
    const card = page.locator('section', { has: page.getByRole('heading', { name: 'Shared conversations' }) });
    const row = card.getByRole('listitem').filter({ hasText: 'Pelican facts' });
    const titleLink = row.getByRole('link', { name: 'Pelican facts' });
    await expect(titleLink).toHaveAttribute('href', url);
    await expectLinkAffordance(titleLink, '.share-row-title-text');
    await expect(row).toContainText('Whole conversation');
    await expect(row.getByRole('link', { name: 'Open the gist on GitHub' })).toHaveAttribute(
      'href',
      `https://gist.github.com/relay-e2e/${gistId}`,
    );
    expect(await relay.api<{ id: string }[]>('/api/shares')).toEqual([expect.objectContaining({ id: gistId, conversationId: id })]);

    acceptNextDialog(page);
    await row.getByRole('button', { name: 'Remove' }).click();
    await expect(card.getByText('Removed 1 shared page.')).toBeVisible();
    await expect(card.getByText('Nothing shared yet.')).toBeVisible();
    expect(ghCalls(relay, 'gist')).toEqual([create, ['gist', 'delete', gistId, '--yes']]);
    expect(existsSync(gist.dir)).toBe(false);
    expect(await relay.api('/api/shares')).toEqual([]);
    // Its link now says so.
    const gone = await openShared(page.context(), fakeGithub(relay), url);
    await expect(
      gone.page.getByText("This share isn't here anymore. It may have been deleted, or the link wasn't copied whole."),
    ).toBeVisible();
    await expect(gone.page.getByRole('link', { name: 'Back to the home page', exact: true })).toHaveAttribute('href', '../');
    await expect(gone.page.locator('#share-frame')).toBeHidden();
    // Asked GitHub's API once whether it is somewhere else now (refused here: still not found).
    expect(gone.apiCalls).toEqual([`https://api.github.com/gists/${gistId}`]);
    await expect(gone.page.getByRole('link', { name: 'View on GitHub' })).toHaveAttribute(
      'href',
      `https://gist.github.com/relay-e2e/${gistId}`,
    );
    await gone.page.close();
  });

  test('a share link previews the conversation: its title, who answered and how it began, and a card the browser drew of it', async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Claude', provider: 'claude' },
        { name: 'Codex', provider: 'codex' },
      ],
      {},
      'Pelican facts',
    );
    await send(page, 'What do pelicans eat?');
    await finishedReply(page, 'Claude');
    await finishedReply(page, 'Codex');
    await settled(relay, id);
    const dialog = await shareChat(page);
    await dialog.getByRole('button', { name: 'Create share link' }).click();
    const field = dialog.getByRole('textbox', { name: 'Public link' });
    await expect(field).toHaveValue(SHARE_LINK);
    const link = await field.inputValue();

    // A link preview (Apple's says it is facebookexternalhit) gets the conversation's own words and card,
    // and no script to take it elsewhere.
    const fetcher = rawFetcher(fakeGithub(relay));
    const preview = await handle(
      new Request(link, { headers: { 'User-Agent': 'facebookexternalhit/1.1 Facebot Twitterbot/1.0' } }),
      fetcher,
    );
    expect(preview.status).toBe(200);
    const html = await preview.text();
    const og = (key: string) => new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`).exec(html)?.[1];
    expect(og('og:title')).toBe('Pelican facts');
    expect(og('og:description')).toBe('Anthropic Claude Code and OpenAI Codex answered: What do pelicans eat?');
    expect(og('og:url')).toBe(link);
    expect(og('og:image')).toBe(`${link}/card.png`);
    expect(og('twitter:card')).toBe('summary_large_image');
    expect(html).not.toContain('<script');

    // The card: the PNG the sharing browser drew, 1200×630, with words on it.
    const card = await handle(new Request(`${link}/card.png`), fetcher);
    expect(card.status).toBe(200);
    expect(card.headers.get('content-type')).toBe('image/png');
    const png = Buffer.from(await card.arrayBuffer());
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    const inked = await page.evaluate(
      async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        // How much of a band is drawn on (not white): the mark and name, the title, the agents and the day.
        const ink = (y: number, h: number) => {
          const data = ctx.getImageData(0, y, img.width, h).data;
          let dark = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i]! + data[i + 1]! + data[i + 2]! < 600) dark++;
          return dark;
        };
        return { brand: ink(64, 40), title: ink(232, 80), foot: ink(530, 40), below: ink(600, 30) };
      },
      `data:image/png;base64,${png.toString('base64')}`,
    );
    expect(inked.brand).toBeGreaterThan(200);
    expect(inked.title).toBeGreaterThan(1000);
    expect(inked.foot).toBeGreaterThan(200);
    expect(inked.below).toBe(0);
  });

  test.describe('with gh signed out', () => {
    test.use({ serverEnv: { E2E_FAKE_SIGNED_OUT: 'gh' } });

    test('sharing says how to sign gh in, and nothing is shared', async ({ page, relay }) => {
      const id = await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Not yet');
      await send(page, 'Share me');
      await finishedReply(page, 'Grok');
      await settled(relay, id);

      const dialog = await shareChat(page);
      await dialog.getByRole('button', { name: 'Create share link' }).click();
      const help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
      await expect(help).toBeVisible();
      await expect(help.getByText('gh auth login', { exact: true })).toBeVisible();
      await expect(help).toContainText('Then come back and press "Create share link" again.');
      // Not the help for a missing gh, and ready for another try.
      await expect(help).not.toContainText('brew install gh');
      await expect(help.getByRole('link', { name: 'Install GitHub CLI in Settings' })).toHaveCount(0);
      await expect(dialog.getByRole('button', { name: 'Create share link' })).toBeEnabled();
      expect(ghCalls(relay, 'gist')).toEqual([['gist', 'create', '--filename', 'index.html', '--desc', 'Not yet · Harness Relay', '-']]);
      expect(ghCalls(relay, 'auth')).toEqual([]);
      expect(await relay.api('/api/shares')).toEqual([]);
    });

    test("signs gh in from the dialog with GitHub's code, then creates the link without another click", async ({ page, relay }) => {
      const id = await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Signed in here');
      await send(page, 'Share me');
      await finishedReply(page, 'Grok');
      await settled(relay, id);

      const dialog = await shareChat(page);
      await dialog.getByRole('button', { name: 'Create share link' }).click();
      const help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
      // The terminal's command is still there, as the other way.
      await expect(help.getByText('gh auth login', { exact: true })).toBeVisible();
      await help.getByRole('button', { name: 'Sign in to GitHub' }).click();

      // gh's own device sign-in, run by the server: GitHub's code to copy and the page to enter it on.
      await expect(help.getByText('Waiting for authorisation…')).toBeVisible();
      await expect(help.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();
      await expect(help.getByRole('link', { name: /github\.com\/login\/device/ })).toHaveAttribute(
        'href',
        'https://github.com/login/device',
      );
      expect(ghCalls(relay, 'auth')).toContainEqual(['auth', 'login', '--web', '--hostname', 'github.com']);

      // Approved on GitHub: gh is signed in, and the dialog makes the link by itself.
      writeFileSync(join(relay.root, 'fake-github', 'approve'), '');
      const link = dialog.getByRole('textbox', { name: 'Public link' });
      await expect(link).toHaveValue(SHARE_LINK);
      await expect(dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' })).toHaveCount(0);
      expect(ghCalls(relay, 'gist')).toEqual([
        ['gist', 'create', '--filename', 'index.html', '--desc', 'Signed in here · Harness Relay', '-'],
        ['gist', 'create', '--filename', 'index.html', '--desc', 'Signed in here · Harness Relay', '-'],
      ]);
      expect(await relay.api('/api/shares')).toHaveLength(1);
    });

    test('removing a share in Settings with gh signed out signs it in there, then removes it', async ({ page, relay }) => {
      const id = await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Remove me later');
      await send(page, 'Share me');
      await finishedReply(page, 'Grok');
      await settled(relay, id);
      // A share made while gh was signed in (from the dialog), then gh signed out again.
      const dialog = await shareChat(page);
      await dialog.getByRole('button', { name: 'Create share link' }).click();
      const help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
      await help.getByRole('button', { name: 'Sign in to GitHub' }).click();
      await expect(help.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();
      writeFileSync(join(relay.root, 'fake-github', 'approve'), '');
      const link = dialog.getByRole('textbox', { name: 'Public link' });
      await expect(link).toHaveValue(SHARE_LINK);
      const gistId = gistOfLink(await link.inputValue());
      rmSync(join(relay.root, 'fake-github', 'signed-in'));
      rmSync(join(relay.root, 'fake-github', 'approve'));

      await dialog.getByRole('link', { name: 'Manage in Settings' }).click();
      const card = page.locator('section', { has: page.getByRole('heading', { name: 'Shared conversations' }) });
      const row = card.getByRole('listitem').filter({ hasText: 'Remove me later' });
      acceptNextDialog(page);
      await row.getByRole('button', { name: 'Remove' }).click();
      const settingsHelp = card.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
      await expect(settingsHelp).toContainText('Then come back and remove it again.');
      await settingsHelp.getByRole('button', { name: 'Sign in to GitHub' }).click();
      await expect(settingsHelp.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();
      writeFileSync(join(relay.root, 'fake-github', 'approve'), '');
      // Signed in: the help says so and how to go on, and nothing on the card says gh is signed out any more.
      const signedIn = card.getByRole('status').filter({ hasText: 'Signed in to GitHub.' });
      await expect(signedIn).toContainText('Then come back and remove it again.');
      await expect(card.getByText(/not signed in/)).toHaveCount(0);
      // Removing asks first, so it is not done by itself: removed on the next try.
      expect(existsSync(fakeGist(relay, gistId).dir)).toBe(true);
      acceptNextDialog(page);
      await row.getByRole('button', { name: 'Remove' }).click();
      await expect(card.getByText('Removed 1 shared page.')).toBeVisible();
      expect(existsSync(join(relay.root, 'fake-github', 'gists', gistId))).toBe(false);
    });

    test('a sign-in still waiting is picked up when the dialog opens again, and a failed request keeps its code', async ({
      page,
      relay,
    }) => {
      const id = await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Picked up');
      await send(page, 'Share me');
      await finishedReply(page, 'Grok');
      await settled(relay, id);

      let dialog = await shareChat(page);
      await dialog.getByRole('button', { name: 'Create share link' }).click();
      let help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
      await help.getByRole('button', { name: 'Sign in to GitHub' }).click();
      await expect(help.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();

      // The dialog closed and opened again, and Create link pressed while gh still waits for GitHub:
      // the same sign-in, its code shown again, and no new one started.
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      dialog = await shareChat(page);
      await dialog.getByRole('button', { name: 'Create share link' }).click();
      help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
      await expect(help.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();
      await expect(help.getByRole('button', { name: 'Sign in to GitHub' })).toHaveCount(0);
      expect(ghCalls(relay, 'auth')).toHaveLength(1);

      // One request about it fails: the code stays, and it goes on asking.
      let failedOnce = false;
      await page.route('**/api/gh/login', async (route) => {
        if (route.request().method() === 'GET' && !failedOnce) {
          failedOnce = true;
          return route.abort();
        }
        await route.continue();
      });
      await expect.poll(() => failedOnce).toBe(true);
      await expect(help.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();

      // Approved: the picked-up sign-in makes the link, once.
      writeFileSync(join(relay.root, 'fake-github', 'approve'), '');
      await expect(dialog.getByRole('textbox', { name: 'Public link' })).toHaveValue(SHARE_LINK);
      expect(await relay.api('/api/shares')).toHaveLength(1);
    });

    test('a sign-in from the dialog can be cancelled, and started again', async ({ page, relay }) => {
      const id = await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Not now');
      await send(page, 'Share me');
      await finishedReply(page, 'Grok');
      await settled(relay, id);

      const dialog = await shareChat(page);
      await dialog.getByRole('button', { name: 'Create share link' }).click();
      const help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
      await help.getByRole('button', { name: 'Sign in to GitHub' }).click();
      await expect(help.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();
      await help.getByRole('button', { name: 'Cancel' }).click();
      await expect(help.getByText('Cancelled')).toBeVisible();
      await expect(help.getByRole('button', { name: /ABCD-1234/ })).toHaveCount(0);
      // Nothing was shared, and it starts again: a new sign-in of gh, with its code.
      expect(await relay.api('/api/shares')).toEqual([]);
      await help.getByRole('button', { name: 'Sign in to GitHub' }).click();
      await expect(help.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();
      expect(ghCalls(relay, 'auth')).toHaveLength(2);
      await help.getByRole('button', { name: 'Cancel' }).click();
      await expect(help.getByText('Cancelled')).toBeVisible();
    });

    test("a sign-in GitHub refuses says so, with gh's words, and can be tried again", async ({ page, relay }) => {
      const id = await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Denied');
      await send(page, 'Share me');
      await finishedReply(page, 'Grok');
      await settled(relay, id);

      const dialog = await shareChat(page);
      await dialog.getByRole('button', { name: 'Create share link' }).click();
      const help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
      await help.getByRole('button', { name: 'Sign in to GitHub' }).click();
      await expect(help.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();
      writeFileSync(join(relay.root, 'fake-github', 'deny'), '');
      await expect(help.getByText('Sign-in failed')).toBeVisible();
      await expect(help.getByText('error: authorization was denied by the user')).toBeVisible();
      await expect(help.getByRole('button', { name: 'Sign in to GitHub' })).toBeVisible();
      expect(await relay.api('/api/shares')).toEqual([]);
    });

    test('on a slow network the sign-in still makes one link, and only once', async ({ page, relay }) => {
      const id = await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], {}, 'Slow line');
      await send(page, 'Share me');
      await finishedReply(page, 'Grok');
      await settled(relay, id);
      // Every question about the sign-in takes longer than the second between them, as on a phone.
      await page.route('**/api/gh/login', async (route) => {
        if (route.request().method() === 'GET') await new Promise((done) => setTimeout(done, 2500));
        await route.continue();
      });

      const dialog = await shareChat(page);
      await dialog.getByRole('button', { name: 'Create share link' }).click();
      const help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
      await help.getByRole('button', { name: 'Sign in to GitHub' }).click();
      await expect(help.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();
      writeFileSync(join(relay.root, 'fake-github', 'approve'), '');
      await expect(dialog.getByRole('textbox', { name: 'Public link' })).toHaveValue(SHARE_LINK);
      // Answers still on their way when it was signed in make no second link.
      await page.waitForTimeout(6000);
      expect(await relay.api('/api/shares')).toHaveLength(1);
      expect(ghCalls(relay, 'gist')).toHaveLength(2);
    });
  });

  test.describe('without gh', () => {
    // A `gh` whose `#!` names no program fails to start as one that is not there does (ENOENT).
    // Leaving gh off the PATH would not do: the server also looks where Homebrew puts it, where a
    // developer's real gh is.
    test.skip(process.platform === 'win32', 'Windows has no #! line to stand in for a missing gh');
    test.use({
      serverEnv: async ({ fakeBinDir }, use) => {
        const dir = mkdtempSync(join(tmpdir(), 'relay-e2e-no-gh-'));
        writeFileSync(join(dir, 'gh'), '#!/nonexistent/relay-e2e/no-such-program\n');
        chmodSync(join(dir, 'gh'), 0o755);
        await use({ PATH: [dir, fakeBinDir, dirname(process.execPath), process.env.PATH ?? ''].join(delimiter) });
        rmSync(dir, { recursive: true, force: true });
      },
    });

    test('sharing directs the user to Settings → Tools → Common apps → GitHub to install gh', async ({ page, relay }) => {
      const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
      await send(page, 'Share me');
      await finishedReply(page, 'Claude');
      await settled(relay, id);

      // Stand in for the dependency probe on this test's broken-#! gh shim so the GitHub row shows Install GitHub CLI.
      await page.route('**/api/apps/github/install', (route) =>
        route.fulfill({ contentType: 'application/json', body: JSON.stringify({ available: false, canInstall: true }) }),
      );

      const dialog = await shareChat(page);
      await dialog.getByRole('button', { name: 'Create share link' }).click();
      await expect(dialog).toContainText('Install the GitHub CLI first to create the link.');
      const help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) not found' });
      await expect(help).toBeVisible();
      await expect(help).toContainText('Settings → Tools → Common apps → GitHub');
      await expect(help).not.toContainText('brew install gh');
      await expect(help).not.toContainText('winget install');
      await expect(help).not.toContainText('gh auth login');
      await expect(help).not.toContainText('Restart Harness Relay');
      const installLink = help.getByRole('link', { name: 'Install GitHub CLI in Settings' });
      await expect(installLink).toBeVisible();
      await expect(installLink).toHaveAttribute('href', '#/settings/apps/github');
      expect(await relay.api('/api/shares')).toEqual([]);

      // Verify zero horizontal overflow across narrow phone, phone, tablet, and desktop widths.
      for (const size of [
        { width: 320, height: 640 },
        { width: 390, height: 844 },
        { width: 768, height: 1024 },
        { width: 1280, height: 800 },
      ]) {
        await page.setViewportSize(size);
        const overflow = await page.evaluate(() => ({
          doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          dialog: (document.querySelector('.share-dialog') as HTMLElement | null)?.scrollWidth ?? 0,
          dialogClient: (document.querySelector('.share-dialog') as HTMLElement | null)?.clientWidth ?? 0,
        }));
        expect(overflow.doc, `doc overflow at ${size.width}`).toBeLessThanOrEqual(0);
        expect(overflow.dialog - overflow.dialogClient, `dialog overflow at ${size.width}`).toBeLessThanOrEqual(0);
      }

      // Clicking the link opens Settings → Tools → Common apps → GitHub with the GitHub row unfolded.
      await installLink.click();
      await expect(page).toHaveURL(/#\/settings\/apps\/github$/);
      const row = page.locator('#settings-apps-github');
      await expect(row).toBeVisible();
      await expect(row.locator(':scope > details')).toHaveAttribute('open', '');
      await expect(row.getByRole('button', { name: 'Install GitHub CLI' })).toBeVisible();
    });

    test.describe('touch phone in zh-TW', () => {
      test.use({
        lang: 'zh-TW',
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });

      test('missing gh guidance keeps 44px touch target, zero overflow, and opens Settings GitHub row on tap', async ({ page, relay }) => {
        const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
        await composer(page).fill('Share me');
        await page.getByRole('button', { name: '送出', exact: true }).tap();
        await finishedReply(page, 'Claude');
        await settled(relay, id);

        await page.route('**/api/apps/github/install', (route) =>
          route.fulfill({ contentType: 'application/json', body: JSON.stringify({ available: false, canInstall: true }) }),
        );

        await page.getByRole('button', { name: '更多', exact: true }).tap();
        await page.locator('.chat-head-actions').getByRole('button', { name: '分享', exact: true }).tap();
        const dialog = page.getByRole('dialog', { name: '把這段對話分享出去' });
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: '建立分享連結' }).tap();

        await expect(dialog).toContainText('要先安裝 GitHub CLI，才能建立連結。');
        const help = dialog.getByRole('alert').filter({ hasText: '找不到 GitHub CLI（gh）' });
        await expect(help).toBeVisible();
        await expect(help).toContainText('設定 → 工具 → 常用 App → GitHub');
        await expect(help).not.toContainText('brew install gh');
        await expect(help).not.toContainText('gh auth login');

        const installLink = help.getByRole('link', { name: '前往設定安裝 GitHub CLI' });
        await expect(installLink).toBeVisible();
        const box = await installLink.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

        const docOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(docOverflow).toBeLessThanOrEqual(0);

        await installLink.tap();
        await expect(page).toHaveURL(/#\/settings\/apps\/github$/);
        const row = page.locator('#settings-apps-github');
        await expect(row).toBeVisible();
        await expect(row.locator(':scope > details')).toHaveAttribute('open', '');
        await expect(row.getByRole('button', { name: '安裝 GitHub CLI' })).toBeVisible();
      });
    });
  });
});

test.describe("Harness Relay's viewer of shared conversations", () => {
  // A gist's page as Harness Relay shares it, with its generator (`generator: false`: someone else's page).
  const sharedPage = (title: string, body: string, o: { lang?: string; generator?: boolean; head?: string } = {}) =>
    [
      '<!doctype html>',
      `<html lang="${o.lang ?? 'en'}"><head><meta charset="utf-8">`,
      o.generator === false ? '' : '<meta name="generator" content="Harness Relay">',
      `<title>${title}</title>${o.head ?? ''}</head>`,
      `<body>${body}</body></html>`,
    ].join('\n');
  const gist = (n: number) => n.toString(16).repeat(32).slice(0, 32);

  test('a file that went along downloads from the viewer, in a tab of its own', async ({ browser, browserName }, testInfo) => {
    // Playwright's WebKit starts no download from a link at all, also on a page without a frame, sent as an attachment.
    test.skip(browserName === 'webkit', 'WebKit under Playwright downloads nothing a link opens');
    const root = testInfo.outputPath('github');
    const [PAGE, FILES] = [gist(1), gist(2)];
    // Not text: GitHub serves it as a download.
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([0, 1, 2, 255])]);
    writeGist(root, FILES, { 'report.pdf': pdf });
    const link = `https://gist.githubusercontent.com/${FAKE_OWNER}/${FILES}/raw/report.pdf`;
    writeGist(root, PAGE, {
      'index.html': sharedPage(
        'Report',
        `<p><a class="file-link" href="${link}" target="_blank" rel="noopener noreferrer">report.pdf</a></p>`,
      ),
    });
    const context = await browser.newContext();
    const downloads: Download[] = [];
    context.on('page', (p) => p.on('download', (d) => downloads.push(d)));
    const shared = await openShared(context, root, shareViewerUrl(FAKE_OWNER, PAGE));
    await shared.frame.getByRole('link', { name: 'report.pdf' }).click();
    await expect.poll(() => downloads.length).toBe(1);
    expect(downloads[0]!.suggestedFilename()).toBe('report.pdf');
    expect(readFileSync(await downloads[0]!.path())).toEqual(pdf);
    await context.close();
  });

  test("a page shared before shows its info bar without the link to start a team of one's own, and keeps the rest", async ({
    browser,
  }, testInfo) => {
    const root = testInfo.outputPath('github');
    const ID = gist(7);
    // The bar as shareInfoBar() wrote it before: the title, the day, that it is a copy, and the link.
    writeGist(root, ID, {
      'index.html': sharedPage(
        '週報',
        [
          '<div class="share-info"><strong class="share-info-title">週報</strong>',
          '<span class="share-info-date">分享於 2026年11月30日</span><span class="share-info-copy">這是分享的副本</span>',
          '<a class="share-info-own" href="https://agentic-system-lab.github.io/harness-relay/zh-TW/" target="_blank" rel="noopener noreferrer">用 Harness Relay 打開自己的團隊 →</a></div>',
          // A reply's link with the same words stays: only the bar's own link goes.
          '<p id="reply"><a class="share-info-own" href="https://example.com/">用 Harness Relay 打開自己的團隊 →</a></p>',
        ].join(''),
        { lang: 'zh-TW' },
      ),
    });
    const context = await browser.newContext();
    const shared = await openShared(context, root, shareViewerUrl(FAKE_OWNER, ID));
    const bar = shared.frame.locator('.share-info');
    await expect(bar).toContainText('週報');
    await expect(bar).toContainText('分享於 2026年11月30日');
    await expect(bar).toContainText('這是分享的副本');
    await expect(bar.locator('a')).toHaveCount(0);
    await expect(bar).not.toContainText('打開自己的團隊');
    await expect(shared.frame.locator('#reply a')).toHaveText('用 Harness Relay 打開自己的團隊 →');
    await context.close();
  });

  test("a gist's page runs nothing, loads nothing and moves no page: scripts, a refresh, links to the top or keeping their opener, images from elsewhere, a form", async ({
    browser,
  }, testInfo) => {
    const root = testInfo.outputPath('github');
    const ID = gist(3);
    const EVIL = 'https://evil.e2e.test';
    const ran = `document.body.insertAdjacentHTML('beforeend', '<p id=ran>ran</p>')`;
    writeGist(root, ID, {
      'index.html': sharedPage(
        'Hostile',
        [
          '<p id="words">Nothing here runs.</p>',
          `<script>${ran}</script>`,
          `<img src="x" onerror="${ran}">`,
          `<img src="${EVIL}/pixel.png">`,
          `<p><a id="top" href="${EVIL}/top" target="_top">top</a> <a id="opener" href="${EVIL}/opener" target="_blank" rel="opener">opener</a> <a id="plain" href="${EVIL}/plain">plain</a></p>`,
          `<form action="${EVIL}/form"><button id="send">Send</button></form>`,
        ].join('\n'),
        { head: `<meta http-equiv="refresh" content="0;url=${EVIL}/refresh">` },
      ),
    });
    const context = await browser.newContext();
    const evil: string[] = [];
    // A page elsewhere that would move the tab that opened it, if it could.
    await context.route(`${EVIL}/**`, (route) => {
      evil.push(new URL(route.request().url()).pathname);
      return route.fulfill({
        contentType: 'text/html',
        body: `<title>…</title><script>try { opener.top.location = '${EVIL}/hijacked' } catch {} document.title = 'opener: ' + (window.opener === null)</script>`,
      });
    });
    const shared = await openShared(context, root, shareViewerUrl(FAKE_OWNER, ID));
    const viewer = shared.page.url();
    await expect(shared.frame.locator('#words')).toBeVisible();
    // Time for a refresh, a script or an image's error to have done something.
    await shared.page.waitForTimeout(1500);
    await expect(shared.frame.locator('#ran')).toHaveCount(0);
    expect(evil).toEqual([]);
    // Each link opens a tab of its own, which never learns what opened it: this one stays as it is.
    for (const id of ['top', 'opener', 'plain']) {
      const [tab] = await Promise.all([context.waitForEvent('page'), shared.frame.locator(`#${id}`).click()]);
      await expect(tab).toHaveTitle('opener: true');
      await tab.close();
      expect(shared.page.url(), id).toBe(viewer);
    }
    await shared.frame.locator('#send').click();
    await shared.page.waitForTimeout(500);
    expect(evil.sort()).toEqual(['/opener', '/plain', '/top']);
    expect(shared.page.url()).toBe(viewer);
    await expect(shared.frame.locator('#words')).toBeVisible();
    await context.close();
  });

  test("says what it cannot show, in the page's language or the browser's: another gist after the #, one Harness Relay did not share, an address that names none, GitHub failing", async ({
    browser,
  }, testInfo) => {
    const root = testInfo.outputPath('github');
    const [ZH, OTHER] = [gist(4), gist(5)];
    writeGist(root, ZH, { 'index.html': sharedPage('鵜鶘 · Harness Relay', '<p id="zh">鵜鶘吃魚。</p>', { lang: 'zh-TW' }) });
    writeGist(root, OTHER, { 'index.html': sharedPage('Sign in', '<p>Someone else’s page.</p>', { generator: false }) });
    const context = await browser.newContext({ locale: 'en-US' });
    // A page in Chinese: the bar is too.
    const shared = await openShared(context, root, shareViewerUrl(FAKE_OWNER, ZH));
    await expect(shared.frame.locator('#zh')).toBeVisible();
    await expect(shared.page.locator('#share-bar')).toHaveText(/由 @relay-e2e 以 GitHub gist 分享\s*在 GitHub 上查看/);
    // The website's top bar, in the page's language: its mark to the home page, and Download free.
    await expect(shared.page.getByRole('link', { name: 'Harness Relay 首頁', exact: true })).toHaveAttribute('href', '../zh-TW/');
    await expect(shared.page.getByRole('link', { name: '免費下載', exact: true })).toHaveAttribute('href', '../zh-TW/');
    await expect(shared.page).toHaveTitle('鵜鶘 · Harness Relay');
    expect(await shared.page.evaluate(() => document.documentElement.lang)).toBe('zh-TW');
    // Another gist after the #, without a reload: one that is not Harness Relay's is not shown, nor its title.
    await shared.page.evaluate((hash) => (location.hash = hash), `#${FAKE_OWNER}/${OTHER}`);
    await expect(shared.page.getByText("This isn't a conversation shared from Harness Relay, so it isn't shown here.")).toBeVisible();
    await expect(shared.page.locator('#share-frame')).toBeHidden();
    await expect(shared.page).toHaveTitle('Shared conversation · Harness Relay');
    await expect(shared.page.getByRole('link', { name: 'Download free', exact: true })).toHaveAttribute('href', '../');
    await expect(shared.page.getByRole('link', { name: 'View on GitHub' })).toHaveAttribute(
      'href',
      `https://gist.github.com/${FAKE_OWNER}/${OTHER}`,
    );
    // An address that names no gist: nothing to ask GitHub, and the way home.
    const asked = shared.rawCalls.length;
    await shared.page.evaluate(() => (location.hash = '#not-a-gist'));
    await expect(
      shared.page.getByText("This share isn't here anymore. It may have been deleted, or the link wasn't copied whole."),
    ).toBeVisible();
    await expect(shared.page.locator('#share-bar')).toBeHidden();
    await expect(shared.page.getByRole('link', { name: 'Back to the home page', exact: true })).toHaveAttribute('href', '../');
    await expect(shared.page.getByRole('button', { name: 'Retry' })).toBeHidden();
    expect(shared.rawCalls).toHaveLength(asked);
    await shared.page.close();
    // GitHub failing: says so, with Retry and its answer under Details, and asks its API nothing.
    const down = await openShared(context, root, shareViewerUrl(FAKE_OWNER, ZH), { rawStatus: 503 });
    await expect(down.page.getByText("This share can't be loaded right now.")).toBeVisible();
    await expect(down.page.locator('#share-detail')).toBeHidden();
    await down.page.getByText('Details', { exact: true }).click();
    await expect(down.page.locator('#share-detail')).toHaveText('HTTP 503');
    expect(down.apiCalls).toEqual([]);
    // Retry reads it again: GitHub answers now, and the page shows.
    await openShared(context, root, shareViewerUrl(FAKE_OWNER, ZH), { reuse: down.page });
    await down.page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(down.frame.locator('#zh')).toBeVisible();
    // No connection: the page stays, and a line says its pictures wait for the network.
    await context.setOffline(true);
    await expect(down.page.locator('#share-offline')).toHaveText('這頁的文字還在。圖片等網路恢復再顯示。');
    await expect(down.frame.locator('#zh')).toBeVisible();
    await context.setOffline(false);
    await expect(down.page.locator('#share-offline')).toBeHidden();
    await context.close();
  });

  test("finds a gist through GitHub's API when its owner has another name now, or the link names none, and asks it only then", async ({
    browser,
  }, testInfo) => {
    const root = testInfo.outputPath('github');
    const ID = gist(6);
    writeGist(root, ID, { 'index.html': sharedPage('Renamed · Harness Relay', '<p id="found">Found again.</p>') }, 'New-Name');
    const raw = `https://gist.githubusercontent.com/New-Name/${ID}/raw/0a1b2c/index.html`;
    const api = (id: string) =>
      id === ID
        ? { status: 200, json: { id: ID, owner: { login: 'New-Name' }, files: { 'index.html': { raw_url: raw } } } }
        : { status: 404 };
    const context = await browser.newContext();
    // The link names the owner as it was: the raw files have nothing there, the API says where it is now.
    const renamed = await openShared(context, root, shareViewerUrl('old-name', ID), { api });
    await expect(renamed.frame.locator('#found')).toBeVisible();
    await expect(renamed.page.locator('#share-bar')).toHaveText(/Shared by @New-Name as a GitHub gist/);
    expect(renamed.rawCalls).toEqual([`https://gist.githubusercontent.com/old-name/${ID}/raw/index.html`, raw]);
    expect(renamed.apiCalls).toEqual([`https://api.github.com/gists/${ID}`]);
    await renamed.page.close();
    // The id alone: the API first.
    const bare = await openShared(context, root, shareViewerUrl(undefined, ID), { api });
    await expect(bare.frame.locator('#found')).toBeVisible();
    expect(bare.apiCalls).toHaveLength(1);
    expect(bare.rawCalls).toEqual([raw]);
    await bare.page.close();
    // Under the owner it has: the raw files alone.
    const named = await openShared(context, root, shareViewerUrl('new-name', ID), { api });
    await expect(named.frame.locator('#found')).toBeVisible();
    expect(named.apiCalls).toEqual([]);
    await context.close();
  });
});

test.describe('Settings → Advanced → Shared conversations bounded scroll', () => {
  test('caps list height, scrolls overflowing rows with pinned bulk bar, keeps sibling lists unaffected, and avoids horizontal overflow across 1280px, 768px, and 320px', async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/settings/shares`);
    const card = page.locator('#settings-shares');
    await expect(card).toContainText('Nothing shared yet.');
    // Empty state renders no scroll box.
    await expect(card.locator('.share-list-scroll')).toHaveCount(0);

    const now = Date.now();
    const shares = Array.from({ length: 12 }, (_, i) => ({
      id: `share-${String(i + 1).padStart(2, '0')}`,
      kind: i % 3 === 0 ? 'project' : 'conversation',
      conversationId: `conv-${i + 1}`,
      groupId: i % 3 === 0 ? `grp-${i + 1}` : undefined,
      title: `Shared review session #${i + 1} — quarterly architecture and launch readiness checklist`,
      url: `https://share.harnessrelay.app/relay-e2e/${String(i + 1).padStart(32, 'a')}`,
      gistUrl: `https://gist.github.com/relay-e2e/${String(i + 1).padStart(32, 'a')}`,
      filesGist: i % 2 === 0 ? `${String(i + 1).padStart(32, 'b')}` : undefined,
      files: i % 2 === 0 ? 3 : 0,
      tasks: i % 3 === 0 ? 4 : undefined,
      upTo: null,
      unfinished: i === 5,
      conversationGone: i === 4,
      groupGone: false,
      createdAt: now - (i + 1) * 3_600_000,
    }));

    await page.route('**/api/shares', async (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(shares),
        });
      }
      await route.continue();
    });

    try {
      await page.reload();
      const list = card.locator('.share-list.share-list-scroll');
      await expect(list).toBeVisible();
      await expect(list.locator('.share-row')).toHaveCount(12);
      // Sibling cards using `.share-list` stay unaffected.
      await expect(page.locator('#settings-browsers .share-list-scroll')).toHaveCount(0);

      for (const vp of [
        { width: 1280, height: 800, maxCap: 360 },
        { width: 768, height: 1024, maxCap: 360 },
        { width: 320, height: 568, maxCap: 284 },
      ]) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const m = await list.evaluate((el) => {
          const cs = getComputedStyle(el);
          return {
            overflowY: cs.overflowY,
            overflowX: cs.overflowX,
            clientHeight: el.clientHeight,
            scrollHeight: el.scrollHeight,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        expect(m.overflowY, `overflowY at ${vp.width}px`).toBe('auto');
        expect(m.overflowX, `overflowX at ${vp.width}px`).toBe('hidden');
        expect(m.clientHeight, `capped height at ${vp.width}px`).toBeLessThanOrEqual(vp.maxCap + 1);
        expect(m.scrollHeight, `scrolls vertically at ${vp.width}px`).toBeGreaterThan(m.clientHeight);
        expect(m.scrollWidth, `no inner horizontal overflow at ${vp.width}px`).toBeLessThanOrEqual(m.clientWidth + 1);
        expect(m.docOverflow, `no page horizontal overflow at ${vp.width}px`).toBeLessThanOrEqual(1);
      }

      // Scrolling down keeps the bulk-action bar pinned above the list, and selecting a row updates it.
      await page.setViewportSize({ width: 1280, height: 800 });
      await card.scrollIntoViewIfNeeded();
      const bar = card.locator('.share-list-bar');
      const offsetBefore = await bar.evaluate(
        (b) => b.getBoundingClientRect().top - b.closest('#settings-shares')!.getBoundingClientRect().top,
      );
      const moved = await list.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop;
      });
      expect(moved).toBeGreaterThan(200);
      const offsetAfter = await bar.evaluate(
        (b) => b.getBoundingClientRect().top - b.closest('#settings-shares')!.getBoundingClientRect().top,
      );
      expect(Math.abs(offsetAfter - offsetBefore)).toBeLessThanOrEqual(1);

      await list.locator('.share-row').last().locator('input[type="checkbox"]').check();
      await expect(bar.getByRole('button', { name: 'Remove selected (1)' })).toBeEnabled();
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  test.describe('in zh-TW on touch phone', () => {
    test.use({ lang: 'zh-TW', hasTouch: true, viewport: { width: 390, height: 844 } });

    test('keeps 44px touch targets, bounded scroll height, and zero horizontal overflow at 390px and 320px', async ({ page, relay }) => {
      const now = Date.now();
      const shares = Array.from({ length: 10 }, (_, i) => ({
        id: `zh-share-${i + 1}`,
        kind: i % 2 === 0 ? 'project' : 'conversation',
        conversationId: `zh-conv-${i + 1}`,
        groupId: i % 2 === 0 ? `zh-grp-${i + 1}` : undefined,
        title: `每週團隊會議紀錄與系統架構檢視分享第 ${i + 1} 回`,
        url: `https://share.harnessrelay.app/relay-e2e/${String(i + 1).padStart(32, 'c')}`,
        gistUrl: `https://gist.github.com/relay-e2e/${String(i + 1).padStart(32, 'c')}`,
        files: i % 2 === 0 ? 2 : 0,
        tasks: i % 2 === 0 ? 3 : undefined,
        upTo: null,
        unfinished: false,
        conversationGone: false,
        groupGone: false,
        createdAt: now - (i + 1) * 3_600_000,
      }));

      await page.route('**/api/shares', async (route) => {
        if (route.request().method() === 'GET') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(shares),
          });
        }
        await route.continue();
      });

      try {
        await page.goto(`${relay.base}/#/settings/shares`);
        const card = page.locator('#settings-shares');
        await expect(card.getByRole('heading', { name: '分享的對話' })).toBeVisible();
        const list = card.locator('.share-list.share-list-scroll');
        await expect(list).toBeVisible();

        for (const vp of [
          { width: 390, height: 844, maxCap: 300 },
          { width: 320, height: 568, maxCap: 284 },
        ]) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          const m = await list.evaluate((el) => ({
            clientHeight: el.clientHeight,
            scrollHeight: el.scrollHeight,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          }));
          expect(m.clientHeight).toBeLessThanOrEqual(vp.maxCap + 1);
          expect(m.scrollHeight).toBeGreaterThan(m.clientHeight);
          expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth + 1);
          expect(m.docOverflow).toBeLessThanOrEqual(1);
        }

        // Coarse-pointer touch targets >= 44px (including per-row checkbox wrapper), and Select all stays vertically centered with Remove selected.
        await page.setViewportSize({ width: 390, height: 844 });
        const selectAll = card.locator('.share-list-bar .check-row');
        const removeSelected = card.locator('.share-list-bar .small-button');
        const rowCheck = list.locator('.share-row-check').first();
        const controls = [
          selectAll,
          removeSelected,
          rowCheck,
          list.locator('a.share-row-title').first(),
          list.locator('.share-row .small-button').first(),
        ];
        for (const ctrl of controls) {
          const box = await ctrl.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.height).toBeGreaterThanOrEqual(44);
        }
        const rowCheckBox = await rowCheck.boundingBox();
        expect(rowCheckBox!.width).toBeGreaterThanOrEqual(44);
        await rowCheck.tap();
        await expect(removeSelected).toBeEnabled();
        const [selectBox, removeBox] = await Promise.all([selectAll.boundingBox(), removeSelected.boundingBox()]);
        expect(Math.abs(selectBox!.y + selectBox!.height / 2 - (removeBox!.y + removeBox!.height / 2))).toBeLessThanOrEqual(1.5);
      } finally {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });
  });
});
