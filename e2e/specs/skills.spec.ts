import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devices, type Locator, type Page } from '@playwright/test';
import type { Conversation, ConversationGroup } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
import { expect, test } from '../fixtures';
import {
  awaitingPlan,
  chatId,
  chooseChatAction,
  chooseToCreate,
  chooseWhen,
  composer,
  finishedReply,
  flowNext,
  openMoreSettings,
  openNewAutomation,
  openNewChat,
  openTeamChat,
  proposedTeam,
  replies,
  settled,
  newProjectPage,
} from '../support/app';
import type { RelayServer } from '../support/relay';

/*
 * The message box's `/` menu: the skills of the agents a message can be for, Harness Relay's built-in
 * harness-relay-doctor first (its kind "Built-in"), each with its description cut with "…"; only the
 * skills of a member the message @mentions; and a skill picked goes to its member alone, with no team.
 */
const DOCTOR = 'harness-relay-doctor';

/**
 * A skill whose name is wider than the menu on any screen, with no place a line could break but `_` (as Antigravity's
 * own `document_deliverables`), near the most a name keeps (`SKILL_MENU_LIMITS.name`).
 */
const LONG = 'document_deliverables_spreadsheets_documents_and_slides_produced_and_verified_before_handing_over';

/** Two skills in the tool library, `alpha` and `beta` (and `extra`), for every CLI: a message can pick both. */
async function librarySkills(relay: RelayServer, extra: readonly string[] = []): Promise<void> {
  const dir = join(relay.root, 'library-skills');
  for (const name of ['alpha', 'beta', ...extra]) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: The ${name} steps.\n---\n\nDo ${name}.\n`);
  }
  await relay.api('/api/tools', { method: 'PUT', body: { skills: [{ path: dir }] } });
}

/** Picks the menu's row for `/name` (of `who`, when given) by typing its start and clicking it. */
async function pickSkill(page: Page, box: ReturnType<Page['locator']>, name: string, who?: string): Promise<void> {
  await box.pressSequentially(`/${name.slice(0, 2)}`);
  const rows = page.getByRole('listbox', { name: 'Skills' }).getByRole('option');
  const row = who ? rows.filter({ has: page.locator('.skill-agent', { hasText: who }) }) : rows;
  await row
    .filter({ has: page.locator('.skill-name', { hasText: `/${name}` }) })
    .first()
    .click();
}

/**
 * Where a skill name's lines break: how many lines it takes, and the character each line after the first follows
 * (measured from its text, one character at a time).
 */
const nameLines = (name: Locator) =>
  name.evaluate((el) => {
    const range = document.createRange();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let top: number | undefined;
    let before = '';
    let lines = 0;
    const after: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      for (let i = 0; i < text.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const at = Math.round(range.getBoundingClientRect().top);
        if (top === undefined || at > top + 2) {
          if (top !== undefined) after.push(before);
          top = at;
          lines++;
        }
        before = text[i]!;
      }
    }
    return { lines, after };
  });

/**
 * The menu scrolls up and down only: nothing in it is wider than it, so it cannot be scrolled sideways. The
 * `LONG` name wraps whole within its row, only after a `_`, its kind and whose it is beside or below it, all
 * inside the menu; the first row (harness-relay-doctor) keeps its name on one line and its description shown.
 */
async function scrollsDownOnly(menu: Locator): Promise<void> {
  // Its first row (a team lists it once for each member).
  const row = menu
    .getByRole('option')
    .filter({ has: menu.page().locator('.skill-name', { hasText: `/${LONG}` }) })
    .first();
  await row.scrollIntoViewIfNeeded();
  expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await menu.evaluate((el) => ((el.scrollLeft = 200), el.scrollLeft))).toBe(0);
  const [list, name, source, agent] = await Promise.all([
    menu.boundingBox(),
    row.locator('.skill-name').boundingBox(),
    row.locator('.skill-source').boundingBox(),
    row.locator('.skill-agent').boundingBox(),
  ]);
  for (const box of [name!, source!, agent!]) {
    expect(box.x).toBeGreaterThanOrEqual(list!.x);
    expect(box.x + box.width).toBeLessThanOrEqual(list!.x + list!.width);
  }
  await expect(row.locator('.skill-name')).toHaveText(`/${LONG}`);
  const long = await nameLines(row.locator('.skill-name'));
  expect(long.lines).toBeGreaterThan(1);
  expect(long.after).toEqual(long.after.map(() => '_'));
  // A name that fits is not wrapped to make room for a description: the doctor's stays on one line, beside its description.
  const first = menu.getByRole('option').first();
  expect((await nameLines(first.locator('.skill-name'))).lines).toBe(1);
  expect((await first.locator('.skill-desc').boundingBox())!.width).toBeGreaterThan(40);
}

/** The turns whose prompt told the member to use a library skill, by its name. */
const skillTurns = (relay: RelayServer, name: string) =>
  relay.fakeLog().filter((e) => e.prompt?.includes(`The user picked the skill "${name}"`));

test.describe('skills picked with /', () => {
  test('lists the built-in doctor once for the lead member, filters by @mention, and sends doctor + follow-up to the lead alone', async ({
    page,
    relay,
  }) => {
    await librarySkills(relay, [LONG]);
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Alice', provider: 'codex' },
        { name: 'Bob', provider: 'codex' },
      ],
      { mode: 'roundtable', rounds: 1, permission: 'read-only' },
    );
    const menu = page.getByRole('listbox', { name: 'Skills' });

    await composer(page).fill('/');
    await expect(menu).toBeVisible();
    const rows = menu.getByRole('option');
    // Built-in doctor appears ONCE, for the configured lead member (even though the team has only codex members).
    await expect(rows.filter({ has: page.locator('.skill-name', { hasText: `/${DOCTOR}` }) })).toHaveCount(1);
    await expect(rows.first().locator('.skill-name')).toHaveText(`/${DOCTOR}`);
    await expect(rows.first().locator('.skill-source')).toHaveText('Built-in');
    await expect(rows.first().locator('.skill-agent')).toHaveText('Lead member');
    // The description follows the name, cut with "…" past the menu's length; the whole of it is the row's title.
    const desc = rows.first().locator('.skill-desc');
    await expect(desc).toHaveText(/…$/);
    expect((await desc.textContent())!.length).toBeLessThanOrEqual(90);
    await expect(rows.first()).toHaveAttribute('title', /fewer tokens/);
    // Nothing in the menu is wider than the menu, a name too long for its row included: it scrolls up and down only.
    await scrollsDownOnly(menu);

    // Escape closes it; typing on opens it again.
    await composer(page).press('Escape');
    await expect(menu).toHaveCount(0);
    // A / anywhere but the message's start (or after its @mentions) is text: no menu, so Enter would send it.
    await composer(page).fill('ls /');
    await expect(menu).toHaveCount(0);
    await composer(page).fill('@Bob look at /d');
    await expect(menu).toHaveCount(0);

    // A message explicitly @mentioning Bob lists Bob's skills alone (never the lead's built-in doctor).
    await composer(page).fill('@Bob /har');
    await expect(menu).toHaveCount(0);
    await composer(page).fill('@Bob /al');
    await expect(rows).toHaveCount(1);
    await expect(rows.first().locator('.skill-agent')).toHaveText('@Bob');

    // Picking /harness-relay-doctor sends straight to the configured lead member without touching the team.
    await composer(page).fill('/har');
    await expect(rows).toHaveCount(1);
    await expect(rows.first().locator('.skill-agent')).toHaveText('Lead member');
    await composer(page).press('Enter');
    await expect(composer(page)).toHaveValue(`/${DOCTOR} `);
    await expect(page.locator('.follow-up-route')).toContainText(`/${DOCTOR} goes straight to Lead member, with no team designed`);

    await composer(page).pressSequentially('trim my setup');
    await composer(page).press('Enter');
    const sent = page.locator('.msg-user').filter({ hasText: 'trim my setup' });
    await expect(sent.locator('.skill-tag')).toHaveText(`/${DOCTOR} · Lead member`);
    const leadReply = page.locator('.msg-agent').filter({ has: page.locator('.msg-head strong', { hasText: /^Lead member$/ }) });
    await expect(leadReply).toHaveCount(1);
    await expect(leadReply.locator('.live-tag')).toHaveCount(0);
    await settled(relay, id);
    await expect(replies(page, 'Alice')).toHaveCount(0);
    await expect(replies(page, 'Bob')).toHaveCount(0);

    // Follow-up after the lead member answered alone routes back to the lead member (with no @).
    await expect(page.locator('.follow-up-route')).toContainText('Lead member answers next');
    await composer(page).fill('Tell me more about MCP');
    await composer(page).press('Enter');
    await expect(leadReply).toHaveCount(2);
    await expect(leadReply.last().locator('.live-tag')).toHaveCount(0);
    await settled(relay, id);
    await expect(replies(page, 'Alice')).toHaveCount(0);
    await expect(replies(page, 'Bob')).toHaveCount(0);

    // Explicit follow-up button on a Lead member reply opens a private side follow-up panel without entering main chat.
    await page.getByRole('button', { name: 'Ask the whole team' }).click();
    await expect(page.locator('.follow-up-route')).not.toContainText('Lead member answers next');
    await leadReply.first().getByRole('button', { name: 'Ask Lead member a follow-up question' }).click();
    const leadSide = page.getByRole('region', { name: 'Follow up with Lead member' });
    await expect(leadSide).toBeVisible();
    await leadSide.locator('textarea').fill('One more detail about hooks');
    await leadSide.locator('textarea').press('Enter');
    await expect(leadSide.locator('.side-follow-up-msg.agent')).toHaveCount(1);
    await expect(leadSide.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);
    await leadSide.getByRole('button', { name: 'Close' }).click();
    await expect(leadReply).toHaveCount(2);
    await expect(replies(page, 'Alice')).toHaveCount(0);
    await expect(replies(page, 'Bob')).toHaveCount(0);
    await expect(leadReply.first().getByRole('button', { name: 'View follow-up history with Lead member (1)' })).toBeVisible();

    // Cancelling a picked skill takes its name out of the box.
    await composer(page).fill('/har');
    await rows.first().click();
    await page.getByRole('button', { name: 'Cancel the skill' }).click();
    await expect(composer(page)).toHaveValue('');
  });

  test("several skills for a team set by hand go through the lead member's design too; declined, each goes to the member it was picked for, the name once", async ({
    page,
    relay,
  }) => {
    await librarySkills(relay);
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Alice', provider: 'claude' },
        { name: 'Bob', provider: 'claude' },
        { name: 'Carol', provider: 'claude' },
      ],
      { mode: 'roundtable', rounds: 1, permission: 'read-only' },
    );
    const menu = page.getByRole('listbox', { name: 'Skills' });
    await pickSkill(page, composer(page), 'alpha', '@Alice');
    await expect(composer(page)).toHaveValue('/alpha ');
    // The menu opens again after a skill picked, without the name already picked.
    await composer(page).pressSequentially('/');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.skill-name', { hasText: '/alpha' })).toHaveCount(0);
    await composer(page).press('Backspace');
    await pickSkill(page, composer(page), 'beta', '@Bob');
    await expect(composer(page)).toHaveValue('/alpha /beta ');
    // Several skills: the lead member arranges the team for them, also a team set by hand.
    await expect(page.locator('.follow-up-route')).toContainText(
      '/alpha, /beta go to the lead member, who designs the team and gives each to a member',
    );

    await composer(page).pressSequentially('check the change');
    await composer(page).press('Enter');
    const sent = page.locator('.msg-user').filter({ hasText: 'check the change' });
    await expect(sent.locator('.skill-tag')).toHaveText(['/alpha · @Alice', '/beta · @Bob']);
    // The lead member was told whose skills they were; its design waits for the user, who keeps the team.
    const card = await proposedTeam(page);
    // The card names the skills each member it proposes would use (the fake gives both to its one member).
    await expect(card.locator('.plan-members li').filter({ hasText: '@Claude' }).locator('.plan-skill')).toHaveText(['/alpha', '/beta']);
    const lead = relay.fakeLog().find((e) => e.prompt?.includes('<skills>'));
    expect(lead?.prompt).toContain("- alpha (claude) picked from @Alice's skills");
    expect(lead?.prompt).toContain("- beta (claude) picked from @Bob's skills");
    await card.getByRole('button', { name: 'No, keep the current team' }).click();
    await expect(page.locator('.plan-card').last()).toContainText('Not used; the current team answered');
    await finishedReply(page, 'Alice');
    await finishedReply(page, 'Bob');
    await finishedReply(page, 'Carol');
    const conv = await settled(relay, id);
    expect(conv.agents.map((a) => a.name)).toEqual(['Alice', 'Bob', 'Carol']);
    await expect(sent.locator('.skill-tag')).toHaveText(['/alpha · @Alice', '/beta · @Bob']);
    // Each told its own skill once; Carol, who has none here, answers without one.
    expect(skillTurns(relay, 'alpha')).toHaveLength(1);
    expect(skillTurns(relay, 'beta')).toHaveLength(1);
    expect(skillTurns(relay, 'alpha')[0]!.proc).not.toBe(skillTurns(relay, 'beta')[0]!.proc);
  });

  test("an existing chat's automation saved with several skills has the lead member design its team, which its runs keep", async ({
    page,
    relay,
  }) => {
    await librarySkills(relay);
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Alice', provider: 'claude' },
        { name: 'Bob', provider: 'claude' },
      ],
      { mode: 'relay', rounds: 1, permission: 'read-only' },
    );
    await chooseChatAction(page, 'Automation');
    const drawer = page.getByRole('dialog', { name: 'Automation' });
    const message = drawer.getByRole('textbox', { name: 'Message to send the team' });
    await pickSkill(page, message, 'alpha', '@Alice');
    await pickSkill(page, message, 'beta', '@Bob');
    await message.pressSequentially('check the changes');
    // A team set by hand: the line says the design comes once it is saved, not at each run.
    await expect(drawer.locator('.skill-line')).toContainText(
      '/alpha, /beta: once you save, the lead member designs the team for them and gives each to a member',
    );
    await flowNext(drawer).click();
    await chooseWhen(drawer, 'No set times');
    await flowNext(drawer).click();
    await drawer.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(drawer).toBeHidden();
    // Saved, the lead member's design waits in the chat, the skills on the members it names; nothing runs yet.
    const card = await proposedTeam(page);
    await expect(card.locator('.plan-skill')).toHaveText(['/alpha', '/beta']);
    const lead = relay.fakeLog().find((e) => e.prompt?.includes('<skills>'));
    expect(lead?.prompt).toContain("- alpha (claude) picked from @Alice's skills");
    expect(lead?.prompt).toContain("- beta (claude) picked from @Bob's skills");
    await card.getByRole('button', { name: 'Confirm team' }).click();
    await expect(awaitingPlan(page)).toHaveCount(0);
    const conv = await relay.api<Conversation>('/api/conversations/' + encodeURIComponent(id));
    const member = conv.agents[0]!;
    expect(conv.agents).toHaveLength(1);
    expect(conv.schedule?.skills?.map((u) => [u.name, u.agentId, u.agentName])).toEqual([
      ['alpha', member.id, member.name],
      ['beta', member.id, member.name],
    ]);
    expect(conv.messages.some((m) => m.author.kind === 'user')).toBe(false);
    expect(skillTurns(relay, 'alpha')).toHaveLength(0);

    // A run keeps the team the design made: its member is told both skills, with no design.
    await chooseChatAction(page, 'Automation');
    await drawer.getByRole('button', { name: 'Run once now' }).click();
    await drawer.getByRole('button', { name: 'Close' }).click();
    const sent = page.locator('.msg-user').filter({ hasText: 'check the changes' });
    await expect(sent.locator('.skill-tag')).toHaveText([`/alpha · @${member.name}`, `/beta · @${member.name}`]);
    await finishedReply(page, member.name);
    const after = await settled(relay, id);
    expect(after.messages.filter((m) => m.plan)).toHaveLength(1);
    expect(skillTurns(relay, 'alpha')).toHaveLength(1);
    expect(skillTurns(relay, 'beta')).toHaveLength(1);

    // The window says so, and designs again on request (a design that failed or was stopped, or one wanted afresh).
    await chooseChatAction(page, 'Automation');
    const again = drawer.locator('.schedule-skills-design');
    await expect(again).toContainText("/alpha, /beta go to the chat's team at each run, each used by its member.");
    // Not while the form holds changes: the design is for the saved skills, and the drawer closes for it.
    const designAgain = again.getByRole('button', { name: 'Design the team again' });
    await drawer.getByRole('button', { name: 'Change' }).first().click();
    const text = drawer.getByRole('textbox', { name: 'Message to send the team' });
    const before = await text.inputValue();
    await text.fill(`${before} now`);
    await expect(designAgain).toBeDisabled();
    await text.fill(before);
    await expect(designAgain).toBeEnabled();
    await designAgain.click();
    await expect(drawer).toBeHidden();
    await expect((await proposedTeam(page)).locator('.plan-skill')).toHaveText(['/alpha', '/beta']);
    expect((await relay.api<Conversation>('/api/conversations/' + encodeURIComponent(id))).messages.filter((m) => m.plan)).toHaveLength(2);
  });

  test("New chat's question picks several skills: the lead member designs the team and gives each to the member it names", async ({
    page,
    relay,
  }) => {
    await librarySkills(relay);
    await openNewChat(page);
    await openMoreSettings(page);
    await page.getByRole('radio', { name: 'Start answering right away' }).check();
    const question = page.locator('#first-question');
    const menu = page.getByRole('listbox', { name: 'Skills' });
    // The built-in doctor appears once, for the lead CLI only (never duplicated for other CLIs).
    await question.pressSequentially('/');
    await expect(menu.getByRole('option').filter({ has: page.locator('.skill-name', { hasText: `/${DOCTOR}` }) })).toHaveCount(1);
    await expect(menu.getByRole('option').first().locator('.skill-name')).toHaveText(`/${DOCTOR}`);
    await expect(menu.getByRole('option').first().locator('.skill-agent')).toHaveText('Anthropic Claude Code');
    // In the page below the box, never over the fields around it.
    const [field, list] = await Promise.all([question.boundingBox(), menu.boundingBox()]);
    expect(list!.y).toBeGreaterThanOrEqual(field!.y + field!.height);
    await question.press('Backspace');
    await pickSkill(page, question, 'alpha');
    await expect(page.locator('.skill-line')).toContainText('/alpha goes straight to Anthropic Claude Code, with no team designed');
    await pickSkill(page, question, 'beta');
    await expect(page.locator('.skill-line')).toContainText(
      '/alpha, /beta go to the lead member, who designs the team and gives each to a member',
    );
    await question.pressSequentially('compare the two e2e:team=claude,claude');
    await page.getByRole('button', { name: 'Send question' }).click();
    await page.waitForURL(/#\/c\//);
    const id = chatId(page);
    // The fake lead agent gives the first skill to its first member, the next to the next.
    const sent = page.locator('.msg-user').filter({ hasText: 'compare the two' });
    await expect(sent.locator('.skill-tag')).toHaveText(['/alpha · @Claude', '/beta · @Claude2']);
    await finishedReply(page, 'Claude');
    await finishedReply(page, 'Claude2');
    const conv = await settled(relay, id);
    expect(conv.messages.find((m) => m.plan)?.plan?.skills).toEqual([
      { name: 'alpha', member: 'Claude' },
      { name: 'beta', member: 'Claude2' },
    ]);
    expect(skillTurns(relay, 'alpha')).toHaveLength(1);
    expect(skillTurns(relay, 'beta')).toHaveLength(1);
  });

  test('New automation keeps a skill picked in its message, its member the team; New project starts with a task that uses one', async ({
    page,
    relay,
  }) => {
    await librarySkills(relay);
    await openNewAutomation(page);
    const task = page.getByRole('textbox', { name: en.newSchedule.task });
    await pickSkill(page, task, 'alpha');
    await task.pressSequentially('check the build');
    await expect(page.locator('.skill-line')).toContainText('/alpha goes straight to Anthropic Claude Code, with no team designed');
    await flowNext(page).click();
    await chooseWhen(page, 'No set times');
    await flowNext(page).click();
    await page.getByRole('button', { name: en.newSchedule.create, exact: true }).click();
    await page.waitForURL(/#\/c\//);
    const automation = await relay.api<Conversation>('/api/conversations/' + encodeURIComponent(chatId(page)));
    // One skill: its member is the chat's team, and no team is designed for it.
    expect(automation.agents).toHaveLength(1);
    expect(automation.agents[0]!.provider).toBe('claude');
    expect(automation.schedule?.skills).toEqual([
      { name: 'alpha', source: 'library', provider: 'claude', agentId: automation.agents[0]!.id, agentName: automation.agents[0]!.name },
    ]);
    expect(automation.messages.some((m) => m.plan)).toBe(false);

    await chooseToCreate(page, 'New project');
    const dialog = newProjectPage(page);
    await dialog.getByRole('textbox', { name: en.taskGroup.nameLabel }).fill('Skilled');
    const goal = dialog.getByRole('textbox', { name: en.taskGroup.goalLabel });
    const more = dialog.locator('details.chat-options.more-settings');
    await more.locator('> summary').click();
    await expect(more.getByRole('group', { name: en.taskGroup.start.legend })).toBeVisible();
    // Escape closes the menu, not the dialog.
    await goal.pressSequentially('/');
    await expect(page.getByRole('listbox', { name: 'Skills' })).toBeVisible();
    await goal.press('Escape');
    await expect(page.getByRole('listbox', { name: 'Skills' })).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await goal.press('Backspace');
    await pickSkill(page, goal, 'alpha');
    await goal.pressSequentially('ship the site');
    // In place of how it starts: one task that sends the goal with the skill (inheriting leadReview too).
    await expect(more.getByRole('group', { name: en.taskGroup.start.legend })).toHaveCount(0);
    await expect(more.getByRole('note').filter({ hasText: en.taskGroup.start.skills })).toBeVisible();
    await more.getByRole('checkbox', { name: en.team.leadReview }).check();
    await dialog.getByRole('button', { name: en.taskGroup.create }).click();
    await page.waitForURL(/#\/c\//);
    const sent = page.locator('.msg-user').filter({ hasText: 'ship the site' });
    await expect(sent.locator('.skill-tag')).toHaveText(/^\/alpha · @/);
    const id = chatId(page);
    const chat = await settled(relay, id);
    const groups = await relay.api<ConversationGroup[]>('/api/groups');
    const project = groups.find((g) => g.name === 'Skilled');
    // The goal is kept without the skill's name; the task is the project's and inherits leadReview.
    expect(project?.task?.goal).toBe('ship the site');
    expect(project?.task?.leadReview).toBe(true);
    expect(chat.settings.leadReview).toBe(true);
    expect(chat.agents).toHaveLength(1);
    expect(skillTurns(relay, 'alpha')).toHaveLength(1);
  });
});

// A phone's touch screen, in Traditional Chinese: the menu fits, rows are 44px to tap, the kind reads 內建, and a short description shows whole.
test.describe('skills picked with / on a phone', () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, lang: 'zh-TW' });
  test.skip(({ browserName }) => browserName === 'firefox', 'no mobile emulation in Firefox');

  test('the menu fits the screen, scrolls up and down only, a row is 44px high to tap, and the description still shows', async ({
    page,
    relay,
  }) => {
    await librarySkills(relay, [LONG]);
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'read-only' });
    await composer(page).fill('/');
    const menu = page.getByRole('listbox', { name: '技能' });
    await expect(menu).toBeVisible();
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await scrollsDownOnly(menu);
    const row = menu.getByRole('option').first();
    await expect(row.locator('.skill-source')).toHaveText('內建');
    await expect(row.locator('.skill-agent')).toHaveText('首席成員');
    // Shorter than the menu's length, the description shows whole, on a line of its own below the name.
    const desc = row.locator('.skill-desc');
    await expect(desc).toBeVisible();
    await expect(desc).toHaveText(/減少 token 消耗.*。$/);
    expect((await desc.boundingBox())!.y).toBeGreaterThan((await row.locator('.skill-name').boundingBox())!.y);
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // A tap picks it.
    await row.tap();
    await expect(composer(page)).toHaveValue(`/${DOCTOR} `);
    await expect(page.locator('.follow-up-route')).toContainText(`/${DOCTOR} 直接交給 首席成員`);

    // New chat's question box: the menu in the page below it, as wide as the box, nothing past the screen.
    await page.evaluate(() => (window.location.hash = '#/new'));
    const question = page.locator('#first-question');
    await question.pressSequentially('/');
    await expect(menu).toBeVisible();
    const [field, list] = await Promise.all([question.boundingBox(), menu.boundingBox()]);
    expect(list!.y).toBeGreaterThanOrEqual(field!.y + field!.height);
    expect(list!.x + list!.width).toBeLessThanOrEqual(viewport.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await scrollsDownOnly(menu);
    await menu.getByRole('option').first().tap();
    await expect(question).toHaveValue(`/${DOCTOR} `);
    await expect(page.locator('.skill-line')).toContainText(`/${DOCTOR} 直接交給 Anthropic Claude Code`);
    // Its Cancel a finger's size.
    const cancel = page.locator('.skill-line').getByRole('button', { name: '取消技能' });
    expect((await cancel.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await cancel.tap();
    await expect(question).toHaveValue('');
  });
});
