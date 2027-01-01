import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import {
  askAndConfirm,
  awaitingPlan,
  chatId,
  composer,
  confirmTeam,
  DESIGN_MS,
  finishedReply,
  openTeamChat,
  proposedTeam,
  replies,
  send,
  sendToTeam,
  settled,
  startChat,
  TURN_MS,
  unfoldPlan,
} from '../support/app';
import { eachHalf, sharedPermission, teamOf, withClis } from '../support/clis';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

/** The most members the lead agent puts in a team it designs for a new question (`newTeamLimit` in src/server/planner.ts). */
const LEAD_TEAM_MAX = 5;

/** The animations of the team design card's mark: each one's name, element (its classes), timing, what it changes and its keyframes' transforms. */
const cardAnimations = (page: Page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => ((a.effect as KeyframeEffect).target as Element | null)?.closest('.plan-card .plan-logo'))
      .map((a) => {
        const effect = a.effect as KeyframeEffect;
        const timing = effect.getComputedTiming();
        const keyframes = effect.getKeyframes();
        const changed = new Set(keyframes.flatMap((k) => Object.keys(k)));
        for (const key of ['offset', 'computedOffset', 'easing', 'composite']) changed.delete(key);
        return {
          name: (a as CSSAnimation).animationName,
          on: (effect.target as Element).className,
          delay: Number(timing.delay),
          duration: Number(timing.duration),
          iterations: timing.iterations,
          playState: a.playState,
          changed: [...changed].sort(),
          // Each keyframe's turn in degrees (`rotate(0deg)`, or `rotate(0)` as some browsers write it).
          frames: keyframes.map((k) => ({
            at: Number(k.computedOffset),
            deg: parseFloat(/rotate\(([-\d.]+)/.exec(String(k.transform))?.[1] ?? 'NaN'),
          })),
        };
      }),
  );

/**
 * The card's mark's angle, in degrees, at each time given (milliseconds since it appeared): its
 * animations paused and sought there, then the turns of the mark and of its orbit (the first turn is
 * the mark's, the next ones the orbit's) read together.
 */
const angles = (page: Page, times: number[]) =>
  page.evaluate((times) => {
    const mark = document.querySelector('.plan-card .plan-logo')!;
    const orbit = mark.querySelector('.logo-motion-orbit')!;
    const parts = document
      .getAnimations()
      .filter((a) => ((a.effect as KeyframeEffect).target as Element | null)?.closest('.plan-card .plan-logo'));
    for (const a of parts) a.pause();
    const matrix = (el: Element) => {
      const transform = getComputedStyle(el).transform;
      return new DOMMatrix(transform === 'none' ? undefined : transform);
    };
    return times.map((t) => {
      for (const a of parts) a.currentTime = t;
      const m = matrix(mark).multiply(matrix(orbit));
      return Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI);
    });
  }, times);

/**
 * The card's mark once still (its animations paused and sought to 1.6 s, between turns): its size, and
 * each dot's place and size within it, in pixels.
 */
const markDrawing = (page: Page) =>
  page.evaluate(() => {
    const mark = document.querySelector('.plan-card .plan-logo')!;
    for (const a of document.getAnimations()) {
      if (!((a.effect as KeyframeEffect).target as Element | null)?.closest('.plan-card .plan-logo')) continue;
      a.pause();
      a.currentTime = 1600;
    }
    const box = mark.getBoundingClientRect();
    const dots = [...mark.querySelectorAll('.logo-dot')].map((d) => {
      const r = d.getBoundingClientRect();
      return { x: r.left - box.left, y: r.top - box.top, size: r.width, height: r.height };
    });
    return { width: box.width, height: box.height, dots };
  });

/** The Logo's three circles (Claude's, Codex's, Grok's: `Logo.tsx`), in its 32 units. */
const LOGO_DOTS = [
  { cx: 9, cy: 16, r: 6 },
  { cx: 23, cy: 10, r: 5 },
  { cx: 23, cy: 23, r: 5 },
];

