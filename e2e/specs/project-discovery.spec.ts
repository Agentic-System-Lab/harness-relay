import type { ConversationGroup, TaskBoard } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
import { expect, test } from '../fixtures';
import { chooseToCreate, finishedReply, newProjectPage, send, showTaskList, TURN_MS } from '../support/app';

/*
 * Project requirements clarification (discovery) chats, lossless brief synthesis (`project-brief.md`),
 * and PlanCard assumptions/openQuestions pivot to clarification.
 */

test('New project with Clarify requirements opens an Approve-for-me discovery chat, synthesizes a lossless brief, and plans tasks', async ({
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
  await more.getByRole('radio', { name: new RegExp(en.taskGroup.review.manual.label) }).check();
  await form.getByRole('button', { name: en.taskGroup.create }).click();

  // Navigates straight into the clarification chat with the lead member, defaulting to Approve for me.
  await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
  await expect(page.locator('.chat-head .badge').filter({ hasText: en.permissions.auto.label })).toBeVisible();
  await finishedReply(page, 'Lead member');

  // Must NOT hand back for task-review even when the project uses manual task review.
  await expect(page.getByRole('button', { name: en.taskGroup.approve })).toHaveCount(0);

  // Single-lead discovery chats have no team to switch to, so the "@Lead answers next · Ask the whole team" route is omitted.
  await expect(page.locator('.follow-up-route')).toHaveCount(0);

  // Discovery bar is visible above the composer, stays clean at 320px and 390px, and keeps Finalize DISABLED until the user answers.
  const bar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await expect(bar).toBeVisible();
  await expect(bar).toContainText(en.taskGroup.discovery.barTitle);
  await expect(bar).toContainText(en.taskGroup.discovery.barNeedAnswerHint);
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.finalize })).toBeDisabled();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
    const buttons = bar.locator('.discovery-bar-actions button');
    const count = await buttons.count();
    expect(count).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < count; i++) {
      const box = await buttons.nth(i).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // Visiting #/c/<id>/brief directly before answering shows the answer-first notice (never auto-starts synthesis or allows Save & plan).
  const clarifyChatId = page.url().match(/#\/c\/([^/]+)$/)![1]!;
  await page.goto(`${relay.base}/#/c/${clarifyChatId}/brief`);
  const earlyDialog = page.getByRole('dialog');
  await expect(earlyDialog).toBeVisible();
  await expect(earlyDialog).toContainText(en.taskGroup.discovery.dialogNeedAnswer);
  await expect(earlyDialog.getByRole('button', { name: en.taskGroup.discovery.saveAndPlan })).toHaveCount(0);
  await earlyDialog.locator('.relay-dialog-primary').click();
  await expect(earlyDialog).toHaveCount(0);

  // On the project page before answering, the clarification banner directs the user back to answer (clean across 320px–1280px), and Project settings locks direct planning.
  const createdGroup = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Discovery app')!;
  await page.goto(`${relay.base}/#/task/${createdGroup.id}`);
  const boardBanner = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await expect(boardBanner).toContainText(en.taskGroup.discovery.boardPendingTitle);
  await expect(boardBanner).toContainText(en.taskGroup.discovery.boardPendingHint);
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
    if (width <= 600) {
      const linkBox = await boardBanner.getByRole('link', { name: en.taskGroup.discovery.boardOpenChat }).boundingBox();
      expect(Math.round(linkBox?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: en.taskGroup.settings.open }).click();
  const settingsDrawer = page.getByRole('dialog', { name: en.taskGroup.settings.open });
  await expect(settingsDrawer).toContainText(en.taskGroup.discovery.settingsClarifyLock);
  await expect(settingsDrawer.getByRole('radio', { name: new RegExp(en.taskGroup.start.review.label) })).toBeDisabled();
  await expect(settingsDrawer.getByRole('radio', { name: new RegExp(en.taskGroup.start.auto.label) })).toBeDisabled();
  await expect(settingsDrawer.getByRole('radio', { name: new RegExp(en.taskGroup.start.manual.label) })).toBeDisabled();
  await settingsDrawer.getByRole('button', { name: en.common.cancel }).click();
  await expect(settingsDrawer).toHaveCount(0);

  // Project adjustments also stays locked while clarification awaits the user's answer.
  await page.getByRole('button', { name: en.taskGroup.adjustments.toggle }).click();
  await expect(page.getByRole('button', { name: en.taskGroup.adjustments.ask })).toBeDisabled();

  // Click "Answer questions" on the project page banner -> returns to the clarification chat.
  await boardBanner.getByRole('link', { name: en.taskGroup.discovery.boardOpenChat }).click();
  await expect(page).toHaveURL(new RegExp(`#/c/${clarifyChatId}$`));

  // User answers a follow-up clarification turn, then clicks Finalize goal & plan tasks.
  await send(page, 'Use OAuth2 login, no mobile app needed, target p95 under 200ms.');
  await finishedReply(page, 'Lead member');
  await expect(page.locator('.follow-up-route')).toHaveCount(0);
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.finalize })).toBeEnabled();

  // Clicking Finalize runs synthesis directly in the background (no modal) and flips the bar to Review & save when ready.
  await bar.getByRole('button', { name: en.taskGroup.discovery.finalize }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const reviewDraftBtn = bar.getByRole('button', { name: en.taskGroup.discovery.barReviewDraft });
  await expect(reviewDraftBtn).toBeVisible({ timeout: TURN_MS });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await reviewDraftBtn.click();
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
  const originalDiscoveryId = board.threads.find((th) => th.role === 'discovery')?.id;
  expect(originalDiscoveryId).toBeTruthy();

  // Clicking "Clarify with the lead member" on PlanCard reuses the original discovery chat instead of creating a duplicate.
  await plan.getByRole('button', { name: en.taskGroup.plan.clarify }).click();
  await expect(page).toHaveURL(new RegExp(`#/c/${originalDiscoveryId}$`), { timeout: TURN_MS });
  const boardAfterReclarify = await relay.api<TaskBoard>(`/api/groups/${group.id}/task`);
  expect(boardAfterReclarify.threads.filter((th) => th.role === 'discovery')).toHaveLength(1);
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
  await send(page, 'Standalone binary with JSON output and zero runtime dependencies.');
  await finishedReply(page, 'Lead member');

  const bar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await bar.getByRole('button', { name: en.taskGroup.discovery.finalize }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const reviewErrBtn = bar.getByRole('button', { name: en.taskGroup.discovery.barReviewError });
  await expect(reviewErrBtn).toBeVisible({ timeout: TURN_MS });
  await reviewErrBtn.click();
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

  await page.goto(`${relay.base}/#/c/${conversationId}`);
  await finishedReply(page, 'Lead member');
  // Before execution tasks exist, the discovery chat composer is visible so the user can answer the lead member.
  await expect(page.locator('.composer')).toHaveCount(1);
  await send(page, 'Focus on APAC and EU launch channels first. e2e:ask');
  await finishedReply(page, 'Lead member');
  // While still in discovery before execution tasks exist, the lead's follow-up question shows the waiting banner.
  await expect(page.locator('.approval-banner')).toBeVisible();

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

  // Once execution tasks exist and the discovery chat is idle, the bar switches to the completed state,
  // routes straight to Project adjustments (primary CTA, no duplicate update button), and hides the chat composer,
  // unanswered-question prompts, and re-run actions.
  const bar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await expect(bar).toContainText(en.taskGroup.discovery.barCompletedTitle, { timeout: TURN_MS });
  await expect(bar).toContainText(en.taskGroup.discovery.barCompletedHint);
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.finalize })).toHaveCount(0);
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.finalizeWithTasks })).toHaveCount(0);
  await expect(bar.getByRole('link', { name: en.taskGroup.discovery.barOpenAdjustments })).toHaveClass(/\bprimary\b/);
  await expect(page.locator('.composer')).toHaveCount(0);
  await expect(page.locator('.approval-banner')).toHaveCount(0);
  await expect(page.locator('.ask-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: en.message.retry, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: en.message.edit, exact: true })).toHaveCount(0);
  // Read-only and extension actions (copy, branch) remain available on the completed record.
  await expect(page.getByRole('button', { name: en.message.branch, exact: true }).first()).toBeVisible();
  // And the completed discovery chat no longer surfaces as a stale "Answer needed" item in Needs attention.
  const attnAfter = await relay.api<{ items: { kind: string; ref: { conversationId?: string } }[] }>('/api/attention');
  expect(attnAfter.items.some((i) => i.kind === 'answer' && i.ref.conversationId === conversationId)).toBe(false);

  // Clicking "Go to Project adjustments" centers the Project adjustments panel in the visible screen across all device sizes.
  const viewports = [
    { width: 320, height: 740 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1280, height: 800 },
  ];
  for (const vp of viewports) {
    await page.setViewportSize(vp);
    await page.goto(`${relay.base}/#/c/${conversationId}`);
    await expect(bar.getByRole('link', { name: en.taskGroup.discovery.barOpenAdjustments })).toBeVisible({ timeout: TURN_MS });
    await bar.getByRole('link', { name: en.taskGroup.discovery.barOpenAdjustments }).click();

    // Navigates straight to #/task/<id>/adjustments and opens Project adjustments (not a fresh PlanCard).
    await expect(page).toHaveURL(new RegExp(`#/task/${group.id}/adjustments$`), { timeout: TURN_MS });
    const panel = page.locator(`[id="${group.id}-adjustments"]`);
    await expect(panel).toBeVisible({ timeout: TURN_MS });
    await expect(page.getByRole('region', { name: en.taskGroup.plan.title })).toHaveCount(0);

    // Wait for centering to settle and assert the panel sits in the vertical middle of the visible scrollport with zero horizontal overflow.
    await expect
      .poll(
        async () =>
          page.evaluate((panelId) => {
            const el = document.getElementById(panelId);
            const scroller = document.querySelector<HTMLElement>('.task-page');
            if (!el || !scroller) return null;
            const r = el.getBoundingClientRect();
            const sr = scroller.getBoundingClientRect();
            const cs = getComputedStyle(scroller);
            const padTop = Number.parseFloat(cs.scrollPaddingTop) || 0;
            const padBot = Number.parseFloat(cs.scrollPaddingBottom) || 0;
            const viewTop = sr.top + padTop;
            const viewBottom = sr.top + scroller.clientHeight - padBot;
            const viewMid = (viewTop + viewBottom) / 2;
            const panelMid = (r.top + r.bottom) / 2;
            const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            const clampedEdge = scroller.scrollTop <= 1 || scroller.scrollTop >= maxScroll - 1;
            const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
            return {
              diff: Math.abs(panelMid - viewMid),
              inView: r.top >= viewTop - 2 && r.bottom <= viewBottom + 2,
              clampedEdge,
              overflow,
            };
          }, `${group.id}-adjustments`),
        { timeout: 5000 },
      )
      .toEqual(expect.objectContaining({ overflow: false, inView: true }));

    const metrics = await page.evaluate((panelId) => {
      const el = document.getElementById(panelId)!;
      const scroller = document.querySelector<HTMLElement>('.task-page')!;
      const r = el.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      const cs = getComputedStyle(scroller);
      const padTop = Number.parseFloat(cs.scrollPaddingTop) || 0;
      const padBot = Number.parseFloat(cs.scrollPaddingBottom) || 0;
      const viewMid = (sr.top + padTop + sr.top + scroller.clientHeight - padBot) / 2;
      const panelMid = (r.top + r.bottom) / 2;
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      return {
        diff: Math.abs(panelMid - viewMid),
        clamped: scroller.scrollTop <= 1 || scroller.scrollTop >= maxScroll - 1,
      };
    }, `${group.id}-adjustments`);
    if (!metrics.clamped) {
      expect(metrics.diff, `centered at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(24);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('Background brief synthesis keeps running after leaving the screen, notifies via strip and inbox, and clicking jumps directly back to the brief dialog', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 4);
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Background Brief App' } });
  await relay.api(`/api/groups/${group.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Build mobile companion e2e:slowbrief=2', start: 'clarify' },
  });
  const { conversationId } = await relay.api<{ conversationId: string }>(`/api/groups/${group.id}/task/clarify`, {
    method: 'POST',
    body: {},
  });

  await page.goto(`${relay.base}/#/c/${conversationId}`);
  await finishedReply(page, 'Lead member');
  await send(page, 'iOS and Android, offline sync required.');
  await finishedReply(page, 'Lead member');

  // Start synthesis -> runs directly in the background without opening any modal; discovery bar shows progress & Stop only.
  const bar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await bar.getByRole('button', { name: en.taskGroup.discovery.finalize }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(bar).toContainText(en.taskGroup.discovery.barSynthesizingTitle);
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.stopSynthesize })).toBeVisible();
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.barViewProgress })).toHaveCount(0);

  // Navigate away to Home — synthesis continues in the background and GlobalBriefStrip tracks it.
  await page.goto(`${relay.base}/#/`);
  const strip = page.locator('.global-brief-strip');
  await expect(strip).toContainText(en.taskGroup.discovery.stripSynthesizing('Background Brief App'), { timeout: TURN_MS });

  // Clicking View on the synthesizing strip jumps to the discovery chat without opening a modal.
  await strip.getByRole('button', { name: en.taskGroup.discovery.stripView }).click();
  await expect(page).toHaveURL(new RegExp(`#/c/${conversationId}$`));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto(`${relay.base}/#/`);

  // Wait for background synthesis to finish while still on Home -> strip switches to ready with Review & save.
  await expect(strip).toContainText(en.taskGroup.discovery.stripReady('Background Brief App'), { timeout: TURN_MS });
  await expect(strip.getByRole('button', { name: en.taskGroup.discovery.stripReview })).toBeVisible();

  // Responsive check of GlobalBriefStrip across 320px, 390px, 768px, and 1280px (no horizontal overflow, >= 44px touch targets on narrow widths).
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
    if (width <= 600) {
      const reviewBox = await strip.getByRole('button', { name: en.taskGroup.discovery.stripReview }).boundingBox();
      expect(Math.round(reviewBox?.height ?? 0)).toBeGreaterThanOrEqual(44);
      const dismissBox = await strip.getByRole('button', { name: en.taskGroup.discovery.stripDismiss }).boundingBox();
      expect(Math.round(dismissBox?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // Dismissing the strip hides it without discarding the persisted draft.
  await strip.getByRole('button', { name: en.taskGroup.discovery.stripDismiss }).click();
  await expect(strip).toHaveCount(0);

  // Notification inbox bell also holds the unread notification titled with the project name; clicking jumps directly to #/c/<id>/brief.
  await page
    .getByRole('button', { name: /Notifications/i })
    .first()
    .click();
  const inbox = page.getByRole('dialog', { name: en.inbox.title });
  await expect(inbox).toBeVisible();
  await inbox.getByRole('tab', { name: new RegExp(en.inbox.tabNotifications) }).click();
  const briefNotice = inbox.locator(`a.inbox-item[href="#/c/${conversationId}/brief"]`);
  await expect(briefNotice).toContainText('Background Brief App');
  await expect(briefNotice).toContainText(en.notifications.alert.brief());
  await briefNotice.click();

  // Deep-link lands straight on the discovery chat with ProjectBriefDialog open in the ready state (no re-synthesis!).
  await expect(page).toHaveURL(new RegExp(`#/c/${conversationId}/brief$`), { timeout: TURN_MS });
  const briefDialog = page.getByRole('dialog');
  await expect(briefDialog).toBeVisible();
  const goalBox = briefDialog.getByRole('textbox', { name: en.taskGroup.discovery.goalLabel });
  await expect(goalBox).toHaveValue(/Build mobile companion \(clarified scope/, { timeout: TURN_MS });

  // Closing the dialog cleans the URL AND clears route.brief so re-opening #/c/<id>/brief on the same chat works immediately.
  await briefDialog.getByRole('button', { name: en.common.cancel }).click();
  await expect(briefDialog).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#/c/${conversationId}$`));
  await expect(bar).toContainText(en.taskGroup.discovery.barReadyTitle);

  await page.evaluate((id) => {
    window.location.hash = `#/c/${id}/brief`;
  }, conversationId);
  await expect(page.getByRole('dialog')).toBeVisible({ timeout: TURN_MS });
  await expect(page.getByRole('dialog').getByRole('textbox', { name: en.taskGroup.discovery.goalLabel })).toHaveValue(
    /Build mobile companion \(clarified scope/,
  );
  await page.getByRole('dialog').getByRole('button', { name: en.common.cancel }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.reload();
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.barReviewDraft })).toBeVisible({ timeout: TURN_MS });
  await bar.getByRole('button', { name: en.taskGroup.discovery.barReviewDraft }).click();
  await expect(page.getByRole('dialog').getByRole('textbox', { name: en.taskGroup.discovery.goalLabel })).toHaveValue(
    /Build mobile companion \(clarified scope/,
  );

  // Saving clears the stored synthesis and navigates to the project board.
  await page.getByRole('dialog').getByRole('button', { name: en.taskGroup.discovery.saveAndPlan }).click();
  await expect(page).toHaveURL(new RegExp(`#/task/${group.id}$`), { timeout: TURN_MS });
  const afterSave = await relay.api<{ synthesis: unknown }>(
    `/api/groups/${group.id}/task/clarify/synthesize?conversationId=${encodeURIComponent(conversationId)}`,
  );
  expect(afterSave.synthesis).toBeNull();

  // Wait for the proposed plan to arrive so "Awaiting plan review" renders neatly right beside "Project progress" (not flung far right).
  await expect(page.getByRole('region', { name: en.taskGroup.plan.title })).toBeVisible({ timeout: TURN_MS });
  const progressGap = await page.locator('.project-progress-head.is-phase').evaluate((el) => {
    const h2 = el.querySelector('h2')!;
    const phase = el.querySelector('.project-progress-phase')!;
    return phase.getBoundingClientRect().left - h2.getBoundingClientRect().right;
  });
  expect(progressGap).toBeGreaterThanOrEqual(4);
  expect(progressGap).toBeLessThanOrEqual(24);

  // Visiting a stale #/c/<id>/brief deep-link after the draft was saved opens the dialog with noDraftNotice without auto-starting synthesis.
  await page.goto(`${relay.base}/#/c/${conversationId}/brief`);
  const staleDialog = page.getByRole('dialog');
  await expect(staleDialog).toBeVisible({ timeout: TURN_MS });
  await expect(staleDialog).toContainText(en.taskGroup.discovery.noDraftNotice);
  const afterStale = await relay.api<{ synthesis: unknown }>(
    `/api/groups/${group.id}/task/clarify/synthesize?conversationId=${encodeURIComponent(conversationId)}`,
  );
  expect(afterStale.synthesis).toBeNull();

  // Re-summarizing from the noDraftNotice banner closes the dialog and runs in the background;
  // once ready, opening Review & save lets the user Discard draft cleanly.
  // Because a proposed plan is already waiting on the project board, the bar switches to "Review plan" + secondary "Update goal & brief"
  // instead of misleadingly re-showing the initial "Finalize goal & plan tasks" CTA.
  await staleDialog.getByRole('button', { name: en.taskGroup.discovery.resummarize }).click();
  await expect(staleDialog).toHaveCount(0);
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.barReviewDraft })).toBeVisible({ timeout: TURN_MS });
  await bar.getByRole('button', { name: en.taskGroup.discovery.barReviewDraft }).click();
  const refreshedDialog = page.getByRole('dialog');
  await expect(refreshedDialog.getByRole('button', { name: en.taskGroup.discovery.discardDraft })).toBeVisible({ timeout: TURN_MS });
  await refreshedDialog.getByRole('button', { name: en.taskGroup.discovery.discardDraft }).click();
  await expect(refreshedDialog).toHaveCount(0);
  await expect(bar).toContainText(en.taskGroup.discovery.barPlanProposedTitle);
  await expect(bar.getByRole('link', { name: en.taskGroup.discovery.barReviewPlan })).toBeVisible();
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.barUpdateGoal })).toBeVisible();
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.finalize })).toHaveCount(0);
  const afterDiscard = await relay.api<{ synthesis: unknown }>(
    `/api/groups/${group.id}/task/clarify/synthesize?conversationId=${encodeURIComponent(conversationId)}`,
  );
  expect(afterDiscard.synthesis).toBeNull();

  // Top navbar back-to-project link returns directly to the project home.
  const backLink = page.locator('.chat-head .chat-project-back');
  await expect(backLink).toBeVisible();
  await backLink.click();
  await expect(page).toHaveURL(new RegExp(`#/task/${group.id}$`));
});

