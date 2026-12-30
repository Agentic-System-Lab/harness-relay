import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../fixtures';
import {
  TURN_MS,
  composer,
  inLineTolerance,
  linesOverBoxRoom,
  composerRowOffset,
  finishedReply,
  openTeamChat,
  replies,
  send,
  settled,
} from '../support/app';
import { chatWith, CLIS, eachCli, withClis } from '../support/clis';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

test.describe('how members take turns', () => {
  test('an agent that asks the user waits for the answer, then answers with it', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Pick a way e2e:ask');
    const asked = await finishedReply(page, 'Claude');
    await expect(asked).toContainText('Which option do you prefer, A or B?');
    await expect(asked).not.toContainText('[ASK_USER]');
    await expect(asked.locator('.ask-card')).toContainText('Waiting for your answer');
    await expect(composer(page)).toHaveAttribute('placeholder', 'Answer @Claude…');
    await expect(page.locator('.conv-item.active .conv-status')).toHaveText('Answer needed');

    await send(page, 'Option B');
    await expect(replies(page, 'Claude')).toHaveCount(2);
    await expect(await finishedReply(page, 'Claude')).toContainText('Thanks, Claude got your answer: “Option B”.');
    await expect(page.locator('.ask-card')).toHaveCount(0);
  });

  test('a question can be skipped, and the rest of the team goes on', async ({ page, relay }) => {
    await openTeamChat(page, relay, [
      { name: 'Claude', provider: 'claude' },
      { name: 'Grok', provider: 'grok' },
    ]);
    await send(page, 'Decide something e2e:ask@claude');
    const asked = await finishedReply(page, 'Claude');
    await asked.getByRole('button', { name: 'Skip, let the team go on' }).click();
    await expect(await finishedReply(page, 'Grok')).toContainText('You said: “Decide something”.');
  });

  test('relay mode: a member hands the floor to the teammate it mentions', async ({ page, relay }) => {
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Lead', provider: 'claude' },
        { name: 'Builder', provider: 'codex' },
      ],
      { mode: 'relay' },
    );
    await expect(composer(page)).toHaveAttribute('placeholder', /@Lead answers first/);
    await send(page, 'Plan and build it e2e:handoff=Builder');
    const lead = await finishedReply(page, 'Lead');
    await expect(lead).toContainText('@Builder, over to you.');
    await expect(lead.locator('.mention', { hasText: '@Builder' })).toBeVisible();
    await expect(await finishedReply(page, 'Builder')).toContainText('Hello from Builder (OpenAI Codex)');
    // The floor came back to the user: once the run is over, nobody else spoke.
    await settled(relay, id);
    await expect(page.locator('.msg-agent')).toHaveCount(2);
  });

  test('a message that @mentions a member is answered by that member only', async ({ page, relay }) => {
    await openTeamChat(page, relay, [
      { name: 'Claude', provider: 'claude' },
      { name: 'Codex', provider: 'codex' },
      { name: 'Grok', provider: 'grok' },
    ]);
    await send(page, '@Grok what do you think?');
    await expect(await finishedReply(page, 'Grok')).toContainText('You said: “@Grok what do you think?”.');
    await expect(page.locator('.msg-agent')).toHaveCount(1);
  });

  test('a follow-up reaches the author of a finding, then whoever answered alone, with a reply action and a whole-team override', async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'QA', provider: 'claude' },
        { name: 'Dev', provider: 'codex' },
      ],
      { mode: 'roundtable' },
    );
    await send(page, 'Check the release e2e:env=LOGIN_TIMEOUT@claude');
    await finishedReply(page, 'Dev');
    await settled(relay, id);
    // Both answered: the team answers next, unless the words point back to one of them.
    await expect(page.getByRole('status').filter({ hasText: 'The whole team answers next' })).toBeVisible();
    const why = 'What caused LOGIN_TIMEOUT?';
    await composer(page).fill(why);
    await expect(page.getByRole('status').filter({ hasText: '@QA answers next' })).toBeVisible();
    await send(page, why);
    await expect(replies(page, 'QA')).toHaveCount(2);
    await settled(relay, id);
    await expect(replies(page, 'Dev')).toHaveCount(1);
    await expect(page.locator('.msg-user').last()).toContainText('Answered by @QA');
    const followUp = replies(page, 'Dev').first().getByRole('button', { name: 'Ask @Dev a follow-up question', exact: true });
    await expect(followUp).toHaveAttribute('title', 'Ask @Dev a follow-up question');
    // QA answered alone: QA answers next, until another reply is picked.
    await expect(page.getByRole('status').filter({ hasText: '@QA answers next' })).toBeVisible();
    // An icon like the reply's other actions, its words in its title and for a screen reader only.
    await expect(followUp).toHaveClass(/icon-action/);
    await expect(followUp).toHaveText('');
    await expect(followUp.locator('svg[aria-hidden="true"]')).toBeVisible();
    await followUp.focus();
    await followUp.press('Enter');
    // Clicking a reply's follow-up button now opens a private side follow-up panel instead of routing the main composer.
    const sidePanel = page.getByRole('region', { name: 'Follow up with @Dev' });
    await expect(sidePanel).toBeVisible();
    await sidePanel.getByRole('button', { name: 'Close' }).click();
    await expect(sidePanel).toBeHidden();
    // QA answered alone: the next main-chat message goes to QA without asking, the whole team only when asked:
    // in the words themselves too ("everyone", a new task), or with "Ask the whole team".
    await expect(page.getByRole('status').filter({ hasText: '@QA answers next' })).toBeVisible();
    await composer(page).fill('Everyone, what do you think?');
    await expect(page.getByRole('status').filter({ hasText: 'The whole team answers next' })).toBeVisible();
    await composer(page).fill('What do you think?');
    await expect(page.getByRole('status').filter({ hasText: '@QA answers next' })).toBeVisible();
    await page.getByRole('button', { name: 'Ask the whole team' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'The whole team answers next' })).toBeVisible();
    // The draft stays, and QA is one click away again.
    await expect(composer(page)).toHaveValue('What do you think?');
    await expect(page.getByRole('button', { name: 'Ask @QA instead' })).toBeVisible();
    await send(page, 'What do you think?');
    await expect(replies(page, 'Dev')).toHaveCount(2);
    await settled(relay, id);
    await expect(replies(page, 'QA')).toHaveCount(3);
  });

  test('in a later round, members with nothing to add pass, and the round ends early', async ({ page, relay }) => {
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Claude', provider: 'claude' },
        { name: 'Codex', provider: 'codex' },
      ],
      { rounds: 3 },
    );
    await send(page, 'Discuss');
    await expect(page.locator('.msg-agent.passed')).toHaveCount(2);
    await expect(page.locator('.msg-agent.passed').first()).toContainText('Nothing to add (PASS)');
    // Round 1 both spoke, round 2 both passed, and once the run is over, there was no third round.
    await settled(relay, id);
    await expect(page.locator('.msg-agent')).toHaveCount(4);
  });

  test("a message whose sending began before the user's Stop is not sent: it stays in the box, to send again", async ({ page, relay }) => {
    await chatWith(page, relay, CLIS[0]!);
    await send(page, 'Take your time e2e:slow');
    const reply = replies(page, CLIS[0]!.name).last();
    await expect(reply.locator('.live-tag')).toBeVisible();
    // Its sending held back a moment (the request's digest, the browser's last wait before it leaves).
    await page.evaluate(() => {
      const subtle = crypto.subtle;
      const digest = subtle.digest.bind(subtle);
      const w = window as unknown as { releaseSend?: () => void };
      subtle.digest = ((...args: Parameters<SubtleCrypto['digest']>) =>
        new Promise<ArrayBuffer>((resolve) => (w.releaseSend = () => resolve(digest(...args))))) as SubtleCrypto['digest'];
    });
    await composer(page).fill('Sent before the Stop');
    await composer(page).press('Enter');
    await page.waitForFunction(() => typeof (window as unknown as { releaseSend?: () => void }).releaseSend === 'function');
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(reply).toContainText('(stopped)');
    await page.evaluate(() => (window as unknown as { releaseSend: () => void }).releaseSend());
    await expect(page.getByText('You pressed Stop after this: do it again to go on')).toBeVisible();
    await expect(composer(page)).toHaveValue('Sent before the Stop');
    await expect(page.locator('.msg-user').filter({ hasText: 'Sent before the Stop' })).toHaveCount(0);
    // Sent again, after the Stop (its digest no longer held): it goes.
    await page.evaluate(() => {
      delete (crypto.subtle as unknown as { digest?: unknown }).digest;
    });
    await composer(page).press('Enter');
    await expect(page.locator('.msg-user').filter({ hasText: 'Sent before the Stop' })).toBeVisible();
    await expect(composer(page)).toHaveValue('');
  });

  eachCli(CLIS, (cli) => {
    test(`${cli.provider}: a reply can be stopped`, async ({ page, relay }) => {
      await chatWith(page, relay, cli);
      await send(page, 'Take your time e2e:slow');
      const reply = replies(page, cli.name).last();
      await expect(reply.locator('.live-tag')).toBeVisible();
      await expect(reply).toContainText('You said');
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(reply).toContainText('(stopped)');
      await expect(reply.locator('.live-tag')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
    });

    test(`${cli.provider}: an error inside the CLI's protocol is shown on the reply`, async ({ page, relay }) => {
      await chatWith(page, relay, cli);
      await send(page, 'Go e2e:error');
      // Waited for as long as a reply (on Windows the open agents run with full access, so the turn
      // first snapshots the working directory, many git processes there).
      const failed = await finishedReply(page, cli.name);
      await expect(failed.locator('.msg-error')).toContainText(`fake ${cli.provider}: the model returned an error (e2e:error)`);
    });

    test(`${cli.provider}: a member's next turn resumes its own session`, async ({ page, relay }) => {
      const id = await chatWith(page, relay, cli);
      await send(page, 'First');
      await expect(await finishedReply(page, cli.name)).toContainText('You said: “First”.');
      await send(page, 'Second');
      await expect(replies(page, cli.name)).toHaveCount(2);
      await expect(await finishedReply(page, cli.name)).toContainText('You said: “Second”.');
      const conv = await settled(relay, id);
      // The fakes keep their sessions and refuse to resume one they never started, as the real CLIs do.
      const sessions = () => relay.fakeLog().filter((e) => e.cli === cli.provider && e.session);
      await expect.poll(() => sessions().map((e) => e.resumed)).toEqual([false, true]);
      expect(sessions()[1]!.session).toBe(sessions()[0]!.session);
      // Each reply shows its own turn's cost and tokens, though a CLI may report the session's so far
      // (every run of a fake uses the same).
      const usage = conv.messages
        .filter((m) => m.author.kind === 'agent')
        .map((m) => ({ cost: m.meta?.costUsd, input: m.meta?.inputTokens, output: m.meta?.outputTokens }));
      expect(usage).toHaveLength(2);
      expect(usage[1]).toEqual(usage[0]);
      if (cli.provider === 'claude') expect(usage[1]).toEqual({ cost: 0.0012, input: 120, output: 40 });
    });
  });

  test('a member whose CLI lost its session starts a new one with the chat so far', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Remember this');
    await finishedReply(page, 'Claude');
    await settled(relay, id);
    // Gone from Claude Code's own folder, as when its sessions were cleared.
    rmSync(join(relay.home, '.claude', 'e2e-sessions'), { recursive: true, force: true });

    await send(page, 'And this');
    await expect(replies(page, 'Claude')).toHaveCount(2);
    await expect(await finishedReply(page, 'Claude')).toContainText('You said: “And this”.');
    const last = relay
      .fakeLog()
      .filter((e) => e.cli === 'claude' && e.prompt)
      .pop()!;
    // The new session got the whole chat, the first message too.
    expect(last.prompt).toContain('Here is the group chat so far:');
    expect(last.prompt).toContain('Remember this');
  });

  eachCli(CLIS, (cli) => {
    test(`${cli.provider}: a failed reply shows the CLI's error, and Retry answers again`, async ({ page, relay }) => {
      await chatWith(page, relay, cli);
      await send(page, 'Try this e2e:flaky');
      // As long as a reply, as above.
      const failed = await finishedReply(page, cli.name);
      await expect(failed.locator('.msg-error')).toContainText(`fake ${cli.provider}: failing this once (e2e:flaky)`);

      await failed.getByRole('button', { name: 'Retry' }).click();
      const again = await finishedReply(page, cli.name);
      await expect(again).toContainText('You said: “Try this”.');
      await expect(page.locator('.msg-error')).toHaveCount(0);
    });
  });

  test('a message sent while the team replies waits, then reaches the next member', async ({ page, relay }) => {
    await openTeamChat(page, relay, [
      { name: 'Claude', provider: 'claude' },
      { name: 'Grok', provider: 'grok' },
    ]);
    await send(page, 'Go slowly e2e:slow=5@claude');
    await expect(replies(page, 'Claude').last().locator('.live-tag')).toBeVisible();

    await composer(page).fill('Also look at the tests');
    await composer(page).press('Enter');
    await expect(page.getByRole('region', { name: 'Messages waiting to be delivered' }).or(page.locator('.queue-tray'))).toContainText(
      'Also look at the tests',
    );

    // Delivered before Grok's turn: Grok answers it.
    await expect(await finishedReply(page, 'Grok')).toContainText('You said: “Also look at the tests”.', { timeout: 30_000 });
  });
});

