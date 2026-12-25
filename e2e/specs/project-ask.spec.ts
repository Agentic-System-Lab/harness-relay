import { devices, type Page } from '@playwright/test';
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

test.describe('Ask the Project (read-only lead Q&A & task routing)', () => {
  test('defaults to Ask the project on a completed project, answers read-only without waking tasks, warns on idle All tasks, and routes on explicit click', async ({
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

    const panel = page.locator('.project-ask-panel');
    await expect(panel).toBeVisible({ timeout: TURN_MS });
    await expect(panel).toContainText('Overview for “Launch v2”');
    await expect(panel).toContainText('Read-only');

    // Discovery and nonexistent threads must NEVER appear in suggested routes; only valid execution task appears.
    const routes = panel.locator('.project-ask-route-item');
    await expect(routes).toHaveCount(1);
    await expect(routes.first()).toContainText('Auth API');
    await expect(routes.first()).not.toContainText('Ghost task');

    // Verify strictly read-only: zero task_messages added, zero tasks woken, project stays 100% complete.
    const boardAfterAsk = await relay.api<TaskBoard>(`/api/groups/${groupId}/task`);
    expect(boardAfterAsk.messages).toHaveLength(0);
    expect(boardAfterAsk.waiting).toEqual({});
    await expect(page.getByRole('region', { name: 'Project progress' })).toContainText('100%');

    // Ask a follow-up question: verify history is passed (built on 1 prior Q&A turn).
    await composer.getByRole('textbox').fill('Can you double check the cards? e2e:asknoroute');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(panel.locator('.project-ask-entry')).toHaveCount(2, { timeout: TURN_MS });
    await expect(panel.locator('.project-ask-entry').nth(1)).toContainText('built on 1 prior Q&A turn(s)');

    // Click explicit one-click route to Auth API: sends a named project message and wakes the idle task.
    const routeBtn = routes.first().getByRole('button', { name: 'Send to “Auth API”' });
    await routeBtn.click();
    await expect(routes.first().getByRole('button', { name: 'Sent to “Auth API”' })).toBeDisabled();

    // Named message now appears in Project messages and wakes Auth API.
    await expect(page.locator('.task-message').filter({ hasText: 'Auth API' })).toBeVisible({ timeout: TURN_MS });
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

  test('supports Stop cancellation while asking and recovers cleanly from lead errors', async ({ page, relay }) => {
    const { groupId } = await createCompletedProject(relay, {
      tasks: [{ title: 'Auth API', purpose: 'Implement OAuth login' }],
    });
    await page.goto(`${relay.base}/#/task/${groupId}`);

    const composer = page.locator('.task-composer');
    await expect(composer.getByRole('combobox')).toHaveValue('__lead__');

    // Start a slow ask and cancel it via Stop.
    await composer.getByRole('textbox').fill('Explain everything e2e:slowask=10');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    const panel = page.locator('.project-ask-panel');
    await expect(panel.getByRole('button', { name: 'Stop' })).toBeVisible();
    await panel.getByRole('button', { name: 'Stop' }).click();
    await expect(panel).toHaveCount(0);

    // Failed ask shows alert, restores the question text so nothing is lost, and offers Clear to dismiss the error-only panel.
    await composer.getByRole('textbox').fill('Broken request e2e:askfail');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(panel.locator('.project-ask-error')).toBeVisible({ timeout: TURN_MS });
    await expect(composer.getByRole('textbox')).toHaveValue('Broken request e2e:askfail');
    await panel.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(panel).toHaveCount(0);
  });

  test('defaults to All tasks while a task is running, locks draft target while typing, clears Q&A history, and isolates answers across projects', async ({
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

    // Start a slow turn on Alpha Task so Project Alpha has an active task.
    await relay.api(`/api/conversations/${projectA.ids['Alpha Task']!}/messages`, {
      body: { text: 'Working slowly e2e:slow=4' },
    });
    await page.goto(`${relay.base}/#/task/${projectA.groupId}`);
    const composer = page.locator('.task-composer');
    const select = composer.getByRole('combobox');

    // While a task is running, composer defaults to "All tasks" with NO idle-broadcast warning.
    await expect(select).toHaveValue('');
    await expect(composer.locator('.task-composer-hint.warn')).toHaveCount(0);

    // Begin typing while active: once text is typed, the recipient locks to "All tasks" even after the task finishes!
    await composer.getByRole('textbox').fill('Draft broadcast while running');
    await expect
      .poll(
        async () =>
          (await relay.api<Conversation>(`/api/conversations/${projectA.ids['Alpha Task']!}`)).messages.filter(
            (m) => m.author.kind === 'agent' && m.status === 'done',
          ).length,
        { timeout: TURN_MS },
      )
      .toBeGreaterThanOrEqual(2);
    // Still locked to "All tasks" (did NOT silently flip to __lead__ under the user's draft).
    await expect(select).toHaveValue('');

    // Switch to Ask the project, ask once, verify Clear removes answers and resets follow-up history to 0.
    await select.selectOption('__lead__');
    await composer.getByRole('textbox').fill('First Alpha question e2e:asknoroute');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    const panel = page.locator('.project-ask-panel');
    await expect(panel.locator('.project-ask-entry')).toHaveCount(1, { timeout: TURN_MS });
    await panel.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(panel).toHaveCount(0);

    // Subsequent ask after Clear starts fresh (no "prior Q&A turn" line).
    await composer.getByRole('textbox').fill('Fresh Alpha question e2e:asknoroute');
    await composer.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(panel.locator('.project-ask-entry')).toHaveCount(1, { timeout: TURN_MS });
    await expect(panel.locator('.project-ask-entry').first()).not.toContainText('prior Q&A');

    // Switching to Project Beta clears Project Alpha's Q&A panel so answers never leak across projects.
    await page.goto(`${relay.base}/#/task/${projectB.groupId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Project Beta' })).toBeVisible();
    await expect(page.locator('.project-ask-panel')).toHaveCount(0);
    await expect(page.locator('.task-composer').getByRole('combobox')).toHaveValue('__lead__');
  });

  test('renders cleanly without horizontal overflow across desktop, tablet, and narrow 320px viewports in en and zh-TW', async ({
    page,
    relay,
  }) => {
    const { groupId } = await createCompletedProject(relay, {
      name: '產品改版專案',
      goal: '完成登入授權與帳單頁面改版，並補齊端對端測試與部署文件。',
      tasks: [
        { title: '登入授權 API', purpose: '實作 OAuth 登入與 session 更新' },
        { title: '帳單設定頁面', purpose: '建立訂閱方案與發票紀錄介面' },
      ],
    });

    for (const [lang, question] of [
      ['zh-TW', '這次改版完成了哪些項目？'],
      ['en', 'What was completed in this release?'],
    ] as const) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${relay.base}/#/task/${groupId}`);
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.reload();
      const composer = page.locator('.task-composer');
      await expect(composer.getByRole('combobox')).toHaveValue('__lead__');
      await composer.getByRole('textbox').fill(question);
      await composer.getByRole('button', { name: lang === 'zh-TW' ? '詢問' : 'Ask', exact: true }).click();
      await expect(page.locator('.project-ask-entry')).toHaveCount(1, { timeout: TURN_MS });

      for (const vp of [
        { width: 1280, height: 800 },
        { width: 768, height: 1024 },
        { width: 390, height: 844 },
        { width: 320, height: 568 },
      ]) {
        await page.setViewportSize(vp);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${lang} at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
      }
    }
  });
});

test.describe('Ask the Project — touch targets (mobile & tablet)', () => {
  const { defaultBrowserType: _unused, ...pixel7 } = devices['Pixel 7'];
  test.use(pixel7);

  test('keeps select and route buttons at >= 44px touch height with zero horizontal overflow', async ({ page, relay }) => {
    const { groupId } = await createCompletedProject(relay);
    await page.goto(`${relay.base}/#/task/${groupId}`);

    const composer = page.locator('.task-composer');
    const selectBox = await composer.getByRole('combobox').boundingBox();
    expect(selectBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    await composer.getByRole('textbox').fill('Summarize auth work');
    const submitBtn = composer.getByRole('button', { name: 'Ask', exact: true });
    const submitBox = await submitBtn.boundingBox();
    expect(submitBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await submitBtn.click();

    const routeItem = page.locator('.project-ask-route-item').first();
    const routeBtn = routeItem.getByRole('button');
    const routeLink = routeItem.locator('.project-ask-route-head .task-inline-link');
    await expect(routeBtn).toBeVisible({ timeout: TURN_MS });
    const btnBox = await routeBtn.boundingBox();
    expect(btnBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    const linkBox = await routeLink.boundingBox();
    expect(linkBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
