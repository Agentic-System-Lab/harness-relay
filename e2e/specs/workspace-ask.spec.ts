import { devices, type Page } from '@playwright/test';
import type { Conversation, ConversationGroup, VoiceStatus } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { TURN_MS } from '../support/app';
import { syntheticMicrophone } from '../support/voice';
import type { RelayServer } from '../support/relay';

async function seedRichWorkspace(relay: RelayServer) {
  const projectGroup = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Q3 Launch' } });
  await relay.api(`/api/groups/${projectGroup.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: 'Ship Q3 billing and onboarding milestones' },
  });

  const projectChat = await relay.api<Conversation>('/api/conversations', {
    body: {
      title: 'Billing API',
      groupId: projectGroup.id,
      agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'Backend' }],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
    },
  });
  await relay.api(`/api/conversations/${projectChat.id}/task-purpose`, {
    method: 'PUT',
    body: { purpose: 'Implement subscription billing endpoints' },
  });
  await relay.api(`/api/groups/${projectGroup.id}/task/cards`, {
    body: { title: 'Subscription webhooks', status: 'doing', threadId: projectChat.id },
  });

  const autoChat = await relay.api<Conversation>('/api/conversations', {
    body: {
      title: 'Morning Standup Digest',
      agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'Summarizer' }],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
    },
  });
  await relay.api(`/api/conversations/${autoChat.id}/schedule`, {
    method: 'PUT',
    body: {
      text: 'Summarize yesterday commits',
      repeat: { kind: 'daily', time: '09:00' },
      approvals: 'deny',
      missed: 'skip',
      enabled: true,
    },
  });

  const plainChat = await relay.api<Conversation>('/api/conversations', {
    body: {
      title: 'Architecture Q&A',
      agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'Architect' }],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
    },
  });

  return { projectGroup, projectChat, autoChat, plainChat };
}

test.describe('Ask the Lead Member (global read-only workspace Q&A, voice input & routing)', () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('answers workspace & usage questions read-only, filters bad routes, persists history across navigation, and routes to targets', async ({
    page,
    relay,
  }) => {
    const { projectGroup, projectChat, autoChat, plainChat } = await seedRichWorkspace(relay);
    await page.goto(relay.base);

    // Entry point sits right beside Search in the sidebar.
    const askBtn = page.locator('.sidebar-actions .sidebar-action-lead');
    await expect(askBtn).toBeVisible();
    await askBtn.click();

    const dialog = page.locator('.lead-ask-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Read-only');
    await expect(dialog.locator('.lead-ask-starter')).toHaveCount(4);
    await expect(dialog.locator('.mic-button')).toBeVisible();

    // Ask with e2e:askbadroute to verify server strips hallucinated / disallowed routes.
    const input = dialog.locator('.lead-ask-composer textarea');
    await input.fill('What is the status across my projects and automations? e2e:askbadroute');
    await dialog.locator('.lead-ask-submit').click();

    const firstEntry = dialog.locator('.lead-ask-entry').first();
    await expect(firstEntry).toBeVisible({ timeout: TURN_MS });
    await expect(firstEntry).toContainText('Workspace Overview');
    await expect(firstEntry).toContainText('Q3 Launch');
    await expect(firstEntry).not.toContainText('Ghost Chat');
    await expect(firstEntry).not.toContainText('Evil Link');
    await expect(firstEntry).not.toContainText('Unscheduled');

    // Verified routes include project, automation, chat, settings, and inbox action.
    const routes = firstEntry.locator('.lead-ask-route-card');
    await expect(routes).toHaveCount(5);

    // Strictly read-only: zero conversations or tasks were woken.
    for (const id of [projectChat.id, autoChat.id, plainChat.id]) {
      const c = await relay.api<Conversation>(`/api/conversations/${id}`);
      expect(c.messages).toHaveLength(0);
    }

    // Follow-up passes prior Q&A context.
    await input.fill('Any extra tips? e2e:asknoroute');
    await input.press('Enter');
    await expect(dialog.locator('.lead-ask-entry')).toHaveCount(2, { timeout: TURN_MS });
    await expect(dialog.locator('.lead-ask-entry').nth(1)).toContainText('built on 1 prior Q&A turn(s)');

    // Click verified Project route -> closes dialog and navigates directly to the project board section.
    await firstEntry.locator('.lead-ask-route-card').filter({ hasText: 'Q3 Launch' }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`#/task/${projectGroup.id}/board$`));

    // Reopen Ask Lead -> prior Q&A session is preserved so the user can jump to other destinations too.
    await askBtn.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.lead-ask-entry')).toHaveCount(2);

    // Click verified Settings route -> navigates to Settings → Apps → Mail.
    await dialog.locator('.lead-ask-route-card').filter({ hasText: 'Mail settings' }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/#\/settings\/apps\/mail$/);

    // Reopen and click Action route (Notification inbox) -> opens Inbox dialog.
    await askBtn.click();
    await dialog.locator('.lead-ask-route-card').filter({ hasText: 'Notification inbox' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeVisible();
    await page.getByRole('dialog', { name: 'Notifications' }).getByRole('button', { name: 'Close' }).click();

    // Delete one of the routed chats -> reopening Ask Lead marks its route card as `.gone` ("No longer available").
    await relay.api(`/api/conversations/${plainChat.id}`, { method: 'DELETE', body: {} });
    await page.goto(`${relay.base}#/c/${projectChat.id}`);
    await expect(page.locator('.chat-head')).toBeVisible();

    // Collapse sidebar on an open chat -> `.sidebar-tools` (3 buttons) stays clear of `.chat-head` title once settled.
    await page.locator('.collapse-sidebar').click();
    await expect
      .poll(async () => {
        const toolsBox = await page.locator('.sidebar-tools').boundingBox();
        const titleBox = await page.locator('.chat-head h1, .chat-head .chat-title').first().boundingBox();
        if (!toolsBox || !titleBox) return false;
        return toolsBox.x <= 20 && toolsBox.x + toolsBox.width <= titleBox.x + 1;
      })
      .toBe(true);

    const collapsedBtn = page.locator('.sidebar-tools button[aria-label="Ask the lead member"]');
    await expect(collapsedBtn).toBeVisible();
    await collapsedBtn.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.lead-ask-route-item.gone')).toContainText('No longer available');

    // Clear resets the Q&A session cleanly.
    await dialog.locator('.lead-ask-clear').click();
    await expect(dialog.locator('.lead-ask-entry')).toHaveCount(0);
    await expect(dialog.locator('.lead-ask-starter')).toHaveCount(4);
  });

  test('supports voice input dictation into Ask the Lead Member and stop/error handling', async ({ page, relay }) => {
    await seedRichWorkspace(relay);
    const voiceStatus = await relay.api<VoiceStatus>('/api/voice');
    await page.goto(relay.base);

    await syntheticMicrophone(page, voiceStatus);
    await page.route('**/api/voice/transcribe', (route) => route.fulfill({ json: { text: 'Summarize my Q3 Launch progress' } }));

    await page.locator('.sidebar-actions .sidebar-action-lead').click();
    const dialog = page.locator('.lead-ask-dialog');
    await expect(dialog).toBeVisible();

    // Pressing Escape while recording cancels recording without closing LeadAskDialog.
    await dialog.locator('.mic-button').click();
    const stopRec = dialog.locator('.voice-stop');
    await expect(stopRec).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(stopRec).toBeHidden();
    await expect(dialog).toBeVisible();

    // Click mic -> record briefly -> click stop -> transcript populates the textarea.
    await dialog.locator('.mic-button').click();
    await expect(stopRec).toBeVisible();
    await page.waitForTimeout(450);
    await stopRec.click();

    const input = dialog.locator('.lead-ask-composer textarea');
    await expect(input).toHaveValue('Summarize my Q3 Launch progress', { timeout: 10_000 });

    // Submit dictated question.
    await dialog.locator('.lead-ask-submit').click();
    await expect(dialog.locator('.lead-ask-entry')).toHaveCount(1, { timeout: TURN_MS });
    await expect(dialog.locator('.lead-ask-entry').first()).toContainText('Summarize my Q3 Launch progress');

    // Stop cancels an in-flight slow request cleanly and restores the pending draft.
    await input.fill('Hold on e2e:slowask=10');
    await dialog.locator('.lead-ask-submit').click();
    await expect(dialog.locator('.lead-ask-working')).toBeVisible();
    await dialog.locator('.lead-ask-working').getByRole('button', { name: 'Stop' }).click();
    await expect(dialog.locator('.lead-ask-working')).toBeHidden();
    await expect(input).toHaveValue('Hold on e2e:slowask=10');

    // Error shows alert cleanly and restores the draft.
    await input.fill('Break this e2e:askfail');
    await dialog.locator('.lead-ask-submit').click();
    await expect(dialog.locator('.lead-ask-error')).toBeVisible({ timeout: TURN_MS });
    await expect(input).toHaveValue('Break this e2e:askfail');
  });

  test('shows an onboarding empty state with Add your first member and Guided tour when no members are ready', async ({ page, relay }) => {
    await page.route('**/api/providers', async (route) => {
      const resp = await route.fetch();
      const list = (await resp.json()) as { installed: boolean; auth: { loggedIn: boolean | null } }[];
      await route.fulfill({
        response: resp,
        json: list.map((p) => ({ ...p, installed: false, auth: { loggedIn: false } })),
      });
    });

    await page.goto(relay.base);
    await page.locator('.sidebar-actions .sidebar-action-lead').click();

    const dialog = page.locator('.lead-ask-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.lead-ask-empty')).toBeVisible();
    await expect(dialog.locator('.lead-ask-starter')).toHaveCount(0);
    await expect(dialog.locator('.lead-ask-composer')).toHaveCount(0);

    // Take the guided tour works right away without a member.
    await dialog.getByRole('button', { name: 'Take the guided tour' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');

    // Reopen and click Add your first member -> routes directly to Settings → Members.
    await page.locator('.sidebar-actions .sidebar-action-lead').click();
    await dialog.getByRole('link', { name: 'Add your first member' }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/#\/settings\/overview$/);
  });

  test('renders cleanly without horizontal overflow across 320px, 390px, 768px, and 1280px in en & zh-TW (light & dark)', async ({
    page,
    relay,
  }) => {
    await seedRichWorkspace(relay);

    const checkNoOverflow = async (label: string) => {
      const overflow = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        dialog: (() => {
          const el = document.querySelector('.lead-ask-dialog');
          return el ? el.scrollWidth - el.clientWidth : 0;
        })(),
      }));
      expect(overflow.doc, `${label} doc`).toBeLessThanOrEqual(1);
      expect(overflow.dialog, `${label} dialog`).toBeLessThanOrEqual(1);
    };

    for (const [lang, theme] of [
      ['zh-TW', 'light'],
      ['en', 'dark'],
    ] as const) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(relay.base);
      await page.evaluate(
        ([l, th]) => {
          localStorage.setItem('relay:lang', l);
          localStorage.setItem('relay:theme', th);
        },
        [lang, theme],
      );
      await page.reload();

      await page.locator('.sidebar-actions .sidebar-action-lead').click();
      const dialog = page.locator('.lead-ask-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(lang === 'zh-TW' ? '唯讀' : 'Read-only');

      // Click the first starter chip to populate an answer with verified route cards.
      await dialog.locator('.lead-ask-starter').first().click();
      await expect(dialog.locator('.lead-ask-entry')).toHaveCount(1, { timeout: TURN_MS });

      for (const vp of [
        { width: 1280, height: 800 },
        { width: 768, height: 1024 },
        { width: 390, height: 844 },
        { width: 320, height: 568 },
      ]) {
        await page.setViewportSize(vp);
        await checkNoOverflow(`${lang}/${theme} ${vp.width}x${vp.height}`);
      }
      await dialog.getByRole('button', { name: lang === 'zh-TW' ? '關閉' : 'Close', exact: true }).click();
    }
  });
});

test.describe('Ask the Lead Member — touch targets (mobile)', () => {
  const { defaultBrowserType: _unused, ...pixel7 } = devices['Pixel 7'];
  test.use(pixel7);

  test('keeps sidebar trigger, starters, voice mic, submit, and route cards at >= 44px touch height', async ({ page, relay }) => {
    await seedRichWorkspace(relay);
    await page.goto(relay.base);

    await page.locator('.menu-button').click();
    const askBtn = page.locator('.sidebar-actions .sidebar-action-lead');
    await expect(askBtn).toBeVisible();
    expect((await askBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await askBtn.click();

    const dialog = page.locator('.lead-ask-dialog');
    await expect(dialog).toBeVisible();

    const starter = dialog.locator('.lead-ask-starter').first();
    expect((await starter.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await dialog.locator('.mic-button').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await dialog.locator('.lead-ask-submit').boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await starter.click();
    await expect(dialog.locator('.lead-ask-entry')).toHaveCount(1, { timeout: TURN_MS });
    const routeCard = dialog.locator('.lead-ask-route-card').first();
    expect((await routeCard.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
