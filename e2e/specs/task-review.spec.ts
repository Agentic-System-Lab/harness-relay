import type { Conversation, ConversationGroup, TaskBoard } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
import { expect, test } from '../fixtures';
import { chooseToCreate, finishedReply, rowMenu, send, showTaskList, TURN_MS, newProjectPage } from '../support/app';
import type { RelayServer } from '../support/relay';

/*
 * A project's task review (docs/architecture.md, "Projects"): New project asks for it (going on automatically by
 * default, placed above manual review), a manual-review task done for now waits for the user's review with its
 * messages to the other tasks held, and Approve and continue (in the chat or in For me to handle) sends them on;
 * Project settings changes the project's name, goal, default permission, how it starts and its review, each saying
 * what the change does.
 */

/** A project made through the API, its review choice given, with chats of one member each in it (their ids by title). */
async function project(relay: RelayServer, name: string, review: 'manual' | 'auto', titles: string[]) {
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name } });
  await relay.api(`/api/groups/${group.id}/task`, { method: 'PUT', body: { task: true, goal: 'Ship v2', review } });
  const chats: Record<string, string> = {};
  for (const title of titles) {
    const conv = await relay.api<Conversation>('/api/conversations', {
      body: {
        title,
        groupId: group.id,
        agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'You are Claude.' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 8, permission: 'read-only', cwd: relay.workDir },
      },
    });
    chats[title] = conv.id;
  }
  return { id: group.id, chats };
}

