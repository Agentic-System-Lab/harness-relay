import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devices } from '@playwright/test';
import type { Conversation, ConversationGroup, TaskBoard } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { TURN_MS } from '../support/app';
import type { RelayServer } from '../support/relay';

/** Creates a completed project (100% progress, all execution tasks done & idle) with an optional discovery chat. */
async function createCompletedProject(
  relay: RelayServer,
  opts: { name?: string; goal?: string; tasks?: { title: string; purpose: string }[]; withDiscovery?: boolean } = {},
) {
  const name = opts.name ?? 'Launch v2';
  const goal = opts.goal ?? 'Ship the v2 authentication and billing redesign';
  const group = await relay.api<ConversationGroup>('/api/groups', { body: { name } });
  await relay.api(`/api/groups/${group.id}/task`, { method: 'PUT', body: { task: true, goal } });

  const tasks = opts.tasks ?? [
    { title: 'Auth API', purpose: 'Implement OAuth login and session refresh' },
    { title: 'Billing UI', purpose: 'Build subscription settings and invoice history' },
  ];
  const ids: Record<string, string> = {};

  for (const task of tasks) {
    const conv = await relay.api<Conversation>('/api/conversations', {
      body: {
        title: task.title,
        groupId: group.id,
        agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'You are Claude.' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
      },
    });
    ids[task.title] = conv.id;
    await relay.api(`/api/conversations/${conv.id}/task-purpose`, { method: 'PUT', body: { purpose: task.purpose } });
    // Finish one turn so the server considers the execution task settled & finished.
    await relay.api(`/api/conversations/${conv.id}/messages`, { body: { text: `Completed ${task.title}` } });
    await expect
      .poll(
        async () =>
          (await relay.api<Conversation>(`/api/conversations/${conv.id}`)).messages.some(
            (m) => m.author.kind === 'agent' && m.status === 'done',
          ),
        {
          timeout: TURN_MS,
        },
      )
      .toBe(true);
    await relay.api(`/api/groups/${group.id}/task/cards`, {
      body: { title: `${task.title} deliverables`, status: 'done', threadId: conv.id },
    });
  }

  if (opts.withDiscovery) {
    await relay.api(`/api/groups/${group.id}/task/clarify`, { body: {} });
  }

  return { groupId: group.id, ids };
}

