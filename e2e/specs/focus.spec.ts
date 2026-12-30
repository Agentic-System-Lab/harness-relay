import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { devices, type Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import type { SettingsView } from '../../src/shared/types';
import { shareViewerUrl } from '../../src/shared/share';
import type { RelayServer } from '../support/relay';
import { FAKE_OWNER, fakeGithub, openShared } from '../support/share';
import {
  TURN_MS,
  chooseChatAction,
  composer,
  finishedReply,
  openLeadPart,
  openTeamChat,
  replies,
  reviewCards,
  saveLead,
  send,
  settled,
} from '../support/app';

/*
 * Focus reading (重點閱讀, src/web/focus.ts): set in Settings → Members → Lead member (on unless turned off), it folds
 * each finished reply to its answer's opening (its tool calls and what it said on the way hidden), never a reply that
 * waits for the user, that the lead review flagged or that failed, and adds a digest after the round: what needs the
 * user, a summary of the lead member's review (above whose card it then comes), each member's first sentence. Coming back
 * to a chat says what came in since.
 * The end-to-end servers turn it off (e2e/support/relay.ts): these tests start one as a new install has it.
 */

const digest = (page: Page) => page.locator('.focus-digest');

/** A stand-in decision model in Labs that judges every lead review not needed (96%): each round's review is skipped. */
async function skippingDecisionModel(relay: RelayServer): Promise<() => Promise<void>> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { questions?: Record<string, unknown> };
      const answers = 'needs_review' in (body.questions ?? {}) ? { needs_review: { value: false, probability: 0.96, abstain: false } } : {};
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ answers }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await relay.api('/api/labs', {
    method: 'PUT',
    body: { mode: 'off', decision: { backend: 'systemone', presetId: 'custom', url: `http://127.0.0.1:${port}`, minConfidence: 0.85 } },
  });
  return () => new Promise<void>((resolve) => server.close(() => resolve()));
}

/**
 * The digest's member lines as they lay out: each member's name on a line of its own with its first sentence under
 * it, from the same left edge, and the members set apart, more space between two of them than inside one.
 */
async function expectMembersStacked(page: Page): Promise<void> {
  const lines = await digest(page)
    .locator('.focus-line')
    .evaluateAll((els) =>
      els.map((el) => {
        const name = el.querySelector('strong')!.getBoundingClientRect();
        const sentence = el.querySelector('span')!.getBoundingClientRect();
        return {
          name: { left: name.left, top: name.top, bottom: name.bottom },
          sentence: { left: sentence.left, top: sentence.top, bottom: sentence.bottom },
        };
      }),
    );
  expect(lines.length).toBeGreaterThanOrEqual(2);
  lines.forEach(({ name, sentence }, i) => {
    expect(sentence.top).toBeGreaterThanOrEqual(name.bottom);
    expect(Math.abs(sentence.left - name.left)).toBeLessThanOrEqual(1);
    if (i === 0) return;
    const before = lines[i - 1];
    const between = name.top - before.sentence.bottom;
    expect(between).toBeGreaterThanOrEqual(16);
    expect(between).toBeGreaterThanOrEqual(before.sentence.top - before.name.bottom + 12);
  });
}

/** The height of a reply's answer as it shows (cut to its opening while folded). */
const answerHeight = (page: Page) =>
  replies(page, 'Claude')
    .last()
    .locator('.focus-answer')
    .evaluate((el) => el.getBoundingClientRect().height);

/** Where a folded answer is cut now, and where `leadCut()` (src/web/focus.ts) says it should be from its blocks as they lay out now. */
const cutNow = (page: Page, name: string) =>
  replies(page, name)
    .last()
    .locator('.focus-answer')
    .evaluate((box) => {
      const md = box.querySelector(':scope > .markdown')!;
      const top = md.getBoundingClientRect().top;
      const blocks = Array.from(md.children, (c) => {
        const r = c.getBoundingClientRect();
        return { top: r.top - top, bottom: r.bottom - top };
      });
      const height = md.getBoundingClientRect().height;
      const L = { max: 196, min: 84, slack: 56 };
      let want = '';
      if (height > L.max + L.slack) {
        let cut = 0;
        for (const b of blocks) {
          if (b.bottom > L.max) break;
          cut = Math.max(cut, b.bottom);
        }
        want = `${cut >= L.min ? cut : L.max}px`;
      }
      return { shown: (box as HTMLElement).style.getPropertyValue('--focus-cut'), want };
    });

/** The words the lead review's notes mark in the replies (the CSS Custom Highlight API's ranges). */
const noteMarks = (page: Page) =>
  page.evaluate(() => [...(CSS.highlights.get('review-note') ?? [])].map((r) => (r as Range).toString()).join(' '));

/**
 * Waits for the `round`th lead review of a chat with @Claude and @Second to show, once both have answered.
 * The review starts only after both members' turns, each of which takes seconds on a busy Windows runner
 * (`TURN_MS`), so each step gets a turn's time rather than one 15-second wait for the lot.
 */
async function reviewShows(page: Page, round: number): Promise<void> {
  await expect(replies(page, 'Second')).toHaveCount(round, { timeout: TURN_MS });
  await finishedReply(page, 'Second');
  await expect(reviewCards(page)).toHaveCount(round, { timeout: TURN_MS });
}

