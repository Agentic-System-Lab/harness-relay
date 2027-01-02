import { expect, test } from '../fixtures';
import { PROVIDERS } from '../../src/shared/types';

test('AI collaboration coaching: 4-stage card, mindset tour, New chat playbooks, settings toggle, Ask lead starter, and responsive viewports', async ({
  page,
  relay,
}) => {
  // 1. Home page shows the 4-stage AI collaboration milestone card
  await page.goto(`${relay.base}/#/`);
  const card = page.locator('.coaching-card');
  await expect(card).toBeVisible();
  await expect(card.locator('.coaching-card-progress')).toContainText('0 / 4');
  await expect(card.locator('.coaching-stage')).toHaveCount(4);

  // Check zero horizontal overflow on Home across 320 / 390 / 768 / 1280px
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow at ${width}px on Home`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // 2. "Mindset guide" links directly to the corresponding site docs page, and Guided tour
  //    supports Previous / Next navigation plus "Try a workflow" returning to Home's CoachingCard.
  const mindsetDocLink = card.getByRole('link', { name: 'Mindset guide' });
  await expect(mindsetDocLink).toHaveAttribute('href', /\/docs\/ai-collaboration\/#mindset-shift$/);
  await expect(mindsetDocLink).toHaveAttribute('target', '_blank');

  // Open Guided tour from Settings header to verify the mindset topic & Previous/Next
  await page.goto(`${relay.base}/#/settings`);
  await page.locator('#settings-tour').click();
  await page
    .locator('.tour-list')
    .getByRole('button', { name: /Work like an AI lead/ })
    .click();
  await expect(page.locator('#tour-topic-title')).toHaveText('Work like an AI lead');
  await page.locator('.tour-milestones summary').click();
  await expect(page.locator('.tour-milestones-list li')).toHaveCount(4);

  // Previous / Next buttons navigate smoothly between topics
  await page.locator('.tour-foot').getByRole('button', { name: 'Previous' }).click();
  await expect(page.locator('#tour-topic-title')).toHaveText('Apps & scenario kits');
  await page.locator('.tour-foot').getByRole('button', { name: 'Next' }).click();
  await expect(page.locator('#tour-topic-title')).toHaveText('Work like an AI lead');

  // Clicking "Try a workflow" closes the tour, navigates to Home, and shows the 4-stage CoachingCard
  // without duplicating a second playbook card above it
  await page.locator('.tour-foot').getByRole('link', { name: 'Try a workflow' }).click();
  await expect(page.locator('.tour')).toBeHidden();
  await expect(page).toHaveURL(/#\/?$/);
  await expect(card).toBeVisible();
  await expect(page.locator('.home-workflows')).toHaveCount(0);

  // 3. Clicking a stage button on Home starts a fresh step-by-step coaching thread without deleting earlier threads,
  //    and clicking the Lead's one-click handoff route card pre-fills New chat (with prompt, folder, Lead review, & carried files)
  const handoffFolder = relay.workDir;
  let capturedStage: string | undefined;
  let capturedThreadId: string | undefined;
  const apiOrder: string[] = [];
  const oldThread = {
    id: 'old-thread',
    leadProvider: 'claude',
    leadName: 'Anthropic Claude Code',
    createdAt: Date.now() - 5000,
    updatedAt: Date.now() - 4000,
    messages: [
      { id: 'old-u1', seq: 1, role: 'user', text: 'Old unrelated question', status: 'done', createdAt: Date.now() - 5000 },
      { id: 'old-a1', seq: 2, role: 'agent', text: 'Old answer from earlier', status: 'done', createdAt: Date.now() - 4000 },
    ] as Array<Record<string, unknown>>,
  };
  let mockedThread = oldThread;
  let mockedThreads = [
    {
      id: 'old-thread',
      question: 'Old unrelated question',
      status: 'done',
      turns: 1,
      createdAt: oldThread.createdAt,
      updatedAt: oldThread.updatedAt,
    },
  ];
  await page.route('**/api/workspace/asks', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockedThreads) });
  });
  await page.route('**/api/workspace/asks/*', async (route) => {
    const id = route.request().url().split('/api/workspace/asks/')[1]?.split('/')[0];
    const target = id === oldThread.id ? oldThread : mockedThread;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(target) });
  });
  await page.route('**/api/workspace/ask/stop', async (route) => {
    apiOrder.push('STOP');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockedThread) });
  });
  await page.route('**/api/workspace/ask', async (route) => {
    const req = route.request();
    if (req.method() === 'DELETE') {
      apiOrder.push('DELETE');
      mockedThread = { ...mockedThread, updatedAt: Date.now(), messages: [] };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockedThread) });
      return;
    }
    if (req.method() === 'POST') {
      apiOrder.push('POST');
      const body = req.postDataJSON() as { question?: string; coachingStage?: string; threadId?: string };
      capturedStage = body.coachingStage;
      capturedThreadId = body.threadId;
      const now = Date.now();
      mockedThread = {
        id: 'coaching-thread',
        leadProvider: 'claude',
        leadName: 'Anthropic Claude Code',
        createdAt: now,
        updatedAt: now,
        messages: [
          { id: 'u1', seq: 1, role: 'user', text: body.question ?? '', status: 'done', createdAt: now },
          {
            id: 'a1',
            seq: 2,
            role: 'agent',
            text: 'Here is how Stage 1 shifts your workflow from one-liners to real deliverables. Click below to jump straight into New chat with your brief and folder.',
            status: 'done',
            createdAt: now,
            routes: [
              {
                kind: 'action',
                target: 'new',
                label: 'Open in New chat',
                reason: 'Starts with your polished brief, folder, and Lead review enabled.',
                draft: {
                  prompt: 'Turn my rough Q3 notes into a one-page executive summary with clear next steps.',
                  cwds: [handoffFolder],
                  leadReview: true,
                },
              },
              {
                kind: 'action',
                target: 'new-project',
                label: 'Start as a Project',
                reason: 'Splits the work into parallel tasks.',
                draft: {
                  projectName: 'Q3 Launch Plan',
                  prompt: 'Coordinate research, draft deliverables, and final review in parallel.',
                  cwds: [handoffFolder],
                  leadReview: true,
                },
              },
            ],
          },
        ],
      };
      mockedThreads = [
        { id: 'coaching-thread', question: body.question ?? 'Stage 1', status: 'done', turns: 1, createdAt: now, updatedAt: now },
        ...mockedThreads.filter((th) => th.id !== 'coaching-thread'),
      ];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockedThread) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockedThread) });
  });
  await page.route('**/api/workspace/ask/events', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ type: 'thread', thread: mockedThread })}\n\ndata: ${JSON.stringify({ type: 'threads', threads: mockedThreads })}\n\n`,
    });
  });

  await card.locator('.coaching-stage').first().getByRole('button', { name: 'Guide me with Lead' }).click();
  const leadPanel = page.locator('.lead-ask-panel');
  await expect(leadPanel).toBeVisible();
  await expect.poll(() => capturedStage).toBe('delegate');
  expect(capturedThreadId).toBeUndefined();
  expect(apiOrder).toEqual(['POST']);
  await expect(leadPanel.locator('.side-follow-up-messages')).not.toContainText('Old unrelated question');
  await expect(leadPanel.locator('.side-follow-up-messages')).not.toContainText('Old answer from earlier');
  await expect(leadPanel.locator('.lead-ask-history-pill')).toHaveCount(2);
  const handoffCard = leadPanel.locator('.lead-ask-route-card.is-handoff').first();
  await expect(handoffCard).toBeVisible();
  await expect(handoffCard).toContainText(handoffFolder);
  await expect(handoffCard).toContainText('Lead review on');

  // Attach a reference file in the Ask-Lead panel so we verify it carries over on one-click handoff
  await leadPanel
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: 'q3-notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Q3 launch priorities and metrics'),
    });
  await expect(handoffCard).toContainText('1 attached file carried over');

  // Click the one-click handoff card -> jumps straight to New chat with prompt, file, folder, and Lead review pre-filled
  await handoffCard.click();
  await expect(page).toHaveURL(/#\/new$/);
  await expect(page.locator('#first-question')).toHaveValue(/one-page executive summary/i);
  await expect(page.locator('.attach-tray')).toContainText('q3-notes.txt');
  await expect(page.locator('.more-settings > summary')).toContainText(handoffFolder);
  await expect(page.locator('.more-settings > summary')).toContainText(/Lead member reviews/i);

  // Also test one-click Project handoff from Ask Lead
  await page
    .getByRole('button', { name: /Ask the lead member/i })
    .first()
    .click();
  await expect(leadPanel).toBeVisible();
  await leadPanel.locator('.lead-ask-route-card.is-handoff').nth(1).click();
  await expect(page).toHaveURL(/#\/new-project$/);
  await expect(page.locator('.new-project-fields input').first()).toHaveValue('Q3 Launch Plan');
  await expect(page.locator('textarea').first()).toHaveValue(/in parallel/i);

  // Unroute mock and verify New chat's 4 workflow playbooks strip
  await page.unroute('**/api/workspace/ask');
  await page.unroute('**/api/workspace/ask/events');
  await page.goto(`${relay.base}/#/new`);
  await page.locator('#first-question').fill('');
  await expect(page.locator('.coaching-playbooks')).toBeVisible();
  await expect(page.locator('.coaching-playbook-btn')).toHaveCount(4);
  await page.locator('.coaching-playbook-btn').first().click();
  await expect(page.locator('#first-question')).toHaveValue(/ask me 2–3 quick questions/i);

  // Responsive overflow check on New chat across 320 / 390 / 768 / 1280px
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow at ${width}px on New chat`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // 4. Ask Lead panel includes the personal collaboration coaching starter
  await page
    .getByRole('button', { name: /Ask the lead member/i })
    .first()
    .click();
  await expect(page.locator('.lead-ask-starter', { hasText: 'more done with less effort' })).toBeVisible();

  // 5. Turning off Collaboration coaching in Settings → Members → Lead member hides the Home card & playbooks
  await page.goto(`${relay.base}/#/settings/lead`);
  const coachingRow = page.locator('#settings-lead-coaching');
  await expect(coachingRow).toBeVisible();
  await coachingRow.locator('summary').click();
  const checkbox = coachingRow.locator('input[type="checkbox"]');
  await expect(checkbox).toBeChecked();
  await expect(page.locator('#settings-lead').getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await checkbox.uncheck();
  await expect(page.locator('#settings-lead .saved-note')).toHaveText('Saved');

  await page.goto(`${relay.base}/#/`);
  await expect(page.locator('.coaching-card')).toBeHidden();

  await page.goto(`${relay.base}/#/new`);
  await expect(page.locator('.coaching-playbooks')).toBeHidden();
});