test.describe('auto team with exhausted CLI quotas', () => {
  test.use({ openBackend: false });

  test('refreshes quota before starting the next team and replaces a newly exhausted model', async ({ page, relay }) => {
    await relay.api('/api/settings', { method: 'PUT', body: { lead: { provider: 'codex' } } });
    const id = await startChat(page, 'Choose Claude first e2e:team=claude', { autoConfirm: true, permission: 'read-only' });
    await expect((await finishedReply(page, 'Claude')).locator('.provider-tag')).toHaveText('Anthropic Claude Code');
    await settled(relay, id);

    const claudeUsage = relay.fakeLog().find((entry) => entry.cli === 'claude' && entry.usage === 42);
    expect(claudeUsage?.home).toBeTruthy();
    writeFileSync(join(claudeUsage!.home!, 'e2e-plan-exhausted'), '');
    // Claude answered alone: the whole team (a new design) only when asked.
    await sendToTeam(page, 'Choose Claude again e2e:team=claude');
    await expect((await finishedReply(page, 'Claude')).locator('.provider-tag')).toHaveText('OpenAI Codex');
    // Used at once, the design folds once its team answered (unless it explains a fallback); opened, it says what it adjusted.
    if (await page.locator('.plan-card.plan-folded').count()) await unfoldPlan(page);
    await expect(page.locator('.plan-card').last()).toContainText('adjusted to use available accounts or models');

    const conv = await settled(relay, id);
    expect(conv.messages.findLast((m) => m.plan)?.plan?.agents?.map((a) => a.provider)).toEqual(['codex']);
    const lead = relay.fakeLog().findLast((entry) => entry.cli === 'codex' && entry.prompt?.includes('Coding agents you can use'));
    expect(lead?.prompt).toBeDefined();
    expect(lead?.prompt).not.toContain('- claude (Anthropic Claude Code)');
  });

  test.describe('the configured lead is exhausted', () => {
    test.use({ serverEnv: { E2E_EXHAUSTED_CLIS: 'claude' } });

    test('shows the unavailable lead inside the fallback team card', async ({ page, relay }) => {
      await relay.api('/api/settings', { method: 'PUT', body: { lead: { provider: 'claude' } } });
      const id = await startChat(page, 'Choose a team', { permission: 'read-only' });
      const card = await proposedTeam(page);
      const warning = card.getByText(/The lead member \(Anthropic Claude Code\) reached its 5-hour limit/);
      await expect(warning).toContainText('reported reset time');
      await expect(card).toContainText('Default team for this task · General-question panel');
      await page.reload();
      await expect(warning).toBeVisible();
      await expect(card.getByRole('link', { name: /choose another lead in Settings/i })).toHaveAttribute('href', '#/settings/lead');

      const conv = await settled(relay, id);
      expect(conv.messages.find((m) => m.plan)?.plan).toMatchObject({ leadUnavailable: true, status: 'ready', source: 'fallback' });
      expect(relay.fakeLog().some((e) => e.cli === 'claude' && e.prompt?.includes('Coding agents you can use'))).toBe(false);
    });
  });

  test.describe('all CLIs are exhausted', () => {
    test.use({ serverEnv: { E2E_EXHAUSTED_CLIS: 'claude,codex,grok' } });

    test('explains why it cannot start a team', async ({ page, relay }) => {
      const id = await startChat(page, 'Choose a team', { autoConfirm: true, permission: 'read-only' });
      const card = page.locator('.plan-card.failed');
      await expect(card.getByRole('status').filter({ hasText: 'No models are available for this team.' })).toBeVisible();
      await expect(card.getByRole('status').filter({ hasText: /lead member .* was unavailable for this design/ })).toBeVisible();

      const conv = await settled(relay, id);
      expect(conv.messages.find((m) => m.plan)?.plan?.status).toBe('failed');
      expect(conv.agents).toEqual([]);
      expect(conv.messages.some((m) => m.author.kind === 'agent')).toBe(false);
    });
  });
});