test('New project is a page as New chat is, and asks how its tasks go on once done, going on automatically by default', async ({
  page,
  relay,
}) => {
  await chooseToCreate(page, 'New project');
  // A page of its own, as New chat and New automation are, not a dialog.
  await expect(page).toHaveURL(/#\/new-project$/);
  await expect(page.getByRole('heading', { level: 1, name: en.sidebar.newProject })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const dialog = newProjectPage(page);
  // What a project is, then Change the lead member → as on New chat; no list of what changes for a group's chats.
  await expect(dialog).not.toContainText(en.taskGroup.makeEffects[0]!);
  await dialog.getByRole('textbox', { name: en.taskGroup.nameLabel }).fill('Draft kept');
  await dialog.getByRole('link', { name: en.newChat.changeLead }).click();
  await expect(page).toHaveURL(/#\/settings\/lead$/);
  // Settings offers the way back, and the draft is as it was.
  await page.getByRole('link', { name: en.taskGroup.returnToDraft }).click();
  await expect(page).toHaveURL(/#\/new-project$/);
  await expect(dialog.getByRole('textbox', { name: en.taskGroup.nameLabel })).toHaveValue('Draft kept');
  // File permission, lead review, soft budget limit, how to start and task review live under More settings, folded by default.
  const more = dialog.locator('details.chat-options.more-settings');
  const moreSummary = more.locator('> summary');
  await expect(moreSummary).toContainText(en.permissions.auto.label);
  await expect(moreSummary).toContainText(en.team.leadReviewLine.off);
  await expect(moreSummary).toContainText(en.taskGroup.review.auto.label);
  await moreSummary.click();
  const perm = more.getByRole('group', { name: en.team.permission });
  const leadReviewBlock = more.locator('.lead-review');
  const leadReview = leadReviewBlock.getByRole('checkbox', { name: en.team.leadReview });
  const budget = more.locator('.budget-fields');
  const review = more.getByRole('group', { name: en.taskGroup.review.legend });
  await expect(leadReview).not.toBeChecked();
  await expect(leadReview).toHaveAccessibleDescription(en.team.leadReviewHint.off);
  // Order: File permission -> Lead review -> Soft budget limit -> How to start -> Task review.
  const [permBox, leadReviewBox, budgetBox, start, below] = await Promise.all([
    perm.boundingBox(),
    leadReviewBlock.boundingBox(),
    budget.boundingBox(),
    more.getByRole('group', { name: en.taskGroup.start.legend }).boundingBox(),
    review.boundingBox(),
  ]);
  expect(permBox!.y + permBox!.height).toBeLessThanOrEqual(leadReviewBox!.y + 1);
  expect(leadReviewBox!.y + leadReviewBox!.height).toBeLessThanOrEqual(budgetBox!.y + 1);
  expect(budgetBox!.y + budgetBox!.height).toBeLessThanOrEqual(start!.y + 1);
  expect(start!.y + start!.height).toBeLessThanOrEqual(below!.y + 1);
  await leadReview.check();
  await expect(leadReview).toHaveAccessibleDescription(en.team.leadReviewHint.on);
  await expect(moreSummary).toContainText(en.team.leadReviewLine.on);
  await budget.locator('input').first().fill('12');
  await expect(moreSummary).toContainText('Soft budget limit $12');
  // Task review options: auto is first and selected by default; manual is below it.
  const autoRadio = review.getByRole('radio', { name: new RegExp(en.taskGroup.review.auto.label) });
  const manualRadio = review.getByRole('radio', { name: new RegExp(en.taskGroup.review.manual.label) });
  await expect(autoRadio).toBeChecked();
  await expect(review).toContainText(en.taskGroup.review.auto.hint);
  const [autoBox, manualBox] = await Promise.all([autoRadio.boundingBox(), manualRadio.boundingBox()]);
  expect(autoBox!.y + autoBox!.height).toBeLessThanOrEqual(manualBox!.y + 1);
  // A long form: the round ↓ at the start of the buttons' row says more is below, scrolls the fields there, and goes
  // once they end, as on New chat.
  await page.setViewportSize({ width: 390, height: 700 });
  const hint = dialog.getByRole('button', { name: en.newChat.scrollDown });
  await expect(hint).toBeVisible();
  const [arrow, create] = await Promise.all([hint.boundingBox(), dialog.getByRole('button', { name: en.taskGroup.create }).boundingBox()]);
  expect(arrow!.x + arrow!.width).toBeLessThanOrEqual(create!.x);
  const fields = page.getByRole('region', { name: en.sidebar.newProject });
  await hint.click();
  await expect.poll(() => fields.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await fields.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(hint).toHaveCount(0);
  await expect(review).toBeInViewport();
  await page.setViewportSize({ width: 1280, height: 800 });
  // No warning that members may copy their chat into the project.
  await expect(dialog).not.toContainText('Members may copy what their own chat holds');
  await dialog.getByRole('textbox', { name: en.taskGroup.nameLabel }).fill('Reviewed');
  await dialog.getByRole('textbox', { name: en.taskGroup.goalLabel }).fill('Ship the v2 API');
  await more.getByRole('radio', { name: /start the tasks myself/ }).check();
  const request = page.waitForRequest((req) => req.method() === 'PUT' && /\/api\/groups\/[^/]+\/task$/.test(req.url()));
  await dialog.getByRole('button', { name: en.taskGroup.create }).click();
  expect((await request).postDataJSON()).toMatchObject({ leadReview: true, review: 'auto', start: 'manual', budget: { maxCostUsd: 12 } });
  await expect(dialog).toHaveCount(0);
  const group = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Reviewed')!;
  expect(group.task).toMatchObject({ leadReview: true, start: 'manual', budget: { maxCostUsd: 12 } });
  expect(group.task).not.toHaveProperty('review');
});

test('a task done waits for my review, its message held, and goes on once I approve it', async ({ page, relay }) => {
  test.setTimeout(TURN_MS * 3);
  const { id, chats } = await project(relay, 'Launch', 'manual', ['Schema', 'API']);
  await page.goto(`${relay.base}/#/c/${chats.Schema}`);
  await send(page, 'The endpoints can start e2e:taskmsg=API');
  const part = (await finishedReply(page, 'Claude')).locator('.task-part');
  await expect(part).toContainText('Sent to "API"');
  await expect(part).toContainText(en.taskGroup.heldMessage);
  // Relay's note: done, waiting for the user's review; Approve and continue beside it.
  const note = page.locator('.msg-system').last();
  await expect(note).toContainText('This task is done and waits for your review.', { timeout: TURN_MS });
  await expect(note.getByRole('button', { name: en.taskGroup.approve })).toBeVisible();

  // The board: in For me to handle, its row saying so, the message held and API not woken.
  await page.goto(`${relay.base}/#/task/${id}`);
  const pending = page.getByRole('region', { name: 'For me to handle' });
  const decision = pending.locator('.project-pending-decision');
  await expect(decision).toContainText('Schema');
  await expect(decision).toContainText(en.taskGroup.handBackReason['task-review']);
  await expect(pending.getByRole('link', { name: en.taskGroup.decideIn(en.taskGroup.reviewTask, 'Schema') })).toBeVisible();
  await showTaskList(page);
  await expect(page.locator('.task-thread').filter({ hasText: 'Schema' }).locator('.conv-status')).toHaveText(en.sidebar.reviewStatus);
  await expect(page.locator('.task-message').filter({ hasText: 'The endpoints can start' })).toContainText(en.taskGroup.heldMessage);
  expect((await relay.api<TaskBoard>(`/api/groups/${id}/task`)).waiting).toEqual({});

  // Approved from For me to handle: the message goes out and starts API's turn.
  await pending.getByRole('button', { name: en.taskGroup.decideIn(en.taskGroup.approve, 'Schema') }).click();
  await expect(pending).toContainText('Nothing to handle');
  await page.goto(`${relay.base}/#/c/${chats.API}`);
  await expect(page.getByText('Relay, for project messages 1/3')).toBeVisible({ timeout: TURN_MS });
  await finishedReply(page, 'Claude');
  // API's own turn, done, waits for the review in turn: approved from its chat this time.
  const apiNote = page.locator('.msg-system').last();
  await expect(apiNote).toContainText('This task is done and waits for your review.', { timeout: TURN_MS });
  await apiNote.getByRole('button', { name: en.taskGroup.approve }).click();
  await expect(page.locator('.msg-system').last()).toHaveText('You approved this task’s result, and the project goes on.');
});

test('a task whose replies did not pass something on says so beside Approve and continue, wherever I approve it', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 3);
  const { id, chats } = await project(relay, 'Launch', 'manual', ['Schema', 'API']);
  await page.goto(`${relay.base}/#/c/${chats.Schema}`);
  // A message to a task the project does not have: refused; asked again, it answers that none is needed.
  await send(page, 'The endpoints can start e2e:taskmsg=Nobody');
  await expect((await finishedReply(page, 'Claude')).locator('.task-part')).toContainText('"Nobody"');
  await expect(page.locator('.msg-system').last()).toContainText(
    "Something it wrote for the project was not sent or applied (its reply's project card says why): approving goes on without it.",
    { timeout: TURN_MS },
  );
  const warning = en.taskGroup.reviewUndone(1);
  const approve = en.taskGroup.decideIn(en.taskGroup.approve, 'Schema');
  await page.goto(`${relay.base}/#/task/${id}`);
  // For me to handle: under the task's sentence, describing its Approve and continue.
  const pending = page.getByRole('region', { name: 'For me to handle' });
  await expect(pending.locator('.task-review-undone')).toHaveText(warning);
  await expect(pending.getByRole('button', { name: approve })).toHaveAccessibleDescription(warning);
  // The task's row: a line of its own above its actions, whole on a narrow phone too.
  await showTaskList(page);
  const row = page.locator('.task-thread').filter({ has: page.locator('.task-thread-title', { hasText: 'Schema' }) });
  const line = row.locator('.task-review-undone');
  await expect(line).toHaveText(warning);
  await expect(row.getByRole('button', { name: approve })).toHaveAccessibleDescription(warning);
  await page.setViewportSize({ width: 320, height: 700 });
  const [said, button] = await Promise.all([line.boundingBox(), row.getByRole('button', { name: approve }).boundingBox()]);
  expect(said!.y + said!.height).toBeLessThanOrEqual(button!.y + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // Approved: nothing waits, nothing more is said.
  await pending.getByRole('button', { name: approve }).click();
  await expect(pending).toContainText('Nothing to handle');
  await expect(page.locator('.task-review-undone')).toHaveCount(0);
});

test('a planned task that waits for another says so on the map and in the list, and Start now starts it at once', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 3);
  await chooseToCreate(page, 'New project');
  const form = newProjectPage(page);
  await form.getByRole('textbox', { name: en.taskGroup.nameLabel }).fill('Minesweeper');
  await form.getByRole('textbox', { name: en.taskGroup.goalLabel }).fill('Build a minesweeper web game');
  await form.locator('details.chat-options.more-settings > summary').click();
  await form.getByRole('radio', { name: /starts them/ }).check();
  await form.getByRole('radio', { name: new RegExp(en.taskGroup.review.manual.label) }).check();
  await form.getByRole('button', { name: en.taskGroup.create }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Minesweeper' })).toBeVisible();
  // The rules, done, wait for my review; the page, planned to depend on them, waits too.
  await expect(page.locator('.project-pending-decision')).toContainText('Write the rules', { timeout: TURN_MS * 2 });
  await expect(page.locator('.task-map-node').filter({ hasText: 'Build the page' }).locator('.task-map-held')).toContainText(
    en.taskGroup.heldShort,
  );
  await showTaskList(page);
  const row = page.locator('.task-thread').filter({ has: page.locator('.task-thread-title', { hasText: 'Build the page' }) });
  await expect(row).toContainText(en.taskGroup.heldReview(['Write the rules']));
  const build = (await relay.api<Conversation[]>('/api/conversations')).find((c) => c.title === 'Build the page')!;
  expect((await relay.api<Conversation>(`/api/conversations/${build.id}`)).messages).toEqual([]);
  // Start now: the plan's first message goes, before the review, and the task waits no longer.
  await row.getByRole('button', { name: en.taskGroup.decideIn(en.taskGroup.startNow, 'Build the page') }).click();
  await expect(row).not.toContainText(en.taskGroup.heldReview(['Write the rules']));
  await expect(page.locator('.task-map-held')).toHaveCount(0);
  await page.goto(`${relay.base}/#/c/${build.id}`);
  await expect(page.locator('.msg-user').first()).toContainText('Build the game page from the rules');
  await finishedReply(page, 'Claude');
  // The rules still wait for my review.
  const rules = (await relay.api<Conversation[]>('/api/conversations')).find((c) => c.title === 'Write the rules')!;
  await page.goto(`${relay.base}/#/c/${rules.id}`);
  await expect(page.locator('.msg-system').last()).toContainText('This task is done and waits for your review.');
});

test('Project settings, a drawer as a chat’s team settings, change the name, goal, permission, start and review together, saying what each change does', async ({
  page,
  relay,
}) => {
  const { id } = await project(relay, 'Launch', 'manual', []);
  await page.goto(`${relay.base}/#/task/${id}`);
  // The page says how the project runs, beside its dates.
  const dates = page.locator('.project-dates');
  await expect(dates).toContainText(`${en.taskGroup.settings.permissionTerm}${en.permissions.auto.label}`);
  await expect(dates).toContainText(`${en.taskGroup.settings.leadReviewTerm}${en.taskGroup.settings.leadReviewValue.off}`);
  await expect(dates).toContainText(`${en.taskGroup.settings.reviewTerm}${en.taskGroup.settings.reviewValue.manual}`);
  const open = page.getByRole('button', { name: en.taskGroup.settings.open });
  await open.click();
  const dialog = page.getByRole('dialog', { name: en.taskGroup.settings.open });
  await expect(dialog).toHaveClass(/\bdrawer\b/);
  await expect(dialog).toContainText(en.taskGroup.settings.intro('Launch'));
  const name = dialog.getByRole('textbox', { name: en.taskGroup.nameLabel });
  const goal = dialog.getByRole('textbox', { name: en.taskGroup.goalLabel });
  await expect(name).toBeFocused();
  // Closing on what was typed asks first; kept, the drawer stays as it was.
  await name.fill('Launch draft');
  await page.keyboard.press('Escape');
  const discard = page.getByRole('alertdialog', { name: en.dialogs.discardTitle });
  await discard.getByRole('button', { name: en.dialogs.keepEditing }).click();
  await expect(discard).toHaveCount(0);
  await expect(name).toHaveValue('Launch draft');
  await name.fill('Launch');
  await expect(name).toHaveAccessibleDescription(en.taskGroup.settings.nameHelp);
  await expect(goal).toHaveAccessibleDescription(en.taskGroup.settings.goalHelpNoTasks);
  await expect(dialog).toContainText(en.taskGroup.settings.permissionHelp);
  await expect(dialog).toContainText(en.taskGroup.settings.leadReviewHelp);
  await expect(dialog).toContainText(en.taskGroup.settings.startHelp);
  const save = dialog.getByRole('button', { name: en.common.save });
  await expect(save).toBeDisabled();
  const review = dialog.getByRole('group', { name: en.taskGroup.review.legend });
  const autoOpt = review.getByRole('radio', { name: new RegExp(en.taskGroup.review.auto.label) });
  const manualOpt = review.getByRole('radio', { name: new RegExp(en.taskGroup.review.manual.label) });
  const [autoOptBox, manualOptBox] = await Promise.all([autoOpt.boundingBox(), manualOpt.boundingBox()]);
  expect(autoOptBox!.y + autoOptBox!.height).toBeLessThanOrEqual(manualOptBox!.y + 1);
  await expect(manualOpt).toBeChecked();
  await expect(review.getByRole('status')).toHaveText(en.taskGroup.settings.reviewHelp);
  await autoOpt.check();
  await expect(review.getByRole('status')).toHaveText(en.taskGroup.settings.reviewToAuto);
  await name.fill('Launch v2');
  await goal.fill('Ship the v2 API and its docs');
  const permissions = dialog.getByRole('group', { name: en.team.permission });
  const leadReviewBlock = dialog.locator('.lead-review');
  const leadReview = leadReviewBlock.getByRole('checkbox', { name: en.team.leadReview });
  await expect(leadReview).not.toBeChecked();
  // Order: File permission -> Lead review -> Soft budget limit (not folded in Advanced settings).
  await expect(dialog.locator('details .budget-fields')).toHaveCount(0);
  const [permBox, leadReviewBox, budgetBox] = await Promise.all([
    permissions.boundingBox(),
    leadReviewBlock.boundingBox(),
    dialog.locator('.budget-fields').boundingBox(),
  ]);
  expect(permBox!.y + permBox!.height).toBeLessThanOrEqual(leadReviewBox!.y + 1);
  expect(leadReviewBox!.y + leadReviewBox!.height).toBeLessThanOrEqual(budgetBox!.y + 1);
  await permissions.getByRole('button', { name: en.permissions['read-only'].label, exact: true }).click();
  await leadReview.check();
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(page.getByRole('heading', { level: 1, name: 'Launch v2' })).toBeVisible();
  await expect(page.locator('.task-goal')).toContainText('Ship the v2 API and its docs');
  await expect(dates).toContainText(`${en.taskGroup.settings.permissionTerm}${en.permissions['read-only'].label}`);
  await expect(dates).toContainText(`${en.taskGroup.settings.leadReviewTerm}${en.taskGroup.settings.leadReviewValue.on}`);
  await expect(dates).toContainText(`${en.taskGroup.settings.reviewTerm}${en.taskGroup.settings.reviewValue.auto}`);
  const group = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.id === id)!;
  expect(group.name).toBe('Launch v2');
  expect(group.task).toMatchObject({ goal: 'Ship the v2 API and its docs', permission: 'read-only', leadReview: true });
  expect(group.task).not.toHaveProperty('review');
});

test('a project with lead review enabled reviews planned tasks and pre-checks new tasks without altering existing tasks when toggled off', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 3);
  await chooseToCreate(page, 'New project');
  const form = newProjectPage(page);
  await form.getByRole('textbox', { name: en.taskGroup.nameLabel }).fill('Careful build');
  await form.getByRole('textbox', { name: en.taskGroup.goalLabel }).fill('Build the rules e2e:projectplan=1');
  const more = form.locator('details.chat-options.more-settings');
  await more.locator('> summary').click();
  await more.getByRole('checkbox', { name: en.team.leadReview }).check();
  await more.getByRole('radio', { name: new RegExp(en.taskGroup.start.auto.label) }).check();
  await form.getByRole('button', { name: en.taskGroup.create }).click();

  // Wait for the planned task to appear on the project page.
  await showTaskList(page);
  const taskLink = page.locator('.task-thread-title').first();
  await expect(taskLink).toBeVisible({ timeout: TURN_MS });
  const plannedTitle = (await taskLink.textContent())!.trim();
  const group = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Careful build')!;
  expect(group.task?.leadReview).toBe(true);

  // Open the planned task: it inherited leadReview and runs a lead review after the team finishes.
  await taskLink.click();
  await expect(page.locator('.review-card')).toBeVisible({ timeout: TURN_MS });
  const planned = (await relay.api<Conversation[]>('/api/conversations')).find((c) => c.title === plannedTitle)!;
  expect((await relay.api<Conversation>(`/api/conversations/${planned.id}`)).settings.leadReview).toBe(true);

  // Starting a New task in this project pre-checks lead review in More settings.
  await page.goto(`${relay.base}/#/task/${group.id}`);
  await page.getByRole('link', { name: en.taskGroup.newTaskIn('Careful build') }).click();
  const newTaskMore = page.locator('details.chat-options.more-settings');
  await expect(newTaskMore.locator('> summary')).toContainText(en.team.leadReviewLine.on);
  await newTaskMore.locator('> summary').click();
  await expect(newTaskMore.getByRole('checkbox', { name: en.team.leadReview })).toBeChecked();

  // Turning lead review off in Project settings keeps existing tasks reviewed, while subsequent new tasks start unchecked.
  await page.goto(`${relay.base}/#/task/${group.id}`);
  await page.getByRole('button', { name: en.taskGroup.settings.open }).click();
  const drawer = page.getByRole('dialog', { name: en.taskGroup.settings.open });
  await drawer.getByRole('checkbox', { name: en.team.leadReview }).uncheck();
  await drawer.getByRole('button', { name: en.common.save }).click();
  await expect(drawer).toHaveCount(0);
  expect((await relay.api<Conversation>(`/api/conversations/${planned.id}`)).settings.leadReview).toBe(true);

  await page.getByRole('link', { name: en.taskGroup.newTaskIn('Careful build') }).click();
  const afterMore = page.locator('details.chat-options.more-settings');
  await expect(afterMore.locator('> summary')).toContainText(en.team.leadReviewLine.off);
  await afterMore.locator('> summary').click();
  await expect(afterMore.getByRole('checkbox', { name: en.team.leadReview })).not.toBeChecked();

  // Make it a project dialog also places lead review under File permission, guards unsaved toggles,
  // persists leadReview, restores keptLeadReview after demotion, and clears it when unticked.
  const plain = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Converted' } });
  await page.reload();
  const groupRow = page.locator('.conv-group', { hasText: 'Converted' });
  await (await rowMenu(page, groupRow)).getByRole('menuitem', { name: en.taskGroup.make }).click();
  const makeDialog = page.getByRole('dialog', { name: en.taskGroup.makeTitle('Converted') });
  const makePerm = makeDialog.getByRole('group', { name: en.team.permission });
  const makeLrBlock = makeDialog.locator('.lead-review');
  const makeLr = makeLrBlock.getByRole('checkbox', { name: en.team.leadReview });
  await expect(makeLr).not.toBeChecked();
  const makeReview = makeDialog.getByRole('group', { name: en.taskGroup.review.legend });
  const makeAuto = makeReview.getByRole('radio', { name: new RegExp(en.taskGroup.review.auto.label) });
  const makeManual = makeReview.getByRole('radio', { name: new RegExp(en.taskGroup.review.manual.label) });
  await expect(makeAuto).toBeChecked();
  const [makeAutoBox, makeManualBox] = await Promise.all([makeAuto.boundingBox(), makeManual.boundingBox()]);
  expect(makeAutoBox!.y + makeAutoBox!.height).toBeLessThanOrEqual(makeManualBox!.y + 1);
  const [makePermBox, makeLrBox] = await Promise.all([makePerm.boundingBox(), makeLrBlock.boundingBox()]);
  expect(makePermBox!.y + makePermBox!.height).toBeLessThanOrEqual(makeLrBox!.y + 1);
  // Toggling lead review alone marks the dialog dirty; Escape prompts and Keep editing preserves it.
  await makeLr.check();
  await page.keyboard.press('Escape');
  const makeDiscard = page.getByRole('alertdialog', { name: en.dialogs.discardTitle });
  await makeDiscard.getByRole('button', { name: en.dialogs.keepEditing }).click();
  await expect(makeLr).toBeChecked();
  await makeDialog.getByRole('textbox', { name: en.taskGroup.goalLabel }).fill('Audit API');
  await makeDialog.getByRole('radio', { name: /start the tasks myself/ }).check();
  await makeDialog.getByRole('button', { name: en.taskGroup.make }).click();
  await expect(makeDialog).toHaveCount(0);
  expect((await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.id === plain.id)?.task?.leadReview).toBe(true);

  // Demote and reopen Make it a project: keptLeadReview restores the checkbox as ticked; unchecking clears it.
  await relay.api(`/api/groups/${plain.id}/task`, { method: 'PUT', body: { task: false } });
  await page.reload();
  const demotedRow = page.locator('.conv-group', { hasText: 'Converted' });
  await (await rowMenu(page, demotedRow)).getByRole('menuitem', { name: en.taskGroup.make }).click();
  const reopenDialog = page.getByRole('dialog', { name: en.taskGroup.makeTitle('Converted') });
  const reopenLr = reopenDialog.getByRole('checkbox', { name: en.team.leadReview });
  await expect(reopenLr).toBeChecked();
  await reopenLr.uncheck();
  await reopenDialog.getByRole('radio', { name: /start the tasks myself/ }).check();
  await reopenDialog.getByRole('button', { name: en.taskGroup.make }).click();
  await expect(reopenDialog).toHaveCount(0);
  expect((await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.id === plain.id)?.task?.leadReview).toBeUndefined();
});

