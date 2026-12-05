import type { ConversationGroup, TaskBoard } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
import { expect, test } from '../fixtures';
import { finishedReply, openTeamChat, send, showTaskList } from '../support/app';

const k = en.taskGroup.adjustments;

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
  const added = page.locator('.task-thread').filter({ hasText: 'Verify decision owners' });
  await expect(added).toBeVisible();
  // Depending on the summary from the start: on its row, and on the board for its members.
  await expect(added.locator('.task-depends-line')).toHaveText(en.taskGroup.depends.line(['Write the summary']));
  const after = await relay.api<TaskBoard>(base);
  expect(after.threads.find((th) => th.title === 'Verify decision owners')?.dependsOn).toEqual([thread]);
});

test('a failed project review can be retried and an empty review can be dismissed', async ({ page, relay }) => {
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
  await note.fill('Check the current plan');
  await review.getByRole('button', { name: en.dialogs.retry }).click();
  await expect(review.getByRole('status')).toHaveText(k.none);
  await review.getByRole('button', { name: k.discard }).click();
  await expect(review.getByRole('status')).toHaveText(k.dismissed);
  expect((await relay.api<TaskBoard>(base)).adjustmentPlan).toBeUndefined();
});

test('a project update brings a review to the board and a stale selection can request a fresh review', async ({ page, relay }) => {
  const thread = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Write the summary');
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Weekly summary' } });
  const base = `/api/groups/${group.id}/task`;
  await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Write the weekly summary. e2e:adjustments' } });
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
