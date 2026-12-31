import type { Conversation, MemoryView, SettingsView } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { en } from '../../src/web/locales/en';
import {
  changeStep,
  chooseChatAction,
  finishedReply,
  flowNext,
  openFlowMore,
  openLeadPart,
  saveLead,
  openTeamChat,
  openTeamTemplates,
  send,
  startChat,
  openMoreSettings,
  openNewAutomation,
  openMenu,
} from '../support/app';
import { needsRelaySandbox, withClis } from '../support/clis';

/*
 * The lead agent helping outside a conversation's team: writing a template, team checks and an
 * automation in their editors, a schedule a member proposes in its reply, organizing the sidebar's
 * groups, and naming new chats. The fake lead agent's answers are `templateReply`, `checksReply`,
 * `scheduleReply`, `organizeReply` and `titleIn` in `fake-cli/lib/plan.cjs`.
 */

test.describe("the lead agent's drafts in the editors", () => {
  test('writes a new template, which can be undone, and is kept once saved', async ({ page }) => {
    await openTeamTemplates(page);
    await page.locator('.preset-card.new-template .preset-main').click();
    const editor = page.getByRole('dialog', { name: 'New template' });
    const name = editor.getByRole('textbox', { name: 'Template name' });
    const rows = editor.locator('.member-row-name strong');
    // Fill it in for me: the lead member's draft, above the step, its box ready.
    await editor.getByRole('button', { name: en.flow.fill }).click();
    await expect(editor.getByRole('textbox', { name: en.templateDraft.title })).toBeFocused();
    await editor.getByRole('textbox', { name: en.templateDraft.title }).fill('A team to review pull requests');
    await editor.getByRole('button', { name: en.templateDraft.submit }).click();
    const result = editor.locator('.team-reviser-result');
    await expect(result).toContainText('The fake lead agent wrote a review pair.');
    await expect(result).toContainText('named it "Review pair"');
    await expect(result).toContainText('rewrote the description');
    // A draft in the steps, to look over: the members, then the name.
    await flowNext(editor).click();
    await expect(rows).toHaveText(['@Reviewer', '@Tester']);
    await flowNext(editor).click();
    await expect(name).toHaveValue('Review pair');
    // Undo puts the editor back as it was.
    await result.getByRole('button', { name: 'Undo' }).click();
    await expect(name).toHaveValue('');
    await expect(editor.locator('.flow-summary')).not.toContainText('@Reviewer');
    // Asked again, and created.
    await editor.getByRole('textbox', { name: en.templateDraft.title }).fill('A team to review pull requests');
    await editor.getByRole('button', { name: en.templateDraft.submit }).click();
    await expect(name).toHaveValue('Review pair');
    await editor.getByRole('button', { name: en.flow.create, exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(page.locator('.preset-card', { hasText: 'Review pair' })).toBeVisible();
  });

  test("applies a new template's draft asked before the CLIs' statuses came, which leave its team as the lead agent wrote it", async ({
    page,
  }) => {
    // A slow start (Windows probes each CLI): the statuses come while the lead agent writes the template.
    // Before, their team replaced the one it was asked about, and its answer was dropped as stale.
    let releaseStatuses!: () => void;
    const statuses = new Promise<void>((r) => (releaseStatuses = r));
    await page.route(/\/api\/providers(\?.*)?$/, async (route) => {
      await statuses;
      await route.continue();
    });
    let releaseDraft!: () => void;
    const draftHeld = new Promise<void>((r) => (releaseDraft = r));
    await page.route('**/api/presets/draft', async (route) => {
      const response = await route.fetch();
      await draftHeld;
      await route.fulfill({ response });
    });
    await page.reload();
    await openTeamTemplates(page);
    await page.locator('.preset-card.new-template .preset-main').click();
    const editor = page.getByRole('dialog', { name: 'New template' });
    await editor.getByRole('button', { name: en.flow.fill }).click();
    await editor.getByRole('textbox', { name: en.templateDraft.title }).fill('A team to review pull requests');
    await editor.getByRole('button', { name: en.templateDraft.submit }).click();
    // The statuses come, and the page takes them, while the lead agent's answer is on its way.
    const came = page.waitForResponse(/\/api\/providers(\?.*)?$/);
    releaseStatuses();
    await came;
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 100))));
    releaseDraft();
    const result = editor.locator('.team-reviser-result');
    await expect(result).toContainText('The fake lead agent wrote a review pair.');
    await flowNext(editor).click();
    await expect(editor.locator('.member-row', { hasText: '@Reviewer' })).toBeVisible();
    await expect(editor.getByText(en.templateDraft.changedMeanwhile)).toHaveCount(0);
  });

  test("writes a chat's team checks after reading its project, kept once the team is saved", async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    await chooseChatAction(page, 'Team settings');
    const drawer = page.getByRole('dialog', { name: 'Team settings' });
    const checks = drawer.locator('.checks-editor');
    await checks.locator('> summary').click();
    await checks.getByRole('button', { name: en.flow.fill }).click();
    await drawer.getByRole('textbox', { name: en.checksDraft.title }).fill('Run the tests, and keep the secrets out');
    await drawer.getByRole('button', { name: en.checksDraft.submit }).click();
    const result = drawer.locator('.checks-editor .team-reviser-result');
    await expect(result).toContainText('The fake lead agent read the project and wrote the checks.');
    await expect(result).toContainText('protected .env');
    await expect(result).toContainText('added the command npm test');
    // The rules as sentences, their fields under Detailed settings.
    await expect(checks.locator('.check-rule-text')).toHaveText([en.checks.flow.paths('.env'), en.checks.flow.command('npm test')]);
    await openFlowMore(checks, en.flow.details);
    await expect(drawer.getByRole('textbox', { name: 'Protected paths' })).toHaveValue('.env');
    await expect(drawer.getByRole('textbox', { name: en.checks.commandRun })).toHaveValue('npm test');
    // The team drawer's own "Ask the lead agent", for its team, is apart from it.
    await expect(drawer.getByRole('textbox', { name: 'Ask the lead member' })).toHaveCount(1);
    // Undo takes back the lead agent's rules only: a member renamed since keeps its new name.
    await drawer.getByRole('textbox', { name: 'Member name' }).fill('Claudia');
    await result.getByRole('button', { name: 'Undo' }).click();
    await expect(drawer.getByRole('textbox', { name: 'Protected paths' })).toHaveValue('');
    await expect(drawer.getByRole('textbox', { name: 'Member name' })).toHaveValue('Claudia');
    await drawer.getByRole('textbox', { name: en.checksDraft.title }).fill('Run the tests, and keep the secrets out');
    await drawer.getByRole('button', { name: en.checksDraft.submit }).click();
    await expect(drawer.getByRole('textbox', { name: 'Protected paths' })).toHaveValue('.env');
    await expect(drawer.getByRole('textbox', { name: 'Member name' })).toHaveValue('Claudia');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer).toBeHidden();
    const conv = await relay.api<Conversation>(`/api/conversations/${id}`);
    expect(conv.settings.checks).toMatchObject({ protectedPaths: ['.env'], commands: [{ run: 'npm test' }] });
    expect(conv.agents.map((a) => a.name)).toEqual(['Claudia']);
  });

  test('fills in a new automation from a sentence', async ({ page }) => {
    await openNewAutomation(page);
    await page.getByRole('button', { name: en.flow.fill }).click();
    await page.getByRole('textbox', { name: en.scheduleDraft.title }).fill('Every evening, sum up what changed');
    await page.getByRole('button', { name: en.scheduleDraft.submit }).click();
    await expect(page.locator('.team-reviser-result')).toContainText('The fake lead agent set it for every evening.');
    await expect(page.getByRole('textbox', { name: en.newSchedule.task })).toHaveValue('Sum up what changed today.');
    // A draft to go through: its times on the next step, the summary on the last.
    await flowNext(page).click();
    await expect(page.getByRole('radio', { name: 'Every day', exact: true })).toBeChecked();
    await expect(page.locator('input[type="time"]')).toHaveValue('18:00');
    await flowNext(page).click();
    await expect(page.locator('.flow-summary')).toContainText('Every day at 18:00');
    await expect(page.getByRole('button', { name: en.newSchedule.create, exact: true })).toBeEnabled();
  });
});