test('a long held opening scrolls inside its preview without squeezing the chat header, and the navbar back link returns to the project', async ({
  page,
  relay,
}) => {
  const { id, chats } = await project(relay, 'Long Plan', 'manual', ['Upstream']);
  const longMessage = Array.from(
    { length: 40 },
    (_, i) =>
      `Requirement item ${i + 1}: Verify the held opening preview scrolls cleanly without pushing or squeezing the top chat header.`,
  ).join('\n');
  const downstream = await relay.api<Conversation>('/api/conversations', {
    body: {
      title: 'Downstream Task',
      groupId: id,
      dependsOn: [chats['Upstream']!],
      waitForDepends: true,
      firstMessage: longMessage,
      agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'You are Claude.' }],
      settings: { mode: 'relay', rounds: 1, maxHops: 8, permission: 'read-only', cwd: relay.workDir },
    },
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${relay.base}/#/c/${downstream.id}`);
  const head = page.locator('.chat-head');
  await expect(head).toBeVisible();
  const beforeHead = (await head.boundingBox())!;
  expect(beforeHead.y).toBeGreaterThanOrEqual(0);
  expect(beforeHead.height).toBeGreaterThanOrEqual(48);

  const preview = page.locator('.held-opening-preview');
  await preview.locator('summary').click();
  const previewBody = preview.locator('p');
  await expect(previewBody).toBeVisible();

  const metrics = await previewBody.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      overflowY: cs.overflowY,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    };
  });
  expect(['auto', 'scroll']).toContain(metrics.overflowY);
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight + 40);

  const afterHead = (await head.boundingBox())!;
  expect(afterHead.y).toBeGreaterThanOrEqual(0);
  expect(Math.abs(afterHead.height - beforeHead.height)).toBeLessThanOrEqual(2);

  // Verify the preview pane actually scrolls vertically and zero horizontal overflow occurs.
  const scrolled = await previewBody.evaluate((el) => {
    el.scrollTop = 120;
    return el.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);
  const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflowDesktop).toBeLessThanOrEqual(1);

  // Narrow viewport: back link remains visible with zero horizontal overflow, and clicking returns to the project page.
  await page.setViewportSize({ width: 390, height: 844 });
  const backLink = page.locator('.chat-project-back');
  await expect(backLink).toBeVisible();
  const overflowMobile = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflowMobile).toBeLessThanOrEqual(1);
  await backLink.click();
  await expect(page).toHaveURL(new RegExp(`#/task/${id}$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Long Plan' })).toBeVisible();
});

test('auto task review activates agent project working state ledger entries immediately and promotes pending entries when switching from manual to auto', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 4);

  // 1. Auto task review project: agent <ledger> entry becomes active right away without entering For me to handle.
  const autoProj = await project(relay, 'Auto Ledger', 'auto', ['Worker']);
  await page.goto(`${relay.base}/#/c/${autoProj.chats.Worker}`);
  await send(page, 'Keep all endpoints idempotent e2e:ledger=constraint');
  await finishedReply(page, 'Claude');

  const autoLedger = await relay.api<{ entries: { id: string; state: string; category: string; text: string }[] }>(
    `/api/groups/${autoProj.id}/task/ledger`,
  );
  expect(autoLedger.entries).toHaveLength(1);
  expect(autoLedger.entries[0]).toMatchObject({
    state: 'active',
    category: 'constraint',
    text: 'Keep all endpoints idempotent',
  });

  await page.goto(`${relay.base}/#/task/${autoProj.id}`);
  const autoSection = page.locator('.project-ledger-section');
  await expect(autoSection).toContainText(en.longTerm.ledgerHintAuto);
  await expect(autoSection).toContainText('Keep all endpoints idempotent');
  await expect(autoSection.locator('.ledger-pending-badge')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'For me to handle' })).toContainText('Nothing to handle');

  // 2. Manual task review project: agent <ledger> entry waits as pending; switching to auto activates it immediately.
  const manualProj = await project(relay, 'Manual Ledger', 'manual', ['Worker']);
  await page.goto(`${relay.base}/#/c/${manualProj.chats.Worker}`);
  await send(page, 'Use SQLite WAL mode across workers e2e:ledger=decision');
  await finishedReply(page, 'Claude');
  await expect(page.locator('.msg-system').last()).toContainText('This task is done and waits for your review.', { timeout: TURN_MS });

  const pendingBefore = await relay.api<{ entries: { id: string; state: string; text: string }[] }>(
    `/api/groups/${manualProj.id}/task/ledger`,
  );
  expect(pendingBefore.entries).toHaveLength(1);
  expect(pendingBefore.entries[0]?.state).toBe('pending');

  await page.goto(`${relay.base}/#/task/${manualProj.id}`);
  const manualSection = page.locator('.project-ledger-section');
  await expect(manualSection).toContainText(en.longTerm.ledgerHintManual);
  await expect(manualSection.locator('.ledger-pending-badge')).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'For me to handle' }).locator('.project-pending-ledger')).toHaveCount(1);

  // Switch Manual -> Auto in Project settings: pending ledger entry becomes active right away.
  await page.getByRole('button', { name: en.taskGroup.settings.open }).click();
  const drawer = page.getByRole('dialog', { name: en.taskGroup.settings.open });
  await drawer.getByRole('radio', { name: new RegExp(en.taskGroup.review.auto.label) }).check();
  await expect(drawer).toContainText(en.taskGroup.settings.reviewToAuto);
  await drawer.getByRole('button', { name: en.common.save }).click();
  await expect(drawer).toBeHidden();

  await expect(manualSection).toContainText(en.longTerm.ledgerHintAuto, { timeout: TURN_MS });
  await expect(manualSection.locator('.ledger-pending-badge')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'For me to handle' })).toContainText('Nothing to handle');
  const afterSwitch = await relay.api<{ entries: { id: string; state: string }[] }>(`/api/groups/${manualProj.id}/task/ledger`);
  expect(afterSwitch.entries[0]?.state).toBe('active');
});