test("the message box's text sits in the middle of the buttons beside it: empty, typed and while the team works", async ({
  page,
  relay,
}) => {
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  await send(page, 'Hi');
  await finishedReply(page, 'Claude');
  // Empty: the placeholder beside Let the team continue; typed: the text beside Send.
  expect(await composerRowOffset(page)).toBeLessThanOrEqual(1);
  await composer(page).fill('A follow-up question');
  expect(await composerRowOffset(page)).toBeLessThanOrEqual(1);
  await composer(page).fill('');
  // While the team works: Stop (bordered) as tall as the rest.
  await send(page, 'Go slowly e2e:slow=8');
  await expect(replies(page, 'Claude').last().locator('.live-tag')).toBeVisible();
  expect(await composerRowOffset(page)).toBeLessThanOrEqual(1);
});

for (const touch of [false, true])
  test.describe(touch ? 'by touch' : 'with a mouse', () => {
    test.use(touch ? { hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } } : {});
    test(`the line over the message box is as tall with the still-working line as with the decision reminder (${touch ? 'touch' : 'mouse'})`, async ({
      page,
      relay,
    }) => {
      await page.clock.install();
      await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
      const go = async (text: string) => {
        await composer(page).fill(text);
        await page.locator('.composer .send').click();
      };
      // From the status row to the box: the line between them, whichever it is.
      const gap = () =>
        page.evaluate(
          () =>
            document.querySelector('.composer')!.getBoundingClientRect().top -
            document.querySelector('.team-status')!.getBoundingClientRect().bottom,
        );
      await go('Take your time e2e:slow=40');
      await expect(page.locator('.team-status')).toBeVisible();
      await page.clock.fastForward(11_000);
      await expect(page.locator('.still-working')).toBeVisible();
      const working = await gap();
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 20_000 });
      await go('Print a line e2e:approve e2e:slow=40');
      await expect(page.locator('.approval-card').first()).toBeVisible({ timeout: 20_000 });
      await composer(page).blur();
      await expect(page.locator('.decision-reminder')).toBeVisible();
      expect(Math.abs((await gap()) - working)).toBeLessThanOrEqual(1);
    });
  });