test('New chat hides the 4 team workflow playbooks once all 4 collaboration habits are experienced', async ({ page, relay }) => {
  // 1. Experience 3 of 4 habits (delegate + orchestrate + trust) via a real 2-member editable chat that writes a file
  const created = await relay.api<{ id: string }>('/api/conversations', {
    method: 'POST',
    body: {
      firstMessage: 'e2e:write=coaching-note.txt Draft a short summary',
      agents: [
        { name: 'Writer', provider: 'claude' },
        { name: 'Reviewer', provider: 'claude' },
      ],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: relay.workDir },
    },
  });
  await page.goto(`${relay.base}/#/c/${created.id}`);
  await expect(page.locator('.composer .stop')).toBeHidden({ timeout: 30_000 });
  await expect.poll(async () => (await relay.api<{ completedCount: number }>('/api/coaching')).completedCount, { timeout: 15_000 }).toBe(3);

  // At 3 / 4 habits, New chat still shows the 4 team workflow playbooks alongside example pills
  const examplePills = page.getByRole('group', { name: 'Example questions' });
  await page.goto(`${relay.base}/#/new`);
  await expect(examplePills).toBeVisible();
  await expect(page.locator('.coaching-playbooks')).toBeVisible();
  await expect(page.locator('.coaching-playbook-btn')).toHaveCount(4);

  // Fail-closed at 3 / 4 habits (when playbooks would normally be shown): if /api/coaching fails on a real
  // full reload of #/new, New chat still loads cleanly without showing playbooks
  let failedCoachingHits = 0;
  await page.route('**/api/coaching', (route) => {
    failedCoachingHits += 1;
    return route.fulfill({ status: 500, body: 'error' });
  });
  await page.reload();
  await expect(page.locator('#first-question')).toBeVisible();
  await expect(examplePills).toBeVisible();
  await expect.poll(() => failedCoachingHits).toBe(1);
  await expect(page.locator('.coaching-playbooks')).toHaveCount(0);
  await page.unroute('**/api/coaching');

  // Reloading #/new with healthy /api/coaching at 3 / 4 brings the 4 playbooks back (and fires only 1 /api/coaching fetch)
  let healthy3Hits = 0;
  await page.route('**/api/coaching', async (route) => {
    healthy3Hits += 1;
    await route.continue();
  });
  await page.reload();
  await expect(page.locator('.coaching-playbooks')).toBeVisible();
  await expect(page.locator('.coaching-playbook-btn')).toHaveCount(4);
  expect(healthy3Hits).toBe(1);
  await page.unroute('**/api/coaching');

  // 2. Experience the 4th habit (compound: add a user Long-term memory note) -> 4 / 4 completed
  await relay.api('/api/memory/notes', {
    method: 'POST',
    body: { text: 'Prefer concise tables for decisions.' },
  });
  const snap4 = await relay.api<{ completedCount: number; nextStage: string | null }>('/api/coaching');
  expect(snap4.completedCount).toBe(4);
  expect(snap4.nextStage).toBeNull();

  // Guided tour shows 4 / 4 progress, and clicking "Try a workflow" reveals Home's on-demand fallback panel
  // whose playbook buttons still pre-fill New chat cleanly
  await page.goto(`${relay.base}/#/settings`);
  await page.locator('#settings-tour').click();
  await page
    .locator('.tour-list')
    .getByRole('button', { name: /Work like an AI lead/ })
    .click();
  await expect(page.locator('.tour-milestones summary')).toContainText('4 of 4 habits tried');
  await page.locator('.tour-foot').getByRole('link', { name: 'Try a workflow' }).click();
  await expect(page).toHaveURL(/#\/?$/);
  await expect(page.locator('.coaching-card')).toHaveCount(0);
  await expect(page.locator('.home-workflows')).toBeVisible();
  await page.locator('.home-workflows .coaching-playbook-btn').first().click();
  await expect(page).toHaveURL(/#\/new$/);
  await expect(page.locator('#first-question')).toHaveValue(/ask me 2–3 quick questions/i);

  // Clearing the question box at 4 / 4 habits shows classic example pills WITHOUT the 4 team workflow playbooks
  await page.locator('#first-question').fill('');
  await expect(examplePills).toBeVisible();
  await expect(page.locator('.coaching-playbooks')).toHaveCount(0);

  // In-app navigation from Home -> New chat also keeps the 4 team workflow playbooks hidden
  await page.goto(`${relay.base}/#/`);
  await expect(page.locator('.coaching-card')).toHaveCount(0);
  await page.locator('.home-start').click();
  await expect(page).toHaveURL(/#\/new$/);
  await expect(page.locator('#first-question')).toBeVisible();
  await expect(examplePills).toBeVisible();
  await expect(page.locator('.coaching-playbooks')).toHaveCount(0);

  // Direct full reload on #/new at 4 / 4 habits fires a single /api/coaching request and never renders playbooks
  let direct4Hits = 0;
  await page.route('**/api/coaching', async (route) => {
    direct4Hits += 1;
    await route.continue();
  });
  await page.reload();
  await expect(page.locator('#first-question')).toBeVisible();
  await expect(examplePills).toBeVisible();
  await expect.poll(() => direct4Hits).toBe(1);
  await expect(page.locator('.coaching-playbooks')).toHaveCount(0);
  await page.unroute('**/api/coaching');

  // Zero horizontal overflow across responsive viewports at 4 / 4 habits
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow at ${width}px on New chat (4/4 completed)`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
});

test.describe('first-run spotlight guide (no member connected yet)', () => {
  test.use({ tour: true, spotlight: true, missingClis: [...PROVIDERS], openBackend: false });

  test('spotlights Add your first member on Home, blocks outside clicks, and advances to Settings connect panel', async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/`);
    const spotlight = page.locator('.spotlight-root[data-spotlight-step="home-add-member"]');
    await expect(spotlight).toBeVisible();
    await expect(spotlight.locator('.spotlight-ring')).toBeVisible();
    await expect(spotlight.locator('.spotlight-popover')).toContainText('Step 1 of 3');

    // Clicking the surrounding dark scrim cannot open sidebar or navigate away
    await spotlight
      .locator('.spotlight-scrim')
      .first()
      .click({ position: { x: 10, y: 10 }, force: true });
    await expect(page).toHaveURL(/#\/?$/);

    // Zero horizontal overflow across 320 / 390 / 768 / 1280px
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `spotlight overflow at ${width}px on Home`).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Clicking the illuminated Add your first member button advances into Settings connect spotlight
    await page.locator('.home-start').click();
    await expect(page.locator('.spotlight-root[data-spotlight-step="settings-connect-member"]')).toBeVisible();
    await expect(page.locator('#settings-overview')).toBeVisible();
    // Next step button is disabled while 0 members are ready
    await expect(page.locator('.spotlight-next-step')).toBeDisabled();

    // Navigating to a specific member card (#settings-claude) moves the spotlight cutout onto that card
    // and shows "Connect another member" link back to overview
    await page.goto(`${relay.base}/#/settings/claude`);
    await expect(page.locator('.spotlight-root[data-spotlight-step="settings-connect-member"]')).toBeVisible();
    await expect(page.locator('#settings-claude')).toBeVisible();
    await expect(page.locator('.spotlight-popover a', { hasText: 'Connect another member' })).toBeVisible();

    // Pressing Escape dismisses the spotlight cleanly and persists across reload
    await page.keyboard.press('Escape');
    await expect(page.locator('.spotlight-root')).toBeHidden();
    await page.reload();
    await expect(page.locator('.spotlight-root')).toBeHidden();
  });
});