test.describe('with an open agent as the lead agent', () => {
  withClis('pi');

  test("drafts in an empty folder its sandbox may read, outside Harness Relay's temporary folder", async ({ page, relay }) => {
    needsRelaySandbox('pi');
    await relay.api('/api/settings', { method: 'PUT', body: { lead: { provider: 'pi' } } });
    await page.reload();
    await openNewAutomation(page);
    await page.getByRole('button', { name: en.flow.fill }).click();
    await page.getByRole('textbox', { name: en.scheduleDraft.title }).fill('Every evening, sum up what changed');
    await page.getByRole('button', { name: en.scheduleDraft.submit }).click();
    await expect(page.locator('.team-reviser-result')).toContainText('The fake lead agent set it for every evening.', { timeout: 30_000 });
    await expect(page.getByRole('textbox', { name: en.newSchedule.task })).toHaveValue('Sum up what changed today.');
  });
});

test.describe('a schedule a member proposes in its reply', () => {
  test('is a card the user creates it from, changes in the form first, or dismisses', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Check the build every morning e2e:propose');
    const reply = await finishedReply(page, 'Claude');
    await expect(reply).not.toContainText('<schedule>');
    const card = reply.locator('.schedule-proposal');
    await expect(card).toContainText(en.proposal.title);
    await expect(card).toContainText('Check the build');
    await expect(card).toContainText(en.proposal.note);
    await card.getByRole('button', { name: en.proposal.create }).click();
    await expect(card).toContainText(en.proposal.created);
    await expect(card.getByRole('button')).toHaveCount(0);
    let conv = await relay.api<Conversation>(`/api/conversations/${id}`);
    expect(conv.schedule).toMatchObject({ text: 'Check the build', repeat: { kind: 'daily', time: '08:00' }, enabled: true });

    // Another, changed in the form before it is saved; it replaces the one there is.
    await send(page, 'At nine instead e2e:propose');
    const second = page.locator('.schedule-proposal').last();
    await expect(second).toContainText(en.proposal.replaces);
    await second.getByRole('button', { name: en.proposal.edit }).click();
    const drawer = page.getByRole('dialog', { name: 'Automation' });
    // It opens at the summary to confirm, each step a click away.
    await expect(drawer.locator('.flow-summary')).toContainText('Check the build');
    await changeStep(drawer, en.schedule.flow.what);
    const message = drawer.getByRole('textbox', { name: en.schedule.message });
    await expect(message).toHaveValue('Check the build');
    await message.fill('Check the build and the tests');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer).toBeHidden();
    await expect(second).toContainText(en.proposal.created);
    conv = await relay.api<Conversation>(`/api/conversations/${id}`);
    expect(conv.schedule?.text).toBe('Check the build and the tests');

    // One whose trigger needs an account the agent could not know: the form, or dismissing it.
    await send(page, 'When CI mails me e2e:propose=mail');
    const third = page.locator('.schedule-proposal').last();
    await expect(third).toContainText(en.proposal.gapAccount);
    await expect(third.getByRole('button', { name: en.proposal.create })).toBeDisabled();
    await third.getByRole('button', { name: en.proposal.dismiss }).click();
    await expect(third).toContainText(en.proposal.dismissed);
    conv = await relay.api<Conversation>(`/api/conversations/${id}`);
    expect(conv.schedule?.text).toBe('Check the build and the tests');
  });
});