test('a reply picked, or the whole team, does not outlive a run started another way (Retry): no line about it while the run goes', async ({
  page,
  relay,
}) => {
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  // A reply of three seconds, its retry too: long enough for the line to be seen gone while the run goes,
  // which a reply at once ended before a busy runner looked (macOS CI).
  await send(page, 'Hi e2e:slow=3');
  const reply = await finishedReply(page, 'Claude');
  const route = page.locator('.composer-context .follow-up-route');
  await expect(route).toContainText('@Claude answers next');
  await route.getByRole('button', { name: 'Ask the whole team' }).click();
  await expect(route).toContainText('The whole team answers next');
  // Retried from the reply, not sent from the box: the choice was for before this run.
  await reply.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(route).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: TURN_MS });
  await expect(route).toContainText('@Claude answers next');
});

test('the lines over the message box run down to it, their words in the middle from the top edge of a line to the box, with a mouse', async ({
  page,
  relay,
}) => {
  await page.clock.install();
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  // A reply long enough that the messages reach the lines.
  await send(page, 'Tell me everything e2e:long');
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
  // The team at work, then still working after ten seconds: its two lines as close.
  await send(page, 'Take your time e2e:slow=40');
  await expect(page.locator('.team-status')).toBeVisible();
  await page.clock.fastForward(11_000);
  await expect(page.locator('.still-working')).toBeVisible();
  await close('still working');
});