test('project working state ledger supports search, category filtering, isolated add state, fixed-height scrolling, and responsive multi-device layout', async ({
  page,
  relay,
}) => {
  const { id } = await project(relay, 'Searchable Ledger', 'auto', []);
  const seed: { category: 'constraint' | 'decision' | 'open_question' | 'correction'; text: string }[] = [
    { category: 'constraint', text: 'Bind HTTP server exclusively to 127.0.0.1 loopback' },
    { category: 'constraint', text: 'Keep SQLite schema migrations strictly append-only' },
    { category: 'decision', text: 'Use Vite + React 19 with SSE live updates' },
    { category: 'decision', text: 'Store OAuth refresh tokens only in OS keyring' },
    { category: 'open_question', text: 'Should archive retention default to 30 or 60 days?' },
    { category: 'open_question', text: 'Can parallel worktrees share build caches safely?' },
    { category: 'correction', text: 'JWT expiry is 15 minutes, not 60 minutes' },
    { category: 'correction', text: 'Retry backoff caps at 30 seconds on 429 responses' },
    { category: 'constraint', text: 'Mask all .env values before cross-thread handoff' },
    { category: 'decision', text: 'Prefer Bend 2 formal verification for governance rules' },
  ];
  for (const item of seed) {
    await relay.api(`/api/groups/${id}/task/ledger`, { method: 'POST', body: item });
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${relay.base}/#/task/${id}`);
  const section = page.locator('.project-ledger-section');
  await expect(section).toBeVisible();
  await expect(section.locator('.project-ledger-item')).toHaveCount(10);

  // Fixed-height scrollable container: capped at 280px on desktop and actually scrolls vertically.
  const scrollBox = section.locator('.project-ledger-scroll');
  const scrollMetrics = await scrollBox.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      overflowY: cs.overflowY,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    };
  });
  expect(['auto', 'scroll']).toContain(scrollMetrics.overflowY);
  expect(scrollMetrics.clientHeight).toBeLessThanOrEqual(282);
  expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight + 80);
  const scrolledTop = await scrollBox.evaluate((el) => {
    el.scrollTop = 140;
    return el.scrollTop;
  });
  expect(scrolledTop).toBeGreaterThan(0);

  // Desktop vertical alignment of Add-entry controls (select, input, button <= 1px center delta).
  const [addSelBox, addInputBox, addBtnBox] = await Promise.all([
    section.locator('.project-ledger-add select').boundingBox(),
    section.locator('.project-ledger-add input').boundingBox(),
    section.locator('.project-ledger-add button').boundingBox(),
  ]);
  const center = (b: { y: number; height: number }) => b.y + b.height / 2;
  expect(Math.abs(center(addSelBox!) - center(addInputBox!))).toBeLessThanOrEqual(1);
  expect(Math.abs(center(addInputBox!) - center(addBtnBox!))).toBeLessThanOrEqual(1);

  // Add-entry draft and Search/filter controls stay strictly isolated.
  const addSelect = section.getByRole('combobox', { name: en.longTerm.ledgerAddCategory });
  const addInput = section.getByRole('textbox', { name: en.longTerm.ledgerAddPlaceholder });
  await addSelect.selectOption('correction');
  await addInput.fill('Draft constraint not yet submitted');

  // Category filter pills filter entries, support ARIA radiogroup arrow/Home/End keyboard navigation, and preserve Add-entry draft.
  const filterGroup = section.getByRole('radiogroup', { name: en.longTerm.ledgerFilterCategory });
  const allRadio = filterGroup.getByRole('radio', { name: /^All\b/ });
  const constraintRadio = filterGroup.getByRole('radio', { name: /Constraint/ });
  const correctionRadio = filterGroup.getByRole('radio', { name: /Correction/ });
  await expect(allRadio).toHaveAttribute('tabindex', '0');
  await expect(constraintRadio).toHaveAttribute('tabindex', '-1');
  await allRadio.focus();
  await page.keyboard.press('ArrowRight');
  await expect(constraintRadio).toBeFocused();
  await expect(constraintRadio).toHaveAttribute('aria-checked', 'true');
  await expect(constraintRadio).toHaveAttribute('tabindex', '0');
  await expect(allRadio).toHaveAttribute('tabindex', '-1');
  await expect(section.locator('.project-ledger-item')).toHaveCount(3);
  await page.keyboard.press('End');
  await expect(correctionRadio).toBeFocused();
  await expect(section.locator('.project-ledger-item')).toHaveCount(2);
  await page.keyboard.press('Home');
  await expect(allRadio).toBeFocused();
  await expect(section.locator('.project-ledger-item')).toHaveCount(10);
  await constraintRadio.click();
  await expect(section.locator('.project-ledger-item')).toHaveCount(3);
  await expect(section).toContainText(en.longTerm.matchCount(3, 10));
  await expect(addSelect).toHaveValue('correction');
  await expect(addInput).toHaveValue('Draft constraint not yet submitted');

  // Keyword search combines with category filter, supports Escape-to-clear, and shows no-match + Reset filters.
  const searchInput = section.getByRole('searchbox', { name: en.longTerm.ledgerSearch });
  await searchInput.fill('loopback');
  await expect(section.locator('.project-ledger-item')).toHaveCount(1);
  await expect(section.locator('.project-ledger-item')).toContainText('127.0.0.1 loopback');
  await searchInput.press('Escape');
  await expect(searchInput).toHaveValue('');
  await expect(section.locator('.project-ledger-item')).toHaveCount(3);

  // Non-matching query displays no-match empty state with Reset filters button.
  await searchInput.fill('nonexistent-xyz');
  await expect(section.locator('.project-ledger-item')).toHaveCount(0);
  await expect(section).toContainText(en.longTerm.ledgerNoMatch);
  await section.locator('.project-ledger-empty-state').getByRole('button', { name: en.longTerm.resetFilters }).click();
  await expect(section.locator('.project-ledger-item')).toHaveCount(10);
  await expect(addSelect).toHaveValue('correction');
  await expect(addInput).toHaveValue('Draft constraint not yet submitted');

  // Bilingual metadata search works in English UI too ("待答" finds open_question entries).
  await searchInput.fill('待答');
  await expect(section.locator('.project-ledger-item')).toHaveCount(2);
  await section.getByRole('button', { name: en.longTerm.ledgerClearSearch }).click();
  await expect(searchInput).toBeFocused();
  await expect(section.locator('.project-ledger-item')).toHaveCount(10);

  // Zero horizontal overflow across 320px, 390px, and 768px viewports, with fixed mobile scroll height <= 240px.
  for (const vp of [
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
    { width: 320, height: 568 },
  ]) {
    await page.setViewportSize(vp);
    await section.scrollIntoViewIfNeeded();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `overflow at ${vp.width}px`).toBeLessThanOrEqual(1);
    if (vp.width <= 600) {
      const mobileHeight = await scrollBox.evaluate((el) => el.clientHeight);
      expect(mobileHeight).toBeLessThanOrEqual(242);
    }
  }
});