test('Background brief synthesis supports explicit Stop cancellation and notifies on background failure with deep-link recovery', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 4);
  // Part A: Explicit Stop cancels the running synthesis cleanly.
  const stopGroup = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Stoppable Brief' } });
  await relay.api(`/api/groups/${stopGroup.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Build sync daemon e2e:slowbrief=15', start: 'clarify' },
  });
  const { conversationId: stopConvId } = await relay.api<{ conversationId: string }>(`/api/groups/${stopGroup.id}/task/clarify`, {
    method: 'POST',
    body: {},
  });

  await page.goto(`${relay.base}/#/c/${stopConvId}`);
  await finishedReply(page, 'Lead member');
  await send(page, 'Use incremental delta sync.');
  await finishedReply(page, 'Lead member');
  const stopBar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await stopBar.getByRole('button', { name: en.taskGroup.discovery.finalize }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(stopBar.getByRole('button', { name: en.taskGroup.discovery.stopSynthesize })).toBeVisible();
  await stopBar.getByRole('button', { name: en.taskGroup.discovery.stopSynthesize }).click();
  await expect(stopBar.getByRole('button', { name: en.taskGroup.discovery.finalize })).toBeVisible();
  const stoppedState = await relay.api<{ synthesis: unknown }>(
    `/api/groups/${stopGroup.id}/task/clarify/synthesize?conversationId=${encodeURIComponent(stopConvId)}`,
  );
  expect(stoppedState.synthesis).toBeNull();

  // Part B: Background failure surfaces in GlobalBriefStrip and clicking View deep-links straight to the failed dialog.
  const failGroup = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Failing Background Brief' } });
  await relay.api(`/api/groups/${failGroup.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Build parser e2e:brieffail e2e:slowbrief=2', start: 'clarify' },
  });
  const { conversationId: failConvId } = await relay.api<{ conversationId: string }>(`/api/groups/${failGroup.id}/task/clarify`, {
    method: 'POST',
    body: {},
  });

  await page.goto(`${relay.base}/#/c/${failConvId}`);
  await finishedReply(page, 'Lead member');
  await send(page, 'Support JSON and YAML inputs.');
  await finishedReply(page, 'Lead member');
  const failBar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await failBar.getByRole('button', { name: en.taskGroup.discovery.finalize }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(failBar.getByRole('button', { name: en.taskGroup.discovery.stopSynthesize })).toBeVisible();

  // Leave for the project board while synthesis runs and fails.
  await page.goto(`${relay.base}/#/task/${failGroup.id}`);
  const strip = page.locator('.global-brief-strip');
  await expect(strip).toContainText(en.taskGroup.discovery.stripFailed('Failing Background Brief'), { timeout: TURN_MS });
  await strip.getByRole('button', { name: en.taskGroup.discovery.stripView }).click();

  // Jumps straight back to #/c/<id>/brief showing the error + Try again + Fill in myself.
  await expect(page).toHaveURL(new RegExp(`#/c/${failConvId}/brief$`), { timeout: TURN_MS });
  const failDialog = page.getByRole('dialog');
  await expect(failDialog.getByRole('alert')).toBeVisible();
  await expect(failDialog.getByRole('button', { name: en.taskGroup.discovery.retrySynthesize })).toBeVisible();
  await expect(failDialog.getByRole('button', { name: en.taskGroup.discovery.editManually })).toBeVisible();

  // Clicking Fill in myself recovers cleanly into the manual goal & brief editor.
  await failDialog.getByRole('button', { name: en.taskGroup.discovery.editManually }).click();
  await expect(failDialog.getByRole('textbox', { name: en.taskGroup.discovery.goalLabel })).toBeVisible();
});

test('Re-editing a question and resending automatically clears failed, ready, and running brief synthesis and closes open brief dialogs', async ({
  page,
  relay,
}) => {
  test.setTimeout(TURN_MS * 4);
  // Part A: Failed brief synthesis bar clears automatically when the user edits and resends their question.
  const failGroup = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Resend Clears Failed Brief' } });
  await relay.api(`/api/groups/${failGroup.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Build scraper e2e:brieffail', start: 'clarify' },
  });
  const { conversationId: failConvId } = await relay.api<{ conversationId: string }>(`/api/groups/${failGroup.id}/task/clarify`, {
    method: 'POST',
    body: {},
  });

  await page.goto(`${relay.base}/#/c/${failConvId}`);
  await finishedReply(page, 'Lead member');
  await send(page, 'Target dynamic pages with local summarization.');
  await finishedReply(page, 'Lead member');

  const bar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
  await bar.getByRole('button', { name: en.taskGroup.discovery.finalize }).click();
  await expect(bar).toContainText(en.taskGroup.discovery.barFailedTitle, { timeout: TURN_MS });
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.barReviewError })).toBeVisible();

  // Edit the first user message and resend -> the failed synthesis panel immediately clears back to the neutral bar.
  const firstUserMsg = page.locator('.msg-user').first();
  await firstUserMsg.hover();
  await firstUserMsg.getByRole('button', { name: en.message.edit }).click();
  const editBox = firstUserMsg.locator('textarea');
  await editBox.fill('Build a local product catalog scraper for public HTML pages.');
  await firstUserMsg.getByRole('button', { name: en.common.send }).click();

  await expect(bar).not.toContainText(en.taskGroup.discovery.barFailedTitle, { timeout: TURN_MS });
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.barReviewError })).toHaveCount(0);
  await expect(bar).toContainText(en.taskGroup.discovery.barTitle);
  await finishedReply(page, 'Lead member');
  await expect(bar).not.toContainText(en.taskGroup.discovery.barFailedTitle);
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.finalize })).toBeDisabled();

  // Persisted synthesis is cleared across reload as well.
  const afterFailResend = await relay.api<{ synthesis: unknown }>(
    `/api/groups/${failGroup.id}/task/clarify/synthesize?conversationId=${encodeURIComponent(failConvId)}`,
  );
  expect(afterFailResend.synthesis).toBeNull();

  // Responsive check across 320px, 390px, 768px, and 1280px after resend.
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // Part B: Ready brief synthesis + open ProjectBriefDialog in another tab auto-closes when the question is edited and resent.
  const readyGroup = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Resend Closes Brief Dialog' } });
  await relay.api(`/api/groups/${readyGroup.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Build internal CRM', start: 'clarify' },
  });
  const { conversationId: readyConvId } = await relay.api<{ conversationId: string }>(`/api/groups/${readyGroup.id}/task/clarify`, {
    method: 'POST',
    body: {},
  });

  await page.goto(`${relay.base}/#/c/${readyConvId}`);
  await finishedReply(page, 'Lead member');
  await send(page, 'Support contacts, deals, and CSV export.');
  await finishedReply(page, 'Lead member');
  await bar.getByRole('button', { name: en.taskGroup.discovery.finalize }).click();
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.barReviewDraft })).toBeVisible({ timeout: TURN_MS });

  // Open ProjectBriefDialog in a second page (sharing auth cookies) via #/c/<id>/brief.
  const secondPage = await page.context().newPage();
  try {
    await secondPage.goto(`${relay.base}/#/c/${readyConvId}/brief`);
    const secondDialog = secondPage.getByRole('dialog');
    await expect(secondDialog).toBeVisible({ timeout: TURN_MS });
    await expect(secondDialog.getByRole('textbox', { name: en.taskGroup.discovery.goalLabel })).toHaveValue(
      /Build internal CRM \(clarified scope/,
    );

    // Edit and resend in the first tab -> the second tab's ProjectBriefDialog automatically closes and cleans its URL.
    const msgToEdit = page.locator('.msg-user').last();
    await msgToEdit.hover();
    await msgToEdit.getByRole('button', { name: en.message.edit }).click();
    await msgToEdit.locator('textarea').fill('Support contacts, deals, and JSON export only.');
    await msgToEdit.getByRole('button', { name: en.common.send }).click();

    await expect(secondDialog).toHaveCount(0, { timeout: TURN_MS });
    await expect(secondPage).toHaveURL(new RegExp(`#/c/${readyConvId}$`));
    await expect(bar).not.toContainText(en.taskGroup.discovery.barReadyTitle);
    await expect(bar.getByRole('button', { name: en.taskGroup.discovery.barReviewDraft })).toHaveCount(0);
    await finishedReply(page, 'Lead member');
  } finally {
    await secondPage.close();
  }

  // Part C: In-flight synthesizing brief is immediately aborted and cleared on edit & resend.
  const slowGroup = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Resend Aborts Running Brief' } });
  await relay.api(`/api/groups/${slowGroup.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Build sync service e2e:slowbrief=15', start: 'clarify' },
  });
  const { conversationId: slowConvId } = await relay.api<{ conversationId: string }>(`/api/groups/${slowGroup.id}/task/clarify`, {
    method: 'POST',
    body: {},
  });

  await page.goto(`${relay.base}/#/c/${slowConvId}`);
  await finishedReply(page, 'Lead member');
  await send(page, 'Bidirectional sync with conflict log.');
  await finishedReply(page, 'Lead member');
  await bar.getByRole('button', { name: en.taskGroup.discovery.finalize }).click();
  await expect(bar).toContainText(en.taskGroup.discovery.barSynthesizingTitle);
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.stopSynthesize })).toBeVisible();

  const slowMsg = page.locator('.msg-user').last();
  await slowMsg.hover();
  await slowMsg.getByRole('button', { name: en.message.edit }).click();
  await slowMsg.locator('textarea').fill('One-way backup sync only.');
  await slowMsg.getByRole('button', { name: en.common.send }).click();

  await expect(bar).not.toContainText(en.taskGroup.discovery.barSynthesizingTitle, { timeout: TURN_MS });
  await expect(bar.getByRole('button', { name: en.taskGroup.discovery.stopSynthesize })).toHaveCount(0);
  const afterSlowResend = await relay.api<{ synthesis: unknown }>(
    `/api/groups/${slowGroup.id}/task/clarify/synthesize?conversationId=${encodeURIComponent(slowConvId)}`,
  );
  expect(afterSlowResend.synthesis).toBeNull();
});