test.describe("a member that ran out of its plan's usage", () => {
  // Its usage says the plan is used up, and when it resets (in five hours).
  test.use({ serverEnv: { E2E_EXHAUSTED_CLIS: 'claude' } });

  test('says it answers again once the limit resets while the team goes on, and Cancel calls it off; on a phone too', async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(page, relay, [
      { name: 'Claude', provider: 'claude' },
      { name: 'Codex', provider: 'codex' },
    ]);
    await send(page, 'Compare the vendors e2e:usagelimit@claude');
    // The rest of the team went on: Codex answered, and the run is over.
    await expect(await finishedReply(page, 'Codex')).toContainText('Compare the vendors');
    await settled(relay, id);
    const failed = replies(page, 'Claude').last();
    await expect(failed.locator('.msg-error')).toContainText('usage limit');
    const line = failed.locator('.limit-retry');
    await expect(line).toContainText('@Claude answers again by itself at ');
    await expect(line).toContainText(", once the plan's limit has reset.");
    const cancel = line.getByRole('button', { name: "Cancel @Claude's answer once the limit resets" });
    await expect(cancel).toHaveText('Cancel');

    // At 320 the button goes under the sentence, from the same left edge, and nothing is wider than the reply.
    await page.setViewportSize({ width: 320, height: 640 });
    await line.scrollIntoViewIfNeeded();
    const [text, button, reply] = await Promise.all([line.locator('.muted').boundingBox(), cancel.boundingBox(), failed.boundingBox()]);
    expect(button!.y).toBeGreaterThanOrEqual(text!.y + text!.height - 1);
    expect(Math.abs(button!.x - text!.x)).toBeLessThan(1);
    expect(text!.x + text!.width).toBeLessThanOrEqual(reply!.x + reply!.width + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // Wide, it stays beside the sentence.
    await page.setViewportSize({ width: 1280, height: 800 });
    const [wideText, wideButton] = await Promise.all([line.locator('.muted').boundingBox(), cancel.boundingBox()]);
    expect(wideButton!.x).toBeGreaterThan(wideText!.x + wideText!.width - 1);

    // Cancel: the line goes, and stays gone once the page loads again.
    await cancel.click();
    await expect(line).toHaveCount(0);
    await page.reload();
    await expect(replies(page, 'Claude').last().locator('.msg-error')).toBeVisible();
    await expect(page.locator('.limit-retry')).toHaveCount(0);
  });
});

