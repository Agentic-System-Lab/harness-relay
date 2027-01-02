import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devices } from '@playwright/test';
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

test.describe('Ask the Lead Member (side follow-up panel, background execution, notifications & routing)', () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('opens right-hand follow-up panel with preset starters, filters bad routes, persists across reloads, and routes to targets', async ({
    page,
    relay,
  }) => {
    const { projectGroup, projectChat, autoChat, plainChat } = await seedRichWorkspace(relay);
    await page.goto(relay.base);

    // Entry point sits right beside Search in the sidebar.
    const askBtn = page.locator('.sidebar-actions .sidebar-action-lead');
    await expect(askBtn).toBeVisible();
    await askBtn.click();

    const panel = page.locator('.lead-ask-panel.side-follow-up-panel');
    await expect(panel).toBeVisible();
    await expect(page.locator('.main > .app-preview-resize')).toBeVisible();
    await expect(panel).toContainText('Read-only');
    await expect(panel.locator('.lead-ask-starter')).toHaveCount(5);
    await expect(panel.locator('.mic-button')).toBeVisible();

    // Ask with e2e:askbadroute to verify server strips hallucinated / disallowed routes.
    const input = panel.locator('.side-follow-up-composer textarea');
    await input.fill('What is the status across my projects and automations? e2e:askbadroute');
    await panel.locator('.side-follow-up-send').click();

    const firstReply = panel.locator('.side-follow-up-msg.agent').first();
    await expect(firstReply).toContainText('Workspace Overview', { timeout: TURN_MS });
    await expect(firstReply).toContainText('Q3 Launch');
    await expect(firstReply).not.toContainText('Ghost Chat');
    await expect(firstReply).not.toContainText('Evil Link');
    await expect(firstReply).not.toContainText('Unscheduled');

    // Verified routes include project, automation, chat, settings, and inbox action.
    const routes = firstReply.locator('.lead-ask-route-card');
    await expect(routes).toHaveCount(5);

    // Strictly read-only: zero conversations or tasks were woken.
    for (const id of [projectChat.id, autoChat.id, plainChat.id]) {
      const c = await relay.api<Conversation>(`/api/conversations/${id}`);
      expect(c.messages).toHaveLength(0);
    }

    // Follow-up passes persisted prior Q&A context automatically.
    await input.fill('Any extra tips? e2e:asknoroute');
    await input.press('Enter');
    const secondReply = panel.locator('.side-follow-up-msg.agent').nth(1);
    await expect(secondReply).toContainText('built on 1 prior Q&A turn(s)', { timeout: TURN_MS });
    await expect(secondReply.locator('.side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });

    // Edit & re-ask the second user question inline -> replaces its answer while keeping turn 1 as context.
    const secondUser = panel.locator('.side-follow-up-msg.user').nth(1);
    await secondUser.hover();
    await secondUser.getByRole('button', { name: 'Edit' }).click();
    const editBox = panel.locator('.side-follow-up-edit-box textarea');
    await expect(editBox).toBeVisible();
    // Pressing Escape inside the edit box cancels editing without closing the Ask Lead panel.
    await editBox.press('Escape');
    await expect(editBox).toBeHidden();
    await expect(panel).toBeVisible();

    await secondUser.hover();
    await secondUser.getByRole('button', { name: 'Edit' }).click();
    await expect(editBox).toBeVisible();
    await editBox.fill('Any revised follow-up tips? e2e:asknoroute');
    await panel.locator('.side-follow-up-edit-box').getByRole('button', { name: 'Send' }).click();
    await expect(secondUser).toContainText('Any revised follow-up tips?');
    await expect(panel.locator('.side-follow-up-msg.agent').nth(1)).toContainText('built on 1 prior Q&A turn(s)', { timeout: TURN_MS });

    // Click verified Project route on desktop -> navigates beside the open side panel.
    await firstReply.locator('.lead-ask-route-card').filter({ hasText: 'Q3 Launch' }).click();
    await expect(page).toHaveURL(new RegExp(`#/task/${projectGroup.id}/board$`));
    await expect(panel).toBeVisible();

    // Reloading the page preserves persisted Q&A history on the server.
    await page.reload();
    await askBtn.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator('.side-follow-up-msg.agent')).toHaveCount(2);

    // Click verified Settings route -> navigates to Settings → Apps → Mail.
    await panel.locator('.lead-ask-route-card').filter({ hasText: 'Mail settings' }).click();
    await expect(page).toHaveURL(/#\/settings\/apps\/mail$/);

    // Click Action route (Notification inbox) -> opens Inbox dialog cleanly over the page.
    await panel.locator('.lead-ask-route-card').filter({ hasText: 'Notification inbox' }).click();
    await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeVisible();
    await page.getByRole('dialog', { name: 'Notifications' }).getByRole('button', { name: 'Close' }).click();

    // Close panel, delete one of the routed chats, collapse sidebar on an open chat.
    await panel.locator('.side-follow-up-head .relay-dialog-close').click();
    await expect(panel).toBeHidden();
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

    const collapsedBtn = page.locator('.sidebar-tools .lead-ask-tool-btn');
    await expect(collapsedBtn).toBeVisible();
    await collapsedBtn.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator('.lead-ask-route-item.gone')).toContainText('No longer available');

    // Deleting the only question thread removes it cleanly and restores the 5 starter prompts.
    page.once('dialog', (d) => d.accept());
    await panel.locator('.lead-ask-delete-btn').click();
    await expect(panel.locator('.side-follow-up-msg')).toHaveCount(0);
    await expect(panel.locator('.lead-ask-starter')).toHaveCount(5);
  });

  test('runs in the background after closing the panel, shows running & new-reply indicators on buttons, and notifies in Inbox', async ({
    page,
    relay,
  }) => {
    await seedRichWorkspace(relay);
    await page.goto(relay.base);

    const askBtn = page.locator('.sidebar-actions .sidebar-action-lead');
    await askBtn.click();
    const panel = page.locator('.lead-ask-panel');
    await expect(panel).toBeVisible();

    // Start a slow background question and immediately close the panel.
    const input = panel.locator('.side-follow-up-composer textarea');
    await input.fill('Check background status e2e:slowask=2');
    await panel.locator('.side-follow-up-send').click();
    await expect(panel.locator('.typing')).toBeVisible();

    await panel.locator('.side-follow-up-head .relay-dialog-close').click();
    await expect(panel).toBeHidden();

    // Sidebar Ask Lead button shows "in progress" spinner while the lead answers in the background.
    await expect(askBtn).toHaveClass(/is-running/);
    await expect(askBtn.locator('.logo-spinner')).toBeVisible();

    // Once the background run completes, the sidebar button switches to the green "new reply" dot
    // and the Notification Inbox bell receives the unread completion notification.
    await expect(askBtn).toHaveClass(/is-unread/, { timeout: TURN_MS });
    await expect(askBtn.locator('.status-dot.unread')).toBeVisible();
    const inboxBadge = page.locator('.brand .inbox-badge');
    await expect(inboxBadge).toBeVisible();

    // Collapsed toolbar button also reflects the unread indicator.
    await page.locator('.collapse-sidebar').click();
    const collapsedBtn = page.locator('.sidebar-tools .lead-ask-tool-btn');
    await expect(collapsedBtn).toHaveClass(/is-unread/);
    await expect(collapsedBtn.locator('.lead-ask-corner-dot.unread')).toBeVisible();
    await page.locator('.sidebar-tools button').first().click();

    // Open Notification Inbox -> lists the completed quick-ask notification; clicking it opens the panel and clears unread.
    await page.locator('.brand .inbox-button').click();
    const inboxDialog = page.getByRole('dialog', { name: 'Notifications' });
    await expect(inboxDialog).toBeVisible();
    const item = inboxDialog.locator('.inbox-item').filter({ hasText: 'Ask the lead member' }).first();
    await expect(item).toBeVisible();
    await item.click();

    await expect(inboxDialog).toBeHidden();
    await expect(panel).toBeVisible();
    await expect(panel.locator('.side-follow-up-msg.agent').first()).toContainText('Workspace Overview');
    await expect(askBtn).not.toHaveClass(/is-unread/);
  });

  test('supports voice input dictation into Ask the Lead Member and stop/error handling', async ({ page, relay }) => {
    await seedRichWorkspace(relay);
    const voiceStatus = await relay.api<VoiceStatus>('/api/voice');
    await page.goto(relay.base);

    await syntheticMicrophone(page, voiceStatus);
    await page.route('**/api/voice/transcribe', (route) => route.fulfill({ json: { text: 'Summarize my Q3 Launch progress' } }));

    await page.locator('.sidebar-actions .sidebar-action-lead').click();
    const panel = page.locator('.lead-ask-panel');
    await expect(panel).toBeVisible();

    // Click mic -> record briefly -> click stop -> transcript populates the textarea.
    await panel.locator('.mic-button').click();
    const stopRec = panel.locator('.voice-stop');
    await expect(stopRec).toBeVisible();
    await page.waitForTimeout(450);
    await stopRec.click();

    const input = panel.locator('.side-follow-up-composer textarea');
    await expect(input).toHaveValue('Summarize my Q3 Launch progress', { timeout: 10_000 });

    // Submit dictated question.
    await panel.locator('.side-follow-up-send').click();
    const firstAgent = panel.locator('.side-follow-up-msg.agent').first();
    await expect(firstAgent).toContainText('Summarize my Q3 Launch progress', {
      timeout: TURN_MS,
    });
    await expect(firstAgent.locator('.side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });

    // Stop cancels an in-flight slow request cleanly and marks the reply stopped.
    await input.fill('Hold on e2e:slowask=10');
    await panel.locator('.side-follow-up-send').click();
    await expect(panel.locator('.typing')).toBeVisible();
    await panel.locator('.side-follow-up-send.danger').click();
    await expect(panel.locator('.typing')).toBeHidden();
    await expect(panel.locator('.side-follow-up-msg.agent').nth(1)).toContainText('Stopped');

    // Error shows inline error inside the agent message cleanly.
    await input.fill('Break this e2e:askfail');
    await panel.locator('.side-follow-up-send').click();
    await expect(panel.locator('.side-follow-up-msg.agent .msg-error')).toBeVisible({ timeout: TURN_MS });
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

    const panel = page.locator('.lead-ask-panel');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.lead-ask-empty')).toBeVisible();
    await expect(panel.locator('.lead-ask-starter')).toHaveCount(0);
    await expect(panel.locator('.side-follow-up-composer')).toHaveCount(0);

    // Take the guided tour works right away without a member.
    await panel.getByRole('button', { name: 'Take the guided tour' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');

    // Click Add your first member -> routes directly to Settings → Members.
    await panel.getByRole('link', { name: 'Add your first member' }).click();
    await expect(page).toHaveURL(/#\/settings\/overview$/);
  });

  test('renders cleanly without horizontal overflow across 320px, 390px, 768px, and 1280px in en & zh-TW (light & dark)', async ({
    page,
    relay,
  }) => {
    await seedRichWorkspace(relay);

    const checkNoOverflow = async (label: string) => {
      const overflow = await page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>('.lead-ask-panel');
        const msgs = panel?.querySelector<HTMLElement>('.side-follow-up-messages');
        const head = panel?.querySelector<HTMLElement>('.side-follow-up-head');
        const titleName = head?.querySelector<HTMLElement>('.side-follow-up-identity .member-identity-name');
        const titleStyle = titleName ? getComputedStyle(titleName) : null;
        const headBtns = head
          ? [...head.querySelectorAll<HTMLElement>('.side-follow-up-head-actions > button')].map((b) => b.getBoundingClientRect())
          : [];
        return {
          doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          panel: panel ? panel.scrollWidth - panel.clientWidth : 0,
          messages: msgs ? msgs.scrollWidth - msgs.clientWidth : 0,
          messagesOverflowX: msgs ? getComputedStyle(msgs).overflowX : 'hidden',
          head: head ? head.scrollWidth - head.clientWidth : 0,
          btnHeightDiff: headBtns.length ? Math.max(...headBtns.map((r) => r.height)) - Math.min(...headBtns.map((r) => r.height)) : 0,
          titleDisplay: titleStyle?.display ?? '',
          titleOverflowX: titleStyle?.overflowX ?? '',
          titleTextOverflow: titleStyle?.textOverflow ?? '',
          titleWhiteSpace: titleStyle?.whiteSpace ?? '',
        };
      });
      expect(overflow.doc, `${label} doc`).toBeLessThanOrEqual(1);
      expect(overflow.panel, `${label} panel`).toBeLessThanOrEqual(1);
      expect(overflow.messages, `${label} messages`).toBeLessThanOrEqual(1);
      expect(overflow.messagesOverflowX, `${label} messages overflow-x`).toBe('hidden');
      expect(overflow.head, `${label} head`).toBeLessThanOrEqual(1);
      expect(overflow.btnHeightDiff, `${label} header button height diff`).toBeLessThanOrEqual(1);
      expect(overflow.titleDisplay, `${label} title display`).toBe('block');
      expect(overflow.titleOverflowX, `${label} title overflow-x`).toBe('hidden');
      expect(overflow.titleTextOverflow, `${label} title text-overflow`).toBe('ellipsis');
      expect(overflow.titleWhiteSpace, `${label} title white-space`).toBe('nowrap');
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
      const panel = page.locator('.lead-ask-panel');
      await expect(panel).toBeVisible();
      await expect(panel).toContainText(lang === 'zh-TW' ? '唯讀' : 'Read-only');

      // Wait for the persisted thread snapshot to load; create 2 threads on the first pass so the multi-question
      // history switcher bar, + New question button, and Delete button are all verified across every viewport.
      await expect(panel.locator('.lead-ask-starter, .lead-ask-delete-btn').first()).toBeVisible();
      if ((await panel.locator('.lead-ask-history-pill').count()) < 2) {
        if (await panel.locator('.lead-ask-delete-btn').isVisible()) {
          await panel.locator('.lead-ask-new-btn').click();
          await expect(panel.locator('.lead-ask-starter').first()).toBeVisible();
        } else {
          await panel.locator('.lead-ask-starter').first().click();
          await expect(panel.locator('.lead-ask-route-card').first()).toBeVisible({ timeout: TURN_MS });
          await expect(panel.locator('.side-follow-up-msg-foot').first()).toBeVisible({ timeout: TURN_MS });
          await panel.locator('.lead-ask-new-btn').click();
          await expect(panel.locator('.lead-ask-starter').nth(1)).toBeVisible();
        }
        await panel.locator('.lead-ask-starter').nth(1).click();
        await expect(panel.locator('.side-follow-up-msg-foot').first()).toBeVisible({ timeout: TURN_MS });
      }
      await expect(panel.locator('.lead-ask-history')).toBeVisible();
      await expect(panel.locator('.lead-ask-history-pill')).toHaveCount(2);

      for (const vp of [
        { width: 1280, height: 800 },
        { width: 768, height: 1024 },
        { width: 390, height: 844 },
        { width: 320, height: 568 },
      ]) {
        await page.setViewportSize(vp);
        await checkNoOverflow(`${lang}/${theme} ${vp.width}x${vp.height}`);
      }
      await panel.locator('.side-follow-up-head .relay-dialog-close').click();
    }
  });

  test('uploads files, inline images, pasted files, and folders in Ask the Lead Member with previews, downloads, edit retention, and Clear cleanup', async ({
    page,
    relay,
  }) => {
    await seedRichWorkspace(relay);
    await page.goto(relay.base);

    await page.locator('.sidebar-actions .sidebar-action-lead').click();
    const panel = page.locator('.lead-ask-panel.side-follow-up-panel');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.attach-button')).toBeVisible();

    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b0AAAAASUVORK5CYII=', 'base64');
    const folderRoot = mkdtempSync(join(tmpdir(), 'relay-e2e-lead-folder-'));
    const bundleDir = join(folderRoot, 'specs');
    try {
      mkdirSync(join(bundleDir, 'nested'), { recursive: true });
      writeFileSync(join(bundleDir, 'plan.md'), '# Q3 Plan\nShip attachments.\n');
      writeFileSync(join(bundleDir, 'nested', 'metrics.csv'), 'k,v\nlatency,12\n');

      // 1. Attach a regular file and an inline PNG via the file input, plus a folder via the webkitdirectory input.
      const fileInput = panel.locator('.attach-picker input[type="file"]').first();
      await fileInput.setInputFiles([
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Lead review notes') },
        { name: 'preview.png', mimeType: 'image/png', buffer: pngBytes },
      ]);
      await expect(panel.locator('.attach-tray')).toContainText('notes.txt');
      await expect(panel.locator('.attach-tray img[alt="preview.png"]')).toBeVisible();

      const folderInput = panel.locator('.attach-picker input[webkitdirectory]');
      await folderInput.setInputFiles(bundleDir);
      await expect(panel.locator('.attach-tray')).toContainText('specs');
      await expect(panel.locator('.attach-tray')).toContainText('2 files');

      // 2. Paste a file directly into the composer textarea (clipboard paste).
      await panel.locator('.side-follow-up-composer textarea').evaluate((el) => {
        const dt = new DataTransfer();
        dt.items.add(new File(['pasted log line'], 'pasted.log', { type: 'text/plain' }));
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      await expect(panel.locator('.attach-tray')).toContainText('pasted.log');

      // 3. Submit with text -> attachments render in the user bubble and reach the lead member.
      await panel.locator('.side-follow-up-composer textarea').fill('Check these uploaded files and folder');
      await panel.locator('.side-follow-up-send').click();

      const firstUser = panel.locator('.side-follow-up-msg.user').first();
      await expect(firstUser.locator('.msg-images img')).toHaveAttribute('alt', 'preview.png');
      await expect(firstUser.locator('.file-chip', { hasText: 'notes.txt' })).toBeVisible();
      await expect(firstUser.locator('.file-chip', { hasText: 'pasted.log' })).toBeVisible();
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
      await expect(firstAgent).toContainText('pasted.log', { timeout: TURN_MS });
      await expect(firstAgent.locator('.side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });

      // Verify served attachment URLs return 200 (inline image, file, and folder ZIP).
      const imgSrc = await firstUser.locator('.msg-images img').getAttribute('src');
      const fileHref = await firstUser.locator('.file-chip', { hasText: 'notes.txt' }).getAttribute('href');
      const zipHref = await firstUser.locator('.file-chip', { hasText: 'specs' }).getAttribute('href');
      expect(imgSrc).toMatch(/^\/api\/workspace\/ask\/attachments\//);
      const [imgRes, fileRes, zipRes] = await Promise.all([
        page.request.get(`${relay.base}${imgSrc}`),
        page.request.get(`${relay.base}${fileHref}`),
        page.request.get(`${relay.base}${zipHref}`),
      ]);
      expect(imgRes.status()).toBe(200);
      expect(fileRes.status()).toBe(200);
      expect(await fileRes.text()).toBe('Lead review notes');
      expect(zipRes.status()).toBe(200);
      expect(zipRes.headers()['content-type']).toBe('application/zip');

      // 4. Submit an attachment-only follow-up (empty textarea, send button enabled by pending file).
      await fileInput.setInputFiles({ name: 'only.md', mimeType: 'text/markdown', buffer: Buffer.from('# Only') });
      await expect(panel.locator('.side-follow-up-send.primary')).toBeEnabled();
      await panel.locator('.side-follow-up-send.primary').click();
      await expect(panel.locator('.side-follow-up-msg.user').nth(1).locator('.file-chip', { hasText: 'only.md' })).toBeVisible();
      const secondAgent = panel.locator('.side-follow-up-msg.agent').nth(1);
      await expect(secondAgent).toContainText('only.md', { timeout: TURN_MS });
      await expect(secondAgent.locator('.side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });

      // 5. Reload preserves rendered attachments; editing user turn 1 shows kept attachments and allows empty-text resend.
      await page.reload();
      await page.locator('.sidebar-actions .sidebar-action-lead').click();
      await expect(panel.locator('.side-follow-up-msg.user').first().locator('.file-chip', { hasText: 'specs' })).toBeVisible();

      const reloadedFirstUser = panel.locator('.side-follow-up-msg.user').first();
      await reloadedFirstUser.hover();
      await reloadedFirstUser.getByRole('button', { name: 'Edit' }).click();
      await expect(panel.locator('.side-follow-up-msg.user.editing .file-chip', { hasText: 'specs' })).toBeVisible();
      await panel.locator('.side-follow-up-edit-box textarea').fill('');
      await expect(panel.locator('.side-follow-up-edit-box').getByRole('button', { name: 'Send' })).toBeEnabled();
      await panel.locator('.side-follow-up-edit-box').getByRole('button', { name: 'Send' }).click();
      await expect(panel.locator('.side-follow-up-msg.agent').first()).toContainText('specs/', { timeout: TURN_MS });
      await expect(panel.locator('.side-follow-up-msg.agent').first().locator('.side-follow-up-msg-foot')).toBeVisible({
        timeout: TURN_MS,
      });
      // Dropped turn 2 attachment is now gone (404).
      await expect(panel.locator('.side-follow-up-msg.user')).toHaveCount(1);

      // 6. Deleting the thread removes its messages and uploaded attachments from disk (previous URL returns 404).
      page.once('dialog', (d) => d.accept());
      await panel.locator('.lead-ask-delete-btn').click();
      await expect(panel.locator('.lead-ask-starter')).toHaveCount(5);
      const goneRes = await page.request.get(`${relay.base}${fileHref}`);
      expect(goneRes.status()).toBe(404);
    } finally {
      rmSync(folderRoot, { recursive: true, force: true });
    }
  });

  test('auto-retries transient connection failures with live notices and allows one-click Retry after failure', async ({ page, relay }) => {
    await seedRichWorkspace(relay);
    await page.goto(relay.base);

    await page.locator('.sidebar-actions .sidebar-action-lead').click();
    const panel = page.locator('.lead-ask-panel');
    await expect(panel).toBeVisible();
    const input = panel.locator('.side-follow-up-composer textarea');

    // 1. Transient connection failure auto-retries, renders a recovery notice, and finishes cleanly.
    await input.fill('Check auto recovery e2e:askconn=once');
    await panel.locator('button.primary.side-follow-up-send').click();
    const firstAgent = panel.locator('.side-follow-up-msg.agent').first();
    await expect(firstAgent.locator('.side-follow-up-notices .msg-notice')).toBeVisible({ timeout: TURN_MS });
    await expect(firstAgent).toContainText('Workspace Overview', { timeout: TURN_MS });
    await expect(firstAgent.locator('.side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });

    // 2. Non-retryable error displays inline error + Retry button; clicking Retry re-runs and succeeds.
    await input.fill('Break once e2e:askfail=once');
    await panel.locator('button.primary.side-follow-up-send').click();
    const secondAgent = panel.locator('.side-follow-up-msg.agent').nth(1);
    await expect(secondAgent.locator('.msg-error')).toBeVisible({ timeout: TURN_MS });
    const retryBtn = secondAgent.locator('.side-follow-up-retry-btn');
    await expect(retryBtn).toBeVisible();

    // Verify zero horizontal overflow at 320px while both notice and Retry button are visible.
    await page.setViewportSize({ width: 320, height: 568 });
    const overflow = await page.evaluate(() => {
      const msgs = document.querySelector<HTMLElement>('.lead-ask-panel .side-follow-up-messages')!;
      return {
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        messages: msgs.scrollWidth - msgs.clientWidth,
      };
    });
    expect(overflow.doc).toBeLessThanOrEqual(1);
    expect(overflow.messages).toBeLessThanOrEqual(1);

    await retryBtn.click();
    await expect(secondAgent).toContainText('Workspace Overview', { timeout: TURN_MS });
    await expect(secondAgent.locator('.side-follow-up-msg-foot')).toBeVisible({ timeout: TURN_MS });
    await expect(secondAgent.locator('.msg-error')).toHaveCount(0);
    await expect(panel.locator('.side-follow-up-msg.user').nth(1)).toContainText('Break once');
  });

  test('supports multiple independent questions (+ New question, history pill switcher, concurrent runs, background unread dot, and deleting idle or streaming questions)', async ({
    page,
    relay,
  }) => {
    await seedRichWorkspace(relay);
    await page.goto(relay.base);

    const askBtn = page.locator('.sidebar-actions .sidebar-action-lead');
    await askBtn.click();
    const panel = page.locator('.lead-ask-panel.side-follow-up-panel');
    await expect(panel).toBeVisible();

    const input = panel.locator('.side-follow-up-composer textarea');

    // 1. Ask Question 1 -> single thread hides history pill bar and shows + New question & Delete buttons.
    await input.fill('First topic about Q3 Launch e2e:asknoroute');
    await panel.locator('.side-follow-up-send').click();
    await expect(panel.locator('.side-follow-up-msg.agent').first().locator('.side-follow-up-msg-foot')).toBeVisible({
      timeout: TURN_MS,
    });
    await expect(panel.locator('.lead-ask-new-btn')).toBeVisible();
    await expect(panel.locator('.lead-ask-delete-btn')).toBeVisible();
    await expect(panel.locator('.lead-ask-history')).toHaveCount(0);

    // 2. Click + New question -> opens fresh welcome mode with 5 starters, shows history bar with Question 1 pill, hides Delete.
    await panel.locator('.lead-ask-new-btn').click();
    await expect(panel.locator('.lead-ask-starter')).toHaveCount(5);
    await expect(panel.locator('.lead-ask-delete-btn')).toHaveCount(0);
    await expect(panel.locator('.lead-ask-history')).toBeVisible();
    await expect(panel.locator('.lead-ask-history-pill')).toHaveCount(1);
    await expect(panel.locator('.lead-ask-history-pill').first()).toContainText('First topic about Q3 Launch');

    // 3. Start a slow Question 2 -> 2 pills appear; switch back to Question 1 while Question 2 streams in background.
    await input.fill('Second slow topic e2e:slowask=4');
    await panel.locator('.side-follow-up-send').click();
    await expect(panel.locator('.typing')).toBeVisible();
    await expect(panel.locator('.lead-ask-history-pill')).toHaveCount(2);

    const pillQ2 = panel.locator('.lead-ask-history-pill').filter({ hasText: 'Second slow topic' });
    const pillQ1 = panel.locator('.lead-ask-history-pill').filter({ hasText: 'First topic about Q3 Launch' });
    await expect(pillQ2).toHaveAttribute('aria-current', 'true');
    await expect(pillQ2.locator('.logo-spinner')).toBeVisible();

    // Switch to Question 1 while Question 2 streams -> Question 1 renders cleanly and accepts a concurrent follow-up!
    await pillQ1.click();
    await expect(pillQ1).toHaveAttribute('aria-current', 'true');
    await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('First topic about Q3 Launch');
    await expect(pillQ2.locator('.logo-spinner')).toBeVisible();

    await input.fill('Concurrent follow-up on topic 1 e2e:asknoroute');
    await panel.locator('.side-follow-up-send').click();
    await expect(panel.locator('.side-follow-up-msg.agent').nth(1)).toContainText('built on 1 prior Q&A turn(s)', {
      timeout: TURN_MS,
    });
    await expect(pillQ1.locator('.lead-ask-pill-turns')).toContainText('2');

    // 4. When Question 2 finishes in the background, its pill gets the unread dot; clicking it clears unread and shows Question 2.
    await expect(pillQ2.locator('.lead-ask-pill-dot.unread')).toBeVisible({ timeout: TURN_MS });
    await pillQ2.click();
    await expect(pillQ2).toHaveAttribute('aria-current', 'true');
    await expect(pillQ2.locator('.lead-ask-pill-dot.unread')).toHaveCount(0);
    await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('Second slow topic');
    await expect(panel.locator('.side-follow-up-msg.agent').first()).toContainText('Workspace Overview');

    // 5. Reload preserves both threads and history switcher pills.
    await page.reload();
    await askBtn.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator('.lead-ask-history-pill')).toHaveCount(2);

    // 6. Cancel confirm dialog keeps thread; Accept deletes Question 2, switches to Question 1, and hides history bar (1 left).
    await pillQ2.click();
    await expect(pillQ2).toHaveAttribute('aria-current', 'true');
    page.once('dialog', (d) => d.dismiss());
    await panel.locator('.lead-ask-delete-btn').click();
    await expect(panel.locator('.lead-ask-history-pill')).toHaveCount(2);

    page.once('dialog', (d) => d.accept());
    await panel.locator('.lead-ask-delete-btn').click();
    await expect(panel.locator('.lead-ask-history')).toHaveCount(0);
    await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('First topic about Q3 Launch');

    // 7. Deleting an actively streaming Question 3 aborts it cleanly without reappearing.
    await panel.locator('.lead-ask-new-btn').click();
    await input.fill('Streaming delete target e2e:slowask=10');
    await panel.locator('.side-follow-up-send').click();
    await expect(panel.locator('.typing')).toBeVisible();
    await expect(panel.locator('.lead-ask-delete-btn')).toBeEnabled();
    page.once('dialog', (d) => d.accept());
    await panel.locator('.lead-ask-delete-btn').click();
    await expect(panel.locator('.lead-ask-history')).toHaveCount(0);
    await expect(panel.locator('.side-follow-up-msg.user').first()).toContainText('First topic about Q3 Launch');

    // 8. Deleting the last remaining thread returns to blank welcome state and persists empty across reload.
    page.once('dialog', (d) => d.accept());
    await panel.locator('.lead-ask-delete-btn').click();
    await expect(panel.locator('.lead-ask-starter')).toHaveCount(5);
    await page.reload();
    await askBtn.click();
    await expect(panel.locator('.lead-ask-starter')).toHaveCount(5);
    await expect(panel.locator('.lead-ask-history')).toHaveCount(0);
  });
});

test.describe('Ask the Lead Member — touch targets (mobile)', () => {
  const { defaultBrowserType: _unused, ...pixel7 } = devices['Pixel 7'];
  test.use(pixel7);

  test('keeps sidebar trigger, starters, history pills, attach, voice mic, submit, and route cards at >= 44px touch height and closes overlay on route tap', async ({
    page,
    relay,
  }) => {
    const { projectGroup } = await seedRichWorkspace(relay);
    await page.goto(relay.base);

    await page.locator('.menu-button').click();
    const askBtn = page.locator('.sidebar-actions .sidebar-action-lead');
    await expect(askBtn).toBeVisible();
    expect((await askBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await askBtn.click();

    const panel = page.locator('.lead-ask-panel');
    await expect(panel).toBeVisible();

    const starter = panel.locator('.lead-ask-starter').first();
    expect((await starter.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await panel.locator('.attach-button').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await panel.locator('.mic-button').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await panel.locator('.side-follow-up-send').boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await starter.click();
    const routeCard = panel.locator('.lead-ask-route-card').filter({ hasText: 'Q3 Launch' }).first();
    await expect(routeCard).toBeVisible({ timeout: TURN_MS });
    expect((await routeCard.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    const overflow = await page.evaluate(() => {
      const panelEl = document.querySelector<HTMLElement>('.lead-ask-panel')!;
      const msgs = panelEl.querySelector<HTMLElement>('.side-follow-up-messages')!;
      const btns = [...panelEl.querySelectorAll<HTMLElement>('.side-follow-up-head-actions > button')].map((b) => {
        const rect = b.getBoundingClientRect();
        const after = getComputedStyle(b, '::after');
        const left = parseFloat(after.left) || 0;
        const right = parseFloat(after.right) || 0;
        const afterWidth = parseFloat(after.width) || rect.width - left - right;
        return {
          height: rect.height,
          width: rect.width,
          reachWidth: Math.max(rect.width, afterWidth),
          reachLeft: rect.left + Math.min(0, left),
          reachRight: rect.right - Math.min(0, right),
          afterHeight: parseFloat(after.height) || 0,
        };
      });
      let overlaps = 0;
      for (let i = 0; i + 1 < btns.length; i++) {
        if (btns[i]!.reachRight > btns[i + 1]!.reachLeft + 0.5) overlaps++;
      }
      return {
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        messages: msgs.scrollWidth - msgs.clientWidth,
        messagesOverflowX: getComputedStyle(msgs).overflowX,
        btns,
        overlaps,
      };
    });
    expect(overflow.doc).toBeLessThanOrEqual(1);
    expect(overflow.messages).toBeLessThanOrEqual(1);
    expect(overflow.messagesOverflowX).toBe('hidden');
    expect(overflow.btns).toHaveLength(3);
    expect(overflow.overlaps).toBe(0);
    for (const b of overflow.btns) {
      expect(b.height).toBeLessThanOrEqual(30);
      expect(b.reachWidth).toBeGreaterThanOrEqual(44);
      expect(b.afterHeight).toBeGreaterThanOrEqual(44);
    }

    // Tap + New question -> history pill bar appears with >= 44px touch height; tap pill to return to thread.
    await panel.locator('.lead-ask-new-btn').click();
    const historyPill = panel.locator('.lead-ask-history-pill').first();
    await expect(historyPill).toBeVisible();
    expect((await historyPill.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await historyPill.click();
    await expect(routeCard).toBeVisible();

    // A failed follow-up shows a >= 44px touch Retry button that recovers on tap.
    await panel.locator('.side-follow-up-composer textarea').fill('Mobile retry check e2e:askfail=once');
    await panel.locator('.side-follow-up-send').click();
    const retryBtn = panel.locator('.side-follow-up-retry-btn').first();
    await expect(retryBtn).toBeVisible({ timeout: TURN_MS });
    expect((await retryBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await retryBtn.click();
    await expect(panel.locator('.side-follow-up-msg.agent').nth(1)).toContainText('Workspace Overview', { timeout: TURN_MS });

    // Tapping a route card on mobile closes the full-screen overlay and navigates to the destination.
    await routeCard.click();
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`#/task/${projectGroup.id}/board$`));
  });
});