test.describe('focus reading', () => {
  test.use({ serverEnv: { RELAY_FOCUS_READING: 'on' } });

  test("is on in a new install: folds a finished reply to its answer's opening and hides its tool calls, Show full reply opens it, and the lead member's card turns it off and on", async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await expect(page.locator('.chat')).toHaveClass(/focus-reading/);
    // No switch of its own in the chat's header: it is a setting.
    await expect(page.getByRole('button', { name: 'Focus reading' })).toHaveCount(0);
    await send(page, 'Tell me everything e2e:tool e2e:long');
    const reply = await finishedReply(page, 'Claude');
    await expect(reply).toHaveClass(/focus-folded/);
    await expect(reply.locator('.tool-group')).toBeHidden();
    await expect(reply).toContainText('Hello from Claude');
    expect(await answerHeight(page)).toBeLessThanOrEqual(200);
    // The whole reply stays in the page: only hidden.
    await expect(reply.locator('.focus-answer')).toContainText('Padding paragraph 40 of a long reply.');

    const full = reply.getByRole('button', { name: 'Show full reply' });
    await expect(full).toHaveAttribute('aria-expanded', 'false');
    await full.click();
    await expect(reply).not.toHaveClass(/focus-folded/);
    await expect(reply.locator('.tool-group')).toBeVisible();
    expect(await answerHeight(page)).toBeGreaterThan(600);
    await reply.getByRole('button', { name: 'Key points only' }).click();
    await expect(reply).toHaveClass(/focus-folded/);

    // A single member's line would say what its reply already shows: no digest for one member, no review.
    await expect(digest(page)).toHaveCount(0);

    // Settings → Members → Lead member → Focus reading: a folded row of its card, on, saved with the card's Save.
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    const row = await openLeadPart(page, 'Focus reading');
    await expect(row.locator(':scope > summary')).toContainText('Fold replies to their conclusions and sum up each round');
    const on = row.getByRole('checkbox', { name: 'Open chats in focus reading' });
    await expect(on).toBeChecked();
    await on.uncheck();
    expect((await relay.api<SettingsView>('/api/settings')).focusReading).toBe(true);
    await saveLead(page);
    expect((await relay.api<SettingsView>('/api/settings')).focusReading).toBe(false);

    // Off, every reply shows whole, with no button for it.
    await page.goto(`${relay.base}/#/c/${id}`);
    await expect(composer(page)).toBeVisible();
    const whole = replies(page, 'Claude').last();
    await expect(whole.locator('.tool-group')).toBeVisible();
    await expect(page.locator('.chat')).not.toHaveClass(/focus-reading/);
    await expect(whole).not.toHaveClass(/focus-folded/);
    await expect(whole.getByRole('button', { name: 'Show full reply' })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('relay:focusReading'))).toBe('off');

    // Turned on elsewhere (another browser): the chat opens folded again.
    await relay.api('/api/settings', { method: 'PUT', body: { focusReading: true } });
    await page.reload();
    await expect(replies(page, 'Claude').last()).toHaveClass(/focus-folded/);
    expect(await page.evaluate(() => localStorage.getItem('relay:focusReading'))).toBe('on');
  });

  test('a short reply has nothing to fold, and a reply that asks the user stays whole and leads the digest', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Short one');
    const short = await finishedReply(page, 'Claude');
    await expect(short).not.toHaveClass(/focus-folded/);
    await expect(short.getByRole('button', { name: 'Show full reply' })).toHaveCount(0);

    await send(page, 'Which one e2e:tool e2e:long e2e:ask');
    // The new reply, not the short one before it: a turn's time for it to show.
    await expect(replies(page, 'Claude')).toHaveCount(2, { timeout: TURN_MS });
    const asking = await finishedReply(page, 'Claude');
    await expect(asking.locator('.ask-card')).toBeVisible();
    // What waits for the user is never folded: the tool calls show too.
    await expect(asking).not.toHaveClass(/focus-folded/);
    await expect(asking.locator('.tool-group')).toBeVisible();
    await expect(digest(page)).toContainText('Needs you (1)');
    const need = digest(page).locator('.focus-need');
    await expect(need).toHaveText(/@Claude is asking you/);
    // Go brings the question into view.
    await page.locator('.messages').evaluate((el) => el.scrollTo(0, 0));
    await expect(asking.locator('.ask-card')).not.toBeInViewport();
    await need.getByRole('button', { name: 'Go to: @Claude is asking you' }).click();
    await expect(asking.locator('.ask-card')).toBeInViewport();
  });

  test("the digest comes above the lead review's card with its summary and each member's first sentence, lists a flagged risk, and a review's quote opens a folded reply first", async ({
    page,
    relay,
  }) => {
    // Two rounds, each two members' turns and a review: a turn's time for each round, and one for the rest.
    test.setTimeout(TURN_MS * 3);
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Claude', provider: 'claude' },
        { name: 'Second', provider: 'claude' },
      ],
      { leadReview: true },
    );
    // A note only: the reply is not flagged, so it folds; the words the review quotes are past its opening.
    await send(page, 'Report e2e:long e2e:markdown e2e:reviewquote=list e2e:reviewkind=note');
    await reviewShows(page, 1);
    await expect(reviewCards(page)).toContainText('The fake lead agent read 2 replies.', { timeout: TURN_MS });
    await settled(relay, id, TURN_MS);
    const first = replies(page, 'Claude').last();
    await expect(first).toHaveClass(/focus-folded/);

    await expect(digest(page).locator('.focus-review-summary')).toHaveText('The fake lead agent read 2 replies.');
    // Its section is the review's summary, never "conclusion"; and with lead review on, no note on how to get one.
    await expect(digest(page).locator('h4')).toContainText(['Review summary']);
    await expect(digest(page)).not.toContainText(/conclusion/i);
    await expect(digest(page).locator('.focus-hint')).toHaveCount(0);
    // The digest comes first, the review's whole card right under it: the review ends the list.
    expect(
      await page.locator('.messages').evaluate((list) => {
        const cards = list.querySelectorAll('.review-card');
        const card = cards[cards.length - 1]!;
        return list.querySelector('.focus-digest')!.nextElementSibling === card && card.nextElementSibling === null;
      }),
    ).toBe(true);
    // Notes are not something that needs the user.
    await expect(digest(page)).not.toContainText('Needs you');
    const lines = digest(page).locator('.focus-lines li');
    await expect(lines).toHaveCount(2);
    await expect(lines.first()).toContainText('@Claude');
    await expect(lines.first()).toContainText('Hello from Claude (Anthropic Claude Code).');
    await expect(lines.last()).toContainText('@Second');
    await expectMembersStacked(page);
    // A pointer that hovers underlines the line's sentence (hovered on the sentence itself: the middle of the
    // line can fall in the gap between the name and the sentence, where WebKit once left the line unhovered).
    await lines.first().locator('.focus-line span').hover();
    await expect(lines.first().locator('.focus-line span')).toHaveCSS('text-decoration-line', 'underline');
    // Read the review goes to the review's card.
    await page.locator('.messages').evaluate((el) => el.scrollTo(0, 0));
    await digest(page).getByRole('button', { name: 'Read the review' }).click();
    await expect(reviewCards(page).last()).toBeInViewport();

    // The review's @Claude opens the reply, then brings the words it quotes into view.
    await reviewCards(page).last().locator('.review-reply-link').first().click();
    await expect(first).not.toHaveClass(/focus-folded/);
    await expect
      .poll(() => page.evaluate(() => [...(CSS.highlights.get('review-focus') ?? [])].map((r) => (r as Range).toString()).join(' ')))
      .toContain('first point');

    // A risk the review flags: its reply stays whole, and the digest lists it with its note.
    await send(page, 'Again e2e:long');
    await reviewShows(page, 2);
    await settled(relay, id, TURN_MS);
    const flagged = replies(page, 'Claude').last();
    await expect(flagged).not.toHaveClass(/focus-folded/);
    await expect(digest(page)).toContainText('Needs you (1)');
    await expect(digest(page).locator('.focus-need .review-kind')).toHaveText('Risk');
    await expect(digest(page).locator('.focus-need')).toContainText('The fake lead agent flags what @Claude said first.');
  });

  test("a folded reply without tool calls follows the chat's width, and keeps the review's marks across a reload", async ({
    page,
    relay,
  }) => {
    // A round of two members' turns and a review, then a reload: a turn's time for each.
    test.setTimeout(TURN_MS * 2);
    await page.setViewportSize({ width: 1400, height: 900 });
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Claude', provider: 'claude' },
        { name: 'Second', provider: 'claude' },
      ],
      { leadReview: true },
    );
    // Its answer is the whole reply: Show full reply comes beside it once it is measured, and must not mount it anew.
    const words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa '.repeat(5);
    await send(page, `${words} e2e:long e2e:markdown e2e:reviewquote=list e2e:reviewkind=note`);
    await reviewShows(page, 1);
    await expect(reviewCards(page)).toContainText('The fake lead agent read 2 replies.', { timeout: TURN_MS });
    await settled(relay, id, TURN_MS);
    const first = replies(page, 'Claude').last();
    await expect(first).toHaveClass(/focus-folded/);
    await expect(first.locator('.tool-group')).toHaveCount(0);
    await expect.poll(() => noteMarks(page)).toContain('first point');
    const wide = await cutNow(page, 'Claude');
    expect(wide.shown).toBe(wide.want);

    // Narrower, its first paragraph wraps on more lines: cut again where its blocks now end.
    await page.setViewportSize({ width: 480, height: 900 });
    await expect.poll(async () => (await cutNow(page, 'Claude')).want).not.toBe(wide.want);
    await expect
      .poll(async () => cutNow(page, 'Claude'))
      .toEqual(await cutNow(page, 'Claude').then((c) => ({ shown: c.want, want: c.want })));

    // Opened again from a reload: still folded, and the words the note quotes still marked.
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.reload();
    await expect(replies(page, 'Claude').last()).toHaveClass(/focus-folded/);
    await expect.poll(() => noteMarks(page)).toContain('first point');
    await replies(page, 'Claude').last().getByRole('button', { name: 'Show full reply' }).click();
    await expect.poll(() => noteMarks(page)).toContain('first point');
  });

  test('a reply that failed stays whole and is listed, and a card in a folded reply stays in sight', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Keep this e2e:tool e2e:long e2e:propose');
    const carded = await finishedReply(page, 'Claude');
    await expect(carded).toHaveClass(/focus-folded/);
    await expect(carded.locator('.tool-group')).toBeHidden();
    await expect(carded.locator('.schedule-proposal')).toBeVisible();

    await send(page, 'Again e2e:tool e2e:long e2e:fail');
    await expect(replies(page, 'Claude')).toHaveCount(2, { timeout: TURN_MS });
    const failed = replies(page, 'Claude').last();
    await expect(failed.locator('.msg-error')).toBeVisible({ timeout: TURN_MS });
    await expect(failed).not.toHaveClass(/focus-folded/);
    await expect(digest(page).locator('.focus-need')).toHaveText(/@Claude could not finish its reply/);
  });

  test('a shared chat folds each eligible member reply to key points by default with a zero-JS toggle, includes the round digest when the shared round has one, and omits app-only digest controls and hints', async ({
    page,
    relay,
  }) => {
    test.setTimeout(TURN_MS * 3);
    const captureDir = process.env.E2E_CAPTURE_DIR;
    const snap = async (p: Page, name: string) => {
      if (!captureDir) return;
      mkdirSync(captureDir, { recursive: true });
      await p.screenshot({ path: join(captureDir, name), fullPage: false });
    };

    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Claude', provider: 'claude' },
        { name: 'Second', provider: 'claude' },
      ],
      {},
      'Shared key points',
    );
    await send(page, 'Tell me everything e2e:tool e2e:long');
    await finishedReply(page, 'Second');
    await settled(relay, id);
    await expect(replies(page, 'Claude').last()).toHaveClass(/focus-folded/);
    await expect(digest(page)).toBeVisible();
    // Without lead review, the digest is the list's last thing and says how to get the lead member's review.
    await expect(digest(page).locator('.focus-hint')).toHaveText(
      'No lead member\'s review this round. In Team settings, tick "Have the lead member review the team\'s replies" to get one each round.',
    );
    expect(await digest(page).evaluate((el) => el.nextElementSibling)).toBeNull();

    // Even if the sharer expanded @Claude's reply on screen before sharing, the shared copy defaults to key points.
    await replies(page, 'Claude').last().getByRole('button', { name: 'Show full reply' }).click();
    await expect(replies(page, 'Claude').last()).not.toHaveClass(/focus-folded/);

    // Add a short reply with tool calls (dropped by SHARE_DROP -> no no-op toggle), a failed reply, and a long reply waiting on the user (stays whole).
    await send(page, 'Quick check e2e:tool');
    await expect(replies(page, 'Second')).toHaveCount(2, { timeout: TURN_MS });
    await finishedReply(page, 'Second');
    await settled(relay, id);
    await send(page, 'Break it e2e:fail');
    await expect(replies(page, 'Claude')).toHaveCount(3, { timeout: TURN_MS });
    await expect(replies(page, 'Claude').last().locator('.msg-error')).toBeVisible({ timeout: TURN_MS });
    await settled(relay, id);
    await send(page, 'Which one e2e:tool e2e:long e2e:ask');
    await expect(replies(page, 'Claude')).toHaveCount(4, { timeout: TURN_MS });
    await expect(replies(page, 'Claude').last().locator('.ask-card')).toBeVisible({ timeout: TURN_MS });
    await settled(relay, id);

    await chooseChatAction(page, 'Share');
    const dialog = page.getByRole('dialog', { name: 'Share this conversation' });
    await dialog.getByRole('button', { name: 'Create share link' }).click();
    const link = dialog.getByRole('textbox', { name: 'Public link' });
    await expect(link).toHaveValue(/^https:\/\/share\.harnessrelay\.app\//);
    const gistId = (await link.inputValue()).split('/').pop()!;
    const html = readFileSync(join(relay.root, 'fake-github', 'gists', gistId, 'index.html'), 'utf8');
    const body = html.slice(html.indexOf('<body'));
    // Every word stays in the HTML; the last round only had one asking member (no review, < 2 members), so no digest.
    expect(body).toContain('Padding paragraph 40 of a long reply.');
    expect(body).not.toContain('focus-digest');
    expect(body).not.toContain('focus-reading');
    expect(body).not.toContain('<script');
    expect(body).toContain('class="share-focus-fold"');

    // Open in Harness Relay's zero-JS viewer and verify default key points + click to expand/collapse.
    const shared = await openShared(page.context(), fakeGithub(relay), shareViewerUrl(FAKE_OWNER, gistId));
    await shared.page.setViewportSize({ width: 1280, height: 800 });
    const sharedAgents = shared.frame.locator('.msg-agent');
    const firstClaude = sharedAgents.nth(0);
    const firstSecond = sharedAgents.nth(1);
    const shortClaude = sharedAgents.nth(2);
    const failedClaude = shared.frame.locator('.msg-agent', { has: shared.frame.locator('.msg-error') }).first();
    const askingClaude = sharedAgents.last();

    // Both long replies start folded by default (even though @Claude was opened on screen before sharing).
    for (const r of [firstClaude, firstSecond]) {
      const fold = r.locator('details.share-focus-fold');
      await expect(fold).toBeVisible();
      await expect(fold).not.toHaveAttribute('open', '');
      await expect(fold.locator('summary')).toContainText('Show full reply', { useInnerText: true });
      await expect(fold.locator('summary')).not.toContainText('Key points only', { useInnerText: true });
      expect(await r.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(200);
    }
    await snap(shared.page, '01-share-focus-folded-desktop-1280-en-light.png');

    // Short reply (dropped tool call), failed reply, and waiting-on-user long reply stay whole with no toggle.
    await expect(shortClaude.locator('details.share-focus-fold')).toHaveCount(0);
    await expect(failedClaude.locator('details.share-focus-fold')).toHaveCount(0);
    await expect(failedClaude.locator('.msg-error')).toBeVisible();
    await expect(askingClaude.locator('details.share-focus-fold')).toHaveCount(0);
    expect(await askingClaude.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(600);

    // Clicking @Claude's toggle reveals its full reply while @Second stays folded.
    await firstClaude.locator('details.share-focus-fold > summary').click();
    await expect(firstClaude.locator('details.share-focus-fold')).toHaveAttribute('open', '');
    await expect(firstClaude.locator('details.share-focus-fold > summary')).toContainText('Key points only', { useInnerText: true });
    await expect(firstClaude.locator('details.share-focus-fold > summary')).not.toContainText('Show full reply', { useInnerText: true });
    expect(await firstClaude.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(600);
    expect(await firstSecond.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(200);
    await snap(shared.page, '02-share-focus-expanded-desktop-1280-en-light.png');

    // Clicking again folds @Claude back to key points.
    await firstClaude.locator('details.share-focus-fold > summary').click();
    await expect(firstClaude.locator('details.share-focus-fold')).not.toHaveAttribute('open', '');
    expect(await firstClaude.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(200);
    await shared.page.close();

    // Turning Focus reading off in Settings and sharing again STILL defaults eligible shared replies to key points,
    // and sharing up to Round 1's second member includes Round 1's round digest without the no-review hint or audio actions.
    await dialog.getByRole('button', { name: 'Close' }).click();
    await relay.api('/api/settings', { method: 'PUT', body: { focusReading: false } });
    await page.reload();
    await expect(page.locator('.chat')).not.toHaveClass(/focus-reading/);
    const firstSecondLive = replies(page, 'Second').first();
    await firstSecondLive.hover();
    await firstSecondLive.getByRole('button', { name: 'Share', exact: true }).click();
    const offDialog = page.getByRole('dialog', { name: 'Share this conversation' });
    await offDialog.getByRole('button', { name: 'Create share link' }).click();
    const offLink = offDialog.getByRole('textbox', { name: 'Public link' });
    await expect(offLink).toHaveValue(/^https:\/\/share\.harnessrelay\.app\//);
    const offGistId = (await offLink.inputValue()).split('/').pop()!;
    const offHtml = readFileSync(join(relay.root, 'fake-github', 'gists', offGistId, 'index.html'), 'utf8');
    const offBody = offHtml.slice(offHtml.indexOf('<body'));
    expect(offBody).toContain('class="focus-digest"');
    expect(offBody).not.toContain('focus-hint');
    expect(offBody).not.toContain('No lead member');
    expect(offBody).not.toContain('focus-digest-actions');
    expect(offBody).not.toContain('focus-digest-listen-btn');
    expect(offBody).not.toContain('focus-needs');
    expect(offBody).not.toContain('<script');

    const sharedOff = await openShared(page.context(), fakeGithub(relay), shareViewerUrl(FAKE_OWNER, offGistId));
    await sharedOff.page.setViewportSize({ width: 1280, height: 800 });
    await expect(sharedOff.frame.locator('.msg-agent').first().locator('details.share-focus-fold')).not.toHaveAttribute('open', '');
    expect(
      await sharedOff.frame
        .locator('.msg-agent')
        .first()
        .locator('.focus-answer')
        .evaluate((el) => el.getBoundingClientRect().height),
    ).toBeLessThanOrEqual(200);
    const sharedDigest = sharedOff.frame.locator('.focus-digest');
    await expect(sharedDigest).toBeVisible();
    await expect(sharedDigest).toContainText('This round at a glance');
    await expect(sharedDigest).toContainText('What each member said');
    await expect(sharedDigest.locator('a.focus-line')).toHaveCount(2);
    await expect(sharedDigest.locator('a.focus-line').first()).toContainText('@Claude');
    await expect(sharedDigest.locator('a.focus-line').last()).toContainText('@Second');
    await expect(sharedDigest.locator('.focus-hint')).toHaveCount(0);
    await expect(sharedDigest.locator('.focus-digest-actions')).toHaveCount(0);
    await expect(sharedDigest.locator('button')).toHaveCount(0);
    await sharedDigest.scrollIntoViewIfNeeded();
    await snap(sharedOff.page, '01-share-digest-desktop-1280-en-light.png');
    await sharedDigest.locator('a.focus-line').first().click();
    await expect(sharedOff.frame.locator('.msg-agent').first()).toBeInViewport();
    await sharedOff.page.close();
  });

  test("on a shared page, a flagged reply stays whole, a review note's quote link unfolds a folded reply with zero JS, and the round digest sits above the trailing review without Needs you or audio actions", async ({
    page,
    relay,
  }) => {
    test.setTimeout(TURN_MS * 3);
    const captureDir = process.env.E2E_CAPTURE_DIR;
    const snap = async (p: Page, name: string) => {
      if (!captureDir) return;
      mkdirSync(captureDir, { recursive: true });
      await p.screenshot({ path: join(captureDir, name), fullPage: false });
    };
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Claude', provider: 'claude' },
        { name: 'Second', provider: 'claude' },
      ],
      { leadReview: true },
    );
    // Round 1: note-only highlight quoting words past the opening -> folds on the shared page, auto-unfolds on quote jump.
    await send(page, 'Report e2e:long e2e:markdown e2e:reviewquote=list e2e:reviewkind=note');
    await reviewShows(page, 1);
    await settled(relay, id, TURN_MS);

    // Round 2: risk highlight -> flagged reply stays whole on the shared page with no fold toggle.
    await send(page, 'Risky e2e:long');
    await reviewShows(page, 2);
    await settled(relay, id, TURN_MS);

    await chooseChatAction(page, 'Share');
    const dialog = page.getByRole('dialog', { name: 'Share this conversation' });
    await dialog.getByRole('button', { name: 'Create share link' }).click();
    const link = dialog.getByRole('textbox', { name: 'Public link' });
    await expect(link).toHaveValue(/^https:\/\/share\.harnessrelay\.app\//);
    const gistId = (await link.inputValue()).split('/').pop()!;

    const shared = await openShared(page.context(), fakeGithub(relay), shareViewerUrl(FAKE_OWNER, gistId));
    await shared.page.setViewportSize({ width: 1280, height: 800 });
    const firstReply = shared.frame.locator('.msg-agent').first();
    const flaggedReply = shared.frame.locator('.msg-agent').nth(2);

    // Round 1 starts folded; Round 2 (flagged risk) stays whole with no toggle.
    await expect(firstReply.locator('details.share-focus-fold')).toBeVisible();
    expect(await firstReply.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(200);
    await expect(flaggedReply.locator('details.share-focus-fold')).toHaveCount(0);
    expect(await flaggedReply.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(600);

    // Shared round digest appears right above Round 2's trailing review card, with summary + Read the review + member lines,
    // and without Needs you, no-review hint, or audio actions.
    const sharedDigest = shared.frame.locator('.focus-digest');
    await expect(sharedDigest).toBeVisible();
    expect(
      await shared.frame.locator('.messages-inner').evaluate((list) => {
        const cards = list.querySelectorAll('.review-card');
        const lastReview = cards[cards.length - 1]!;
        return list.querySelector('.focus-digest')!.nextElementSibling === lastReview;
      }),
    ).toBe(true);
    await expect(sharedDigest.locator('.focus-review-summary')).toHaveText('The fake lead agent read 2 replies.');
    await expect(sharedDigest.locator('a.focus-read-review')).toHaveText('Read the review');
    await expect(sharedDigest.locator('a.focus-line')).toHaveCount(2);
    await expect(sharedDigest.locator('.focus-needs')).toHaveCount(0);
    await expect(sharedDigest.locator('.focus-hint')).toHaveCount(0);
    await expect(sharedDigest.locator('.focus-digest-actions')).toHaveCount(0);
    await expect(sharedDigest.locator('button')).toHaveCount(0);
    await sharedDigest.scrollIntoViewIfNeeded();
    await snap(shared.page, '02-share-digest-review-desktop-1280-en-light.png');
    await sharedDigest.locator('a.focus-read-review').click();
    await expect(shared.frame.locator('.review-card').last()).toBeInViewport();

    // Clicking the first review card's @Claude link targets the quoted <mark> past the cut -> zero-JS :has(:target) unfolds the reply!
    await shared.frame.locator('.review-card').first().locator('a.review-reply-link').first().click();
    await expect.poll(() => firstReply.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(600);
    await expect(firstReply.locator('mark.review-quote-mark').first()).toBeInViewport();
    await shared.page.close();
  });

  test('folds routine allowed approvals with tool calls when a reply finishes, while keeping declined approvals in sight', async ({
    page,
    relay,
  }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit', approvals: 'auto' });
    await send(page, 'Run three steps e2e:approve=multi');
    const allowedReply = await finishedReply(page, 'Claude');
    await expect(allowedReply).toHaveClass(/focus-folded/);
    await expect(allowedReply.locator('.approval-group')).toBeHidden();
    await allowedReply.getByRole('button', { name: 'Show full reply' }).click();
    await expect(allowedReply.locator('.approval-group')).toBeVisible();

    await send(page, 'Run mixed e2e:approve=mixed');
    const publish = page.getByRole('region', { name: '@Claude wants to run a command' });
    await expect(publish.locator('.approval-detail')).toContainText('npm publish e2e-approval');
    await publish.getByRole('button', { name: 'Decline' }).click();
    await expect(replies(page, 'Claude')).toHaveCount(2);
    const mixedReply = await finishedReply(page, 'Claude');
    await expect(mixedReply).toHaveClass(/focus-folded/);
    await expect(mixedReply.locator('.approval-group')).toBeVisible();
    await expect(mixedReply.locator('.approval-group-denied')).toHaveText('1 declined');
  });
});

/** Where the coming-back note's parts are: the strip inside its padding, the words and their lines, its buttons. */
async function noteLayout(page: Page) {
  return page.locator('.revisit-banner').evaluate((el) => {
    const box = (e: Element) => {
      const r = e.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, middle: (r.top + r.bottom) / 2 };
    };
    const strip = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const text = el.querySelector('.revisit-text')!;
    const range = document.createRange();
    range.selectNodeContents(text);
    return {
      inner: { left: strip.left + parseFloat(style.paddingLeft), right: strip.right - parseFloat(style.paddingRight) },
      main: box(el.querySelector('.revisit-main')!),
      text: box(text),
      // Where the words' glyphs are, whatever room their box takes.
      ink: (({ left, right }) => ({ left, right }))(range.getBoundingClientRect()),
      lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size,
      read: box(el.querySelector('.revisit-read')!),
      dismiss: box(el.querySelector('.revisit-dismiss')!),
    };
  });
}

// The note and the line hold with focus reading off too (as on these servers): here, every reply whole.
test.describe('coming back', () => {
  test('coming back to a chat says what came in since, marks where the user left off, and forgets it once read', async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'First');
    const read = await finishedReply(page, 'Claude');
    const readId = (await read.getAttribute('id'))!.replace(/^msg-/, '');
    // Read to the end in front: kept for this browser.
    await expect.poll(() => page.evaluate((id) => JSON.parse(localStorage.getItem('relay:readUpTo') ?? '{}')[id]?.id, id)).toBe(readId);
    await expect(page.locator('.revisit-banner')).toHaveCount(0);

    // Away from the chat, the team answers again.
    await page.goto(`${relay.base}/#/`);
    await relay.api(`/api/conversations/${id}/messages`, { body: { text: 'Second e2e:long' } });
    await settled(relay, id);

    await page.goto(`${relay.base}/#/c/${id}`);
    await expect(composer(page)).toBeVisible();
    const banner = page.locator('.revisit-banner');
    await expect(banner).toContainText('Since you were last here, @Claude sent 1 reply.');
    // On a computer it fits on one line: the words, Read from there and × side by side, centred in the strip.
    const at = await noteLayout(page);
    expect(at.lines).toBe(1);
    expect(Math.abs(at.text.middle - at.dismiss.middle)).toBeLessThanOrEqual(1);
    expect(Math.abs(at.read.middle - at.dismiss.middle)).toBeLessThanOrEqual(1);
    // Read from there right after the words and × right after it (8px apart), the three in the strip's middle.
    expect(at.read.left - at.ink.right).toBeGreaterThanOrEqual(7);
    expect(at.read.left - at.ink.right).toBeLessThanOrEqual(9);
    expect(at.dismiss.left - at.read.right).toBeLessThanOrEqual(9);
    expect(Math.abs(at.ink.left - at.inner.left - (at.inner.right - at.dismiss.right))).toBeLessThanOrEqual(1);
    const line = page.locator('.revisit-divider');
    await expect(line).toHaveText('Where you left off');
    await page.locator('.messages').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(line).not.toBeInViewport();
    await banner.getByRole('button', { name: 'Read from there' }).click();
    await expect(line).toBeInViewport();
    await expect(banner).toHaveCount(0);

    // Read to the end now: the next visit has nothing to say.
    await page.locator('.messages').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const latest = (await replies(page, 'Claude').last().getAttribute('id'))!.replace(/^msg-/, '');
    await expect.poll(() => page.evaluate((id) => JSON.parse(localStorage.getItem('relay:readUpTo') ?? '{}')[id]?.id, id)).toBe(latest);
    await page.reload();
    await expect(composer(page)).toBeVisible();
    await expect(page.locator('.revisit-banner')).toHaveCount(0);
    await expect(page.locator('.revisit-divider')).toHaveCount(0);
  });

  test('coming back to the tab after replies came while it was away says so too, and × dismisses the note', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'First');
    const read = await finishedReply(page, 'Claude');
    const readId = (await read.getAttribute('id'))!.replace(/^msg-/, '');
    await expect.poll(() => page.evaluate((id) => JSON.parse(localStorage.getItem('relay:readUpTo') ?? '{}')[id]?.id, id)).toBe(readId);

    // The page goes to the background (another tab, another window), and the team answers meanwhile.
    const visibility = (state: 'hidden' | 'visible') =>
      page.evaluate((state) => {
        Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
        Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
    await visibility('hidden');
    await relay.api(`/api/conversations/${id}/messages`, { body: { text: 'Second' } });
    await settled(relay, id);
    await expect(replies(page, 'Claude')).toHaveCount(2);
    // Followed to the end while away, but not read.
    expect(await page.evaluate((id) => JSON.parse(localStorage.getItem('relay:readUpTo') ?? '{}')[id]?.id, id)).toBe(readId);

    await visibility('visible');
    const banner = page.locator('.revisit-banner');
    await expect(banner).toContainText('Since you were last here, @Claude sent 1 reply.');
    await expect(page.locator('.revisit-divider')).toHaveText('Where you left off');
    const latest = (await replies(page, 'Claude').last().getAttribute('id'))!.replace(/^msg-/, '');
    await expect.poll(() => page.evaluate((id) => JSON.parse(localStorage.getItem('relay:readUpTo') ?? '{}')[id]?.id, id)).toBe(latest);
    await banner.getByRole('button', { name: 'Dismiss this note' }).click();
    await expect(banner).toHaveCount(0);
  });

  test('Read from there scrolls only the messages pane, never shifting the app shell or sidebar off-screen', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'First e2e:long');
    const first = await finishedReply(page, 'Claude');
    const firstId = (await first.getAttribute('id'))!.replace(/^msg-/, '');
    await page.locator('.messages').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect.poll(() => page.evaluate((id) => JSON.parse(localStorage.getItem('relay:readUpTo') ?? '{}')[id]?.id, id)).toBe(firstId);

    // Away from the chat, a single short reply arrives so "Where you left off" sits near the bottom of `.messages`
    // and `.messages` cannot scroll it all the way to the top.
    await page.goto(`${relay.base}/#/`);
    await relay.api(`/api/conversations/${id}/messages`, { body: { text: 'Short follow up' } });
    await settled(relay, id);

    await page.goto(`${relay.base}/#/c/${id}`);
    const banner = page.locator('.revisit-banner');
    await expect(banner).toBeVisible();
    const line = page.locator('.revisit-divider');
    await expect(line).toBeVisible();

    // Inject tall nodes in both `document.body` (e.g. a browser extension or portal) and inside `.app`
    // to prove neither `scrollIntoView` nor outer overflow can shift `.app` or the document viewport.
    await page.evaluate(() => {
      const ext = document.createElement('div');
      ext.id = 'e2e-body-overflow';
      ext.style.cssText = 'position:absolute;top:2400px;left:0;width:1px;height:1px;pointer-events:none;';
      document.body.appendChild(ext);
      const inner = document.createElement('div');
      inner.id = 'e2e-app-overflow';
      inner.style.cssText = 'position:absolute;top:2400px;left:0;width:1px;height:1px;pointer-events:none;';
      document.querySelector('.main')?.appendChild(inner);
    });

    await banner.getByRole('button', { name: 'Read from there' }).click();
    await expect(banner).toHaveCount(0);
    await expect(line).toBeInViewport();

    const shell = await page.evaluate(() => {
      const app = document.querySelector('.app')!;
      const head = document.querySelector('.chat-head')!.getBoundingClientRect();
      const sidebar = document.querySelector('.sidebar')!.getBoundingClientRect();
      const dock = document.querySelector('.composer-dock')!.getBoundingClientRect();
      const messages = document.querySelector('.messages')!.getBoundingClientRect();
      const divider = document.getElementById('revisit-line')!.getBoundingClientRect();
      return {
        winY: Math.round(window.scrollY),
        winX: Math.round(window.scrollX),
        appTop: Math.round(app.scrollTop),
        appLeft: Math.round(app.scrollLeft),
        headTop: Math.round(head.top),
        sidebarTop: Math.round(sidebar.top),
        sidebarBottom: Math.round(sidebar.bottom),
        dockBottom: Math.round(dock.bottom),
        innerHeight: window.innerHeight,
        dividerInsideMessages: divider.top >= messages.top - 1 && divider.bottom <= messages.bottom + 1,
      };
    });
    expect(shell.winY).toBe(0);
    expect(shell.winX).toBe(0);
    expect(shell.appTop).toBe(0);
    expect(shell.appLeft).toBe(0);
    expect(shell.headTop).toBe(0);
    expect(shell.sidebarTop).toBe(0);
    expect(shell.sidebarBottom).toBe(shell.innerHeight);
    expect(shell.dockBottom).toBe(shell.innerHeight);
    expect(shell.dividerInsideMessages).toBe(true);

    // Also verify when the divider starts above the viewport (a long new reply below it): `.messages` scrolls
    // it to its 16px scroll-margin-top while the app shell stays pinned.
    await page.goto(`${relay.base}/#/`);
    await relay.api(`/api/conversations/${id}/messages`, { body: { text: 'Long follow up e2e:long' } });
    await settled(relay, id);
    await page.goto(`${relay.base}/#/c/${id}`);
    await expect(banner).toBeVisible();
    await page.locator('.messages').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(line).not.toBeInViewport();

    await page.evaluate(() => {
      if (!document.getElementById('e2e-body-overflow')) {
        const ext = document.createElement('div');
        ext.id = 'e2e-body-overflow';
        ext.style.cssText = 'position:absolute;top:2400px;left:0;width:1px;height:1px;pointer-events:none;';
        document.body.appendChild(ext);
      }
    });
    await banner.getByRole('button', { name: 'Read from there' }).click();
    await expect(banner).toHaveCount(0);
    await expect(line).toBeInViewport();

    const aligned = await page.evaluate(() => {
      const app = document.querySelector('.app')!;
      const head = document.querySelector('.chat-head')!.getBoundingClientRect();
      const dock = document.querySelector('.composer-dock')!.getBoundingClientRect();
      const messages = document.querySelector('.messages')!.getBoundingClientRect();
      const divider = document.getElementById('revisit-line')!.getBoundingClientRect();
      return {
        winY: Math.round(window.scrollY),
        appTop: Math.round(app.scrollTop),
        headTop: Math.round(head.top),
        dockBottom: Math.round(dock.bottom),
        innerHeight: window.innerHeight,
        offsetInMessages: Math.round(divider.top - messages.top),
      };
    });
    expect(aligned.winY).toBe(0);
    expect(aligned.appTop).toBe(0);
    expect(aligned.headTop).toBe(0);
    expect(aligned.dockBottom).toBe(aligned.innerHeight);
    expect(Math.abs(aligned.offsetInMessages - 16)).toBeLessThanOrEqual(2);
  });
});