test.describe('the team status row', () => {
  test('a member that failed stays in it after the run, with Retry, which asks it again', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Go e2e:error');
    const failed = await finishedReply(page, 'Claude');
    await expect(failed.locator('.msg-error')).toBeVisible();
    const row = page.getByRole('list', { name: 'Team progress' });
    await expect(row.locator('.member-state.error')).toContainText("Couldn't finish.");
    // The avatar's letter in the middle of its circle (the row's own line-height once put it low).
    const offset = await row
      .locator('.avatar')
      .first()
      .evaluate((avatar) => {
        const range = document.createRange();
        range.selectNodeContents(avatar);
        const [text, circle] = [range.getBoundingClientRect(), avatar.getBoundingClientRect()];
        return Math.abs(text.top + text.height / 2 - (circle.top + circle.height / 2));
      });
    expect(offset).toBeLessThan(1);
    const prompts = () => relay.fakeLog().filter((e) => e.cli === 'claude' && e.prompt).length;
    expect(prompts()).toBe(1);
    await row.getByRole('button', { name: 'Retry' }).click();
    await expect.poll(prompts).toBe(2);
  });

  test('after ten seconds of work, a line says the user can do something else meanwhile; the box stays usable', async ({ page, relay }) => {
    await page.clock.install();
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Take your time e2e:slow=30');
    const reply = replies(page, 'Claude').last();
    await expect(reply.locator('.live-tag')).toBeVisible();
    const line = page.locator('.still-working');
    await expect(line).toHaveCount(0);
    await page.clock.fastForward(11_000);
    await expect(line).toHaveText('Still working on it. You can do something else meanwhile.');
    await composer(page).fill('A thought for later');
    await expect(composer(page)).toHaveValue('A thought for later');
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(line).toHaveCount(0);
  });
});
