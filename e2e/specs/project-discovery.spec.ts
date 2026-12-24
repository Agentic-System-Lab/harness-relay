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

  // Defaults to formatted Preview (no raw Markdown `#` syntax in a textbox) so non-Markdown users read cleanly.
  const preview = dialog.getByRole('region', { name: en.taskGroup.discovery.briefLabel });
  await expect(preview.getByRole('heading', { name: 'Requirements Brief', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: en.taskGroup.discovery.briefPreview })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('textbox', { name: en.taskGroup.discovery.briefLabel })).toHaveCount(0);

  // Brief dialog stays clean with >= 44px touch targets at 320px and 390px narrow widths.
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
    const editBox = await dialog.getByRole('button', { name: en.taskGroup.discovery.briefEdit }).boundingBox();
    expect(Math.round(editBox?.height ?? 0)).toBeGreaterThanOrEqual(44);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // One-click Remove + Undo works without ever entering raw edit mode.
  await dialog.getByRole('button', { name: en.taskGroup.discovery.briefRemove }).click();
  await expect(dialog).toContainText(en.taskGroup.discovery.briefEmpty);
  await dialog.getByRole('button', { name: en.taskGroup.discovery.briefUndoRemove }).click();
  await expect(preview.getByRole('heading', { name: 'Requirements Brief', exact: true })).toBeVisible();

  // Switching to Edit reveals the plain-language formatting toolbar and editable textarea; clicking Heading formats a new section cleanly in Preview.
  await dialog.getByRole('button', { name: en.taskGroup.discovery.briefEdit }).click();
  const toolbar = dialog.getByRole('toolbar', { name: en.taskGroup.discovery.briefFormatLabel });
  await expect(toolbar).toBeVisible();
  const briefBox = dialog.getByRole('textbox', { name: en.taskGroup.discovery.briefLabel });
  await expect(briefBox).toHaveValue(/# Requirements Brief/);
  const existing = await briefBox.inputValue();
  await briefBox.fill(`${existing}\nAcceptance`);
  await briefBox.evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
  await toolbar.getByRole('button', { name: en.taskGroup.discovery.briefFormat.heading }).click();
  await expect(briefBox).toHaveValue(/## Acceptance/);
  await dialog.getByRole('button', { name: en.taskGroup.discovery.briefPreview }).click();
  await expect(preview.getByRole('heading', { name: 'Requirements Brief', exact: true })).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'Acceptance', exact: true })).toBeVisible();

  // User explicitly confirms Save & plan tasks -> opens the project board with updated goal, friendly brief chip, and PlanCard.
  await dialog.getByRole('button', { name: en.taskGroup.discovery.saveAndPlan }).click();
  await expect(page).toHaveURL(/#\/task\/[^/]+$/, { timeout: TURN_MS });
  await expect(page.getByRole('heading', { level: 1, name: 'Discovery app' })).toBeVisible();
  await expect(page.locator('.task-goal-text')).toContainText('clarified scope & acceptance criteria');
  const briefChip = page.locator('.task-goal-files').getByRole('button', { name: en.taskGroup.discovery.briefViewAction });
  await expect(briefChip).toContainText(en.taskGroup.discovery.briefChip);

  // Clicking the brief chip opens a formatted reader dialog (with Download file) instead of forcing a raw .md download.
  await briefChip.click();
  const viewer = page.getByRole('dialog');
  await expect(viewer.getByRole('heading', { name: 'Requirements Brief', exact: true })).toBeVisible();
  await expect(viewer.getByRole('button', { name: en.taskGroup.discovery.briefDownload })).toBeVisible();
  await viewer.locator('.relay-dialog-primary').click();
  await expect(viewer).toHaveCount(0);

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
  await expect(page.locator('.task-goal-files')).toContainText(en.taskGroup.discovery.briefChip);
  const briefRes = await relay.api<{ brief: string }>(`/api/groups/${group.id}/task/brief`);
  expect(briefRes.brief).toContain('Zero runtime dependencies');
});

test('Re-clarifying a project that already has execution tasks defaults to reviewing and adjusting existing tasks', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 3);
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Active project' } });
  await relay.api(`/api/groups/${group.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Launch global marketing campaign', start: 'clarify' },
  });
  const { conversationId } = await relay.api<{ conversationId: string }>(`/api/groups/${group.id}/task/clarify`, {
    method: 'POST',
    body: {},
  });

  // Add an active execution task inside the same project.
  const execTask = await relay.api<{ id: string }>('/api/conversations', {
    body: {
      title: 'Draft launch copy',
      agents: [{ name: 'Claude', provider: 'claude', role: 'Writer' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
    },
  });
  await relay.api(`/api/conversations/${execTask.id}/group`, {
    method: 'PUT',
    body: { groupId: group.id, confirmTask: true },
  });

  await page.goto(`${relay.base}/#/c/${conversationId}`);
  await finishedReply(page, 'Lead member');

  // Discovery bar switches copy to "Update goal & review tasks" when execution tasks exist.
  const bar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await expect(bar).toContainText(en.taskGroup.discovery.barHintWithTasks);
  await bar.getByRole('button', { name: en.taskGroup.discovery.finalizeWithTasks }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: en.taskGroup.discovery.goalLabel })).toHaveValue(
    /Launch global marketing campaign \(clarified scope/,
    { timeout: TURN_MS },
  );
  // Checkbox & primary action automatically switch to reviewing and adjusting existing tasks instead of planning from scratch.
  const reviewCheckbox = dialog.getByRole('checkbox', { name: en.taskGroup.discovery.reviewAfter });
  await expect(reviewCheckbox).toBeChecked();
  await dialog.getByRole('button', { name: en.taskGroup.discovery.saveAndReview }).click();

  // Navigates straight to #/task/<id>/adjustments and opens Project adjustments (not a fresh PlanCard).
  await expect(page).toHaveURL(new RegExp(`#/task/${group.id}/adjustments$`), { timeout: TURN_MS });
  await expect(page.getByRole('heading', { name: en.taskGroup.adjustments.title })).toBeVisible({ timeout: TURN_MS });
  await expect(page.getByRole('region', { name: en.taskGroup.plan.title })).toHaveCount(0);
});
