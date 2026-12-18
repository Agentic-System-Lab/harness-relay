import type { ConversationGroup, TaskBoard } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
import { expect, test } from '../fixtures';
import { chooseToCreate, finishedReply, newProjectPage, send, showTaskList, TURN_MS } from '../support/app';

/*
 * Project requirements clarification (discovery) chats, lossless brief synthesis (`project-brief.md`),
 * and PlanCard assumptions/openQuestions pivot to clarification.
 */

test('New project with Clarify requirements opens a read-only discovery chat, synthesizes a lossless brief, and plans tasks', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 3);
  await chooseToCreate(page, 'New project');
  const form = newProjectPage(page);
  await form.getByRole('textbox', { name: en.taskGroup.nameLabel }).fill('Discovery app');
  await form.getByRole('textbox', { name: en.taskGroup.goalLabel }).fill('Build an internal dashboard');
  const more = form.locator('details.chat-options.more-settings');
  await expect(more.locator('> summary')).toContainText(en.taskGroup.start.clarify.label);
  await more.locator('> summary').click();
  await expect(more.getByRole('radio', { name: new RegExp(en.taskGroup.start.clarify.label) })).toBeChecked();
  await form.getByRole('button', { name: en.taskGroup.create }).click();

  // Navigates straight into the read-only clarification chat with the lead member.
  await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
  await finishedReply(page, 'Lead member');

  // Must NOT hand back for task-review even though projects default to manual task review.
  await expect(page.getByRole('button', { name: en.taskGroup.approve })).toHaveCount(0);

  // Discovery bar is visible above the composer and stays clean at 320px and 390px narrow widths too.
  const bar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await expect(bar).toBeVisible();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
    const box = await bar.getByRole('button', { name: en.taskGroup.discovery.finalize }).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // User answers a follow-up clarification turn, then clicks Finalize goal & plan tasks.
  await send(page, 'Use OAuth2 login, no mobile app needed, target p95 under 200ms.');
  await finishedReply(page, 'Lead member');

  await bar.getByRole('button', { name: en.taskGroup.discovery.finalize }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  const goalBox = dialog.getByRole('textbox', { name: en.taskGroup.discovery.goalLabel });
  await expect(goalBox).toHaveValue(/Build an internal dashboard \(clarified scope/, { timeout: TURN_MS });
  const briefBox = dialog.getByRole('textbox', { name: en.taskGroup.discovery.briefLabel });
  await expect(briefBox).toHaveValue(/# Requirements Brief/);

  // User explicitly confirms Save & plan tasks -> opens the project board with updated goal, brief attachment, and PlanCard.
  await dialog.getByRole('button', { name: en.taskGroup.discovery.saveAndPlan }).click();
  await expect(page).toHaveURL(/#\/task\/[^/]+$/, { timeout: TURN_MS });
  await expect(page.getByRole('heading', { level: 1, name: 'Discovery app' })).toBeVisible();
  await expect(page.locator('.task-goal-text')).toContainText('clarified scope & acceptance criteria');
  await expect(page.locator('.task-goal-files')).toContainText('project-brief.md');

  const plan = page.getByRole('region', { name: en.taskGroup.plan.title });
  await expect(plan).toContainText('The fake lead agent splits the work', { timeout: TURN_MS });

  // The discovery thread is clearly tagged on the board.
  await showTaskList(page);
  await expect(page.locator('.task-threads')).toContainText(en.taskGroup.discovery.tag);

  // Verify the saved brief via API.
  const group = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Discovery app')!;
  const board = await relay.api<TaskBoard>(`/api/groups/${group.id}/task`);
  expect(board.goalAttachments?.some((a) => a.name === 'project-brief.md')).toBe(true);
});

test('PlanCard displays key assumptions and open questions and lets the user pivot into a seeded clarification chat', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 3);
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Ambiguous game' } });
  await relay.api(`/api/groups/${group.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Build a puzzle game e2e:planquestions' },
  });
  await relay.api(`/api/groups/${group.id}/task/plan`, { method: 'POST', body: { mode: 'review' } });

  await page.goto(`${relay.base}/#/task/${group.id}`);
  const plan = page.getByRole('region', { name: en.taskGroup.plan.title });
  await expect(plan).toContainText(en.taskGroup.plan.assumptions, { timeout: TURN_MS });
  await expect(plan).toContainText('Single-player browser game with no backend persistence.');
  await expect(plan).toContainText(en.taskGroup.plan.openQuestions);
  await expect(plan).toContainText('Should it support custom board sizes?');

  // Click "Clarify with the lead member" -> opens clarification chat seeded with assumptions & open questions.
  await plan.getByRole('button', { name: en.taskGroup.plan.clarify }).click();
  await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
  await expect(page.locator('.messages')).toContainText('Single-player browser game with no backend persistence.');
  await expect(page.locator('.messages')).toContainText('Should it support custom board sizes?');
  await finishedReply(page, 'Lead member');
  await expect(page.getByRole('region', { name: en.taskGroup.discovery.barLabel })).toBeVisible();
});

test('Brief synthesis failure offers Try again and Fill in myself manual fallback', async ({ page, relay }) => {
  test.setTimeout(TURN_MS * 3);
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Manual fallback project' } });
  await relay.api(`/api/groups/${group.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Build a CLI tool e2e:brieffail', start: 'clarify' },
  });
  const { conversationId } = await relay.api<{ conversationId: string }>(`/api/groups/${group.id}/task/clarify`, {
    method: 'POST',
    body: {},
  });

  await page.goto(`${relay.base}/#/c/${conversationId}`);
  await finishedReply(page, 'Lead member');

  const bar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await bar.getByRole('button', { name: en.taskGroup.discovery.finalize }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  await expect(dialog.getByRole('alert')).toBeVisible({ timeout: TURN_MS });
  await expect(dialog.getByRole('button', { name: en.taskGroup.discovery.retrySynthesize })).toBeVisible();
  await dialog.getByRole('button', { name: en.taskGroup.discovery.editManually }).click();

  const goalBox = dialog.getByRole('textbox', { name: en.taskGroup.discovery.goalLabel });
  await expect(goalBox).toHaveValue('Build a CLI tool e2e:brieffail');
  await goalBox.fill('Build a standalone CLI tool with JSON output');
  await dialog.getByRole('textbox', { name: en.taskGroup.discovery.briefLabel }).fill('## Constraints\n- Zero runtime dependencies');
  await dialog.getByRole('checkbox', { name: en.taskGroup.discovery.planAfter }).uncheck();
  await dialog.getByRole('button', { name: en.taskGroup.discovery.saveOnly }).click();

  await expect(page).toHaveURL(new RegExp(`#/task/${group.id}$`), { timeout: TURN_MS });
  await expect(page.locator('.task-goal-text')).toContainText('Build a standalone CLI tool with JSON output');
  await expect(page.locator('.task-goal-files')).toContainText('project-brief.md');
  const briefRes = await relay.api<{ brief: string }>(`/api/groups/${group.id}/task/brief`);
  expect(briefRes.brief).toContain('Zero runtime dependencies');
});