test.describe('team design progress and model checks', () => {
  test('shows collapsible progress during design and keeps it open when the model check finishes', async ({ page, relay }) => {
    const id = await startChat(page, 'Choose a team e2e:slowplan=3');
    const progress = 'details[aria-label="Team design progress"]';
    const liveActivity = page.locator('.plan-card.planning').locator(progress);
    await expect(liveActivity).toBeVisible();
    await expect(liveActivity).not.toHaveAttribute('open', '');
    await liveActivity.locator('summary').first().click();
    await expect(liveActivity).toHaveAttribute('open', '');
    await expect(liveActivity.locator('li.tool').first()).toContainText('Checking accounts and usage');

    const activity = awaitingPlan(page).locator(progress);
    await expect(activity).toHaveAttribute('open', '', { timeout: 45_000 });
    // Right under the card's title, before the team and its roles.
    expect(
      await awaitingPlan(page).evaluate(
        (card, sel) => Boolean(card.querySelector(':scope > .plan-head')?.nextElementSibling?.matches(sel)),
        progress,
      ),
    ).toBe(true);
    await expect(activity.locator('li.tool.done').last()).toContainText('Testing model response');
    const probes = relay.fakeLog(true).filter((e) => e.prompt?.includes('Reply with exactly RELAY_MODEL_OK.'));
    expect(probes.map((e) => e.cli)).toEqual(['claude']);
    expect(probes[0]?.prompt).not.toContain('Choose a team');
    expect((await settled(relay, id)).messages.some((m) => m.author.kind === 'agent')).toBe(false);

    await activity.locator('summary').first().click();
    await expect(activity).not.toHaveAttribute('open', '');
    await confirmTeam(page);
    await expect(await finishedReply(page, 'Claude')).toContainText('Choose a team');
  });

  test('checks a full-access team only after confirmation', async ({ page, relay }) => {
    await startChat(page, 'Choose a full-access team', { permission: 'full' });
    await expect(await proposedTeam(page)).toContainText('Confirm this team to test the models before they answer.');
    const checks = () => relay.fakeLog(true).filter((e) => e.prompt?.includes('Reply with exactly RELAY_MODEL_OK.'));
    expect(checks()).toEqual([]);

    await confirmTeam(page);
    await expect(await finishedReply(page, 'Claude')).toContainText('Choose a full-access team');
    expect(checks().map((e) => e.cli)).toEqual(['claude']);
  });

  test.describe('when checks receive no successful reply', () => {
    test.use({ openBackend: false, serverEnv: { E2E_FAIL_MODEL_CHECK_CLIS: 'claude,codex,grok' } });

    test('shows the failed check and starts no team even with auto-confirm on', async ({ page, relay }) => {
      const id = await startChat(page, 'Choose a team', { autoConfirm: true });
      await expect(page.getByRole('status').filter({ hasText: 'Could not verify these models' })).toBeVisible({ timeout: 45_000 });
      const activity = page.locator('.plan-card.failed details[aria-label="Team design progress"]');
      await activity.locator('summary').first().click();
      await expect(activity.locator('li.tool.error').first()).toContainText('Testing model response');
      const conv = await settled(relay, id);
      expect(conv.agents).toEqual([]);
      expect(conv.messages.some((m) => m.author.kind === 'agent')).toBe(false);
    });
  });
});