test.describe('first-run spotlight guide (member ready -> first new chat)', () => {
  test.use({ tour: true, spotlight: true });

  test('stays on Settings connect step so multiple members can be connected, then advances on Next step click', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/settings/overview`);
    const connectSpot = page.locator('.spotlight-root[data-spotlight-step="settings-connect-member"]');
    await expect(connectSpot).toBeVisible();
    await expect(connectSpot.locator('.spotlight-ready-count')).toContainText(/ready/i);
    const nextBtn = connectSpot.locator('.spotlight-next-step');
    await expect(nextBtn).toBeEnabled();

    // Clicking Next step advances to Step 2 (illuminating Start a new chat)
    await nextBtn.click();
    await expect(page.locator('.spotlight-root[data-spotlight-step="settings-start-chat"]')).toBeVisible();
    await expect(page.locator('.spotlight-popover')).toContainText('Step 2 of 3');
  });

  test('spotlights Try a question on Home -> New chat form, pauses for dialogs, and unlocks once the first chat is sent', async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/`);
    const homeSpot = page.locator('.spotlight-root[data-spotlight-step="home-start-chat"]');
    await expect(homeSpot).toBeVisible();
    await expect(homeSpot.locator('.spotlight-popover')).toContainText('Step 2 of 3');

    // Click the illuminated Try a question CTA to enter Step 3 on New chat
    await page.locator('.home-start').click();
    const newSpot = page.locator('.spotlight-root[data-spotlight-step="new-chat-ask"]');
    await expect(newSpot).toBeVisible();
    await expect(newSpot.locator('.spotlight-popover')).toContainText('Step 3 of 3');

    // Responsive check on Step 3 spotlight
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `spotlight overflow at ${width}px on New chat`).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Type and submit inside the illuminated New chat card -> unlocks spotlight
    await page.locator('#first-question').fill('Say hello from my first spotlight-guided chat');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page).toHaveURL(/#\/c\//);
    await expect(page.locator('.spotlight-root')).toBeHidden();
  });

  test('clicking Skip guide hides spotlight, persists across reload, and reveals the Home coaching card', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/`);
    const homeSpot = page.locator('.spotlight-root[data-spotlight-step="home-start-chat"]');
    await expect(homeSpot).toBeVisible();

    await homeSpot.locator('.spotlight-skip').click();
    await expect(page.locator('.spotlight-root')).toBeHidden();
    await expect(page.locator('.coaching-card')).toBeVisible();

    await page.reload();
    await expect(page.locator('.spotlight-root')).toBeHidden();
    await expect(page.locator('.coaching-card')).toBeVisible();
  });
});
