import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import type { ConversationGroup, TaskBoard } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
import { expect, test } from '../fixtures';
import { finishedReply, newGroup, openTeamChat, rowMenu, send, showTaskList } from '../support/app';

const k = en.taskGroup.adjustments;

/**
 * A task's row on the board, by its title alone: another row names it too once it depends on it
 * ("Depends on: …"), and may be on the list by then or not, as the runner is faster or slower.
 */
const taskRow = (page: Page, title: string) =>
  page.locator('.task-thread').filter({ has: page.locator('.task-thread-title', { hasText: title }) });

test('reviews project changes from the lead and applies only the changes the user selects', async ({ page, relay }) => {
  const thread = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Write the summary');
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Weekly summary' } });
  const base = `/api/groups/${group.id}/task`;
  await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Send a weekly meeting summary.' } });
  await relay.api(`/api/conversations/${thread}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
  const original = 'Write one page from the meeting notes.';
  await relay.api(`/api/conversations/${thread}/task-purpose`, { method: 'PUT', body: { purpose: original } });
  await relay.api(`${base}/cards`, { body: { title: 'Collect the notes', status: 'done' } });

  await page.goto(`${relay.base}/#/task/${group.id}`);
  const review = page.getByRole('region', { name: k.title });
  const toggle = page.getByRole('button', { name: k.toggle, exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  const note = review.getByRole('textbox', { name: k.context });
  const request = review.getByRole('button', { name: k.ask });
  for (const width of [390, 820, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const [field, button] = await Promise.all([note.boundingBox(), request.boundingBox()]);
    if (width === 1280) {
      expect(button!.x).toBeGreaterThanOrEqual(field!.x + field!.width);
      expect(Math.abs(button!.y + button!.height / 2 - field!.y - field!.height / 2)).toBeLessThanOrEqual(1);
    } else {
      expect(button!.y).toBeGreaterThanOrEqual(field!.y + field!.height);
      expect(Math.abs(button!.x + button!.width - field!.x - field!.width)).toBeLessThanOrEqual(1);
    }
  }
  await note.fill('Friday’s addendum arrived. e2e:adjustments');
  await toggle.click();
  await expect(review).toBeHidden();
  await toggle.click();
  await expect(note).toHaveValue('Friday’s addendum arrived. e2e:adjustments');
  await request.click();
  const choices = review.getByRole('checkbox');
  await expect(choices).toHaveCount(3);
  await expect(review.getByRole('button', { name: k.apply(0) })).toBeDisabled();
  await expect(choices.first()).toHaveAccessibleDescription(/Two decisions still need owners/);
  await expect(review).toContainText(original);
  await review.getByText(en.taskGroup.plan.firstMessage).click();
  await expect(review).toContainText('Check Thursday’s decisions');
  // The new task would wait for the summary.
  await expect(review).toContainText(en.taskGroup.depends.line(['Write the summary']));
  const before = await relay.api<TaskBoard>(base);
  expect(before.threads).toHaveLength(1);
  expect(before.threads[0]?.purpose).toBe(original);
  expect(before.cards[0]?.status).toBe('done');

  await choices.nth(1).check();
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  const suggestions = page.getByRole('button', { name: k.count(3) });
  await expect(suggestions).toHaveAttribute('aria-expanded', 'false');
  await expect(review).toBeHidden();
  await suggestions.click();
  await expect(choices.nth(1)).toBeChecked();
  await choices.nth(2).focus();
  await page.keyboard.press('Space');
  await expect(choices.nth(2)).toBeChecked();
  expect(await review.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await review.getByRole('button', { name: k.apply(2) }).click();
  await expect(review.getByRole('status')).toHaveText(k.applied(2));
  const accepted = await relay.api<TaskBoard>(base);
  expect(accepted.threads).toHaveLength(1);
  expect(accepted.threads[0]?.purpose).toBe('Draft one page with an owner and due date for each decision.');
  expect(accepted.cards[0]?.status).toBe('doing');

  // Only the independent task is still suggested. Applying starts a real project chat.
  await note.fill('e2e:adjustments');
  await request.click();
  await expect(choices).toHaveCount(1);
  await choices.check();
  await review.getByRole('button', { name: k.apply(1) }).click();
  await expect(review.getByRole('status')).toHaveText(k.applied(1));
  await showTaskList(page);
  const added = taskRow(page, 'Verify decision owners');
  await expect(added).toBeVisible();
  // Depending on the summary from the start: on its row, and on the board for its members.
  await expect(added.locator('.task-depends-line')).toHaveText(en.taskGroup.depends.line(['Write the summary']));
  const after = await relay.api<TaskBoard>(base);
  expect(after.threads.find((th) => th.title === 'Verify decision owners')?.dependsOn).toEqual([thread]);
});

test('a failed project review restores its request across reload, can be retried, and unreserved proposals can request again directly or be dismissed', async ({
  page,
  relay,
}) => {
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Review retry' } });
  const base = `/api/groups/${group.id}/task`;
  await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Review the meeting notes.' } });
  await page.goto(`${relay.base}/#/task/${group.id}`);
  const review = page.getByRole('region', { name: k.title });
  const toggle = page.getByRole('button', { name: k.toggle, exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  const note = review.getByRole('textbox', { name: k.context });
  await note.fill('e2e:adjustments=fail');
  await review.getByRole('button', { name: k.ask }).click();
  await expect(review.getByRole('alert')).toContainText(k.failed);

  // Reloading keeps the failed manual request in the input box so the user can retry without re-typing.
  await page.reload();
  await page.getByRole('button', { name: k.state.failed }).click();
  await expect(review).toBeVisible();
  await expect(note).toHaveValue('e2e:adjustments=fail');

  await note.fill('Check the current plan');
  await review.getByRole('button', { name: en.dialogs.retry }).click();
  await expect(review.getByRole('status')).toHaveText(k.none);
  // Once the review succeeds, the fulfilled request clears automatically so clicking Request again won't silently re-send it.
  await expect(note).toHaveValue('');

  // Even on an empty or existing unreserved proposal, the user can immediately request a new adjustment without dismissing first.
  await note.fill('Need mobile support. e2e:adjustments');
  await review.getByRole('button', { name: k.again }).click();
  await expect(review.getByRole('checkbox')).toHaveCount(1);
  await expect(note).toHaveValue('');
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await review.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  await review.getByRole('button', { name: k.discard }).click();
  await expect(review.getByRole('status')).toHaveText(k.dismissed);
  expect((await relay.api<TaskBoard>(base)).adjustmentPlan).toBeUndefined();
});

test('a project update brings a review to the board and a stale selection can request a fresh review', async ({ page, relay }) => {
  const thread = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Write the summary');
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Weekly summary' } });
  const base = `/api/groups/${group.id}/task`;
  await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Write the weekly summary. e2e:adjustments', review: 'manual' } });
  await relay.api(`/api/conversations/${thread}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
  await send(page, 'Friday’s addendum has arrived. e2e:taskmsg');
  const reply = await finishedReply(page, 'Claude');
  await reply.getByRole('link', { name: 'Board' }).click();
  const review = page.getByRole('region', { name: k.title });
  const suggestions = page.getByRole('region', { name: en.taskGroup.threads, exact: true }).getByRole('button', { name: k.count(2) });
  await expect(suggestions).toHaveAttribute('aria-expanded', 'false');
  await expect(review).toBeHidden();
  await suggestions.click();
  const choice = review.getByRole('checkbox', { name: /Change task purpose/ });
  await choice.check();
  const latest = 'Track owners and deadlines for the product team.';
  await relay.api(`/api/conversations/${thread}/task-purpose`, { method: 'PUT', body: { purpose: latest } });
  await review.getByRole('button', { name: k.apply(1) }).click();
  await expect(review.getByRole('alert')).toContainText('Write the summary');
  expect((await relay.api<TaskBoard>(base)).threads[0]?.purpose).toBe(latest);
  await review.getByRole('button', { name: k.again }).click();
  await expect(review).toContainText(latest);
  await expect(choice).not.toBeChecked();
  await review.getByRole('button', { name: k.discard }).click();
  expect((await relay.api<TaskBoard>(base)).threads).toHaveLength(1);
});

test('an outdated board cannot replace the review another browser just requested', async ({ page, relay }) => {
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Review in two browsers' } });
  const base = `/api/groups/${group.id}/task`;
  const path = base + '/adjustments';
  await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Write a weekly summary.' } });
  await page.goto(`${relay.base}/#/task/${group.id}`);
  const review = page.getByRole('region', { name: k.title });
  const toggle = page.getByRole('button', { name: k.toggle, exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  const note = review.getByRole('textbox', { name: k.context });

  // Delay this browser's outgoing request until another signed-in client creates its own review.
  // The same race can happen when this page shows no proposal, or when retrying a failed one.
  async function race(action: string, displayed: string | null, otherRequest: string) {
    let otherVersion: string | undefined;
    await page.route(
      '**' + path,
      async (route) => {
        const other = await relay.api<TaskBoard>(path, { body: { version: displayed, request: otherRequest } });
        otherVersion = other.adjustmentPlan!.version;
        await route.continue();
      },
      { times: 1 },
    );
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() === 'POST'),
      review.getByRole('button', { name: action }).click(),
    ]);
    expect(response.request().postDataJSON().version).toBe(displayed);
    expect(response.status()).toBe(409);
    const { code, error } = await response.json();
    expect(code).toBe('adjustment-plan-changed');
    await expect(review.getByRole('alert')).toContainText(error);
    expect((await relay.api<TaskBoard>(base)).adjustmentPlan?.version).toBe(otherVersion);
    return otherVersion!;
  }

  await note.fill('Check the latest notes');
  const failed = await race(k.ask, null, 'e2e:adjustments=fail');
  await expect(review.getByRole('alert')).toContainText(k.failed);
  await expect(note).toHaveValue('Check the latest notes');
  await race(en.dialogs.retry, failed, 'e2e:adjustments');
  const suggestion = review.getByRole('checkbox', { name: /Verify decision owners/ });
  await expect(suggestion).toBeVisible();
  await expect(suggestion).not.toBeChecked();
  expect((await relay.api<TaskBoard>(base)).threads).toHaveLength(0);
});

test('suggested project adjustments appear in notifications and For me to handle, and open the adjustments panel', async ({
  page,
  relay,
}) => {
  const thread = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Write the summary');
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Weekly summary' } });
  const base = `/api/groups/${group.id}/task`;
  await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Write the weekly summary.' } });
  await relay.api(`/api/conversations/${thread}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
  await relay.api(`${base}/cards`, { body: { title: 'Collect the notes', status: 'done' } });

  // Request adjustments from the API while the user is on the home page (so the project notification arrives unread).
  await page.goto(`${relay.base}/#/`);
  await expect(page.locator('.app main.main')).toBeVisible();
  await relay.api(`${base}/adjustments`, { body: { version: null, request: 'Friday addendum arrived. e2e:adjustments' } });
  await expect.poll(async () => (await relay.api<TaskBoard>(base)).adjustmentPlan?.state, { timeout: 15_000 }).toBe('proposed');

  // The bell badge shows both the Needs-attention item and the unread project adjustment notification (sum = 2, amber).
  const bell = page.getByRole('button', {
    name: en.inbox.openSummary({ total: 2, attention: 1, notifications: 1, suggestions: 0 }),
  });
  await expect(bell).toBeVisible({ timeout: 10_000 });
  await expect(bell.locator('.inbox-badge')).toHaveText('2');
  await expect(bell.locator('.inbox-badge')).toHaveAttribute('data-tone', 'attention');
  await bell.click();
  const inbox = page.getByRole('dialog', { name: en.inbox.title });
  await expect(inbox).toBeVisible();
  await inbox.getByRole('tab', { name: new RegExp(en.inbox.tabNotifications) }).click();
  const notice = inbox.locator('.inbox-item').filter({ hasText: 'Weekly summary' });
  await expect(notice).toBeVisible();
  await expect(notice).toHaveClass(/unread/);
  await expect(notice.locator('.inbox-tone')).toHaveClass(/needs/);
  await expect(notice).toContainText(en.notifications.alert.adjustments());

  // Clicking the notification navigates to the project with adjustments expanded and marks it read (leaving 1 unresolved attention item).
  await notice.click();
  await expect(page).toHaveURL(new RegExp(`#/task/${group.id}/adjustments$`));
  const review = page.getByRole('region', { name: k.title });
  await expect(review).toBeVisible();
  const attnBell = page.getByRole('button', {
    name: en.inbox.openSummary({ total: 1, attention: 1, notifications: 0, suggestions: 0 }),
    exact: true,
  });
  await expect(attnBell).toBeVisible({ timeout: 10_000 });

  // Collapsing the panel and clicking the notification again while already on #/task/<id>/adjustments re-expands it.
  await page.getByRole('button', { name: k.count(3) }).click();
  await expect(review).toBeHidden();
  await attnBell.click();
  await expect(inbox).toBeVisible();
  await inbox.getByRole('tab', { name: new RegExp(en.inbox.tabNotifications) }).click();
  await inbox.locator('.inbox-item').filter({ hasText: 'Weekly summary' }).click();
  await expect(review).toBeVisible();

  // On a fresh visit to the project page, the panel stays collapsed while For me to handle surfaces the suggestions.
  await page.goto(`${relay.base}/#/task/${group.id}`);
  await page.reload();
  await expect(review).toBeHidden();
  const pending = page.getByRole('region', { name: en.taskGroup.forMe });
  await expect(pending).toBeVisible();
  await expect(pending.locator('.group-count')).toHaveText('1');
  await expect(pending).toContainText(k.title);
  await expect(pending).toContainText(k.pendingSummary(3));

  // No horizontal overflow at narrow phone (320px) and desktop (1280px).
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await pending.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }

  // Clicking Review suggestions opens and focuses the adjustments panel.
  await pending.getByRole('button', { name: k.review }).click();
  await expect(review).toBeVisible();
  await expect(review.getByRole('heading', { name: k.title })).toBeFocused();

  // Dismissing clears it from For me to handle.
  await review.getByRole('button', { name: k.discard }).click();
  await expect(pending).toContainText(en.taskGroup.noneForMe);
});

test('converting a group with existing chats plans and adjusts tasks using the goal, project files, and existing conversations', async ({
  page,
  relay,
}) => {
  const existing = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Auth flow');
  await send(page, 'Implemented OAuth middleware in src/auth.ts');
  await finishedReply(page, 'Claude');
  const group = await newGroup(page, 'Mobile App');
  const groupId = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Mobile App')!.id;
  await relay.api(`/api/conversations/${existing}/group`, { method: 'PUT', body: { groupId } });
  await page.reload();
  await expect(group).toBeVisible();
  await expect(group).toContainText('Auth flow');

  // Prepare an existing project folder (outside any git repository) with source files before converting the group.
  const folder = join(dirname(relay.workDir), 'mobile-app-repo');
  await mkdir(join(folder, 'src'), { recursive: true });
  await writeFile(join(folder, 'README.md'), '# Mobile App\n');
  await writeFile(join(folder, 'src', 'auth.ts'), 'export const auth = true;\n');
  const realFolder = await realpath(folder);

  await (await rowMenu(page, group)).getByRole('menuitem', { name: en.taskGroup.make }).click();
  const dialog = page.getByRole('dialog', { name: en.taskGroup.makeTitle('Mobile App') });
  // A group with chats: what they hold may reach the other chats' members, said first.
  await expect(dialog.getByRole('note')).toHaveText(en.taskGroup.makeRisk);
  // Non-empty group offers review (default) and manual, never auto-start without review.
  await expect(dialog.getByRole('radio', { name: new RegExp(en.taskGroup.start.convertReview.label) })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: new RegExp(en.taskGroup.start.convertManual.label) })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /starts them/ })).toHaveCount(0);

  await dialog.getByRole('textbox', { name: en.taskGroup.goalLabel }).fill('Ship Mobile App v1 with auth and home feed.');
  // Replace the auto-suggested folder chip (arrives after a 250ms debounce) with the prepared repo folder.
  await expect(dialog.locator('.cwd-chip')).toHaveCount(1);
  await dialog.locator('.cwd-chip-remove').first().click();
  const rootInput = dialog.getByLabel(en.taskGroup.rootLabel, { exact: true });
  await rootInput.fill(folder);
  await rootInput.press('Enter');
  await expect(dialog.locator('.cwd-chip')).toHaveCount(1);
  const attach = dialog.getByRole('button', { name: en.composer.attachFilesOrFolder });
  await attach.click();
  const pickFile = page.waitForEvent('filechooser');
  await dialog.getByRole('menuitem', { name: en.composer.attachFiles }).click();
  await (await pickFile).setFiles({ name: 'roadmap.txt', mimeType: 'text/plain', buffer: Buffer.from('Home feed after auth') });

  await dialog.getByRole('button', { name: en.taskGroup.make }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#/task/${groupId}/adjustments$`));

  const review = page.getByRole('region', { name: k.title });
  await expect(review).toBeVisible();
  const choices = review.getByRole('checkbox');
  await expect(choices).toHaveCount(2, { timeout: 15_000 });
  await expect(review).toContainText('Auth flow');
  await expect(review).toContainText('Complete remaining work and verification');
  await expect(review).toContainText(en.taskGroup.depends.line(['Auth flow']));

  // Verify the lead member received the goal, project folder, goal attachment, and existing conversation excerpt.
  const reviewTurn = relay
    .fakeLog()
    .find((turn) => turn.prompt?.startsWith('Review this project for initial task planning and adjustments.'));
  expect(reviewTurn).toBeDefined();
  expect(reviewTurn!.briefing).toContain('Read the project folder');
  expect(reviewTurn!.prompt).toContain(realFolder);
  expect(reviewTurn!.prompt).toContain('Ship Mobile App v1 with auth and home feed.');
  expect(reviewTurn!.prompt).toContain('Implemented OAuth middleware in src/auth.ts');
  expect(reviewTurn!.prompt).toContain('roadmap.txt');

  // Apply both suggestions: updates existing task purpose and starts the follow-up task depending on it.
  await choices.nth(0).check();
  await choices.nth(1).check();
  await review.getByRole('button', { name: k.apply(2) }).click();
  await expect(review.getByRole('status')).toHaveText(k.applied(2));
  await showTaskList(page);
  // The new task first, so that its "Depends on: Auth flow" is on the list when the existing one is found by its title.
  const added = taskRow(page, 'Complete remaining work and verification');
  await expect(added).toBeVisible();
  await expect(added.locator('.task-depends-line')).toHaveText(en.taskGroup.depends.line(['Auth flow']));
  await expect(taskRow(page, 'Auth flow')).toContainText('Align existing work with the new project goal.');
});

test('converting a group supports manual start (empty or non-empty) and preserves initial planning on retry after failure', async ({
  page,
  relay,
}) => {
  // 1. Converting an empty group defaults to clarify and offers all four start options; choosing manual opens #/task/<id> without planning.
  const emptyGroup = await newGroup(page, 'Empty Group');
  const emptyId = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Empty Group')!.id;
  await (await rowMenu(page, emptyGroup)).getByRole('menuitem', { name: en.taskGroup.make }).click();
  const emptyDialog = page.getByRole('dialog', { name: en.taskGroup.makeTitle('Empty Group') });
  // Untouched empty-group dialog is not dirty: Escape closes it directly without a discard confirmation.
  await page.keyboard.press('Escape');
  await expect(emptyDialog).toHaveCount(0);
  await (await rowMenu(page, emptyGroup)).getByRole('menuitem', { name: en.taskGroup.make }).click();
  // No chats in it: nothing to warn about.
  await expect(emptyDialog.getByRole('note')).toHaveCount(0);
  await expect(emptyDialog.getByRole('radio', { name: new RegExp(en.taskGroup.start.clarify.label) })).toBeChecked();
  await expect(emptyDialog.getByRole('radio', { name: new RegExp(en.taskGroup.start.review.label) })).toBeVisible();
  await expect(emptyDialog.getByRole('radio', { name: new RegExp(en.taskGroup.start.auto.label) })).toBeVisible();
  await emptyDialog.getByRole('radio', { name: new RegExp(en.taskGroup.start.manual.label) }).check();
  await emptyDialog.getByRole('textbox', { name: en.taskGroup.goalLabel }).fill('Empty group manual start.');
  await emptyDialog.getByRole('button', { name: en.taskGroup.make }).click();
  await expect(emptyDialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#/task/${emptyId}$`));
  expect((await relay.api<TaskBoard>(`/api/groups/${emptyId}/task`)).plan).toBeUndefined();

  // 2. Converting a non-empty group with manual skips review and opens #/task/<id> directly.
  const chatA = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Existing manual task');
  const manualGroup = await newGroup(page, 'Manual Group');
  const manualId = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Manual Group')!.id;
  await relay.api(`/api/conversations/${chatA}/group`, { method: 'PUT', body: { groupId: manualId } });
  await page.reload();
  await expect(manualGroup).toBeVisible();
  await (await rowMenu(page, manualGroup)).getByRole('menuitem', { name: en.taskGroup.make }).click();
  const manualDialog = page.getByRole('dialog', { name: en.taskGroup.makeTitle('Manual Group') });
  await manualDialog.getByRole('radio', { name: new RegExp(en.taskGroup.start.convertManual.label) }).check();
  await manualDialog.getByRole('textbox', { name: en.taskGroup.goalLabel }).fill('Keep existing task untouched.');
  await manualDialog.getByRole('button', { name: en.taskGroup.make }).click();
  await expect(manualDialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#/task/${manualId}$`));
  expect((await relay.api<TaskBoard>(`/api/groups/${manualId}/task`)).adjustmentPlan).toBeUndefined();

  // 3. Retrying a failed initial conversion review keeps initial planning mode and proposes suggestions.
  const chatB = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Draft backend');
  const retryGroup = await newGroup(page, 'Retry Group');
  const retryId = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Retry Group')!.id;
  await relay.api(`/api/conversations/${chatB}/group`, { method: 'PUT', body: { groupId: retryId } });
  await page.reload();
  await expect(retryGroup).toBeVisible();
  await (await rowMenu(page, retryGroup)).getByRole('menuitem', { name: en.taskGroup.make }).click();
  const retryDialog = page.getByRole('dialog', { name: en.taskGroup.makeTitle('Retry Group') });
  await retryDialog.getByRole('textbox', { name: en.taskGroup.goalLabel }).fill('Ship retry project. e2e:adjustments=fail');
  await retryDialog.getByRole('button', { name: en.taskGroup.make }).click();
  await expect(page).toHaveURL(new RegExp(`#/task/${retryId}/adjustments$`));
  const review = page.getByRole('region', { name: k.title });
  await expect(review.getByRole('alert')).toContainText(k.failed, { timeout: 15_000 });
  expect((await relay.api<TaskBoard>(`/api/groups/${retryId}/task`)).adjustmentPlan).toMatchObject({
    state: 'failed',
    initial: true,
  });
  // Clicking Retry forwards `initial: true` so the retried review still uses initial group-to-project planning.
  const retryReq = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith(`/api/groups/${retryId}/task/adjustments`));
  await review.getByRole('button', { name: en.dialogs.retry }).click();
  expect((await retryReq).postDataJSON()).toMatchObject({ initial: true });
});

test('edits proposed add, purpose, and message adjustments by hand before applying', async ({ page, relay }) => {
  const summary = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Write the summary');
  const peer = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Collect slides');
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Editable adjustments' } });
  const base = `/api/groups/${group.id}/task`;
  await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Publish weekly release summary.' } });
  await relay.api(`/api/conversations/${summary}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
  await relay.api(`/api/conversations/${peer}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
  await relay.api(`/api/conversations/${summary}/task-purpose`, { method: 'PUT', body: { purpose: 'Initial draft.' } });
  await relay.api(`${base}/cards`, { body: { title: 'Collect the notes', status: 'done' } });

  await page.goto(`${relay.base}/#/task/${group.id}`);
  const review = page.getByRole('region', { name: k.title });
  await page.getByRole('button', { name: k.toggle, exact: true }).click();
  await review.getByRole('textbox', { name: k.context }).fill('Need full adjustment set. e2e:adjustments=all');
  await review.getByRole('button', { name: k.ask }).click();

  const choices = review.getByRole('checkbox');
  await expect(choices).toHaveCount(4);

  // `reopen` has no edit pencil; `add`, `purpose`, and `message` each have one.
  await expect(review.getByRole('button', { name: k.edit('Collect the notes') })).toHaveCount(0);
  const addPencil = review.getByRole('button', { name: k.edit('Verify decision owners') });
  await expect(addPencil).toBeVisible();

  // Check items first: editing must preserve the checked selection across save and reload.
  await choices.nth(0).check();
  await choices.nth(1).check();
  await choices.nth(2).check();

  // Open editor on `add`, verify Apply is disabled with finishEditing note, Escape cancels and restores focus to pencil.
  await addPencil.click();
  const addForm = review.getByRole('form', { name: k.edit('Verify decision owners') });
  await expect(addForm).toBeVisible();
  await expect(review).toContainText(k.finishEditing);
  await expect(review.getByRole('button', { name: k.apply(3) })).toBeDisabled();
  await addForm.getByRole('textbox', { name: k.titleLabel }).press('Escape');
  await expect(addForm).toHaveCount(0);
  await expect(addPencil).toBeFocused();

  // Re-open `add` editor, test duplicate existing title validation, then save edited title, purpose, first message, and dependency.
  await addPencil.click();
  const titleInput = addForm.getByRole('textbox', { name: k.titleLabel });
  await titleInput.fill('Collect slides');
  await expect(addForm).toContainText(k.titleInProject('Collect slides'));
  await expect(addForm.getByRole('button', { name: en.common.save })).toBeDisabled();
  await titleInput.fill('Publish release checklist');
  await addForm.getByRole('textbox', { name: en.taskGroup.plan.purposeLabel }).fill('Own final sign-off checklist.');
  await addForm
    .getByRole('textbox', { name: en.taskGroup.plan.firstMessage })
    .fill('Prepare the final release checklist and confirm owners.');
  // Switch dependency from Write the summary to Collect slides.
  await addForm.getByRole('checkbox', { name: 'Write the summary' }).uncheck();
  await addForm.getByRole('checkbox', { name: 'Collect slides' }).check();
  await addForm.getByRole('button', { name: en.common.save }).click();
  await expect(addForm).toHaveCount(0);
  await expect(review).toContainText('Publish release checklist');
  await expect(review).toContainText('Own final sign-off checklist.');
  await expect(review).toContainText(en.taskGroup.depends.line(['Collect slides']));
  // Checked state stays preserved after version rotation.
  await expect(choices.nth(0)).toBeChecked();
  await expect(choices.nth(1)).toBeChecked();
  await expect(choices.nth(2)).toBeChecked();

  // Edit the `purpose` and `message` suggestions too (both share title 'Write the summary', distinguished by order).
  const summaryPencils = review.getByRole('button', { name: k.edit('Write the summary') });
  await expect(summaryPencils).toHaveCount(2);
  await summaryPencils.nth(0).click();
  const purposeForm = review.getByRole('form', { name: k.edit('Write the summary') });
  await purposeForm.getByRole('textbox', { name: k.purposeLabel }).fill('Write executive summary with confirmed owners.');
  await purposeForm.getByRole('button', { name: en.common.save }).click();
  await expect(purposeForm).toHaveCount(0);
  await expect(review).toContainText('Write executive summary with confirmed owners.');

  await summaryPencils.nth(1).click();
  const msgForm = review.getByRole('form', { name: k.edit('Write the summary') });
  await msgForm.getByRole('textbox', { name: k.messageLabel }).fill('Please include Publish release checklist highlights in the summary.');
  await msgForm.getByRole('button', { name: en.common.save }).click();
  await expect(msgForm).toHaveCount(0);
  await expect(review).toContainText('Please include Publish release checklist highlights in the summary.');

  // Rename `add` item again and verify the renameMentions checkbox updates the mentioning `message` suggestion.
  await review.getByRole('button', { name: k.edit('Publish release checklist') }).click();
  const renameForm = review.getByRole('form', { name: k.edit('Publish release checklist') });
  await renameForm.getByRole('textbox', { name: k.titleLabel }).fill('Final launch checklist');
  const renameBox = renameForm.getByRole('checkbox', { name: k.renameMentions(1, 'Publish release checklist') });
  await expect(renameBox).toBeChecked();
  await renameForm.getByRole('button', { name: en.common.save }).click();
  await expect(renameForm).toHaveCount(0);
  await expect(review).toContainText('Final launch checklist');
  await expect(review).toContainText('Please include Final launch checklist highlights in the summary.');

  // Verify layout on 320px, 390px, 768px, and 1280px (no horizontal overflow, plus >= 44px touch targets on narrow widths).
  await review.getByRole('button', { name: k.edit('Final launch checklist') }).click();
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await review.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width <= 390) {
      const saveBox = await review.getByRole('button', { name: en.common.save }).boundingBox();
      const pencilBox = await review
        .getByRole('button', { name: k.edit('Write the summary') })
        .first()
        .boundingBox();
      expect(saveBox!.height).toBeGreaterThanOrEqual(44);
      expect(pencilBox!.height).toBeGreaterThanOrEqual(44);
      expect(pencilBox!.width).toBeGreaterThanOrEqual(44);
    }
  }
  await review.getByRole('button', { name: en.common.cancel }).click();

  // Reloading preserves both edited content and checked selections.
  await page.reload();
  await page.getByRole('button', { name: k.count(4) }).click();
  await expect(review).toContainText('Final launch checklist');
  await expect(review).toContainText('Write executive summary with confirmed owners.');
  await expect(review).toContainText('Please include Final launch checklist highlights in the summary.');
  await expect(choices.nth(0)).toBeChecked();
  await expect(choices.nth(1)).toBeChecked();
  await expect(choices.nth(2)).toBeChecked();

  // Apply all three edited suggestions and verify the server received our manual edits.
  await review.getByRole('button', { name: k.apply(3) }).click();
  await expect(review.getByRole('status')).toHaveText(k.applied(3));
  const after = await relay.api<TaskBoard>(base);
  const added = after.threads.find((th) => th.title === 'Final launch checklist');
  expect(added).toMatchObject({ purpose: 'Own final sign-off checklist.', dependsOn: [peer] });
  expect(after.threads.find((th) => th.id === summary)?.purpose).toBe('Write executive summary with confirmed owners.');
  expect(after.messages.some((m) => m.text === 'Please include Final launch checklist highlights in the summary.')).toBe(true);
});

test('adjusts project goal and requirements brief alongside tasks, supports inline editing and one-click select all', async ({
  page,
  relay,
}) => {
  const summary = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Write the summary');
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Scope alignment' } });
  const base = `/api/groups/${group.id}/task`;
  await relay.api(base, {
    method: 'PUT',
    body: {
      task: true,
      goal: 'Publish the weekly meeting summary.',
      brief: '## Scope\n- Weekly meeting summary only',
      skipAdjustmentReview: true,
    },
  });
  await relay.api(`/api/conversations/${summary}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
  await relay.api(`/api/conversations/${summary}/task-purpose`, { method: 'PUT', body: { purpose: 'Draft weekly summary.' } });
  await relay.api(`${base}/cards`, { body: { title: 'Collect the notes', status: 'done' } });

  await page.goto(`${relay.base}/#/task/${group.id}`);
  const review = page.getByRole('region', { name: k.title });
  await page.getByRole('button', { name: k.toggle, exact: true }).click();
  await review.getByRole('textbox', { name: k.context }).fill('Include decision owners and follow-up metrics. e2e:adjustments=scope');
  await review.getByRole('button', { name: k.ask }).click();

  // 6 suggestions: add, purpose, message, goal, brief, reopen.
  const choices = review.getByRole('checkbox');
  await expect(choices).toHaveCount(6);
  await expect(review).toContainText(k.action.goal);
  await expect(review).toContainText(k.action.brief);
  // Brief preview renders formatted headings/lists rather than raw Markdown syntax.
  const briefPreview = review.getByRole('region', { name: k.brief });
  await expect(briefPreview).toBeVisible();
  await expect(briefPreview.getByRole('heading', { name: 'Scope' })).toBeVisible();
  await expect(briefPreview).not.toContainText('## Scope');

  // Inline edit goal and brief (switching brief editor to Preview and back to Edit).
  await review.getByRole('button', { name: k.editGoal }).click();
  const goalForm = review.getByRole('form', { name: k.editGoal });
  await goalForm
    .getByRole('textbox', { name: k.goalLabel })
    .fill('Publish the weekly summary with confirmed decision owners and KPI metrics.');
  await goalForm.getByRole('button', { name: en.common.save }).click();
  await expect(goalForm).toHaveCount(0);
  await expect(review).toContainText('Publish the weekly summary with confirmed decision owners and KPI metrics.');

  await review.getByRole('button', { name: k.editBrief }).click();
  const briefForm = review.getByRole('form', { name: k.editBrief });
  await briefForm.getByRole('textbox', { name: k.briefLabel }).fill('## Scope\n- Weekly summary\n- Confirmed owners\n- KPI metrics');
  await briefForm.getByRole('button', { name: en.taskGroup.discovery.briefPreview }).click();
  await expect(briefForm.getByRole('region', { name: k.briefLabel }).getByRole('heading', { name: 'Scope' })).toBeVisible();
  await briefForm.getByRole('button', { name: en.common.save }).click();
  await expect(briefForm).toHaveCount(0);
  await expect(briefPreview).toContainText('KPI metrics');

  // One-click Select all checks every item, switches to Deselect all, survives reload, and toggles off cleanly.
  const selectAllBtn = review.getByRole('button', { name: k.selectAll });
  await expect(selectAllBtn).toBeVisible();
  await selectAllBtn.click();
  for (let i = 0; i < 6; i++) await expect(choices.nth(i)).toBeChecked();
  const deselectAllBtn = review.getByRole('button', { name: k.deselectAll });
  await expect(deselectAllBtn).toBeVisible();
  await expect(review.getByRole('button', { name: k.apply(6) })).toBeEnabled();

  // Check responsive layout across 320px, 390px, 768px, and 1280px with zero overflow and >= 44px touch targets on narrow widths.
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await review.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    if (width <= 390) {
      const btnBox = await deselectAllBtn.boundingBox();
      expect(btnBox!.height).toBeGreaterThanOrEqual(44);
    }
  }

  // Reloading keeps all 6 items checked and Deselect all active.
  await page.reload();
  await page.getByRole('button', { name: k.count(6) }).click();
  for (let i = 0; i < 6; i++) await expect(choices.nth(i)).toBeChecked();
  await review.getByRole('button', { name: k.deselectAll }).click();
  for (let i = 0; i < 6; i++) await expect(choices.nth(i)).not.toBeChecked();
  await expect(review.getByRole('button', { name: k.apply(0) })).toBeDisabled();

  // Re-select all in one click and apply all 6 changes.
  await review.getByRole('button', { name: k.selectAll }).click();
  await review.getByRole('button', { name: k.apply(6) }).click();
  await expect(review.getByRole('status')).toHaveText(k.applied(6));

  // Verify the board's visible goal, saved requirements brief, and task updates all applied without re-triggering review.
  await expect(page.locator('.task-goal')).toContainText('Publish the weekly summary with confirmed decision owners and KPI metrics.');
  const after = await relay.api<TaskBoard>(base);
  expect(after.goal).toBe('Publish the weekly summary with confirmed decision owners and KPI metrics.');
  expect(after.adjustmentPlan).toBeUndefined();
  expect((await relay.api<{ brief: string }>(`${base}/brief`)).brief).toBe('## Scope\n- Weekly summary\n- Confirmed owners\n- KPI metrics');
  expect(after.threads.some((th) => th.title === 'Verify decision owners')).toBe(true);
  expect(after.cards[0]?.status).toBe('doing');
});

test('project adjustments with long names, paths, tables, and code blocks never overflow across 320px to 1280px', async ({
  page,
  relay,
}) => {
  const thread = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Write the summary');
  const projectName = 'X-threads-LinkedIn-posts-reply-drafts';
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: projectName } });
  const base = `/api/groups/${group.id}/task`;
  const richBrief = [
    `# Requirements Brief: ${projectName}`,
    '',
    '## 1. Environment & Paths',
    '- Project directory: `/home/example/workspace/X-threads-LinkedIn-posts-reply-drafts/subpath/very_long_directory_name_without_spaces`',
    '- Docs URL: `https://harnessrelay.app/docs/projects/extremely-long-path-segment-that-must-wrap-cleanly`',
    '',
    '## 2. Persistence Matrix',
    '| Module | Storage Path | Permissions | Notes |',
    '| --- | --- | --- | --- |',
    '| Persistent profile | `$XTL_HOME/profiles/chromium-persistent-session-profile` | `0700` | Must persist across restarts without exporting cookies |',
    '| Tone cache | `/home/example/X-threads-LinkedIn-posts-reply-drafts/data/tone-model.json` | `0600` | Stores only public summaries and tone statistics |',
    '',
    '```bash',
    'XTL_HOME=/home/example/.local/state/x-threads-linkedin-posts-reply-drafts npm run crawl -- --platforms=x,threads,linkedin --mode=readonly',
    '```',
  ].join('\n');

  await relay.api(base, {
    method: 'PUT',
    body: {
      task: true,
      goal: 'Publish the weekly summary with local-only persistence.',
      brief: richBrief,
      skipAdjustmentReview: true,
    },
  });
  await relay.api(`/api/conversations/${thread}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
  await relay.api(`/api/conversations/${thread}/task-purpose`, { method: 'PUT', body: { purpose: 'Draft weekly summary.' } });
  await relay.api(`${base}/cards`, { body: { title: 'Collect the notes', status: 'done' } });

  await relay.api(`${base}/adjustments`, {
    body: { version: null, request: 'Align brief and tasks. e2e:adjustments=scope' },
  });
  await expect.poll(async () => (await relay.api<TaskBoard>(base)).adjustmentPlan?.state, { timeout: 15_000 }).toBe('proposed');
  const proposed = (await relay.api<TaskBoard>(base)).adjustmentPlan!;
  const briefItem = proposed.items!.find((i) => i.kind === 'brief')!;
  await relay.api(`${base}/adjustments/${briefItem.id}`, {
    method: 'PUT',
    body: { version: proposed.version, brief: richBrief },
  });

  await page.goto(`${relay.base}/#/task/${group.id}/adjustments`);
  const review = page.getByRole('region', { name: k.title });
  await expect(review).toBeVisible();
  const proposedBrief = review.getByRole('region', { name: k.brief });
  await expect(proposedBrief.locator('table')).toBeVisible();
  await expect(proposedBrief.locator('pre')).toBeVisible();

  // Also expand the previous brief so both previews are measured simultaneously.
  await review.getByText(k.previousBrief, { exact: true }).click();
  await expect(review.getByRole('region', { name: k.previousBrief }).locator('table')).toBeVisible();

  async function assertContained(label: string) {
    const check = await page.evaluate(() => {
      const vw = window.innerWidth;
      const bad: string[] = [];
      if (document.documentElement.scrollWidth > vw + 1) bad.push(`documentElement sw=${document.documentElement.scrollWidth} vw=${vw}`);
      const selectors = [
        '.task-page',
        '.task-board',
        '.task-section',
        '.project-adjustments',
        '.project-adjustment-list',
        '.project-adjustment-head',
        '.project-adjustment-detail',
        '.project-adjustment-detail details[open] .project-brief-preview',
      ];
      for (const sel of selectors) {
        for (const el of document.querySelectorAll<HTMLElement>(sel)) {
          if (!el.offsetParent && el !== document.querySelector('.task-page')) continue;
          const r = el.getBoundingClientRect();
          if (r.left < -1 || r.right > vw + 1) bad.push(`${sel} rect=[${Math.round(r.left)},${Math.round(r.right)}] vw=${vw}`);
          if (el.scrollWidth > el.clientWidth + 1) bad.push(`${sel} sw=${el.scrollWidth} cw=${el.clientWidth}`);
        }
      }
      for (const btn of document.querySelectorAll<HTMLElement>('.project-adjustment-tools button')) {
        const r = btn.getBoundingClientRect();
        if (r.right > vw + 1) bad.push(`edit-btn right=${Math.round(r.right)} vw=${vw}`);
      }
      for (const preview of document.querySelectorAll<HTMLElement>('.project-brief-preview')) {
        if (!preview.offsetParent) continue;
        const pr = preview.getBoundingClientRect();
        for (const inner of preview.querySelectorAll<HTMLElement>('table, pre')) {
          const ir = inner.getBoundingClientRect();
          if (ir.right > pr.right + 1) bad.push(`${inner.tagName} right=${Math.round(ir.right)} previewRight=${Math.round(pr.right)}`);
        }
      }
      return bad;
    });
    expect(check, label).toEqual([]);
  }

  for (const width of [320, 390, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await assertContained(`proposed view at ${width}px`);
  }

  // Open the inline brief editor in Preview mode and check every viewport width as well.
  await review.getByRole('button', { name: k.editBrief }).click();
  const briefForm = review.getByRole('form', { name: k.editBrief });
  await briefForm.getByRole('button', { name: en.taskGroup.discovery.briefPreview }).click();
  await expect(briefForm.getByRole('region', { name: k.briefLabel }).locator('table')).toBeVisible();
  for (const width of [320, 390, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await assertContained(`editor preview at ${width}px`);
  }
  await briefForm.getByRole('button', { name: en.common.cancel }).click();

  // Open the Requirements brief viewer dialog from the project header and confirm no overflow at 320px and 1280px.
  const briefChip = page.locator('.task-goal-files').getByRole('button', { name: en.taskGroup.discovery.briefViewAction });
  await briefChip.click();
  const viewer = page.getByRole('dialog');
  await expect(viewer.locator('table')).toBeVisible();
  for (const width of [320, 390, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const dialogBad = await viewer.evaluate((el) => {
      const vw = window.innerWidth;
      const r = el.getBoundingClientRect();
      const preview = el.querySelector<HTMLElement>('.project-brief-preview');
      const bad: string[] = [];
      if (r.right > vw + 1 || r.left < -1) bad.push(`dialog rect=[${Math.round(r.left)},${Math.round(r.right)}] vw=${vw}`);
      if (preview && (preview.scrollWidth > preview.clientWidth + 1 || preview.getBoundingClientRect().right > vw + 1)) {
        bad.push(`viewer preview sw=${preview.scrollWidth} cw=${preview.clientWidth}`);
      }
      return bad;
    });
    expect(dialogBad, `brief viewer dialog at ${width}px`).toEqual([]);
  }
  await viewer.getByRole('button', { name: en.common.close }).first().click();
});

test('in default auto task-review mode, automatic project adjustments auto-apply task changes while keeping goal and brief for confirmation', async ({
  page,
  relay,
}) => {
  const thread = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Write the summary');
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Auto Summary' } });
  const base = `/api/groups/${group.id}/task`;
  await relay.api(base, {
    method: 'PUT',
    body: { task: true, goal: 'Write the weekly summary. e2e:adjustments=scope', review: 'auto' },
  });
  await relay.api(`/api/conversations/${thread}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
  await relay.api(`${base}/cards`, { body: { title: 'Collect the notes', status: 'done' } });

  // Trigger an automatic activity adjustment review in default auto task-review mode.
  await send(page, 'Friday’s addendum has arrived. e2e:taskmsg');
  await finishedReply(page, 'Claude');

  // Task-level adjustments (add, purpose, reopen, message) auto-apply while goal & brief remain proposed for confirmation.
  await expect
    .poll(
      async () => {
        const board = await relay.api<TaskBoard>(base);
        return {
          threads: board.threads.map((th) => th.title).sort(),
          cardStatus: board.cards.find((c) => c.title === 'Collect the notes')?.status,
          purpose: board.threads.find((th) => th.id === thread)?.purpose,
          remainingKinds: (board.adjustmentPlan?.items ?? []).map((it) => it.kind).sort(),
          goal: board.goal,
        };
      },
      { timeout: 20_000 },
    )
    .toEqual({
      threads: ['Verify decision owners', 'Write the summary'],
      cardStatus: 'doing',
      purpose: 'Draft one page with an owner and due date for each decision.',
      remainingKinds: ['brief', 'goal'],
      goal: 'Write the weekly summary. e2e:adjustments=scope',
    });

  await page.goto(`${relay.base}/#/task/${group.id}/adjustments`);
  const review = page.getByRole('region', { name: k.title });
  await expect(review).toBeVisible();
  await expect(review.getByRole('checkbox')).toHaveCount(2);
  // Lead-adjustment nudge appears in Project messages attributed to Lead member, never the user.
  await expect(page.locator('.task-message').filter({ hasText: 'Please update the summary with Friday’s addendum notes.' })).toContainText(
    en.taskGroup.toLead,
  );
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
});