test('the lead agent suggests groups for the sidebar, and applies the ones the user ticks', async ({ page, relay }) => {
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Invoice for ACME');
  await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Fix the build');
  // From the Groups section's ⋯, there once there are chats, before any group is made.
  const groups = page.getByRole('group', { name: 'Groups', exact: true });
  await groups.getByRole('button', { name: 'More for "Groups"', exact: true }).click();
  await openMenu(page).getByRole('menuitem', { name: en.groupsDraft.open }).click();
  const dialog = page.getByRole('dialog', { name: en.groupsDraft.title });
  await dialog.getByRole('button', { name: en.groupsDraft.ask }).click();
  await expect(dialog).toContainText('The fake lead agent put them all in one group.');
  await expect(dialog.getByRole('checkbox', { name: 'E2E projects', exact: true })).toBeChecked();
  const moveInvoice = dialog.getByRole('checkbox', { name: /Invoice for ACME/ });
  await expect(moveInvoice).toBeChecked();
  // Without its new group, a move into it cannot be made.
  await dialog.getByRole('checkbox', { name: 'E2E projects', exact: true }).uncheck();
  await expect(moveInvoice).toBeDisabled();
  await expect(dialog.getByRole('button', { name: /^Apply/ })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: 'E2E projects', exact: true }).check();
  await dialog.getByRole('button', { name: en.groupsDraft.apply(3) }).click();
  await expect(dialog).toBeHidden();
  const group = groups.getByRole('region', { name: 'E2E projects' });
  await expect(group).toContainText('Invoice for ACME');
  await expect(group).toContainText('Fix the build');
});