test.describe('a new chat', () => {
  test('the lead agent proposes a team, and once it is confirmed the team answers', async ({ page, relay }) => {
    await startChat(page, 'What does this project do?');
    const card = await proposedTeam(page);
    await expect(card).toContainText('Custom team "E2E team"');
    await expect(card).toContainText('The fake lead agent picked the members the question asked for.');
    await expect(card).toContainText('@Claude');

    await confirmTeam(page);
    const reply = await finishedReply(page, 'Claude');
    await expect(reply).toContainText('Hello from Claude (Anthropic Claude Code). You said: “What does this project do?”.');
    await expect(reply.locator('.provider-tag')).toHaveText('Anthropic Claude Code');

    // The conversation is in the sidebar under its first question, and the reply is kept.
    await expect(page.locator('.conv-link', { hasText: 'What does this project do?' })).toBeVisible();
    const conv = await settled(relay, chatId(page));
    expect(conv.messages.filter((m) => m.author.kind === 'agent').map((m) => m.status)).toEqual(['done']);
  });

  test("while the lead agent designs the team, its card shows the home page's logo, turning again and again with half a second still after each turn, and still with reduced motion", async ({
    page,
  }) => {
    await startChat(page, 'Take your time e2e:slowplan');
    const card = page.locator('.plan-card.planning').last();
    await expect(card).toContainText('is choosing a team for this question');
    const mark = card.locator('.plan-logo');
    await expect(mark).toBeVisible();

    // The dots spiral in once while the mark turns (as on the home page), then it turns again and
    // again: 1.4 s, as eased as the first turn, in each 1.9 s, from half a second after the first one
    // ends. Transform and opacity alone, and one transform animation an element at most (Chrome
    // composites neither of two that turn the same element, and would recalculate the mark's style
    // on every frame instead), so the compositor runs it all.
    const parts = await cardAnimations(page);
    expect(parts.map((a) => a.name).sort()).toEqual(['logo-join-claude', 'logo-join-codex', 'logo-join-grok', 'logo-orbit', 'logo-turn']);
    for (const a of parts) {
      expect(a.duration, a.name).toBeGreaterThan(0);
      expect(a.iterations, a.name).toBe(a.name === 'logo-turn' ? Infinity : 1);
      expect(
        a.changed.every((p) => p === 'transform' || p === 'opacity'),
        `${a.name} changes ${a.changed.join(', ')}`,
      ).toBe(true);
    }
    const turned = parts.filter((a) => a.changed.includes('transform')).map((a) => a.on);
    expect(new Set(turned).size, `elements turned: ${turned.join(' / ')}`).toBe(turned.length);
    const orbit = parts.find((a) => a.name === 'logo-orbit')!;
    const turn = parts.find((a) => a.name === 'logo-turn')!;
    expect(orbit.duration).toBe(1400);
    expect(turn).toMatchObject({ delay: 1900, duration: 1900 });
    expect(turn.frames.map((f) => f.deg)).toEqual([0, 360, 360]);
    expect(turn.frames[1]!.at).toBeCloseTo(1400 / 1900, 4);
    // It keeps turning while the lead agent works.
    await expect.poll(async () => (await cardAnimations(page)).find((a) => a.name === 'logo-turn')?.playState).toBe('running');
    // Its angle over time: turning, then still for half a second after each turn (1.4–1.9 s, 3.3–3.8 s), then turning again.
    const [first, ...rest] = await angles(page, [300, 1500, 1800, 2200, 3400, 3700, 4100]);
    expect(first).not.toBe(0);
    expect(rest.map((a) => (Math.abs(a) <= 1 ? 'still' : 'turning'))).toEqual(['still', 'still', 'turning', 'still', 'still', 'turning']);

    // The home page's drawing, at the 18px of the card's Logo once the design is in: each dot where
    // the Logo draws its circle.
    const drawing = await markDrawing(page);
    expect(drawing).toMatchObject({ width: 18, height: 18 });
    drawing.dots.forEach((dot, i) => {
      const { cx, cy, r } = LOGO_DOTS[i]!;
      const unit = 18 / 32;
      expect(dot.x).toBeCloseTo((cx - r) * unit, 1);
      expect(dot.y).toBeCloseTo((cy - r) * unit, 1);
      expect(dot.size).toBeCloseTo(2 * r * unit, 1);
      expect(dot.height).toBeCloseTo(2 * r * unit, 1);
    });

    // Stopped, the card says so, with its mark and animations gone, and its ✦ in the mark's place: the
    // text stays where it was.
    const text = card.locator('.plan-status > span').last();
    const activity = card.locator('details[aria-label="Team design progress"]');
    await activity.locator('summary').first().click();
    await expect(activity).toHaveAttribute('open', '');
    const before = (await text.boundingBox())!.x;
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(card).toContainText('Team design was stopped');
    await expect(activity).toHaveAttribute('open', '');
    await expect(mark).toHaveCount(0);
    expect(await cardAnimations(page)).toEqual([]);
    expect((await text.boundingBox())!.x).toBeCloseTo(before, 0);

    // With reduced motion the mark is there, standing still; and in forced colors (a high-contrast
    // theme) its dots keep their own colours, as the SVG Logo's circles do, where the page's would hide them.
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
    await send(page, 'Once more e2e:slowplan');
    await expect(page.locator('.plan-card.planning')).toHaveCount(2);
    const still = page.locator('.plan-card.planning').last().locator('.plan-logo');
    await expect(still).toBeVisible();
    expect(await cardAnimations(page)).toEqual([]);
    const colors = await still.locator('.logo-dot').evaluateAll((dots) => dots.map((d) => getComputedStyle(d).backgroundColor));
    expect(new Set(colors).size, colors.join(' / ')).toBe(3);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(page.locator('.plan-card.planning').last()).toContainText('Team design was stopped');
  });

  test('while the lead member designs the next team, the line above the box says no one answers next, and the still-working line lines up with the box', async ({
    page,
  }) => {
    await page.clock.install();
    await startChat(page, 'Hello there');
    await confirmTeam(page);
    await finishedReply(page, 'Claude', TURN_MS);
    const route = page.locator('.composer-context .follow-up-route');
    await expect(route).toContainText('@Claude answers next');

    // Asked again: what is typed now goes with the question, as the box says, so no route is shown.
    await sendToTeam(page, 'Once more e2e:slowplan=30');
    await expect(page.locator('.plan-card.planning')).toBeVisible();
    await expect(composer(page)).toHaveAttribute('placeholder', /choosing the team/);
    await expect(route).toHaveCount(0);
    await page.clock.fastForward(11_000);
    const line = page.locator('.still-working');
    await expect(line).toBeVisible();
    const [lineBox, boxBox] = [(await line.boundingBox())!, (await page.locator('.composer-wrap').boundingBox())!];
    expect(Math.abs(lineBox.x - boxBox.x)).toBeLessThan(1);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(page.locator('.plan-card.planning').last()).toContainText('Team design was stopped');
  });

  test('something still loading shows the logo turning, named for a screen reader, not the word', async ({ page }) => {
    // The notifications held back: the inbox waits for them.
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route('**/api/notifications', async (route) => {
      await held;
      await route.continue();
    });
    await page.getByRole('button', { name: /^Notifications/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Notifications' });
    const loading = dialog.getByRole('status', { name: 'Loading…' });
    await expect(loading).toBeVisible();
    await expect(loading.locator('.logo-spinner')).toBeVisible();
    await expect(dialog).not.toContainText('Loading', { useInnerText: true });
    release();
    await expect(dialog).toContainText('Nothing needs your attention right now.');
    await expect(loading).toHaveCount(0);
    await dialog.getByRole('tab', { name: /Notifications/ }).click();
    await expect(dialog).toContainText('When the team is done, or needs you to decide, it shows up here.');
  });

  for (const lang of ['en', 'zh-TW'] as const)
    test.describe(lang, () => {
      test.use({ lang });
      test(`New chat's example pills stay on one line at every width, scrolling sideways where they do not fit (${lang})`, async ({
        page,
      }) => {
        await page.goto(page.url().replace(/#.*$/, '') + '#/new');
        const pills = page.locator('.example-pills').first();
        for (const width of [320, 390, 820, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          await expect(pills.locator('.example-pill')).toHaveCount(3);
          const r = await pills.evaluate((el) => ({
            lines: new Set([...el.children].map((c) => Math.round(c.getBoundingClientRect().top))).size,
            fits: el.scrollWidth <= el.clientWidth + 1,
          }));
          expect(r.lines, `${width}px`).toBe(1);
          // All three fit from a tablet's width. On a phone they may not, by a few pixels or more, as the
          // system's fonts have them (the Chinese ones fit 390px exactly on one Mac, not on CI's): the line
          // scrolls sideways then, by design.
          if (width >= 820) expect(r.fits, `${width}px`).toBe(true);
        }
      });
    });

  for (const phone of [false, true])
    test(`a question's usage line sits under it: 8px below the question, 12px above the team's card (${phone ? 'phone' : 'desktop'})`, async ({
      page,
    }) => {
      await startChat(page, 'Hello there');
      await confirmTeam(page);
      await finishedReply(page, 'Claude', TURN_MS);
      // A phone's width (its messages 22px apart, not 26px): the same gaps.
      if (phone) await page.setViewportSize({ width: 390, height: 844 });
      const usage = page.locator('.question-usage').first();
      await expect(usage).toBeVisible();
      const [question, line, card] = await Promise.all([
        page.locator('.msg-user').first().boundingBox(),
        usage.boundingBox(),
        page.locator('.plan-card').first().boundingBox(),
      ]);
      expect(Math.round(line!.y - (question!.y + question!.height))).toBe(8);
      expect(Math.round(card!.y - (line!.y + line!.height))).toBe(12);
    });

  test('a team the user confirms folds into one line at once, and opens again from it', async ({ page }) => {
    await startChat(page, 'Take a moment e2e:slow=5');
    const card = await proposedTeam(page);
    // Waiting for the user: open, its Confirm in view.
    await expect(page.locator('.plan-card.plan-folded')).toHaveCount(0);
    await confirmTeam(page);
    const folded = page.locator('.plan-card.plan-folded');
    await expect(folded).toHaveText(/^(Team confirmed|Answering):\s*@Claude.*View team\s*$/s, { useInnerText: true });
    await unfoldPlan(page);
    await expect(page.locator('.plan-card').last()).toContainText('Team confirmed');
    await page.locator('.plan-card').last().getByRole('button', { name: 'Hide' }).click();
    await expect(folded).toBeVisible();
    await expect(folded).toHaveText(/^Answer(ing|ed):\s*@Claude.*View team\s*$/s, { timeout: TURN_MS, useInnerText: true });
  });

  test("with the lead agent's teams used without asking, the team answers right away", async ({ page }) => {
    await startChat(page, 'Hello there', { autoConfirm: true });
    await expect(await finishedReply(page, 'Claude', DESIGN_MS + TURN_MS)).toContainText('You said: “Hello there”.');
    await expect(awaitingPlan(page)).toHaveCount(0);
    // Once its team answered, the design gives the answer the room: one line, and View team opens it.
    const folded = page.locator('.plan-card.plan-folded');
    // What it shows (the whole design is kept hidden in it, for a shared page).
    await expect(folded).toHaveText(/^Answered:\s*@Claude.*View team\s*$/s, { useInnerText: true });
    await unfoldPlan(page);
    const expanded = page.locator('.plan-card').last();
    await expect(expanded).toContainText('Used without asking');
    await expect(expanded.locator('.plan-members strong')).toHaveText(['@Claude']);
    // Hide stays pinned to the top-right corner beside Team design on both wide desktop and narrow split widths,
    // even with a long lead member + model label.
    await expanded.locator('.plan-head-by').evaluate((el) => {
      el.textContent = 'Lead member: Google Antigravity · gemini-4-hydrogen';
    });
    for (const width of [1280, 520]) {
      await page.setViewportSize({ width, height: 800 });
      const pos = await expanded.evaluate((el) => {
        const head = el.querySelector<HTMLElement>('.plan-head')!;
        const title = el.querySelector<HTMLElement>('.plan-head-title')!;
        const by = el.querySelector<HTMLElement>('.plan-head-by')!;
        const btn = el.querySelector<HTMLElement>('.plan-fold')!;
        const headRect = head.getBoundingClientRect();
        const titleRect = title.getBoundingClientRect();
        const byRect = by.getBoundingClientRect();
        const btnRect = btn.getBoundingClientRect();
        return {
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          cardInnerWidth: el.clientWidth - 32,
          headRight: headRect.right,
          titleTop: titleRect.top,
          titleBottom: titleRect.bottom,
          titleMidY: (titleRect.top + titleRect.bottom) / 2,
          byTop: byRect.top,
          byMidY: (byRect.top + byRect.bottom) / 2,
          btnTop: btnRect.top,
          btnBottom: btnRect.bottom,
          btnRight: btnRect.right,
          btnMidY: (btnRect.top + btnRect.bottom) / 2,
        };
      });
      expect(pos.pageOverflow, `desktop ${width}px overflow`).toBeLessThanOrEqual(1);
      expect(Math.abs(pos.btnTop - pos.titleTop), `desktop ${width}px top row`).toBeLessThanOrEqual(1.5);
      expect(Math.abs(pos.btnMidY - pos.titleMidY), `desktop ${width}px centered`).toBeLessThanOrEqual(1);
      expect(Math.abs(pos.btnRight - pos.headRight), `desktop ${width}px flush right`).toBeLessThanOrEqual(1.5);
      if (pos.cardInnerWidth <= 560) {
        expect(pos.byTop, `desktop ${width}px lead wraps below row 1`).toBeGreaterThanOrEqual(pos.titleBottom - 0.5);
      } else {
        expect(Math.abs(pos.byMidY - pos.titleMidY), `desktop ${width}px single row`).toBeLessThanOrEqual(1);
      }
    }
    // Even an extra-long unbreakable lead model string on wide desktop keeps Hide pinned top-right with zero overflow.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expanded.locator('.plan-head-by').evaluate((el) => {
      el.textContent =
        'Lead member: Custom OpenAI-Compatible Endpoint · very-long-unbreakable-model-identifier-with-many-segments-v2027-rc1';
    });
    const longPos = await expanded.evaluate((el) => {
      const head = el.querySelector<HTMLElement>('.plan-head')!;
      const title = el.querySelector<HTMLElement>('.plan-head-title')!;
      const btn = el.querySelector<HTMLElement>('.plan-fold')!;
      const headRect = head.getBoundingClientRect();
      const titleRect = title.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      return {
        cardOverflow: el.scrollWidth - el.clientWidth,
        titleTop: titleRect.top,
        titleMidY: (titleRect.top + titleRect.bottom) / 2,
        btnTop: btnRect.top,
        btnMidY: (btnRect.top + btnRect.bottom) / 2,
        btnRight: btnRect.right,
        headRight: headRect.right,
      };
    });
    expect(longPos.cardOverflow, 'wide desktop long lead overflow').toBeLessThanOrEqual(1);
    expect(Math.abs(longPos.btnTop - longPos.titleTop), 'wide desktop long lead top row').toBeLessThanOrEqual(1.5);
    expect(Math.abs(longPos.btnMidY - longPos.titleMidY), 'wide desktop long lead centered').toBeLessThanOrEqual(1);
    expect(Math.abs(longPos.btnRight - longPos.headRight), 'wide desktop long lead flush right').toBeLessThanOrEqual(1.5);
    await expanded.getByRole('button', { name: 'Hide' }).click();
    await expect(folded).toBeVisible();
  });

  // The CLIs with a sign-in, then the open agents (those whose fake is written), each in teams the lead
  // agent picks, in a chat with the permission all of them can run with here. A half with more CLIs
  // than the lead agent puts in a new team (`LEAD_TEAM_MAX`) answers as teams of about the same size,
  // each in a chat of its own.
  eachHalf((half) => {
    test(half.title('a team of every CLI answers in turn'), async ({ page }) => {
      const all = teamOf(half.clis);
      const size = Math.ceil(all.length / Math.ceil(all.length / LEAD_TEAM_MAX));
      for (let i = 0; i < all.length; i += size) {
        const team = all.slice(i, i + size);
        await startChat(page, `Review the code together e2e:team=${team.map((c) => c.provider).join(',')}`, {
          permission: sharedPermission(team),
        });
        await confirmTeam(page);
        for (const c of team) {
          const reply = await finishedReply(page, c.name);
          await expect(reply).toContainText(`Hello from ${c.name} (${c.label}). You said: “Review the code together”.`);
          await expect(reply.locator('.provider-tag')).toHaveText(c.label);
        }
        // Roundtable order: the team's.
        await expect(page.locator('.msg-agent .msg-head strong')).toHaveText(team.map((c) => `@${c.name}`));
      }
    });
  });

  test('a follow-up question gets a team again and the members answer it', async ({ page, relay }) => {
    await startChat(page, 'First question');
    await confirmTeam(page);
    await expect(await finishedReply(page, 'Claude')).toContainText('First question');
    await settled(relay, chatId(page));

    await askAndConfirm(page, 'Second question e2e:team=codex');
    await expect(await finishedReply(page, 'Codex')).toContainText('You said: “Second question”.');
    await expect(replies(page, 'Claude')).toHaveCount(1);
  });
});

test('offline, the chat says it cannot reach Harness Relay, keeps the draft, and reconnects by itself', async ({ page, relay }) => {
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
  const box = composer(page);
  await box.fill('Half a thought');
  await page.context().setOffline(true);
  const banner = page.locator('.offline-banner');
  await expect(banner).toContainText("Can't reach Harness Relay on this computer. Your draft is still here.");
  await expect(banner).toContainText('Reconnecting');
  // Neutral, its dot amber: no card waits for the user here.
  await expect(banner.locator('i.warn')).toHaveCount(1);
  await expect(box).toHaveValue('Half a thought');
  await page.context().setOffline(false);
  await expect(banner).toBeHidden();
  await expect(box).toHaveValue('Half a thought');
});
