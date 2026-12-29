import type { Locator } from '@playwright/test';
import { PROVIDERS } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import {
  chooseChatAction,
  confirmTeam,
  DESIGN_MS,
  finishedReply,
  heightWithoutAddCard,
  openTeamChat,
  proposedTeam,
  replies,
  reviewCards,
  send,
  sendToTeam,
  settled,
  startChat,
  unfoldPlan,
} from '../support/app';
import { withClis } from '../support/clis';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

test.describe("changing a chat's team", () => {
  test('the lead agent changes the team when asked, and the new member answers once it is saved', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await expect(page.getByRole('heading', { name: 'The team is ready' })).toBeVisible();
    await chooseChatAction(page, 'Team settings');
    const drawer = page.getByRole('dialog', { name: 'Team settings' });
    await drawer.getByRole('textbox', { name: 'Ask the lead member' }).fill('Add a second opinion e2e:add=grok e2e:slowrevise=2');
    await drawer.getByRole('button', { name: 'Ask the lead member' }).click();
    // While the lead agent works, the app's loader (the Logo turning) leads what it says: inline in
    // the line, 14px, centred on the text that follows it.
    const working = drawer.getByRole('status').filter({ hasText: 'is changing the team' });
    await expect(working.locator('.logo-spinner')).toBeVisible();
    const place = await working.evaluate((s) => {
      const spin = s.querySelector('.logo-spinner')!.getBoundingClientRect();
      const words = [...s.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.includes('is changing the team'))!;
      const range = document.createRange();
      range.selectNodeContents(words);
      const text = range.getBoundingClientRect();
      return {
        width: spin.width,
        height: spin.height,
        after: text.left - spin.right,
        offCentre: Math.abs((spin.top + spin.bottom) / 2 - (text.top + text.bottom) / 2),
      };
    });
    expect(place.width).toBeCloseTo(14, 0);
    expect(place.height).toBeCloseTo(14, 0);
    expect(place.after).toBeGreaterThan(0);
    expect(place.offCentre).toBeLessThan(3);
    await expect(drawer).toContainText('added @Grok (xAI Grok)');
    await expect(working).toHaveCount(0);
    await expect(drawer).toContainText('The team below is changed. Review it, then press Save to use it.');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer).toBeHidden();
    // The lead agent got the team and the request.
    expect(
      relay.fakeLog().some((e) => e.prompt?.includes('<request>\nAdd a second opinion e2e:add=grok e2e:slowrevise=2\n</request>')),
    ).toBe(true);

    await send(page, 'What do you both think?');
    await expect(await finishedReply(page, 'Claude')).toContainText('You said: “What do you both think?”.');
    await expect(await finishedReply(page, 'Grok')).toContainText('You said: “What do you both think?”.');
    const conv = await settled(relay, id);
    expect(conv.agents.map((a) => `${a.name}/${a.provider}`)).toEqual(['Claude/claude', 'Grok/grok']);
  });

  test("when the lead agent's answer cannot be read, a template stands in", async ({ page }) => {
    await startChat(page, 'Pick something e2e:badplan e2e:slow=2@claude');
    const card = await proposedTeam(page);
    await expect(card).toContainText('Default team for this task · General-question panel');
    await expect(card.getByText(/was unavailable for this design/)).toHaveCount(0);
    await expect(card.getByText('Once you confirm this team, it answers your question.')).toBeVisible();
    const raw = card.locator('.plan-diagnostic pre');
    await expect(raw).toBeHidden();
    await card.getByText('Technical details', { exact: true }).click();
    await expect(raw).toContainText('I would rather not choose a team for this one.');
    await card.getByRole('button', { name: 'Confirm team' }).click();
    const usedCard = page.locator('.plan-card.fallback');
    await expect(usedCard.getByRole('status')).toHaveText('The team is working on your request. Its replies appear below.');
    for (const name of ['Analyst', 'Critic', 'Synthesizer'])
      await expect(await finishedReply(page, name)).toContainText('You said: “Pick something”.');
    await expect(usedCard.getByRole('status')).toHaveText('You can ask a follow-up question.');
    await send(page, 'One more');
    await expect(usedCard.locator('.plan-next')).toHaveCount(0);
  });

  test('a team proposed for a new question can be declined, and the current team answers', async ({ page }) => {
    await startChat(page, 'First');
    await confirmTeam(page);
    await finishedReply(page, 'Claude');
    // Claude answered alone: a new team (and its design) only when the whole team is asked.
    await sendToTeam(page, 'Second e2e:team=codex');
    const card = await proposedTeam(page);
    await expect(card).toContainText('@Codex');
    await card.getByRole('button', { name: 'No, keep the current team' }).click();
    await expect(page.locator('.plan-card').last()).toContainText('Not used; the current team answered');
    await expect(replies(page, 'Claude')).toHaveCount(2);
    await expect(await finishedReply(page, 'Claude')).toContainText('You said: “Second”.');
    await expect(replies(page, 'Codex')).toHaveCount(0);
  });

  test("the team design card's Adjust team waits while agents are at work (the team answering, the lead agent reviewing), and once the team is adjusted the card shows it", async ({
    page,
    relay,
  }) => {
    const id = await startChat(page, 'Take your time e2e:slow=4 e2e:slowreview', { autoConfirm: true, leadReview: true });
    // The design's card (a review card is one too).
    const card = page.locator('.plan-card:not(.review-card)').last();
    // Used at once: as its team answers it folds into one line (the answer gets the room); View team opens it.
    await expect(card).toHaveText(/Answer(ing|ed): @Claude/, { timeout: DESIGN_MS });
    await unfoldPlan(page, card);
    await expect(card).toContainText('Used without asking');
    const adjust = card.getByRole('button', { name: 'Adjust team' });
    // The team answers: nothing it could save, so nothing to open.
    await expect(adjust).toBeDisabled();
    await expect(adjust).toHaveAttribute('title', 'The team cannot be adjusted while members are at work: adjust it once they finish.');
    await finishedReply(page, 'Claude');
    // Nor while the lead agent reviews the replies (stopped here, not waited for).
    await expect(reviewCards(page).last()).toContainText("is reviewing the team's replies");
    await expect(adjust).toBeDisabled();
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(reviewCards(page).last()).toContainText('The review was stopped');
    await settled(relay, id);
    await expect(adjust).toBeEnabled();
    await expect(adjust).not.toHaveAttribute('title');

    await adjust.click();
    const drawer = page.getByRole('dialog', { name: 'Team settings' });
    await drawer.getByRole('textbox', { name: 'Member name' }).fill('Ada');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer).toBeHidden();
    // The card names the team the chat has now, and says the user adjusted it.
    await expect(card.locator('.plan-members strong')).toHaveText(['@Ada']);
    await expect(card).toContainText('You adjusted this team');
    const conv = await settled(relay, id);
    expect(conv.messages.find((m) => m.plan)!.plan).toMatchObject({ agents: [{ name: 'Ada' }], adjustedAt: expect.any(Number) });
    // And after a reload, from what the server keeps (folded again: opened, it shows it).
    await page.reload();
    await unfoldPlan(page);
    await expect(page.locator('.plan-card:not(.review-card)').last().locator('.plan-members strong')).toHaveText(['@Ada']);
  });

  test('the add card is as tall as the members beside it with a shadow while more CLIs are below, lists every CLI on a row of its own, and one tall card stretches only its row', async ({
    page,
    relay,
  }) => {
    // Tall enough to show the whole card above the drawer's buttons.
    await page.setViewportSize({ width: 1280, height: 1300 });
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await chooseChatAction(page, 'Team settings');
    const drawer = page.getByRole('dialog', { name: 'Team settings' });
    const members = drawer.locator('.agent-card:not(.add-card)');
    const add = drawer.locator('.add-card');
    const height = async (card: Locator) => (await card.boundingBox())!.height;
    // A group named by its heading: a list that scrolls may take the focus itself.
    const list = drawer.getByRole('group', { name: 'Add member' });
    const scrolls = () => list.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
    /** The shadow along the list's bottom edge, which says that more CLIs are below. */
    const shadow = () => list.evaluate((el) => getComputedStyle(el, '::after').opacity);
    // Only where the browser has scroll-driven animations (Chromium, Safari); elsewhere there is none.
    const timelines = await page.evaluate(() => CSS.supports('animation-timeline: scroll()'));
    await expect(members).toHaveCount(1);
    // The drawer has two columns here.
    expect(await drawer.locator('.agent-grid').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2);
    await expect(add.getByRole('button', { name: /^＋ / })).toHaveCount(PROVIDERS.length);

    // Beside a member: the member keeps its own height (not that of a button for every CLI), and the list scrolls.
    const first = await heightWithoutAddCard(page, members.first());
    expect(Math.abs(first.shown - first.hidden)).toBeLessThanOrEqual(1);
    expect(await scrolls()).toBe(true);
    // The shadow shows while more are below, and is gone once the list is scrolled to its end.
    if (timelines) {
      await expect.poll(shadow).toBe('1');
      // On screen, along the list's bottom edge: that strip looks different without it.
      const box = (await list.boundingBox())!;
      const strip = () => page.screenshot({ clip: { x: box.x, y: box.y + box.height - 12, width: box.width, height: 12 } });
      const shown = await strip();
      const off = await page.addStyleTag({ content: '.add-card-list::after { display: none !important; }' });
      expect(Buffer.compare(shown, await strip())).not.toBe(0);
      await off.evaluate((style) => (style as Element).remove());
      // Not motion, so it stays with reduced motion (every animation is off there).
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect.poll(shadow).toBe('1');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      // Each button that takes the focus, in order as Tab moves it (WebKit's Tab skips buttons on a
      // Mac, as Safari does by default), stops above the shadow, but where the list has reached its end.
      const buttons = list.getByRole('button');
      for (let i = 0; i < PROVIDERS.length; i++) {
        await buttons.nth(i).focus();
        const { above, end } = await list.evaluate((el) => ({
          above: el.getBoundingClientRect().bottom - document.activeElement!.getBoundingClientRect().bottom,
          end: el.scrollTop >= el.scrollHeight - el.clientHeight - 1,
        }));
        if (!end) expect(above).toBeGreaterThanOrEqual(14);
      }
      await list.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      await expect.poll(shadow).toBe('0');
    }

    // Two members fill the first row: on a row of its own, every CLI is listed without scrolling.
    await add.getByRole('button', { name: '＋ OpenAI Codex' }).click();
    await expect(members).toHaveCount(2);
    expect(await scrolls()).toBe(false);
    if (timelines) await expect.poll(shadow).toBe('0');
    // Should the column count ever be wrong and the card take a height not given to it, it has a
    // floor: a short list that scrolls, never an empty box.
    const wrong = await page.addStyleTag({ content: '.add-card { contain: size !important; }' });
    expect(await height(add)).toBeGreaterThanOrEqual(280);
    expect(await scrolls()).toBe(true);
    await wrong.evaluate((el) => (el as Element).remove());

    // A third member: beside it again.
    await add.getByRole('button', { name: '＋ xAI Grok' }).click();
    await expect(members).toHaveCount(3);
    const third = await height(members.nth(2));
    const beside = await heightWithoutAddCard(page, members.nth(2));
    expect(Math.abs(beside.shown - beside.hidden)).toBeLessThanOrEqual(1);
    expect(await scrolls()).toBe(true);
    // A role box made taller (its corner dragged) stretches the first row, not the second.
    await members
      .first()
      .locator('textarea')
      .evaluate((el) => void ((el as HTMLElement).style.height = '500px'));
    expect(await height(members.first())).toBeGreaterThan(third + 200);
    expect(Math.abs((await height(members.nth(2))) - third)).toBeLessThanOrEqual(1);
    expect(Math.abs((await height(add)) - third)).toBeLessThanOrEqual(1);

    // Member file permission stays folded into a summary line (keeping the card short) until Change is clicked.
    const perm = members.first().locator('.agent-permission');
    await expect(perm).toContainText('Inherit conversation permission');
    await expect(perm.getByRole('combobox')).toHaveCount(0);
    await perm.getByRole('button', { name: 'Change', exact: true }).click();
    await perm.getByRole('combobox', { name: 'Member file permission' }).selectOption('read-only');
    await perm.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(perm.getByRole('combobox')).toHaveCount(0);
    await expect(perm).toContainText('Read-only');

    // Switching the conversation to Full access clears existing member caps, while still allowing a manual cap afterward.
    await page.getByRole('button', { name: 'Full access', exact: true }).click();
    await expect(perm).toContainText('Inherit conversation permission');
    await perm.getByRole('button', { name: 'Change', exact: true }).click();
    await perm.getByRole('combobox', { name: 'Member file permission' }).selectOption('read-only');
    await perm.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(perm).toContainText('Read-only');
  });
});