test.describe('naming new chats', () => {
  test.use({ serverEnv: { RELAY_CHAT_TITLES: 'on' } });

  test('the lead agent names a new chat after its first message, until it is turned off in Settings', async ({ page, relay }) => {
    await startChat(page, 'Can you find out why the test is flaky e2e:title=Flaky_test_hunt');
    await expect(page.locator('.conv-list').getByText('Flaky test hunt')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    // A folded row of the lead member's card, as long-term memory's and suggestions to explore's, on by default.
    const row = await openLeadPart(page, 'Name new chats');
    await expect(row.locator(':scope > summary')).toContainText(en.settings.chatTitlesSummary);
    const titles = row.getByRole('checkbox', { name: en.settings.chatTitlesOn });
    await expect(titles).toBeChecked();
    await titles.uncheck();
    // The Lead member card renders no manual Save button and saves immediately on change.
    const card = page.locator('#settings-lead');
    await expect(card.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    // Turning off Name new chats saves immediately without any Save button.
    await expect.poll(async () => (await relay.api<SettingsView>('/api/settings')).chatTitles).toBe(false);
    await expect(card.locator('.saved-note')).toHaveText('Saved');
    await expect(row.locator('.saved-note')).toHaveCount(0);
    // Folded and opened again, the row keeps its saved value.
    await row.locator(':scope > summary').click();
    await row.locator(':scope > summary').click();
    await expect(titles).not.toBeChecked();

    // A part that fails to auto-save says why, keeps the user's change, and offers Retry without disturbing earlier saved parts.
    const memory = await openLeadPart(page, 'Long-term memory');
    await page.route('**/api/memory/settings', (route) => route.fulfill({ status: 500, json: { error: 'The disk is full' } }), {
      times: 1,
    });
    await memory.getByRole('checkbox', { name: 'Let members read and save long-term memory' }).check();
    await expect(memory.locator('.error-line')).toContainText('The disk is full');
    expect((await relay.api<SettingsView>('/api/settings')).chatTitles).toBe(false);
    expect((await relay.api<MemoryView>('/api/memory')).settings.enabled).toBe(false);
    await expect(memory.getByRole('checkbox', { name: 'Let members read and save long-term memory' })).toBeChecked();
    await memory.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(memory.locator('.error-line')).toHaveCount(0);
    await saveLead(page);
    expect((await relay.api<SettingsView>('/api/settings')).chatTitles).toBe(false);
    expect((await relay.api<MemoryView>('/api/memory')).settings.enabled).toBe(true);

    // Clearing archiveRetentionDays shows an inline alert without coercing to 0, and invalid embedding URL shows
    // inline validation without blocking unrelated switches or looping when vector recall is turned off.
    const adv = memory.locator('details.memory-advanced');
    await adv.locator(':scope > summary').click();
    const retentionInput = adv.getByLabel(en.longTerm.archiveRetention);
    await retentionInput.fill('');
    await expect(adv).toContainText(en.longTerm.archiveRetentionError);
    expect((await relay.api<MemoryView>('/api/memory')).settings.archiveRetentionDays ?? 30).toBe(30);
    await retentionInput.fill('45');
    await expect.poll(async () => (await relay.api<MemoryView>('/api/memory')).settings.archiveRetentionDays).toBe(45);

    const embToggle = adv.getByRole('checkbox', { name: en.longTerm.embeddingEnabled });
    await embToggle.check();
    await expect.poll(async () => (await relay.api<MemoryView>('/api/memory')).settings.embedding?.enabled).toBe(true);
    const embUrl = adv.getByLabel(en.longTerm.embeddingUrl);
    await embUrl.fill('http://192.168.1.50:11434');
    await expect(adv).toContainText(en.longTerm.embeddingUrlError);
    await expect(adv.locator(':scope > summary')).toContainText(en.longTerm.advancedNeedsFix);
    // Unrelated memory switch still saves immediately while embedding URL is invalid.
    const reviewToggle = memory.getByRole('checkbox', { name: en.longTerm.review });
    await reviewToggle.check();
    await expect.poll(async () => (await relay.api<MemoryView>('/api/memory')).settings.review).toBe(true);
    await expect(embUrl).toHaveValue('http://192.168.1.50:11434');
    // Turning local vector recall off with the invalid URL settles cleanly in a single PUT (never loops).
    let disablePuts = 0;
    await page.route('**/api/memory/settings', async (route) => {
      if (route.request().method() === 'PUT') disablePuts += 1;
      await route.continue();
    });
    await embToggle.uncheck();
    await expect.poll(async () => (await relay.api<MemoryView>('/api/memory')).settings.embedding?.enabled).toBe(false);
    await page.waitForTimeout(250);
    expect(disablePuts).toBe(1);
    await page.unroute('**/api/memory/settings');

    // SuggestionsSection transient failure shows Retry and persists on Retry.
    const suggestions = await openLeadPart(page, 'Suggestions to explore');
    await page.route('**/api/suggestions/settings', (route) => route.fulfill({ status: 500, json: { error: 'Suggestions store busy' } }), {
      times: 1,
    });
    await suggestions.getByRole('checkbox', { name: en.suggestions.enabled }).check();
    await expect(suggestions.locator('.error-line')).toContainText('Suggestions store busy');
    await suggestions.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(suggestions.locator('.error-line')).toHaveCount(0);
    await expect.poll(async () => (await relay.api<{ settings: { enabled: boolean } }>('/api/suggestions')).settings.enabled).toBe(true);

    // LeadCard itself (`PUT /api/settings`) transient failure shows Retry and persists on Retry.
    await page.route('**/api/settings', (route) => route.fulfill({ status: 500, json: { error: 'Lead save failed' } }), {
      times: 1,
    });
    await titles.check();
    await expect(card.locator(':scope > .autosave-error-row .error-line')).toContainText('Lead save failed');
    await card.locator(':scope > .autosave-error-row').getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(card.locator(':scope > .autosave-error-row')).toHaveCount(0);
    await expect.poll(async () => (await relay.api<SettingsView>('/api/settings')).chatTitles).toBe(true);
    await titles.uncheck();
    await expect.poll(async () => (await relay.api<SettingsView>('/api/settings')).chatTitles).toBe(false);

    await page.reload();
    await openLeadPart(page, 'Name new chats');
    await expect(titles).not.toBeChecked();
    await startChat(page, 'Second question e2e:title=Not_this_one');
    await expect(page.locator('.chat-head')).toContainText('Second question');
    await expect(page.locator('.conv-list').getByText('Not this one')).toHaveCount(0);
  });
});
