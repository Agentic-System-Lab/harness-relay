import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { en } from '../../src/web/locales/en';
import {
  changeStep,
  chooseWhen,
  confirmTeam,
  finishedReply,
  flowNext,
  openFlowMore,
  openMoreSettings,
  openNewChat,
  proposedTeam,
  replies,
  settled,
  startChat,
  TURN_MS,
  unfoldPlan,
} from '../support/app';
import { notInstalledBut } from '../support/fake-cli';
import { withClis } from '../support/clis';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

/** The program each member of the open template is on, in order (its second step's rows). */
const memberClis = (page: Page) =>
  page
    .getByRole('dialog')
    .locator('.member-row')
    .evaluateAll((rows) => rows.map((r) => r.querySelector('.member-row-name .muted')?.textContent));

test.describe('templates on the CLIs that can run here', () => {
  test("a new template has a member for each CLI installed here only, also when opened before the CLIs' statuses came, and an example picked before they came gives them its roles", async ({
    page,
  }) => {
    // The page reloaded and the template opened while the statuses were still on their way.
    let release = () => {};
    let held = Promise.resolve();
    await page.route(/\/api\/providers$/, async (route) => {
      await held;
      await route.continue();
    });
    const openHeld = async () => {
      held = new Promise<void>((resolve) => (release = resolve));
      await page.reload();
      await openNewChat(page);
      await openMoreSettings(page);
      await page.locator('.template-library > summary').click();
      await page.locator('.preset-card.new-template .preset-main').click();
    };
    await openHeld();
    const editor = page.getByRole('dialog');
    await expect(editor.getByRole('heading', { name: 'New template' })).toBeVisible();
    // A new one in three steps: what the team does, then who goes first, where its members are.
    await expect(editor.getByRole('heading', { name: en.template.flow.whatTitle })).toBeVisible();
    await flowNext(editor).click();
    // Not one member per CLI, installed or not: none until the statuses come.
    expect(await memberClis(page)).toEqual([]);
    release();
    // Then one for each CLI installed and signed in here (the test server's three).
    await expect.poll(() => memberClis(page)).toEqual(['Claude Code', 'Codex', 'Grok']);
    // Nothing was changed by the user: closing asks nothing.
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    // Again, with an example picked before they came, whose roles had no members to go to: the members
    // come with its roles, one for each.
    await openHeld();
    const example = en.template.flow.examples[1];
    await editor.getByRole('button', { name: example.label }).click();
    await flowNext(editor).click();
    expect(await memberClis(page)).toEqual([]);
    release();
    await expect.poll(() => memberClis(page)).toEqual(['Claude Code', 'Codex']);
    await expect(editor.locator('.member-row-role')).toHaveText(example.roles);
  });

  test.describe('without Grok', () => {
    test.use({ missingClis: notInstalledBut(['codex']) });

    test("a template's member on a CLI not installed here moves to one that is, says so, and the template can be saved so", async ({
      page,
    }) => {
      await openNewChat(page);
      await openMoreSettings(page);
      await page.locator('.template-library > summary').click();
      // A new template: only the two installed.
      await page.locator('.preset-card.new-template .preset-main').click();
      const editor = page.getByRole('dialog');
      await flowNext(editor).click();
      await expect.poll(() => memberClis(page)).toEqual(['Claude Code', 'Codex']);
      await page.keyboard.press('Escape');
      // A built-in one (opened at its summary): Grok's member moves to a CLI that can run (both are
      // taken, so the first).
      await page.locator('.preset-card', { hasText: 'Three-way debate' }).locator('.preset-main').click();
      await changeStep(editor, en.template.flow.who);
      await expect.poll(() => memberClis(page)).toEqual(['Claude Code', 'Codex', 'Claude Code']);
      await expect(editor.locator('.member-row', { hasText: '@Skeptic' })).toBeVisible();
      await expect(editor).toContainText('Skeptic used a program that cannot run on this computer yet (not installed, or not signed in)');
      // Unchanged otherwise, it can still be saved as the user's, with the member moved.
      await expect(editor.getByRole('button', { name: 'Save as my template' })).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(editor).toBeHidden();
    });
  });
});