// On a phone the note does not fit on one line. Its words wrap beside Read from there and ×, keeping about ten
// full-width characters; narrower still, Read from there goes under them. × stays at the strip's end either way: it
// once dropped to a line of its own under the words and Read from there, alone in the strip's middle. A usual phone in
// Chinese, as a phone showed it, and the narrowest in English, whose button is the wider.
test.describe('coming back on a phone', () => {
  const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  for (const { lang, width, layout, note, read, dismiss } of [
    {
      lang: 'zh-TW',
      width: 390,
      layout: 'beside',
      note: '你上次看到這裡之後，@Analyst 回覆了 1 則。',
      read: '從那裡讀',
      dismiss: '關掉這則提示',
    },
    {
      lang: 'en',
      width: 320,
      layout: 'under',
      note: 'Since you were last here, @Analyst sent 1 reply.',
      read: 'Read from there',
      dismiss: 'Dismiss this note',
    },
  ] as const)
    test.describe(`${lang}, ${width}px`, () => {
      test.use({ viewport: { width, height: 800 }, userAgent, deviceScaleFactor, isMobile, hasTouch, lang });

      test(`the note's words wrap, Read from there ${layout === 'beside' ? 'beside them' : 'under them'}, and × keeps to the strip's end and takes a finger`, async ({
        browserName,
        page,
        relay,
      }) => {
        test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
        const id = await openTeamChat(page, relay, [{ name: 'Analyst', provider: 'claude' }]);
        await relay.api(`/api/conversations/${id}/messages`, { body: { text: 'First' } });
        const first = (await settled(relay, id)).messages.at(-1)!.id;
        // Read to the end in front, then away from the chat while the team answers again.
        await page.locator('.messages').evaluate((el) => el.scrollTo(0, el.scrollHeight));
        await expect.poll(() => page.evaluate((id) => JSON.parse(localStorage.getItem('relay:readUpTo') ?? '{}')[id]?.id, id)).toBe(first);
        await page.goto(`${relay.base}/#/`);
        await relay.api(`/api/conversations/${id}/messages`, { body: { text: 'Second' } });
        await settled(relay, id);
        await page.goto(`${relay.base}/#/c/${id}`);
        await expect(composer(page)).toBeVisible();

        const banner = page.locator('.revisit-banner');
        await expect(banner.locator('.revisit-text')).toHaveText(note);
        const at = await noteLayout(page);
        // × at the strip's end, right of the words and Read from there, in the middle of what they take.
        expect(Math.abs(at.inner.right - at.dismiss.right)).toBeLessThanOrEqual(1);
        expect(at.dismiss.right).toBeLessThanOrEqual(width);
        expect(at.main.right).toBeLessThanOrEqual(at.dismiss.left);
        expect(Math.abs(at.dismiss.middle - at.main.middle)).toBeLessThanOrEqual(1);
        // The words wrap, from the strip's start.
        expect(at.lines).toBeGreaterThanOrEqual(2);
        expect(Math.abs(at.text.left - at.inner.left)).toBeLessThanOrEqual(1);
        if (layout === 'beside') {
          // One line: the words, Read from there and × side by side, each in its middle.
          expect(at.text.right).toBeLessThanOrEqual(at.read.left);
          expect(Math.abs(at.read.middle - at.dismiss.middle)).toBeLessThanOrEqual(1);
          expect(Math.abs(at.text.middle - at.dismiss.middle)).toBeLessThanOrEqual(1);
        } else {
          // Too narrow for ten full-width characters beside it: Read from there under the words, from their edge,
          // the words keeping the width beside ×.
          expect(at.read.top).toBeGreaterThanOrEqual(at.text.bottom);
          expect(Math.abs(at.read.left - at.text.left)).toBeLessThanOrEqual(1);
          expect(at.text.right - at.text.left).toBeGreaterThan(at.read.right - at.read.left);
        }
        // A finger's size each.
        expect((await banner.getByRole('button', { name: read, exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
        const dismissButton = banner.getByRole('button', { name: dismiss, exact: true });
        const dismissBox = (await dismissButton.boundingBox())!;
        expect(dismissBox.width).toBeGreaterThanOrEqual(44);
        expect(dismissBox.height).toBeGreaterThanOrEqual(44);
        // Nothing scrolls sideways.
        expect(await banner.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(
          0,
        );

        await dismissButton.tap();
        await expect(banner).toHaveCount(0);
      });
    });

  test.describe('zh-TW, 390px, Read from there', () => {
    test.use({ viewport: { width: 390, height: 800 }, userAgent, deviceScaleFactor, isMobile, hasTouch, lang: 'zh-TW' });

    test('tapping 從那裡讀 keeps the phone shell and composer pinned even when body overflows', async ({ browserName, page, relay }) => {
      test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
      const id = await openTeamChat(page, relay, [{ name: 'Analyst', provider: 'claude' }]);
      await relay.api(`/api/conversations/${id}/messages`, { body: { text: 'First e2e:long' } });
      const first = (await settled(relay, id)).messages.at(-1)!.id;
      await page.locator('.messages').evaluate((el) => el.scrollTo(0, el.scrollHeight));
      await expect.poll(() => page.evaluate((id) => JSON.parse(localStorage.getItem('relay:readUpTo') ?? '{}')[id]?.id, id)).toBe(first);

      await page.goto(`${relay.base}/#/`);
      await relay.api(`/api/conversations/${id}/messages`, { body: { text: 'Short follow up' } });
      await settled(relay, id);
      await page.goto(`${relay.base}/#/c/${id}`);
      const banner = page.locator('.revisit-banner');
      await expect(banner).toBeVisible();

      await page.evaluate(() => {
        const ext = document.createElement('div');
        ext.id = 'e2e-body-overflow';
        ext.style.cssText = 'position:absolute;top:2400px;left:0;width:1px;height:1px;pointer-events:none;';
        document.body.appendChild(ext);
      });

      await banner.getByRole('button', { name: '從那裡讀', exact: true }).tap();
      await expect(banner).toHaveCount(0);
      await expect(page.locator('.revisit-divider')).toBeInViewport();

      const shell = await page.evaluate(() => {
        const app = document.querySelector('.app')!;
        const head = document.querySelector('.chat-head')!.getBoundingClientRect();
        const dock = document.querySelector('.composer-dock')!.getBoundingClientRect();
        return {
          winY: Math.round(window.scrollY),
          appTop: Math.round(app.scrollTop),
          headTop: Math.round(head.top),
          dockBottom: Math.round(dock.bottom),
          innerHeight: window.innerHeight,
        };
      });
      expect(shell.winY).toBe(0);
      expect(shell.appTop).toBe(0);
      expect(shell.headTop).toBe(0);
      expect(shell.dockBottom).toBe(shell.innerHeight);
    });
  });
});

test.describe('focus reading on a phone', () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  test.use({ viewport: { width: 320, height: viewport.height }, userAgent, deviceScaleFactor, isMobile, hasTouch });
  test.use({ serverEnv: { RELAY_FOCUS_READING: 'on' } });

  test('a folded reply and the digest fit the width, and their buttons take a finger', async ({ browserName, page, relay }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
    await openTeamChat(page, relay, [
      { name: 'Claude', provider: 'claude' },
      { name: 'Second', provider: 'claude' },
    ]);
    // On a phone, Enter makes a new line: Send sends.
    await composer(page).fill('Tell me everything e2e:tool e2e:long');
    await page.getByRole('button', { name: 'Send' }).tap();
    await finishedReply(page, 'Second');
    const reply = replies(page, 'Claude').last();
    await expect(reply).toHaveClass(/focus-folded/);
    const full = reply.getByRole('button', { name: 'Show full reply' });
    expect((await full.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(digest(page)).toBeVisible();
    const go = digest(page).locator('.focus-line').first();
    expect((await go.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expectMembersStacked(page);
    // A finger's tap leaves no underline behind (no hover on touch). Chromium's tap hovers the line as a phone's
    // does, so it is the one that checks it; Playwright's tap in WebKit never hovers.
    await go.tap();
    await expect(go.locator('span')).toHaveCSS('text-decoration-line', 'none');
    // Nothing scrolls sideways.
    expect(await page.locator('.messages').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await full.tap();
    await expect(reply).not.toHaveClass(/focus-folded/);
  });

  test("a round that ends with the lead member's review stops at the digest's top, the review under it, as it settles and as the chat opens", async ({
    browserName,
    page,
    relay,
  }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
    // Two members' turns and a review, then a reload: a turn's time for each.
    test.setTimeout(TURN_MS * 3);
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Claude', provider: 'claude' },
        { name: 'Second', provider: 'claude' },
      ],
      { leadReview: true },
    );
    await composer(page).fill('Report');
    await page.getByRole('button', { name: 'Send' }).tap();
    await reviewShows(page, 1);
    await settled(relay, id, TURN_MS);
    // Where the digest's top is in the list's view: 16px down when the list stopped at it (a pixel either way: WebKit
    // rounds the scroll on a phone's pixel ratio).
    const digestTop = () =>
      page.evaluate(() => {
        const list = document.querySelector('.messages')!;
        return Math.round(document.querySelector('.focus-digest')!.getBoundingClientRect().top - list.getBoundingClientRect().top);
      });
    const toEnd = page.getByRole('button', { name: 'Scroll to the latest message' });
    // The digest and the review under it are taller than the screen: going to the end would scroll the digest away.
    expect(await page.locator('.messages').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    await expect.poll(async () => Math.abs((await digestTop()) - 16)).toBeLessThanOrEqual(1);
    await expect(toEnd).toBeVisible();
    // The reader reads on: the list stays where they are, and the button takes them to the review's end.
    await toEnd.tap();
    await expect
      .poll(() => page.locator('.messages').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThanOrEqual(1);

    // The chat opens there too, and stopping there reads the round: kept as read only up to the question, the chat
    // says what came since as it opens, lands at the digest, and opened again has nothing more to say.
    const question = (await settled(relay, id)).messages.find((m) => m.author.kind === 'user')!.id;
    await page.evaluate(
      ([conv, msg]) => localStorage.setItem('relay:readUpTo', JSON.stringify({ [conv!]: { id: msg, at: Date.now() } })),
      [id, question],
    );
    await page.reload();
    await expect(digest(page)).toBeVisible();
    await expect(page.locator('.revisit-text')).toBeVisible();
    await expect.poll(async () => Math.abs((await digestTop()) - 16)).toBeLessThanOrEqual(1);
    await page.reload();
    await expect(digest(page)).toBeVisible();
    await expect.poll(async () => Math.abs((await digestTop()) - 16)).toBeLessThanOrEqual(1);
    await expect(page.locator('.revisit-text')).toHaveCount(0);
  });
  test('the same card reviewed again from its button stops the list at the digest again, once its review is written', async ({
    browserName,
    page,
    relay,
  }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
    // Two members' turns, then the review asked for again.
    test.setTimeout(TURN_MS * 3);
    const stop = await skippingDecisionModel(relay);
    try {
      const id = await openTeamChat(
        page,
        relay,
        [
          { name: 'Claude', provider: 'claude' },
          { name: 'Second', provider: 'claude' },
        ],
        { leadReview: true },
      );
      await composer(page).fill('Report');
      await page.getByRole('button', { name: 'Send' }).tap();
      const card = reviewCards(page).last();
      const anyway = card.getByRole('button', { name: 'Review anyway' });
      await expect(anyway).toBeVisible({ timeout: TURN_MS });
      await settled(relay, id, TURN_MS);
      const cardId = await card.getAttribute('id');
      await anyway.tap();
      await expect(card).toContainText('The fake lead agent read 2 replies.', { timeout: TURN_MS });
      await settled(relay, id, TURN_MS);
      await expect(card).toHaveAttribute('id', cardId!);
      // The review written on the same card is taller than the screen with the digest: the list stops at the
      // digest's top again rather than following to the card's end.
      expect(await page.locator('.messages').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
      const digestTop = () =>
        page.evaluate(() => {
          const list = document.querySelector('.messages')!;
          return Math.round(document.querySelector('.focus-digest')!.getBoundingClientRect().top - list.getBoundingClientRect().top);
        });
      await expect.poll(async () => Math.abs((await digestTop()) - 16)).toBeLessThanOrEqual(1);
    } finally {
      await stop();
    }
  });
});

test.describe('shared page focus folding on touch phones (zh-TW & dark 320px)', () => {
  const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  test.use({ viewport: { width: 390, height: 844 }, userAgent, deviceScaleFactor, isMobile, hasTouch, lang: 'zh-TW' });
  test.use({ serverEnv: { RELAY_FOCUS_READING: 'on' } });

  test('folds member answers by default in zh-TW on touch phones with >=44px target, zero overflow, and expands on tap', async ({
    browserName,
    page,
    relay,
  }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
    const captureDir = process.env.E2E_CAPTURE_DIR;
    const snap = async (p: Page, name: string) => {
      if (!captureDir) return;
      mkdirSync(captureDir, { recursive: true });
      await p.screenshot({ path: join(captureDir, name), fullPage: false });
    };

    const id = await openTeamChat(
      page,
      relay,
      [
        { name: '架構師', provider: 'claude' },
        { name: '審查員', provider: 'claude' },
      ],
      {},
      '系統架構評估',
    );
    await composer(page).fill('請分析方案優缺點 e2e:tool e2e:long');
    await page.getByRole('button', { name: '送出', exact: true }).tap();
    await finishedReply(page, '審查員');
    await settled(relay, id);

    // Live chat shows the round digest WITH the no-review Team settings hint and Listen / Spoken briefing actions.
    await expect(digest(page).locator('.focus-hint')).toContainText('這一輪沒有首席成員審閱');
    await expect(digest(page).getByRole('button', { name: '聽重點' })).toBeVisible();
    await expect(digest(page).getByRole('button', { name: '語音簡報' })).toBeVisible();

    await page.getByRole('button', { name: '更多', exact: true }).tap();
    await page.locator('.chat-head-actions').getByRole('button', { name: '分享', exact: true }).tap();
    const dialog = page.getByRole('dialog', { name: '把這段對話分享出去' });
    await dialog.getByRole('button', { name: '建立分享連結' }).tap();
    const link = dialog.getByRole('textbox', { name: '公開連結' });
    await expect(link).toHaveValue(/^https:\/\/share\.harnessrelay\.app\//);
    const gistId = (await link.inputValue()).split('/').pop()!;

    const shared = await openShared(page.context(), fakeGithub(relay), shareViewerUrl(FAKE_OWNER, gistId));
    const firstReply = shared.frame.locator('.msg-agent').first();
    const summary = firstReply.locator('details.share-focus-fold > summary');
    await expect(summary).toContainText('顯示完整回覆', { useInnerText: true });
    expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await firstReply.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(200);
    // Shared page includes 本輪重點 WITHOUT the no-review Team settings hint or top-right 聽重點 / 語音簡報 buttons.
    const sharedDigest = shared.frame.locator('.focus-digest');
    await expect(sharedDigest).toBeVisible();
    await expect(sharedDigest).toContainText('本輪重點');
    await expect(sharedDigest).toContainText('各成員重點');
    await expect(sharedDigest.locator('a.focus-line')).toHaveCount(2);
    await expect(sharedDigest.locator('a.focus-line').first()).toContainText('@架構師');
    await expect(sharedDigest.locator('a.focus-line').last()).toContainText('@審查員');
    await expect(sharedDigest).not.toContainText('這一輪沒有首席成員審閱');
    await expect(sharedDigest).not.toContainText('聽重點');
    await expect(sharedDigest).not.toContainText('語音簡報');
    await expect(sharedDigest.locator('.focus-hint')).toHaveCount(0);
    await expect(sharedDigest.locator('.focus-digest-actions')).toHaveCount(0);
    await expect(sharedDigest.locator('button')).toHaveCount(0);
    expect((await sharedDigest.locator('a.focus-line').first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // Zero horizontal overflow on 390px zh-TW touch phone.
    expect(await shared.frame.locator(':root').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await sharedDigest.scrollIntoViewIfNeeded();
    await snap(shared.page, '03-share-digest-mobile-390-zh-TW-light.png');

    // Tap a member line in the digest to jump to its reply, then tap to expand details.
    await sharedDigest.locator('a.focus-line').first().tap();
    await expect(firstReply).toBeInViewport();
    await summary.tap();
    await expect(summary).toContainText('只看重點', { useInnerText: true });
    expect(await firstReply.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(600);
    expect(await shared.frame.locator(':root').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    // Tap again to fold back, then check 320px dark mode + 768px tablet + 1280px desktop.
    await summary.tap();
    await expect(summary).toContainText('顯示完整回覆', { useInnerText: true });
    await shared.page.emulateMedia({ colorScheme: 'dark' });
    await shared.page.setViewportSize({ width: 320, height: 640 });
    expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await sharedDigest.locator('a.focus-line').first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await shared.frame.locator(':root').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await sharedDigest.scrollIntoViewIfNeeded();
    await snap(shared.page, '04-share-digest-mobile-320-zh-TW-dark.png');

    await shared.page.setViewportSize({ width: 768, height: 1024 });
    expect(await shared.frame.locator(':root').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await sharedDigest.scrollIntoViewIfNeeded();
    await snap(shared.page, '05-share-digest-tablet-768-zh-TW-dark.png');

    await shared.page.setViewportSize({ width: 1280, height: 800 });
    await sharedDigest.scrollIntoViewIfNeeded();
    await snap(shared.page, '06-share-digest-desktop-1280-zh-TW-dark.png');
    await shared.page.close();
  });
});