test.describe('Ask the Project (persisted background lead Q&A & right-hand side panel)', () => {
  test('defaults to Ask the project, auto-opens the lead answer panel on submit, logs You → Lead member in Project messages with sender/recipient filters, supports side follow-ups, and routes on explicit click', async ({
    page,
    relay,
  }) => {
    const { groupId, ids } = await createCompletedProject(relay, { withDiscovery: true });
    await page.goto(`${relay.base}/#/task/${groupId}`);

    // Project progress is 100% done.
    await expect(page.getByRole('region', { name: 'Project progress' })).toContainText('100%');

    const composer = page.locator('.task-composer');
    const select = composer.getByRole('combobox');
    await expect(select).toHaveValue('__lead__');
    await expect(composer.locator('.task-composer-hint')).toContainText('Read-only');

    // Switching to "All tasks" while all tasks are idle surfaces a clear warning hint.
    await select.selectOption('');
    await expect(composer.locator('.task-composer-hint.warn')).toContainText('No tasks are running right now');

    // Picking a specific task shows its purpose and wake behavior.
    await select.selectOption(ids['Auth API']!);
    await expect(composer.locator('.task-composer-hint')).toContainText('Implement OAuth login and session refresh');

    // Switch back to Ask the project and ask a question (including e2e:askbadroute to verify server filters discovery/unknown ids).
    await select.selectOption('__lead__');
    await composer.getByRole('textbox').fill('What was delivered for auth? e2e:askbadroute');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();

    // Right-hand side panel (reusing .side-follow-up-panel) opens directly on submit to show live answer progress.
    const panel = page.locator('.project-ask-side-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveClass(/side-follow-up-panel/);
    await expect(panel).toContainText('Overview for “Launch v2”', { timeout: TURN_MS });
    await expect(panel).toContainText('Read-only');

    // Sent question also appears directly in Project messages as "You → Lead member" with the active answer link.
    const askRow = page.locator('.task-message').filter({ hasText: 'What was delivered for auth?' });
    await expect(askRow).toBeVisible({ timeout: TURN_MS });
    await expect(askRow.locator('.task-message-from')).toContainText('You');
    await expect(askRow.locator('.task-message-to')).toContainText('Lead member');

    const viewLink = askRow.getByRole('button', { name: /View lead member answer/ });
    await expect(viewLink).toBeVisible({ timeout: TURN_MS });
    await expect(viewLink).toHaveAttribute('aria-expanded', 'true');

    // Verify strictly read-only isolation: task_messages holds the You → Lead member row,
    // zero tasks have waiting messages, zero tasks were woken, and project stays 100% complete.
    const boardAfterAsk = await relay.api<TaskBoard>(`/api/groups/${groupId}/task`);
    expect(boardAfterAsk.messages).toHaveLength(1);
    expect(boardAfterAsk.messages[0]!.toLead).toBe(true);
    expect(boardAfterAsk.waiting).toEqual({});
    expect(boardAfterAsk.pendingForUser).toEqual([]);
    await expect(page.getByRole('region', { name: 'Project progress' })).toContainText('100%');

    // Sender ("You") and Recipient ("Lead member") filters find the Ask message accurately (and "All tasks" does not).
    const senderFilter = page.getByRole('combobox', { name: 'Sender', exact: true });
    const recipientFilter = page.getByRole('combobox', { name: 'Recipient', exact: true });
    await recipientFilter.selectOption({ label: 'All tasks' });
    await expect(page.locator('.task-message-result')).toHaveCount(0);
    await senderFilter.selectOption({ label: 'You' });
    await recipientFilter.selectOption({ label: 'Lead member' });
    await expect(page.locator('.task-message-result')).toHaveCount(1);
    await expect(page.locator('.task-message-result').first()).toContainText('Lead member');
    await senderFilter.selectOption('');
    await recipientFilter.selectOption('');

    // Closing the side panel and clicking the message link re-opens the same persisted answer cleanly.
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await viewLink.click();
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Overview for “Launch v2”');

    // Discovery and nonexistent threads must NEVER appear in suggested routes; only valid execution task appears.
    const routes = panel.locator('.project-ask-route-item');
    await expect(routes).toHaveCount(1);
    await expect(routes.first()).toContainText('Auth API');
    await expect(routes.first()).not.toContainText('Ghost task');

    // Ask a follow-up inside the right-hand side panel composer: passes prior Q&A history without duplicating Project messages.
    const sideInput = panel.getByRole('textbox');
    await sideInput.fill('Can you double check the cards? e2e:asknoroute');
    await panel.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(panel.locator('.side-follow-up-msg.agent')).toHaveCount(2, { timeout: TURN_MS });
    await expect(panel.locator('.side-follow-up-msg.agent').nth(1)).toContainText('built on 1 prior Q&A turn(s)', { timeout: TURN_MS });
    await expect(askRow).toContainText('2 turns');

    // Click "Show in project messages" highlights the originating message row.
    await panel.getByRole('button', { name: 'Show in project messages' }).click();
    await expect(askRow).toHaveClass(/selected/);

    // Click explicit one-click route to Auth API: sends a named project message and wakes the idle task.
    const routeBtn = routes.first().getByRole('button', { name: 'Send to “Auth API”' });
    await routeBtn.click();
    await expect(routes.first().getByRole('button', { name: 'Sent to “Auth API”' })).toBeDisabled();

    // Named message now appears at the top of Project messages (newest first) and wakes Auth API.
    await expect(page.locator('.task-message').filter({ hasText: 'Auth API' })).toBeVisible({ timeout: TURN_MS });
    await expect(page.locator('.task-message').first()).toContainText('Auth API');
    await expect(page.locator('.task-message').last()).toContainText('What was delivered for auth?');
    await expect
      .poll(
        async () =>
          (await relay.api<Conversation>(`/api/conversations/${ids['Auth API']!}`)).messages.some(
            (m) => m.author.kind === 'user' && Boolean(m.taskWake),
          ),
        { timeout: TURN_MS },
      )
      .toBe(true);
  });

  test('continues answering in background after leaving the project page, and persists answers when returning', async ({ page, relay }) => {
    const { groupId } = await createCompletedProject(relay, {
      tasks: [{ title: 'Auth API', purpose: 'Implement OAuth login' }],
    });
    await page.goto(`${relay.base}/#/task/${groupId}`);

    const composer = page.locator('.task-composer');
    await expect(composer.getByRole('combobox')).toHaveValue('__lead__');
    await composer.getByRole('textbox').fill('Background summary e2e:slowask=2 e2e:asknoroute');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();

    // Answer progress panel opens immediately on submit, and message appears in Project messages with answering status.
    const panel = page.locator('.project-ask-side-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    const askRow = page.locator('.task-message').filter({ hasText: 'Background summary' });
    await expect(askRow).toBeVisible();
    await expect(askRow).toContainText('Answering');

    // Leave the project page immediately while the lead member is still answering!
    await page.goto(`${relay.base}/#/`);
    await expect(page.locator('.project-ask-side-panel')).toHaveCount(0);

    // Wait for background run to finish while away, then return to the project page.
    await expect
      .poll(async () => (await relay.api<TaskBoard>(`/api/groups/${groupId}/task`)).messages[0]?.ask?.status, {
        timeout: TURN_MS,
      })
      .toBe('done');

    await page.goto(`${relay.base}/#/task/${groupId}`);
    const returnedRow = page.locator('.task-message').filter({ hasText: 'Background summary' });
    await expect(returnedRow).toBeVisible();
    await returnedRow.getByRole('button', { name: /View lead member answer/ }).click();

    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Overview for “Launch v2”');
  });

  test('can suggest a Project Adjustment review from Ask the project and launch it in one explicit click', async ({ page, relay }) => {
    const { groupId } = await createCompletedProject(relay, {
      tasks: [{ title: 'Auth API', purpose: 'Implement OAuth login' }],
    });
    await page.goto(`${relay.base}/#/task/${groupId}`);

    const composer = page.locator('.task-composer');
    await composer.getByRole('textbox').fill('Please add a security audit task e2e:askadjust e2e:asknoroute');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();

    const panel = page.locator('.project-ask-side-panel');
    await expect(panel).toBeVisible();

    const row = page.locator('.task-message').filter({ hasText: 'Please add a security audit task' });
    const link = row.getByRole('button', { name: /View lead member answer/ });
    await expect(link).toBeVisible({ timeout: TURN_MS });

    // Strictly read-only until clicked: no adjustment review has been started yet!
    expect((await relay.api<TaskBoard>(`/api/groups/${groupId}/task`)).adjustmentPlan).toBeUndefined();

    const adjCard = panel.locator('.project-ask-adjustment');
    await expect(adjCard).toBeVisible();
    const adjBtn = adjCard.getByRole('button', { name: 'Ask lead to suggest adjustments' });
    await expect(adjBtn).toBeEnabled();
    await adjBtn.click();

    await expect(adjCard.getByRole('button', { name: 'Adjustment review started' })).toBeDisabled();
    // The real Project Adjustments review runs and produces a proposal on the board for user confirmation.
    await expect
      .poll(async () => (await relay.api<TaskBoard>(`/api/groups/${groupId}/task`)).adjustmentPlan?.state, {
        timeout: TURN_MS,
      })
      .toBe('proposed');
  });

  test('streams live answers over SSE, supports Stop cancellation preserving partial text, and recovers from lead errors', async ({
    page,
    relay,
  }) => {
    const { groupId } = await createCompletedProject(relay, {
      tasks: [{ title: 'Auth API', purpose: 'Implement OAuth login' }],
    });
    await page.goto(`${relay.base}/#/task/${groupId}`);

    const composer = page.locator('.task-composer');
    await expect(composer.getByRole('combobox')).toHaveValue('__lead__');

    // Start a slow ask -> the right-hand side panel opens directly to show live answer progress,
    // streaming partial text BEFORE completion while Stop + spinner are active, and Stop cancels
    // while preserving the streamed partial text alongside "Stopped".
    await composer.getByRole('textbox').fill('Explain everything e2e:slowask=10');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    const slowRow = page.locator('.task-message').filter({ hasText: 'Explain everything' });
    await expect(slowRow).toBeVisible();

    const panel = page.locator('.project-ask-side-panel');
    await expect(panel).toBeVisible();
    const stopBtn = panel.getByRole('button', { name: 'Stop', exact: true });
    await expect(stopBtn).toBeVisible();
    // Live SSE streaming renders partial answer Markdown while the turn is still streaming!
    await expect(panel.locator('.side-follow-up-msg.agent').first()).toContainText('Overview for “Launch v2”', { timeout: TURN_MS });
    await expect(stopBtn).toBeVisible();
    await expect(panel.locator('.side-follow-up-msg.agent .typing')).toBeVisible();
    await stopBtn.click();
    await expect(panel).toContainText('Stopped');
    await expect(panel.locator('.side-follow-up-msg.agent').first()).toContainText('Overview for “Launch v2”');
    await expect(slowRow).toContainText('Stopped');

    // Submitting a new ask while the previous ask panel is already open switches the panel directly to the new thread,
    // and a failed ask persists error status on the message row and displays the error in the side panel where user can ask again.
    await composer.getByRole('textbox').fill('Broken request e2e:askfail');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    const failedRow = page.locator('.task-message').filter({ hasText: 'Broken request' });
    await expect(panel).toBeVisible();
    await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('Broken request');
    await expect(failedRow).toContainText('Failed', { timeout: TURN_MS });
    await expect(panel.locator('.msg-error')).toBeVisible({ timeout: TURN_MS });

    // User can follow up inside the same side panel to recover cleanly.
    await panel.getByRole('textbox').fill('Retry cleanly e2e:asknoroute');
    await panel.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(panel.locator('.side-follow-up-msg.agent').nth(1)).toContainText('Overview for “Launch v2”', { timeout: TURN_MS });

    // Sending a normal message to "All tasks" or a named task after closing the panel must NOT auto-open the lead answer panel.
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await composer.getByRole('combobox').selectOption('');
    await composer.getByRole('textbox').fill('Broadcast note for all tasks');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('.task-message').filter({ hasText: 'Broadcast note for all tasks' })).toBeVisible();
    await expect(panel).toHaveCount(0);

    await composer.getByRole('combobox').selectOption({ label: 'Auth API' });
    await composer.getByRole('textbox').fill('Direct note for Auth API');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('.task-message').filter({ hasText: 'Direct note for Auth API' })).toBeVisible();
    await expect(panel).toHaveCount(0);
  });

  test('defaults to Ask the project even while a task is running, and closes the side panel when switching projects', async ({
    page,
    relay,
  }) => {
    const projectA = await createCompletedProject(relay, {
      name: 'Project Alpha',
      tasks: [{ title: 'Alpha Task', purpose: 'Own Alpha work' }],
    });
    const projectB = await createCompletedProject(relay, {
      name: 'Project Beta',
      tasks: [{ title: 'Beta Task', purpose: 'Own Beta work' }],
    });

    // Start a slow turn on Alpha Task so Project Alpha has an active running task.
    await relay.api(`/api/conversations/${projectA.ids['Alpha Task']!}/messages`, {
      body: { text: 'Working slowly e2e:slow=4' },
    });
    await page.goto(`${relay.base}/#/task/${projectA.groupId}`);
    const composer = page.locator('.task-composer');
    const select = composer.getByRole('combobox');

    // Even while a task is running, composer defaults to "Ask the project (Lead member)"!
    await expect(select).toHaveValue('__lead__');
    await expect(composer.locator('.task-composer-hint.warn')).toHaveCount(0);

    // Ask once -> side panel opens automatically, then switch to Project Beta: side panel closes cleanly.
    await composer.getByRole('textbox').fill('Alpha active question e2e:asknoroute');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(page.locator('.project-ask-side-panel')).toBeVisible();
    const alphaRow = page.locator('.task-message').filter({ hasText: 'Alpha active question' });
    await expect(alphaRow.getByRole('button', { name: /View lead member answer/ })).toBeVisible({ timeout: TURN_MS });

    await page.goto(`${relay.base}/#/task/${projectB.groupId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Project Beta' })).toBeVisible();
    await expect(page.locator('.project-ask-side-panel')).toHaveCount(0);
    await expect(page.locator('.task-composer').getByRole('combobox')).toHaveValue('__lead__');

    // A failed submit must NOT open the lead answer panel, and a delayed response from Project B after switching
    // back to Project A must NOT auto-open Project B's panel on Project A.
    let failOnce = true;
    await page.route(`**/api/groups/${projectB.groupId}/task/ask`, async (route) => {
      if (failOnce) {
        failOnce = false;
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Temporary failure' }) });
        return;
      }
      await route.continue();
    });
    const betaComposer = page.locator('.task-composer');
    await betaComposer.getByRole('textbox').fill('Failing submit');
    await betaComposer.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(page.locator('.project-ask-side-panel')).toHaveCount(0);
    await expect(page.getByRole('alert')).toContainText('Temporary failure');
    await page.unroute(`**/api/groups/${projectB.groupId}/task/ask`);

    let releaseDelayedAsk = () => {};
    let askIntercepted = () => {};
    const askArrived = new Promise<void>((resolve) => (askIntercepted = resolve));
    const delayedGate = new Promise<void>((resolve) => (releaseDelayedAsk = resolve));
    await page.route(`**/api/groups/${projectB.groupId}/task/ask`, async (route) => {
      askIntercepted();
      await delayedGate;
      await route.continue();
    });
    await betaComposer.getByRole('textbox').fill('Stale cross-project ask e2e:asknoroute');
    await betaComposer.getByRole('button', { name: 'Ask', exact: true }).click();
    await askArrived;
    await page.goto(`${relay.base}/#/task/${projectA.groupId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Project Alpha' })).toBeVisible();
    releaseDelayedAsk();
    await expect
      .poll(async () => (await relay.api<TaskBoard>(`/api/groups/${projectB.groupId}/task`)).messages.length, { timeout: TURN_MS })
      .toBe(1);
    await expect(page.locator('.project-ask-side-panel')).toHaveCount(0);
    await page.unroute(`**/api/groups/${projectB.groupId}/task/ask`);
  });

  test('renders cleanly without horizontal overflow across desktop, tablet, and narrow 320px viewports in en and zh-TW', async ({
    page,
    relay,
  }) => {
    const { groupId } = await createCompletedProject(relay, {
      name: '遊戲',
      goal: '完成登入授權與行動版版面優化，並補齊端對端測試與部署文件。',
      tasks: [
        { title: '行動版 E2E 驗收、README 更新與 GitHub Pages 重部署', purpose: '完成行動版 E2E 驗收與重部署' },
        { title: 'Cross_Platform_Layout_Verification_Without_Spaces_v2', purpose: '建立訂閱方案與發票紀錄介面' },
      ],
    });

    for (const [lang, question, viewLabel] of [
      ['zh-TW', '這次改版完成了哪些項目？ e2e:askadjust', '查看首席成員回答'],
      ['en', 'What was completed in this release? e2e:askadjust', 'View lead member answer'],
    ] as const) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${relay.base}/#/task/${groupId}`);
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.reload();
      const composer = page.locator('.task-composer');
      await expect(composer.getByRole('combobox')).toHaveValue('__lead__');
      await composer.getByRole('textbox').fill(question);
      await composer.getByRole('button', { name: lang === 'zh-TW' ? '詢問' : 'Ask', exact: true }).click();
      // Asking opens the lead answer panel directly; verify zero horizontal overflow across all widths while open,
      // including inside `.side-follow-up-messages` with long task-title route buttons and adjustment cards.
      const panel = page.locator('.project-ask-side-panel');
      await expect(panel).toBeVisible();
      await expect(panel.locator('.side-follow-up-msg.agent')).toHaveCount(1, { timeout: TURN_MS });
      await expect(panel.locator('.side-follow-up-msg.agent .side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });
      await expect(panel.locator('.project-ask-route-actions .small-button').first()).toBeVisible();

      for (const vp of [
        { width: 1280, height: 800 },
        { width: 768, height: 1024 },
        { width: 390, height: 844 },
        { width: 320, height: 568 },
      ]) {
        await page.setViewportSize(vp);
        const metrics = await page.evaluate(() => {
          const panelEl = document.querySelector<HTMLElement>('.project-ask-side-panel')!;
          const msgs = panelEl.querySelector<HTMLElement>('.side-follow-up-messages')!;
          const head = panelEl.querySelector<HTMLElement>('.side-follow-up-head')!;
          const meta = panelEl.querySelector<HTMLElement>('.side-follow-up-head-meta')!;
          const panelRect = panelEl.getBoundingClientRect();
          const metaRect = meta.getBoundingClientRect();
          const headBtns = [...head.querySelectorAll<HTMLElement>('.side-follow-up-head-actions > button')].map((b) =>
            b.getBoundingClientRect(),
          );
          const routeBtns = [...panelEl.querySelectorAll<HTMLElement>('.project-ask-route-actions .small-button')].map((b) => ({
            rightOverflow: b.getBoundingClientRect().right - panelRect.right,
          }));
          return {
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            panelOverflow: panelEl.scrollWidth - panelEl.clientWidth,
            messagesOverflow: msgs.scrollWidth - msgs.clientWidth,
            messagesOverflowX: getComputedStyle(msgs).overflowX,
            headOverflow: head.scrollWidth - head.clientWidth,
            metaWidthRatio: metaRect.width / panelRect.width,
            maxBtnHeightDiff: headBtns.length ? Math.max(...headBtns.map((r) => r.height)) - Math.min(...headBtns.map((r) => r.height)) : 0,
            maxBtnCenterDiff: headBtns.length
              ? Math.max(...headBtns.map((r) => r.top + r.height / 2)) - Math.min(...headBtns.map((r) => r.top + r.height / 2))
              : 0,
            maxRouteBtnRightOverflow: routeBtns.length ? Math.max(...routeBtns.map((r) => r.rightOverflow)) : 0,
          };
        });
        expect(metrics.docOverflow, `${lang} doc at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
        expect(metrics.panelOverflow, `${lang} panel at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
        expect(metrics.messagesOverflow, `${lang} messages scrollWidth at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
        expect(metrics.messagesOverflowX, `${lang} messages overflow-x at ${vp.width}x${vp.height}`).toBe('hidden');
        expect(metrics.headOverflow, `${lang} head at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
        expect(metrics.metaWidthRatio, `${lang} full-width meta row at ${vp.width}x${vp.height}`).toBeGreaterThan(0.8);
        expect(metrics.maxBtnHeightDiff, `${lang} uniform header button height at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
        expect(metrics.maxBtnCenterDiff, `${lang} aligned header button centerlines at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
        expect(metrics.maxRouteBtnRightOverflow, `${lang} route button inside panel at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
      }

      // Close the panel and verify zero horizontal overflow across all widths while closed, and the row link remains available.
      await page.setViewportSize({ width: 1280, height: 800 });
      await panel.getByRole('button', { name: lang === 'zh-TW' ? '關閉' : 'Close', exact: true }).click();
      await expect(panel).toHaveCount(0);
      const row = page.locator('.task-message').filter({ hasText: question });
      const link = row.getByRole('button', { name: new RegExp(viewLabel) });
      await expect(link).toBeVisible({ timeout: TURN_MS });

      for (const vp of [
        { width: 1280, height: 800 },
        { width: 768, height: 1024 },
        { width: 390, height: 844 },
        { width: 320, height: 568 },
      ]) {
        await page.setViewportSize(vp);
        const overflowClosed = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflowClosed, `${lang} closed at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
      }
    }
  });

  test('supports isolated file, folder, and clipboard paste uploads in Project messages and side panel, plus inline edit-and-resend', async ({
    page,
    relay,
  }) => {
    const { groupId, ids } = await createCompletedProject(relay);
    const other = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Other Project' } });
    await relay.api(`/api/groups/${other.id}/task`, { method: 'PUT', body: { task: true, goal: 'Separate goal' } });

    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZcAAAAASUVORK5CYII=', 'base64');
    const folderRoot = mkdtempSync(join(tmpdir(), 'relay-proj-ask-folder-'));
    const specsDir = join(folderRoot, 'specs');
    mkdirSync(specsDir);
    writeFileSync(join(specsDir, 'plan.md'), '# Project spec\n');

    try {
      await page.goto(`${relay.base}/#/task/${groupId}`);
      const composer = page.locator('.task-composer');
      const select = composer.getByRole('combobox');
      await expect(select).toHaveValue('__lead__');
      await expect(composer.locator('.attach-button')).toBeVisible();

      // Switching away from Ask-the-Project hides attachments and clears pending files so tasks never receive them.
      const boardFileInput = composer.locator('.attach-picker input[type="file"]').first();
      await boardFileInput.setInputFiles({ name: 'temp.txt', mimeType: 'text/plain', buffer: Buffer.from('temp') });
      await expect(composer.locator('.attach-tray')).toContainText('temp.txt');
      await select.selectOption(ids['Auth API']!);
      await expect(composer.locator('.attach-button')).toHaveCount(0);
      await expect(composer.locator('.attach-tray')).toHaveCount(0);
      await select.selectOption('__lead__');
      await expect(composer.locator('.attach-tray')).toHaveCount(0);

      // Upload a file, an inline PNG image, and a folder from the Project Messages composer.
      await boardFileInput.setInputFiles([
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Project lead notes') },
        { name: 'preview.png', mimeType: 'image/png', buffer: tinyPng },
      ]);
      const boardFolderInput = composer.locator('.attach-picker input[webkitdirectory]');
      await boardFolderInput.setInputFiles(specsDir);
      await expect(composer.locator('.attach-tray')).toContainText('notes.txt');
      await expect(composer.locator('.attach-tray img[alt="preview.png"]')).toBeVisible();
      await expect(composer.locator('.attach-tray')).toContainText('specs');

      await composer.getByRole('textbox').fill('Review these project files');
      await composer.getByRole('button', { name: 'Ask', exact: true }).click();

      // Asking immediately opens the side panel with the uploaded attachments and logs them in Project Messages without waking tasks.
      const panel = page.locator('.project-ask-side-panel');
      await expect(panel).toBeVisible();
      const askRow = page.locator('.task-message').filter({ hasText: 'Review these project files' });
      await expect(askRow).toBeVisible({ timeout: TURN_MS });
      await expect(askRow.locator('.msg-images img')).toHaveAttribute('alt', 'preview.png');
      await expect(askRow.locator('.file-chip', { hasText: 'notes.txt' })).toBeVisible();
      await expect(askRow.locator('.file-chip', { hasText: 'specs' })).toHaveAttribute('download', 'specs.zip');

      const boardAfterAsk = await relay.api<TaskBoard>(`/api/groups/${groupId}/task`);
      expect(boardAfterAsk.waiting).toEqual({});

      const viewLink = askRow.getByRole('button', { name: /View lead member answer/ });
      await expect(viewLink).toBeVisible({ timeout: TURN_MS });
      const firstUser = panel.locator('.side-follow-up-msg.user').first();
      await expect(firstUser.locator('.msg-images img')).toHaveAttribute('alt', 'preview.png');
      await expect(firstUser.locator('.file-chip', { hasText: 'notes.txt' })).toBeVisible();
      await expect(firstUser.locator('.file-chip', { hasText: 'specs' })).toHaveAttribute('download', 'specs.zip');

      // Attachments inside the user bubble align to the right edge of the bubble's content box.
      const attachRightDelta = await firstUser.evaluate((el) => {
        const bubble = el.querySelector('.side-follow-up-bubble');
        const chip = el.querySelector('.side-follow-up-bubble .file-chip');
        if (!bubble || !chip) return 999;
        const padRight = parseFloat(getComputedStyle(bubble).paddingRight) || 0;
        const innerRight = bubble.getBoundingClientRect().right - padRight - 1;
        return Math.abs(innerRight - chip.getBoundingClientRect().right);
      });
      expect(attachRightDelta).toBeLessThanOrEqual(2);

      const firstAgent = panel.locator('.side-follow-up-msg.agent').first();
      await expect(firstAgent).toContainText('notes.txt', { timeout: TURN_MS });
      await expect(firstAgent).toContainText('specs/', { timeout: TURN_MS });
      await expect(firstAgent.locator('.side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });

      // Served attachment URLs return 200 (and ZIP for folder), while cross-project URL returns 404.
      const imgSrc = await firstUser.locator('.msg-images img').getAttribute('src');
      const fileHref = await firstUser.locator('.file-chip', { hasText: 'notes.txt' }).getAttribute('href');
      const zipHref = await firstUser.locator('.file-chip', { hasText: 'specs' }).getAttribute('href');
      expect(imgSrc).toMatch(new RegExp(`^/api/groups/${groupId}/task/asks/[^/]+/attachments/`));
      const [imgRes, fileRes, zipRes, crossRes] = await Promise.all([
        page.request.get(`${relay.base}${imgSrc}`),
        page.request.get(`${relay.base}${fileHref}`),
        page.request.get(`${relay.base}${zipHref}`),
        page.request.get(`${relay.base}${fileHref!.replace(`/groups/${groupId}/`, `/groups/${other.id}/`)}`),
      ]);
      expect(imgRes.status()).toBe(200);
      expect(fileRes.status()).toBe(200);
      expect(await fileRes.text()).toBe('Project lead notes');
      expect(zipRes.status()).toBe(200);
      expect(zipRes.headers()['content-type']).toBe('application/zip');
      expect(crossRes.status()).toBe(404);

      // Clipboard paste of a file into the side panel textarea enables attachment-only follow-up submit.
      const sideTextarea = panel.locator('.side-follow-up-input-row textarea');
      await sideTextarea.evaluate((el) => {
        const dt = new DataTransfer();
        dt.items.add(new File(['pasted trace'], 'pasted.log', { type: 'text/plain' }));
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      await expect(panel.locator('.attach-tray')).toContainText('pasted.log');
      await expect(panel.locator('.side-follow-up-send.primary')).toBeEnabled();
      await panel.locator('.side-follow-up-send.primary').click();

      const secondUser = panel.locator('.side-follow-up-msg.user').nth(1);
      await expect(secondUser.locator('.file-chip', { hasText: 'pasted.log' })).toBeVisible();
      const pastedHref = await secondUser.locator('.file-chip', { hasText: 'pasted.log' }).getAttribute('href');
      const secondAgent = panel.locator('.side-follow-up-msg.agent').nth(1);
      await expect(secondAgent).toContainText('pasted.log', { timeout: TURN_MS });
      await expect(secondAgent.locator('.side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });

      // Reload preserves attachments; editing turn 1 keeps its attachments, drops turn 2 + its file, and updates Project Messages.
      await page.reload();
      await page.locator('.task-message-ask-link').first().click();
      await expect(panel).toBeVisible();
      const reloadedFirstUser = panel.locator('.side-follow-up-msg.user').first();
      await expect(reloadedFirstUser.locator('.file-chip', { hasText: 'specs' })).toBeVisible();
      await reloadedFirstUser.hover();
      await reloadedFirstUser.getByRole('button', { name: 'Edit' }).click();
      await expect(panel.locator('.side-follow-up-msg.user.editing .file-chip', { hasText: 'specs' })).toBeVisible();
      await panel.locator('.side-follow-up-edit-box textarea').fill('Revised first project question');
      await panel.locator('.side-follow-up-edit-box').getByRole('button', { name: 'Send' }).click();

      await expect(panel.locator('.side-follow-up-msg.user')).toHaveCount(1);
      await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('Revised first project question');
      await expect(panel.locator('.side-follow-up-msg.agent').first()).toContainText('specs/', { timeout: TURN_MS });
      await expect(panel.locator('.side-follow-up-msg.agent').first().locator('.side-follow-up-msg-foot')).toBeVisible({
        timeout: TURN_MS,
      });

      // Dropped turn 2 attachment is removed from disk (404), and originating Project Message text stays synced.
      const droppedRes = await page.request.get(`${relay.base}${pastedHref}`);
      expect(droppedRes.status()).toBe(404);
      await expect(page.locator('.task-message').filter({ hasText: 'Revised first project question' })).toBeVisible();
    } finally {
      rmSync(folderRoot, { recursive: true, force: true });
    }
  });

  test('supports header Ask lead blank mode, first-screen Quick Ask bar & single-row dynamic starter chips, and in-panel New question & history switcher', async ({
    page,
    relay,
  }) => {
    const { groupId } = await createCompletedProject(relay);
    await page.goto(`${relay.base}/#/task/${groupId}`);

    // Header "Ask lead" button opens blank new-question mode when no ask history exists yet.
    const headerAskBtn = page.locator('.task-ask-lead-btn');
    await expect(headerAskBtn).toBeVisible();
    await expect(headerAskBtn).toHaveAttribute('aria-expanded', 'false');
    await headerAskBtn.click();

    const panel = page.locator('.project-ask-side-panel');
    await expect(panel).toBeVisible();
    await expect(headerAskBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.locator('.project-ask-welcome')).toBeVisible();
    await expect(panel.locator('.project-ask-welcome .lead-ask-starter')).toHaveCount(3);

    // Click a starter prompt directly inside blank mode -> starts a persisted read-only Q&A without waking tasks.
    await panel.locator('.project-ask-welcome .lead-ask-starter').first().click();
    await expect(panel.locator('.side-follow-up-msg.agent')).toHaveCount(1, { timeout: TURN_MS });
    await expect(panel.locator('.project-ask-new-btn')).toBeVisible();

    // Create a second Q&A via in-panel "+ New question", then switch between both via history pills.
    await panel.locator('.project-ask-new-btn').click();
    await expect(panel.locator('.project-ask-welcome')).toBeVisible();
    await expect(panel.locator('.project-ask-history-pill')).toHaveCount(1);
    await panel.locator('.side-follow-up-input-row textarea').fill('Second question from side panel e2e:asknoroute');
    await panel.locator('.side-follow-up-send.primary').click();
    await expect(panel.locator('.side-follow-up-msg.agent')).toHaveCount(1, { timeout: TURN_MS });
    await expect(panel.locator('.project-ask-history-pill')).toHaveCount(2);

    // Inline Quick Ask strip under Project progress is removed; header button opens blank mode with 3 starters.
    await expect(page.locator('.project-quick-ask')).toHaveCount(0);

    // Switch back to the first Q&A thread via the history pill bar, then delete it cleanly.
    await panel.locator('.project-ask-history-pill').nth(1).click();
    await expect(panel.locator('.project-ask-history-pill').nth(1)).toHaveAttribute('aria-current', 'true');
    page.once('dialog', (d) => d.accept());
    await panel.locator('.project-ask-delete-btn').click();

    // Deleting one of two threads removes it from history & Project messages and switches to the remaining thread.
    await expect(panel.locator('.project-ask-history-pill')).toHaveCount(0);
    await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('Second question from side panel');
    await expect(page.locator('.task-message-ask-link')).toHaveCount(1);

    // Deleting the last remaining thread switches the panel back to blank welcome mode and persists across reload.
    page.once('dialog', (d) => d.accept());
    await panel.locator('.project-ask-delete-btn').click();
    await expect(panel.locator('.project-ask-welcome')).toBeVisible();
    await expect(panel.locator('.project-ask-delete-btn')).toHaveCount(0);
    await expect(page.locator('.task-message-ask-link')).toHaveCount(0);

    // Toggle panel closed via header button, reload, and verify deletion persisted with 0 woken tasks.
    await headerAskBtn.click();
    await expect(panel).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.task-message-ask-link')).toHaveCount(0);

    const board = await relay.api<TaskBoard>(`/api/groups/${groupId}/task`);
    expect(board.asks ?? []).toHaveLength(0);
    expect(board.waiting).toEqual({});
  });

  test('shows contextual Ask lead to diagnose & Ask lead to prioritize shortcuts only when trouble/pending items exist and never wakes tasks', async ({
    page,
    relay,
  }) => {
    const { groupId, ids } = await createCompletedProject(relay);
    await page.goto(`${relay.base}/#/task/${groupId}`);

    // Clean 100% project without trouble hides both diagnose and prioritize shortcuts.
    await expect(page.locator('.project-progress-diagnose')).toHaveCount(0);
    await expect(page.locator('.project-pending-prioritize')).toHaveCount(0);

    // Add a blocked board card -> Project progress surfaces "Ask lead to diagnose" and blank panel starters switch to trouble scenario.
    await relay.api(`/api/groups/${groupId}/task/cards`, {
      body: { title: 'OAuth callback failing', status: 'blocked', threadId: ids['Auth API']! },
    });
    await page.reload();

    const diagnoseBtn = page.locator('.project-progress-diagnose');
    await expect(diagnoseBtn).toBeVisible();
    await page.locator('.task-head-actions .task-ask-lead-btn').click();
    const panel = page.locator('.project-ask-side-panel');
    await expect(panel.locator('.project-ask-welcome .lead-ask-starter').first()).toContainText('What is blocked right now?');
    await panel.getByRole('button', { name: 'Close', exact: true }).click();

    // Clicking "Ask lead to diagnose" sends a read-only diagnosis prompt and auto-opens the side panel.
    await diagnoseBtn.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('blocked board card');
    await expect(panel.locator('.side-follow-up-msg.agent').first()).toContainText('Overview for “Launch v2”', {
      timeout: TURN_MS,
    });
    await panel.getByRole('button', { name: 'Close', exact: true }).click();

    // Trigger a proposed project adjustment so For me to handle has count > 0 -> "Ask lead to prioritize" appears.
    await relay.api(`/api/groups/${groupId}/task/adjustments`, {
      body: { version: null, request: 'Scope updated. e2e:adjustments' },
    });
    await expect
      .poll(async () => (await relay.api<TaskBoard>(`/api/groups/${groupId}/task`)).adjustmentPlan?.state, {
        timeout: TURN_MS,
      })
      .toBe('proposed');
    await page.reload();
    const prioritizeBtn = page.locator('.project-pending-prioritize');
    await expect(prioritizeBtn).toBeVisible();
    await prioritizeBtn.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('For me to handle');
    await expect(panel.locator('.side-follow-up-msg.agent').first()).toContainText('Overview for “Launch v2”', {
      timeout: TURN_MS,
    });

    const board = await relay.api<TaskBoard>(`/api/groups/${groupId}/task`);
    expect(board.waiting).toEqual({});
  });

  test('persists header Ask lead unread indicator across page reloads until the user opens the answer', async ({ page, relay }) => {
    const { groupId } = await createCompletedProject(relay, {
      tasks: [{ title: 'Auth API', purpose: 'Implement OAuth login' }],
    });
    await page.goto(`${relay.base}/#/task/${groupId}`);

    // Submit a slow ask from the Project messages composer (defaults to Lead member), then close the auto-opened panel before it completes.
    const composer = page.locator('.task-composer');
    await composer.getByRole('textbox').fill('Slow background check e2e:slowask=2 e2e:asknoroute');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    const panel = page.locator('.project-ask-side-panel');
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(panel).toHaveCount(0);

    // Wait for background completion -> header button surfaces unread green dot, and keeps it after a full reload.
    await expect
      .poll(async () => (await relay.api<TaskBoard>(`/api/groups/${groupId}/task`)).messages[0]?.ask?.status, {
        timeout: TURN_MS,
      })
      .toBe('done');
    const headerBtn = page.locator('.task-head-actions .task-ask-lead-btn');
    await expect(headerBtn).toHaveClass(/unread/, { timeout: TURN_MS });
    await expect(headerBtn.locator('.task-ask-btn-dot.unread')).toBeVisible();

    await page.reload();
    await expect(headerBtn).toHaveClass(/unread/, { timeout: TURN_MS });
    await expect(headerBtn.locator('.task-ask-btn-dot.unread')).toBeVisible();

    // Clicking the header button opens the completed answer and clears the unread badge permanently across reload.
    await headerBtn.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator('.side-follow-up-msg.agent').first()).toContainText('Overview for “Launch v2”', {
      timeout: TURN_MS,
    });
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(headerBtn).not.toHaveClass(/unread/);
    await expect(headerBtn.locator('.task-ask-btn-dot')).toHaveCount(0);

    await page.reload();
    await expect(headerBtn).not.toHaveClass(/unread/);
    await expect(headerBtn.locator('.task-ask-btn-dot')).toHaveCount(0);

    // A stopped (aborted) run never shows an unread dot, while an errored background run shows a red error dot across reload.
    await composer.getByRole('textbox').fill('Stop me e2e:slowask=10 e2e:asknoroute');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(panel).toContainText('Stopped', { timeout: TURN_MS });
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(headerBtn).not.toHaveClass(/unread/);
    await expect(headerBtn.locator('.task-ask-btn-dot')).toHaveCount(0);

    await composer.getByRole('textbox').fill('Fail silently e2e:slowask=1 e2e:askfail');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(headerBtn.locator('.task-ask-btn-dot.error')).toBeVisible({ timeout: TURN_MS });
    await page.reload();
    await expect(headerBtn.locator('.task-ask-btn-dot.error')).toBeVisible({ timeout: TURN_MS });
  });

  test('keeps the project icon before the name and Ask lead, Files, and Project settings pinned on one row when scrolling across desktop and mobile', async ({
    page,
    relay,
  }) => {
    const { groupId } = await createCompletedProject(relay);
    await relay.api(`/api/groups/${groupId}/task`, {
      method: 'PUT',
      body: { task: true, root: relay.workDir, goal: 'Ship v2 with OAuth and onboarding', skipAdjustmentReview: true },
    });
    for (let i = 0; i < 6; i++) {
      await relay.api(`/api/groups/${groupId}/task/cards`, { body: { title: `Deliverable ${i + 1}`, status: 'todo' } });
    }
    await page.goto(`${relay.base}/#/task/${groupId}`);

    // At the top of the page and when scrolled down on 1280px, 768px, 390px, and 320px:
    // Ask lead, Files, and Project settings always stay on one single row with zero horizontal overflow,
    // and the scrolled sticky bar shows the project icon right before the project name.
    const scroller = page.locator('.task-page');
    for (const vp of [
      { width: 1280, height: 720 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(vp);
      await scroller.evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
      const headBtns = page.locator('.task-head-actions > button');
      await expect(headBtns).toHaveCount(4);
      const headSameRow = await headBtns.evaluateAll((els) => {
        const tops = els.map((e) => Math.round(e.getBoundingClientRect().top));
        return tops.every((t) => Math.abs(t - tops[0]!) <= 2);
      });
      expect(headSameRow, `header 4 buttons on one row at ${vp.width}x${vp.height}`).toBe(true);
      const topOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(topOverflow, `header at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);

      await scroller.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
      const band = page.locator('.task-band');
      await expect(band).toHaveClass(/\bnamed\b/);
      const bandIcon = band.locator('.task-band-icon');
      const bandName = band.locator('.task-band-name');
      await expect(bandIcon).toBeVisible();
      await expect(bandName).toHaveText('Launch v2');
      const iconBeforeName = await band.evaluate((el) => {
        const icon = el.querySelector('.task-band-icon')!.getBoundingClientRect();
        const name = el.querySelector('.task-band-name')!.getBoundingClientRect();
        return icon.right <= name.left && Math.abs(icon.top + icon.height / 2 - (name.top + name.height / 2)) <= 3;
      });
      expect(iconBeforeName, `project icon precedes name at ${vp.width}x${vp.height}`).toBe(true);
      const bandActions = band.locator('.task-band-actions');
      await expect(bandActions.locator('.task-ask-lead-btn')).toBeVisible();
      await expect(bandActions.locator('.task-files')).toBeVisible();
      await expect(bandActions.locator('.task-share')).toBeVisible();
      await expect(bandActions.locator('.task-adjust')).toBeVisible();
      const bandSameRow = await bandActions.locator('> button').evaluateAll((els) => {
        const tops = els.map((e) => Math.round(e.getBoundingClientRect().top));
        return tops.every((t) => Math.abs(t - tops[0]!) <= 2);
      });
      expect(bandSameRow, `sticky bar 4 buttons on one row at ${vp.width}x${vp.height}`).toBe(true);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `scrolled sticky bar at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
    }

    // Clicking the pinned Files and Ask lead buttons while scrolled down opens each surface directly.
    await page.setViewportSize({ width: 1280, height: 720 });
    await scroller.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
    await page.locator('.task-band-actions .task-ask-lead-btn').click();
    await expect(page.locator('.project-ask-side-panel')).toBeVisible();
    await page.locator('.project-ask-side-panel').getByRole('button', { name: 'Close', exact: true }).click();
    await page.locator('.task-band-actions .task-files').click();
    await expect(page.locator('.file-browser')).toBeVisible();
    await page.locator('.file-browser').getByRole('button', { name: 'Close', exact: true }).click();
  });

  test('auto-retries transient connection failures with live notices and allows one-click Retry after failure without waking tasks', async ({
    page,
    relay,
  }) => {
    const { groupId, ids } = await createCompletedProject(relay);
    const beforeCounts = new Map<string, number>();
    for (const id of Object.values(ids)) {
      beforeCounts.set(id, (await relay.api<Conversation>(`/api/conversations/${id}`)).messages.length);
    }

    await page.goto(`${relay.base}/#/task/${groupId}/messages`);
    const composer = page.locator('.task-composer');
    await expect(composer).toBeVisible();

    // 1. Transient connection failure auto-retries, renders a recovery notice, and finishes cleanly.
    await composer.getByRole('textbox').fill('Check project recovery e2e:askconn=once');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    const panel = page.locator('.project-ask-side-panel');
    await expect(panel).toBeVisible();
    const firstAgent = panel.locator('.side-follow-up-msg.agent').first();
    await expect(firstAgent.locator('.side-follow-up-notices .msg-notice')).toBeVisible({ timeout: TURN_MS });
    await expect(firstAgent).toContainText('Overview for “Launch v2”', { timeout: TURN_MS });
    await expect(firstAgent.locator('.side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });

    // 2. Non-retryable follow-up error shows Retry button; clicking Retry succeeds without waking any task.
    const panelInput = panel.locator('.side-follow-up-composer textarea');
    await panelInput.fill('Break project once e2e:askfail=once');
    await panel.locator('button.primary.side-follow-up-send').click();
    const secondAgent = panel.locator('.side-follow-up-msg.agent').nth(1);
    await expect(secondAgent.locator('.msg-error')).toBeVisible({ timeout: TURN_MS });
    const retryBtn = secondAgent.locator('.side-follow-up-retry-btn');
    await expect(retryBtn).toBeVisible();

    // Zero horizontal overflow at 320px with recovery notice and Retry button visible.
    await page.setViewportSize({ width: 320, height: 568 });
    const overflow = await page.evaluate(() => {
      const msgs = document.querySelector<HTMLElement>('.project-ask-side-panel .side-follow-up-messages')!;
      return {
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        messages: msgs.scrollWidth - msgs.clientWidth,
      };
    });
    expect(overflow.doc).toBeLessThanOrEqual(1);
    expect(overflow.messages).toBeLessThanOrEqual(1);

    await retryBtn.click();
    await expect(secondAgent).toContainText('Overview for “Launch v2”', { timeout: TURN_MS });
    await expect(secondAgent.locator('.side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });
    await expect(secondAgent.locator('.msg-error')).toHaveCount(0);

    // No execution task was woken during auto-retry or manual Retry.
    for (const [title, id] of Object.entries(ids)) {
      const after = (await relay.api<Conversation>(`/api/conversations/${id}`)).messages.length;
      expect(after, `task ${title} must stay idle`).toBe(beforeCounts.get(id));
    }
  });
});

test.describe('Ask the Project — touch targets (mobile & tablet)', () => {
  const { defaultBrowserType: _unused, ...pixel7 } = devices['Pixel 7'];
  test.use(pixel7);

  test('keeps select, attach, message link, header Ask lead, contextual shortcuts, and side panel controls (including Delete) at >= 44px touch height with desktop-consistent context spacing', async ({
    page,
    relay,
  }) => {
    const { groupId, ids } = await createCompletedProject(relay);
    // Add trouble + a proposed adjustment so diagnose and prioritize shortcuts render for touch-height verification.
    await relay.api(`/api/groups/${groupId}/task/cards`, {
      body: { title: 'Blocked touch card', status: 'blocked', threadId: ids['Auth API']! },
    });
    await relay.api(`/api/groups/${groupId}/task/adjustments`, {
      body: { version: null, request: 'Scope updated. e2e:adjustments' },
    });
    await expect
      .poll(async () => (await relay.api<TaskBoard>(`/api/groups/${groupId}/task`)).adjustmentPlan?.state, {
        timeout: TURN_MS,
      })
      .toBe('proposed');
    await page.goto(`${relay.base}/#/task/${groupId}`);

    // Header Ask lead, diagnose, and prioritize controls all satisfy >= 44px touch height on mobile.
    expect((await page.locator('.task-head-actions .task-ask-lead-btn').boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect((await page.locator('.project-progress-diagnose').boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect((await page.locator('.project-pending-prioritize').boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

    const composer = page.locator('.task-composer');
    const selectBox = await composer.getByRole('combobox').boundingBox();
    expect(selectBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    const boardAttachBox = await composer.locator('.attach-button').boundingBox();
    expect(boardAttachBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    const sortBox = await page.getByRole('combobox', { name: 'Sort', exact: true }).boundingBox();
    expect(sortBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    await composer.getByRole('textbox').fill('Summarize auth work and add an audit task e2e:askadjust');
    const submitBtn = composer.getByRole('button', { name: 'Ask', exact: true });
    const submitBox = await submitBtn.boundingBox();
    expect(submitBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await submitBtn.click();

    // On mobile touch (<= 1100px), submitting Ask directly opens the full-screen lead answer dialog.
    const panel = page.locator('.project-ask-side-panel');
    await expect(panel).toBeVisible();
    // Header controls (Delete, + New question, Close) keep uniform compact visual height matching DialogClose
    // while reaching >= 44px x 44px via ::after with zero horizontal or vertical overlap (including wrapped 320px).
    const assertHeaderTouch = async (label: string) => {
      const headerTouch = await panel.evaluate((el) => {
        const afterRect = (node: HTMLElement) => {
          const r = node.getBoundingClientRect();
          const s = getComputedStyle(node, '::after');
          const h = parseFloat(s.height) || 0;
          const leftOff = parseFloat(s.left) || 0;
          const rightOff = parseFloat(s.right) || 0;
          const m = s.transform && s.transform !== 'none' ? new DOMMatrixReadOnly(s.transform) : null;
          const tx = m ? m.m41 : 0;
          const ty = m ? m.m42 : 0;
          const top = r.top + (parseFloat(s.top) || 0) + ty;
          const left = r.left + leftOff + tx;
          const right = r.right - rightOff + tx;
          return { left, right, top, bottom: top + h, width: right - left, height: h };
        };
        const identity = el.querySelector<HTMLElement>('.side-follow-up-identity')!;
        const identityRect = identity.getBoundingClientRect();
        const identityBtn = identity.querySelector<HTMLElement>('.side-followup-identity');
        const identityAfter = identityBtn ? afterRect(identityBtn) : null;
        const metaRect = el.querySelector<HTMLElement>('.side-follow-up-head-meta')!.getBoundingClientRect();
        const btns = [...el.querySelectorAll<HTMLElement>('.side-follow-up-head-actions > button')].map((b) => {
          const r = b.getBoundingClientRect();
          const reach = afterRect(b);
          return {
            height: r.height,
            top: r.top,
            centerY: r.top + r.height / 2,
            reachWidth: reach.width,
            reachHeight: reach.height,
            reachLeft: reach.left,
            reachRight: reach.right,
            reachTop: reach.top,
            reachBottom: reach.bottom,
          };
        });
        let overlaps = 0;
        for (let i = 0; i + 1 < btns.length; i++) {
          if (btns[i]!.reachRight > btns[i + 1]!.reachLeft + 0.5) overlaps++;
        }
        const wrapped = btns.length > 0 && btns[0]!.top >= identityRect.bottom - 1;
        return {
          btns,
          overlaps,
          wrapped,
          identityBottom: identityRect.bottom,
          identityAfter,
          metaTop: metaRect.top,
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(headerTouch.btns, `${label} button count`).toHaveLength(3);
      expect(headerTouch.overlaps, `${label} adjacent horizontal overlap`).toBe(0);
      expect(headerTouch.docOverflow, `${label} doc overflow`).toBeLessThanOrEqual(1);
      for (const b of headerTouch.btns) {
        expect(b.height, `${label} compact visual height`).toBeLessThanOrEqual(30);
        expect(Math.abs(b.height - headerTouch.btns[0]!.height), `${label} height uniformity`).toBeLessThanOrEqual(1);
        expect(Math.abs(b.centerY - headerTouch.btns[0]!.centerY), `${label} baseline alignment`).toBeLessThanOrEqual(1);
        expect(b.reachWidth, `${label} touch reach width`).toBeGreaterThanOrEqual(44);
        expect(b.reachHeight, `${label} touch reach height`).toBeGreaterThanOrEqual(44);
        expect(b.reachTop, `${label} no top viewport clip`).toBeGreaterThanOrEqual(-0.5);
        expect(b.reachBottom, `${label} no overlap with meta row`).toBeLessThanOrEqual(headerTouch.metaTop + 0.5);
        if (headerTouch.wrapped) {
          expect(b.reachTop, `${label} wrapped buttons clear Row 1 identity`).toBeGreaterThanOrEqual(headerTouch.identityBottom - 0.5);
          if (headerTouch.identityAfter) {
            expect(b.reachTop, `${label} wrapped buttons clear Row 1 identity ::after`).toBeGreaterThanOrEqual(
              headerTouch.identityAfter.bottom - 0.5,
            );
          }
        }
      }
      if (headerTouch.identityAfter) {
        expect(headerTouch.identityAfter.height, `${label} identity touch reach height`).toBeGreaterThanOrEqual(44);
        expect(headerTouch.identityAfter.top, `${label} identity no top clip`).toBeGreaterThanOrEqual(-0.5);
      }
      return headerTouch;
    };
    await assertHeaderTouch('Pixel 7 412px');
    // At 320px EN touch, the 3 action buttons wrap onto Row 2: verify zero vertical ::after overlap with Row 1 or meta.
    await page.setViewportSize({ width: 320, height: 568 });
    const narrowTouch = await assertHeaderTouch('320px EN touch');
    expect(narrowTouch.wrapped).toBe(true);
    await page.setViewportSize({ width: 412, height: 915 });
    // Open blank mode so history pill is shown and verify >= 44px touch target on .project-ask-history-pill, then return.
    await panel.locator('.project-ask-new-btn').click();
    const historyPill = panel.locator('.project-ask-history-pill').first();
    await expect(historyPill).toBeVisible();
    expect((await historyPill.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await historyPill.click();

    const assertContextSpacing = async () => {
      const jumpBtn = panel.locator('.side-follow-up-jump');
      const jumpBox = await jumpBtn.boundingBox();
      expect(jumpBox?.height ?? 0).toBeGreaterThanOrEqual(44);
      const contextSpacing = await panel.evaluate((el) => {
        const ctx = el.querySelector('.side-follow-up-context')!;
        const label = el.querySelector('.side-follow-up-context-label')!;
        const excerpt = el.querySelector('.side-follow-up-excerpt')!;
        const ctxRect = ctx.getBoundingClientRect();
        const labelRect = label.getBoundingClientRect();
        const excerptRect = excerpt.getBoundingClientRect();
        return {
          topPad: labelRect.top - ctxRect.top,
          labelToExcerptGap: excerptRect.top - labelRect.bottom,
        };
      });
      expect(contextSpacing.topPad).toBeLessThanOrEqual(14);
      expect(contextSpacing.labelToExcerptGap).toBeLessThanOrEqual(12);
    };

    // Context box spacing on mobile touch matches desktop while keeping >= 44px tap target on the jump link.
    await assertContextSpacing();

    // Side panel attach button meets 44px touch target.
    expect((await panel.locator('.attach-button').boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

    const routeItem = panel.locator('.project-ask-route-item').first();
    const routeBtn = routeItem.getByRole('button');
    const routeLink = routeItem.locator('.project-ask-route-head .task-inline-link');
    await expect(routeBtn).toBeVisible({ timeout: TURN_MS });
    const btnBox = await routeBtn.boundingBox();
    expect(btnBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    const linkBox = await routeLink.boundingBox();
    expect(linkBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    const adjustBtn = panel.locator('.project-ask-adjustment').getByRole('button', {
      name: 'Ask lead to suggest adjustments',
    });
    await expect(adjustBtn).toBeVisible();
    const adjustBox = await adjustBtn.boundingBox();
    expect(adjustBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    // Send a failing follow-up so the Retry button renders and verify its >= 44px mobile touch height.
    await panel.locator('.side-follow-up-composer textarea').fill('Check mobile retry touch target e2e:askfail=once');
    await panel.locator('button.primary.side-follow-up-send').click();
    const retryBtn = panel.locator('.side-follow-up-retry-btn').first();
    await expect(retryBtn).toBeVisible({ timeout: TURN_MS });
    const retryBox = await retryBtn.boundingBox();
    expect(retryBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    const mobileOverflow = await page.evaluate(() => {
      const msgs = document.querySelector<HTMLElement>('.project-ask-side-panel .side-follow-up-messages')!;
      return {
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        messages: msgs.scrollWidth - msgs.clientWidth,
        messagesOverflowX: getComputedStyle(msgs).overflowX,
      };
    });
    expect(mobileOverflow.doc).toBeLessThanOrEqual(1);
    expect(mobileOverflow.messages).toBeLessThanOrEqual(1);
    expect(mobileOverflow.messagesOverflowX).toBe('hidden');

    // Tablet viewport (768x1024, touch) keeps the exact same compact context spacing and zero horizontal overflow.
    await page.setViewportSize({ width: 768, height: 1024 });
    await assertContextSpacing();
    const tabletOverflow = await page.evaluate(() => {
      const msgs = document.querySelector<HTMLElement>('.project-ask-side-panel .side-follow-up-messages')!;
      return {
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        messages: msgs.scrollWidth - msgs.clientWidth,
        messagesOverflowX: getComputedStyle(msgs).overflowX,
      };
    });
    expect(tabletOverflow.doc).toBeLessThanOrEqual(1);
    expect(tabletOverflow.messages).toBeLessThanOrEqual(1);
    expect(tabletOverflow.messagesOverflowX).toBe('hidden');

    // Closing the full-screen dialog returns to Project messages where the answer link meets >= 44px touch height and re-opens the panel.
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(panel).toHaveCount(0);
    const askLink = page.locator('.task-message-ask-link').first();
    await expect(askLink).toBeVisible({ timeout: TURN_MS });
    await expect(askLink).toContainText('View lead member answer', { timeout: TURN_MS });
    const askLinkBox = await askLink.boundingBox();
    expect(askLinkBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await askLink.click();
    await expect(panel).toBeVisible();
  });
});