test.describe('templates', () => {
  test('a template saved from New automation is shared with New chat and the automation draft survives', async ({ page }) => {
    await page.getByRole('button', { name: en.newSchedule.title }).click();
    const task = page.getByRole('textbox', { name: en.newSchedule.task });
    const goal = page.getByRole('textbox', { name: en.schedule.goal });
    await task.fill('Review incoming work');
    await openFlowMore(page);
    await goal.fill('Each issue has an owner');
    await flowNext(page).click();
    await chooseWhen(page, 'On certain days');
    await flowNext(page).click();
    // New automation's under its summary's More settings, and New chat's under More settings.
    await openMoreSettings(page);
    const library = page.locator('.creation-fields .template-library');
    // The cards keep room above what follows them, the team checks.
    const checkRoomBelow = async () => {
      await page.locator('.new-chat-body').evaluate((pane) => pane.scrollTo(0, pane.scrollHeight));
      const [cards, checks] = await Promise.all([
        library.locator('.preset-row').boundingBox(),
        page.locator('.creation-fields .template-library + .team-editor').boundingBox(),
      ]);
      expect(checks!.y - (cards!.y + cards!.height)).toBeGreaterThanOrEqual(23);
    };
    await expect(library).toBeVisible();
    await library.locator('summary').click();
    await expect(library.locator('.preset-row')).toBeVisible();
    await checkRoomBelow();
    await library.getByRole('button', { name: /Three-way debate/ }).click();
    const editor = page.getByRole('dialog');
    await editor.getByRole('textbox', { name: en.template.name, exact: true }).fill('Triage crew');
    await editor.getByRole('button', { name: en.template.saveCopy }).click();
    await expect(editor).toBeHidden();
    await expect(library.getByRole('button', { name: /Triage crew/ })).toBeVisible();
    await openNewChat(page);
    await openMoreSettings(page);
    await library.locator('summary').click();
    await expect(library.getByRole('button', { name: /Triage crew/ })).toBeVisible();
    await checkRoomBelow();
    // Left for New chat: the automation's draft is offered first, then continues where it was.
    await page.getByRole('button', { name: en.newSchedule.title }).click();
    await expect(page.getByRole('region', { name: en.flow.draftKept })).toContainText('Review incoming work');
    await page.getByRole('button', { name: en.flow.resume }).click();
    await expect(page.locator('.flow-summary')).toContainText('Weekdays at 09:00');
    await changeStep(page, en.schedule.flow.what);
    await expect(task).toHaveValue('Review incoming work');
    await expect(goal).toHaveValue('Each issue has an owner');
  });

  test('a template closed with changes is kept as a draft, which the library offers to continue or discard', async ({ page }) => {
    await openNewChat(page);
    await openMoreSettings(page);
    await page.locator('.template-library > summary').click();
    await page.locator('.preset-card.new-template .preset-main').click();
    const editor = page.getByRole('dialog', { name: 'New template' });
    // An example says what the team does, and gives the members their roles in order.
    await editor.getByRole('button', { name: en.template.flow.examples[1].label }).click();
    await expect(editor.getByRole('textbox', { name: en.template.description })).toHaveValue(en.template.flow.examples[1].text);
    await flowNext(editor).click();
    await expect(editor.locator('.member-row-role')).toHaveText(en.template.flow.examples[1].roles);
    await flowNext(editor).click();
    await expect(editor.locator('.flow-summary')).toContainText(
      `First @Claude (${en.template.flow.examples[1].roles[0]}), then @Codex (${en.template.flow.examples[1].roles[1]}).`,
    );
    await editor.getByRole('textbox', { name: 'Template name' }).fill('Draft pair');
    // Closed without asking: kept.
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    const library = page.locator('.template-library');
    await expect(library.locator('> summary')).toContainText(en.flow.draftKept);
    const draft = library.getByRole('region', { name: en.flow.draftKept });
    await expect(draft).toContainText('Draft pair');
    await expect(draft).toContainText(en.flow.stoppedAt(3, en.template.flow.confirmTitle));
    await draft.getByRole('button', { name: en.flow.resume }).click();
    await expect(editor.getByRole('textbox', { name: 'Template name' })).toHaveValue('Draft pair');
    await page.keyboard.press('Escape');
    // Opening another one asks to discard it first; kept when the user says no.
    let asked = '';
    page.once('dialog', (d) => {
      asked = d.message();
      void d.dismiss();
    });
    await page.locator('.preset-card', { hasText: 'Three-way debate' }).locator('.preset-main').click();
    await expect.poll(() => asked).toBe(en.flow.confirmDiscard);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(draft).toBeVisible();
    // Continued and created, it is a template and the draft is gone.
    await draft.getByRole('button', { name: en.flow.resume }).click();
    await editor.getByRole('button', { name: en.flow.create, exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(page.locator('.preset-card', { hasText: 'Draft pair' })).toBeVisible();
    await expect(draft).toHaveCount(0);
  });

  test('the built-in templates are listed, and one opens to show its members', async ({ page }) => {
    await openNewChat(page);
    await openMoreSettings(page);
    await page.locator('.template-library > summary').click();
    const card = page.locator('.preset-card', { hasText: 'Three-way debate' });
    await expect(card).toBeVisible();
    await expect(card).toContainText('Built-in');
    await card.locator('.preset-main').click();
    const editor = page.getByRole('dialog');
    await expect(editor).toBeVisible();
    // A template that exists opens at its summary: the team in one sentence.
    await expect(editor.getByRole('heading', { name: en.template.flow.confirmTitle })).toBeVisible();
    for (const name of ['Proposer', 'Pragmatist', 'Skeptic']) await expect(editor.locator('.flow-summary')).toContainText(`@${name}`);
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
  });

  test("a template's members are rows: Move up and Move down (or Alt + arrows) change the order, and Add a member lists every program", async ({
    page,
  }) => {
    await openNewChat(page);
    await openMoreSettings(page);
    await page.locator('.template-library > summary').click();
    await page.locator('.preset-card', { hasText: 'Architect → Builder → Reviewer' }).locator('.preset-main').click();
    const editor = page.getByRole('dialog');
    await changeStep(editor, en.template.flow.who);
    const names = () => editor.locator('.member-row-name strong').allTextContents();
    expect(await names()).toEqual(['@Architect', '@Builder', '@Reviewer']);
    // The first cannot move up, the last cannot move down.
    await expect(editor.getByRole('button', { name: 'Move up @Architect' })).toBeDisabled();
    await expect(editor.getByRole('button', { name: 'Move down @Reviewer' })).toBeDisabled();
    await editor.getByRole('button', { name: 'Move down @Architect' }).click();
    expect(await names()).toEqual(['@Builder', '@Architect', '@Reviewer']);
    // The focus stays on the button that moved it, and Alt + ↑ moves it back.
    await expect(editor.getByRole('button', { name: 'Move down @Architect' })).toBeFocused();
    await page.keyboard.press('Alt+ArrowUp');
    expect(await names()).toEqual(['@Architect', '@Builder', '@Reviewer']);
    await expect(editor.getByRole('button', { name: 'Move up @Architect' })).toBeDisabled();
    // Its settings, folded: the name, the program and the role.
    await editor.getByRole('button', { name: 'Detailed settings @Builder' }).click();
    await expect(editor.getByRole('textbox', { name: 'Member name' })).toHaveValue('Builder');
    // Add a member lists every program, and opens the new member's settings.
    await editor.getByRole('button', { name: '＋ Add a member' }).click();
    const list = editor.getByRole('group', { name: 'Add member' });
    await expect(list.getByRole('button')).toHaveCount(12);
    await list.getByRole('button', { name: '＋ Codex' }).click();
    expect(await names()).toHaveLength(4);
    await expect(editor.getByRole('textbox', { name: 'Member name' })).toHaveCount(2);
    // The summary says the new order and the new member: Architect moved after Builder, the new one last.
    await editor.getByRole('button', { name: 'Move down @Architect' }).click();
    const order = await names();
    expect(order.slice(0, 3)).toEqual(['@Builder', '@Architect', '@Reviewer']);
    expect(order).toHaveLength(4);
    await editor.getByRole('button', { name: 'Next', exact: true }).click();
    const summary = (await editor.locator('.flow-summary').textContent())!;
    const at = order.map((name) => summary.indexOf(name));
    expect(
      at.every((i) => i >= 0),
      summary,
    ).toBe(true);
    expect(at, summary).toEqual([...at].sort((a, b) => a - b));
    await expect(editor.getByRole('button', { name: en.template.saveCopy })).toBeEnabled();
  });

  test('the lead agent can pick a template as it is', async ({ page, relay }) => {
    // Six turns, one after another (three members, two rounds): on a busy Windows runner each starts seconds
    // after the one before (its snapshot's git processes), 6 to 10 seconds a turn in all.
    test.setTimeout(150_000);
    const id = await startChat(page, 'Should we rewrite it? e2e:template=builtin-debate');
    await expect(await proposedTeam(page)).toContainText('Using the template "Three-way debate"');
    await page.getByRole('button', { name: 'Confirm team' }).click();
    // Its two rounds: each member answers in the first, and in the second has nothing to add. Checked
    // once the run is over, so that a slow runner's second round is not taken for the first.
    await settled(relay, id, 2 * TURN_MS);
    for (const [name, label] of [
      ['Proposer', 'Claude Code'],
      ['Pragmatist', 'Codex'],
      ['Skeptic', 'Grok'],
    ] as const) {
      const [first, second] = [replies(page, name).first(), replies(page, name).nth(1)];
      await expect(first.locator('.provider-tag')).toHaveText(label);
      await expect(first).toContainText('You said: “Should we rewrite it?”.');
      await expect(second).toContainText('Nothing to add (PASS)');
    }
    await expect(page.locator('.msg-agent')).toHaveCount(6);
  });

  test('a team the lead agent designed can be saved as a template', async ({ page }) => {
    await startChat(page, 'Plan the release e2e:team=claude,grok e2e:name=Release_crew');
    await confirmTeam(page);
    await finishedReply(page, 'Grok');
    // Folded once confirmed: opened again to save it.
    await unfoldPlan(page);
    const plan = page.locator('.plan-card').last();
    // It asks for the template's name, the team's by default.
    page.once('dialog', (d) => {
      expect(d.defaultValue()).toBe('Release crew');
      void d.accept(d.defaultValue());
    });
    await plan.getByRole('button', { name: 'Save as template' }).click();
    await expect(plan).toContainText('Saved as the template "Release crew"');

    await page.getByRole('button', { name: 'New chat' }).first().click();
    await openMoreSettings(page);
    await page.locator('.template-library > summary').click();
    await expect(page.locator('.preset-card', { hasText: 'Release crew' })).toBeVisible();
  });
});
