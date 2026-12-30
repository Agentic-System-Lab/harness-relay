import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import type { ConversationGroup, InboxItem, TaskBoard } from '../../src/shared/types';
import {
  acceptNextDialog,
  confirmTeam,
  finishedReply,
  homePage,
  openTeamChat,
  replies,
  proposedTeam,
  send,
  settled,
  startChat,
  TURN_MS,
} from '../support/app';

/*
 * Settings → Notifications, and what the page does when agents finish or need the user. The browser's
 * own notifications and sound are recorded instead (a stand-in `Notification` and `AudioContext`,
 * set before the app's scripts), and this browser has no push service (`PushManager` taken away), so
 * the page tells the user itself, as in the desktop app's window. Push notifications, which need a
 * real push service, are covered by the unit tests (test/push.test.ts, test/alerts.test.ts).
 */

interface Recorded {
  notes: { title: string; body: string; tag?: string; silent?: boolean }[];
  /** Notes played (each sound is two or three). */
  tones: number;
}

/**
 * Records the page's notifications and sound from its next load on. `focused`: whether its window
 * has the keyboard (`document.hasFocus()`), which `setFocused` changes. `prefs`: the choices saved
 * in Settings → Notifications before the page loads (none: as a first visit); `allowed`: whether the
 * browser already allows notifications.
 */
async function recordAlerts(page: Page, o: { prefs?: object; allowed?: boolean } = {}): Promise<void> {
  await page.addInitScript(({ prefs, allowed }) => {
    const w = window as unknown as { __alerts: Recorded & { focused: boolean; clicks: (() => void)[] } };
    w.__alerts = { notes: [], tones: 0, focused: true, clicks: [] };
    try {
      if (prefs && localStorage.getItem('relay:alerts') === null) localStorage.setItem('relay:alerts', JSON.stringify(prefs));
      if (allowed) sessionStorage.setItem('e2e:notify', 'granted');
    } catch {
      /* storage unavailable */
    }
    class FakeNotification {
      onclick: (() => void) | null = null;
      static get permission() {
        return sessionStorage.getItem('e2e:notify') ?? 'default';
      }
      static async requestPermission() {
        sessionStorage.setItem('e2e:notify', 'granted');
        return 'granted';
      }
      constructor(title: string, options: NotificationOptions = {}) {
        w.__alerts.notes.push({ title, body: options.body ?? '', tag: options.tag, silent: options.silent ?? undefined });
        w.__alerts.clicks.push(() => this.onclick?.());
      }
      close() {}
    }
    Object.defineProperty(window, 'Notification', { value: FakeNotification, configurable: true, writable: true });
    delete (window as { PushManager?: unknown }).PushManager;
    class FakeAudioContext {
      state = 'running';
      currentTime = 0;
      destination = {};
      resume() {
        return Promise.resolve();
      }
      createOscillator() {
        return { type: '', frequency: { value: 0 }, connect: (node: unknown) => node, start: () => void w.__alerts.tones++, stop() {} };
      }
      createGain() {
        return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (node: unknown) => node };
      }
    }
    Object.defineProperty(window, 'AudioContext', { value: FakeAudioContext, configurable: true, writable: true });
    document.hasFocus = () => w.__alerts.focused;
  }, o);
  await page.reload();
  await expect(page.locator('.app main.main')).toBeVisible();
}

const recorded = (page: Page) => page.evaluate(() => (window as unknown as { __alerts: Recorded }).__alerts);
const setFocused = (page: Page, focused: boolean) =>
  page.evaluate((f) => void ((window as unknown as { __alerts: { focused: boolean } }).__alerts.focused = f), focused);
const bodies = async (page: Page) => (await recorded(page)).notes.map((n) => n.body);

/** The page asks for the conversations once more (as it does every 3 seconds) and has heard the answer. */
async function polled(page: Page): Promise<void> {
  await Promise.all([
    page.waitForResponse((r) => /\/api\/conversations(\?|$)/.test(r.url()) && r.request().method() === 'GET'),
    page.evaluate(() => window.dispatchEvent(new Event('focus'))),
  ]);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50))));
}

const ON = { notify: true, sound: true, done: true, needs: true };

test.describe('notifications and sound', () => {
  test('Settings asks the browser, plays the sound to try it, and sends a test notification', async ({ page }) => {
    await recordAlerts(page);
    await page.evaluate(() => (location.hash = '#/settings/notifications'));
    const card = page.locator('#settings-notifications');
    await expect(card.getByRole('heading', { name: 'Notifications and sound' })).toBeVisible();
    // No push service in this browser: only while the page is open.
    await expect(card).toContainText('Tells you while Harness Relay is open in this browser');
    const test = card.getByRole('button', { name: 'Send a test notification' });
    await expect(test).toBeDisabled();

    await card.getByRole('checkbox', { name: 'Show notifications' }).check();
    await expect(card.getByRole('checkbox', { name: 'Show notifications' })).toBeChecked();
    await card.getByRole('checkbox', { name: 'Play a sound' }).check();
    expect((await recorded(page)).tones).toBe(2);

    await test.click();
    await expect(card).toContainText('Test notification shown.');
    const { notes, tones } = await recorded(page);
    expect(notes).toEqual([
      {
        title: 'Harness Relay',
        body: "Notifications are on: you'll be told here when a member finishes or needs you.",
        tag: 'relay-test',
        silent: true,
      },
    ]);
    expect(tones).toBe(4);

    // Kept in this browser.
    await page.reload();
    await expect(card.getByRole('checkbox', { name: 'Show notifications' })).toBeChecked();
    await expect(card.getByRole('checkbox', { name: 'A reply is done (or ended with an error)' })).toBeChecked();
  });

  test('with its window behind another, a team to confirm and a finished reply each show a notification, and a click opens the chat', async ({
    page,
    relay,
  }) => {
    await recordAlerts(page, { prefs: ON, allowed: true });
    await setFocused(page, false);

    const id = await startChat(page, 'Tell me when you are done');
    await proposedTeam(page);
    await expect.poll(() => bodies(page), { timeout: 15_000 }).toContain("The lead member's team is ready for you to confirm");
    await confirmTeam(page);
    await finishedReply(page, 'Claude');
    await expect
      .poll(() => bodies(page), { timeout: 15_000 })
      .toContain('Claude finished replying\nHello from Claude (Anthropic Claude Code). You said: “Tell me when you are done”.');
    const { notes, tones } = await recorded(page);
    expect(notes.map((n) => [n.title, n.tag, n.silent])).toEqual([
      ['Tell me when you are done', `relay-${id}`, true],
      ['Tell me when you are done', `relay-${id}`, true],
    ]);
    // Three notes for a need, two for a reply.
    expect(tones).toBe(5);

    await settled(relay, id);
    await page.evaluate(() => (location.hash = '#/'));
    await expect(homePage(page)).toBeVisible();
    await page.evaluate(() => (window as unknown as { __alerts: { clicks: (() => void)[] } }).__alerts.clicks.at(-1)!());
    await page.waitForURL(new RegExp(`#/c/${id}$`));
  });

  test("an agent's question shows a notification with what it asked", async ({ page }) => {
    await recordAlerts(page, { prefs: { ...ON, sound: false }, allowed: true });
    await setFocused(page, false);
    await startChat(page, 'Plan the release e2e:ask', { autoConfirm: true });
    // After the lead agent's design and the start of the member's turn, each seconds on a busy Windows runner.
    await expect.poll(() => bodies(page), { timeout: TURN_MS }).toEqual([expect.stringMatching(/^Claude asked you something\n/)]);
    expect((await recorded(page)).tones).toBe(0);
  });

  test('a team Relay stopped at the relay limit is a need, not a reply done: a notification saying it is back to the user, the inbox and the sidebar too', async ({
    page,
    relay,
  }) => {
    test.setTimeout(TURN_MS * 2);
    const members = [
      { name: 'Alice', provider: 'claude' as const },
      { name: 'Bob', provider: 'claude' as const },
    ];
    // One handoff is all a run has: Alice hands to Bob, and Relay hands the chat back instead.
    const id = await openTeamChat(page, relay, members, { mode: 'relay', maxHops: 1 }, 'Launch plan');
    await recordAlerts(page, { prefs: { ...ON, sound: false }, allowed: true });
    await setFocused(page, false);
    await send(page, 'Plan the launch e2e:handoff=Bob');
    const note = 'Reached the relay limit (1 hand-offs); back to you. Press "Let the team continue" to keep going.';
    await expect(page.locator('.msg-system').last()).toHaveText(note, { timeout: TURN_MS });
    await expect
      .poll(() => bodies(page), { timeout: 15_000 })
      .toEqual([`The team reached a limit and handed the chat back to you\n${note}`]);
    // The row says so in the sidebar, as long as the team waits for the user.
    const row = page.locator('.conv-item').filter({ hasText: 'Launch plan' });
    await expect(row.locator('.conv-status')).toHaveText('Back to you');
    await expect(row.locator('.status-dot.handback')).toBeVisible();
    // The inbox keeps it as a need too (the server reads the states every 1.5 s).
    await expect
      .poll(async () => (await relay.api<InboxItem[]>('/api/notifications')).map((i) => [i.conversationId, i.kind, i.text]), {
        timeout: 15_000,
      })
      .toEqual([[id, 'handback', note]]);

    // Let the team continue: the team goes on (the lead first), and the chat no longer waits for the user.
    await page.getByRole('button', { name: 'Let the team continue' }).click();
    await expect(replies(page, 'Alice')).toHaveCount(2, { timeout: TURN_MS });
    await finishedReply(page, 'Alice');
    await settled(relay, id);
    await expect(row).not.toContainText('Back to you');
    await expect(row.locator('.status-dot.handback')).toHaveCount(0);
  });

  test('says nothing of the chat the user is looking at, and only plays the sound for another one', async ({ page, relay }) => {
    await recordAlerts(page, { prefs: ON, allowed: true });
    const id = await startChat(page, 'First question', { autoConfirm: true });
    await finishedReply(page, 'Claude');
    await settled(relay, id);
    await polled(page);
    expect(await recorded(page)).toEqual({ notes: [], tones: 0, focused: true, clicks: [] });

    await send(page, 'Take your time e2e:slow=5');
    await page.evaluate(() => (location.hash = '#/'));
    await expect(homePage(page)).toBeVisible();
    await settled(relay, id);
    await expect.poll(async () => (await recorded(page)).tones, { timeout: 15_000 }).toBe(2);
    expect((await recorded(page)).notes).toEqual([]);

    // Turned off in Settings: nothing.
    await page.evaluate(() => (location.hash = '#/settings/notifications'));
    const card = page.locator('#settings-notifications');
    await card.getByRole('checkbox', { name: 'Show notifications' }).uncheck();
    await card.getByRole('checkbox', { name: 'Play a sound' }).uncheck();
    await page.evaluate((chat) => (location.hash = `#/c/${chat}`), encodeURIComponent(id));
    await send(page, 'Once more e2e:slow=5');
    await page.evaluate(() => (location.hash = '#/'));
    await expect(homePage(page)).toBeVisible();
    await settled(relay, id);
    await polled(page);
    expect(await recorded(page)).toMatchObject({ notes: [], tones: 2 });
  });
});

test.describe('the notification inbox', () => {
  /** The bell in the sidebar, left of its collapse button. */
  const bell = (page: Page) => page.locator('.sidebar .brand').getByRole('button', { name: /^Notifications/ });
  const inbox = (page: Page) => page.getByRole('dialog', { name: 'Notifications' });

  test('the bell keeps what the team said: how many are unread, the list, a click opens its chat and reads it, and Clear all', async ({
    page,
    relay,
  }) => {
    // Notifications and sound off: the inbox keeps them all the same. The window behind another, so the chat on screen reads nothing.
    await recordAlerts(page);
    // A saved auto-team chat with no messages yet can still be used.
    const id = await openTeamChat(page, relay, [], { autoTeam: true }, '');
    await expect(page.locator('.team-intro')).toHaveCount(0);
    await setFocused(page, false);
    await expect(bell(page)).toHaveAccessibleName('Notifications');
    await expect(bell(page).locator('.inbox-badge')).toHaveCount(0);
    // Left of the collapse button.
    const collapse = page.getByRole('button', { name: 'Collapse sidebar' });
    expect((await bell(page).boundingBox())!.x).toBeLessThan((await collapse.boundingBox())!.x);

    await send(page, 'Tell me when you are done');
    await proposedTeam(page);
    // The server reads the states every 1.5 s: the unconfirmed team is in Needs attention (1) and Notifications (1 unread) -> bell shows 2 (amber).
    await expect(bell(page)).toHaveAccessibleName('Notifications (2: 1 needs attention, 1 unread)', { timeout: 15_000 });
    await expect(bell(page).locator('.inbox-badge')).toHaveText('2');
    await expect(bell(page).locator('.inbox-badge')).toHaveAttribute('data-tone', 'attention');
    await confirmTeam(page);
    await finishedReply(page, 'Claude');
    await settled(relay, id);
    await expect(bell(page)).toHaveAccessibleName('Notifications (2 unread)', { timeout: 15_000 });
    await expect(bell(page).locator('.inbox-badge')).toHaveText('2');
    await expect(bell(page).locator('.inbox-badge')).toHaveAttribute('data-tone', 'unread');
    expect((await recorded(page)).notes).toEqual([]);

    await page.evaluate(() => (location.hash = '#/'));
    await expect(homePage(page)).toBeVisible();
    await setFocused(page, true);
    await bell(page).click();
    const dialog = inbox(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Notifications' })).toContainText('2 unread');
    const items = dialog.locator('.inbox-item');
    await expect(items).toHaveCount(2);
    await expect(dialog.locator('.inbox-item.unread')).toHaveCount(2);
    // The newest first: the reply, then the team to confirm, each with its chat's title.
    await expect(items.nth(0)).toContainText('Tell me when you are done');
    await expect(items.nth(0)).toContainText('Claude finished replying');
    await expect(items.nth(0)).toContainText('Hello from Claude (Anthropic Claude Code). You said: “Tell me when you are done”.');
    await expect(items.nth(1)).toContainText("The lead member's team is ready for you to confirm");

    await items.nth(0).click();
    await page.waitForURL(new RegExp(`#/c/${id}$`));
    await expect(dialog).toBeHidden();
    await expect(bell(page)).toHaveAccessibleName('Notifications');
    await expect(bell(page).locator('.inbox-badge')).toHaveCount(0);
    await expect.poll(async () => (await relay.api<InboxItem[]>('/api/notifications')).map((i) => i.read)).toEqual([true, true]);

    // Read now: kept, without the unread mark; Mark all as read has nothing to do. Clear all asks first.
    await bell(page).click();
    await expect(items).toHaveCount(2);
    await expect(dialog.locator('.inbox-item.unread')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Mark all as read' })).toBeDisabled();
    acceptNextDialog(page);
    await dialog.getByRole('button', { name: 'Clear all' }).click();
    await expect(dialog).toContainText('When the team is done, or needs you to decide, it shows up here.');
    await expect(dialog.getByRole('button', { name: 'Clear all' })).toBeDisabled();
    expect(await relay.api<InboxItem[]>('/api/notifications')).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(bell(page)).toBeFocused();
  });

  test('reads at once what comes in the chat on screen; Mark all as read reads the rest; with the sidebar collapsed, the bell is right of the expand button, which keeps the corner', async ({
    page,
    relay,
  }) => {
    const first = await startChat(page, 'First question', { autoConfirm: true });
    await finishedReply(page, 'Claude');
    await settled(relay, first);
    // Kept, and read: the user was looking.
    await expect
      .poll(async () => (await relay.api<InboxItem[]>('/api/notifications')).map((i) => [i.kind, i.read]))
      .toEqual([['done', true]]);
    await expect(bell(page)).toHaveAccessibleName('Notifications');

    // A reply that ends while the user is elsewhere stays unread.
    await send(page, 'Take your time e2e:slow=5');
    await page.evaluate(() => (location.hash = '#/'));
    await expect(homePage(page)).toBeVisible();
    await settled(relay, first);
    await expect(bell(page)).toHaveAccessibleName('Notifications (1 unread)', { timeout: 15_000 });

    // Collapsed: the expand button keeps the corner, the bell and its count right of it.
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    const corner = page.locator('.sidebar-tools');
    const cornerBell = corner.getByRole('button', { name: 'Notifications (1 unread)' });
    const expand = corner.getByRole('button', { name: 'Expand sidebar' });
    await expect(cornerBell).toBeVisible();
    await expect(cornerBell.locator('.inbox-badge')).toHaveText('1');
    // Measured together: the sidebar may still be sliding away.
    const [expandX, bellX] = await corner.evaluate((el) => [...el.querySelectorAll('button')].map((b) => b.getBoundingClientRect().x));
    expect(expandX).toBeLessThan(bellX!);
    await expect(corner.getByRole('button').first()).toHaveAccessibleName('Expand sidebar');
    await cornerBell.click();
    const dialog = inbox(page);
    await expect(dialog.locator('.inbox-item.unread')).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(dialog.locator('.inbox-item.unread')).toHaveCount(0);
    await expect(corner.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await expand.click();
    await expect(bell(page)).toHaveAccessibleName('Notifications');
  });

  test('inbox categories stay in a single horizontally scrollable tab row and clicking to-user jumps to and highlights the item in project For me to handle', async ({
    page,
    relay,
  }) => {
    test.setTimeout(TURN_MS * 4);
    // Create a project with 4 pending to-user messages so the 4th lies beyond the 3-item preview slice.
    const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Highlight Project' } });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Ship pending message highlight' },
    });
    const taskConv = await relay.api<{ id: string }>('/api/conversations', {
      body: {
        title: 'API design',
        agents: [{ name: 'Claude', provider: 'claude', role: 'Engineer' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
      },
    });
    await relay.api(`/api/conversations/${taskConv.id}/group`, {
      method: 'PUT',
      body: { groupId: group.id, confirmTask: true },
    });
    await page.goto(`${relay.base}/#/c/${taskConv.id}`);
    for (let i = 1; i <= 4; i++) {
      await send(page, `Decision needed #${i} e2e:taskmsg=user`);
      await finishedReply(page, 'Claude');
    }
    const board = await relay.api<TaskBoard>(`/api/groups/${group.id}/task`);
    expect(board.pendingForUser.length).toBe(4);
    const fourth = board.pendingForUser[3]!;

    // Navigate Home, open the Notification Inbox, verify single-row scrollable category tabs across viewports.
    await page.goto(`${relay.base}/#/`);
    await bell(page).click();
    const dialog = inbox(page);
    await expect(dialog).toBeVisible();

    const tablist = dialog.getByRole('tablist');
    const tabs = tablist.getByRole('tab');
    await expect(tabs).toHaveCount(3);
    // Tab order: Needs attention -> Notifications -> Suggestions, defaulting to Needs attention when items exist.
    await expect(tabs.nth(0)).toContainText('Needs attention');
    await expect(tabs.nth(1)).toContainText('Notifications');
    await expect(tabs.nth(2)).toContainText('Suggestions');
    const attnTab = tabs.nth(0);
    const notifTab = tabs.nth(1);
    const suggTab = tabs.nth(2);
    await expect(attnTab).toHaveAttribute('aria-selected', 'true');
    // Footer actions ("Clear all" / "Mark all as read") do not apply on Needs attention or Suggestions, so they are hidden there.
    await expect(dialog.locator('.inbox-foot')).toHaveCount(0);

    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 740 });
      const check = await tablist.evaluate((el) => {
        const btns = [...el.querySelectorAll<HTMLElement>('[role="tab"]')];
        const tops = btns.map((b) => Math.round(b.getBoundingClientRect().top));
        const heights = btns.map((b) => Math.round(b.getBoundingClientRect().height));
        const minTop = Math.min(...tops);
        const maxTop = Math.max(...tops);
        return {
          singleRow: maxTop - minTop <= 2,
          overflowX: getComputedStyle(el).overflowX,
          minHeight: Math.min(...heights),
          docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        };
      });
      expect(check.singleRow, `single row at ${width}px`).toBe(true);
      expect(['auto', 'scroll']).toContain(check.overflowX);
      expect(check.docOverflow, `doc overflow at ${width}px`).toBe(false);
      if (width <= 600) {
        expect(check.minHeight, `touch height at ${width}px`).toBeGreaterThanOrEqual(44);
      }
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Keyboard ArrowRight / End / Home move across [Needs attention, Notifications, Suggestions],
    // and footer actions appear ONLY on the Notifications tab.
    await attnTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(notifTab).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.locator('.inbox-foot')).toBeVisible();
    await page.keyboard.press('End');
    await expect(suggTab).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.locator('.inbox-foot')).toHaveCount(0);
    await page.keyboard.press('Home');
    await expect(attnTab).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.locator('.inbox-foot')).toHaveCount(0);

    // Clearing notifications stays on the Notifications tab instead of teleporting to Needs attention.
    await notifTab.click();
    await expect(notifTab).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByRole('button', { name: 'Clear all' })).toBeEnabled();
    page.once('dialog', (d) => void d.accept());
    await dialog.getByRole('button', { name: 'Clear all' }).click();
    await expect(notifTab).toHaveAttribute('aria-selected', 'true');
    await expect(dialog).toContainText('When the team is done, or needs you to decide, it shows up here.');

    // Switch back to Needs attention and confirm localized label ("Project message", never raw "to-user").
    await attnTab.click();
    await expect(attnTab).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.locator('.inbox-foot')).toHaveCount(0);
    const targetItem = dialog.locator('.attention-item.attention-to-user').filter({ hasText: 'Decision needed 4' });
    await expect(targetItem).toBeVisible();
    await expect(targetItem.locator('.attention-kind-pill')).toHaveText('Project message');

    // Clicking the 4th to-user item navigates to #/task/<id>/pending/<seq>, auto-expands past the 3-item preview, and highlights it!
    await targetItem.locator('a.attention-title').click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`#/task/${group.id}/pending/${fourth.seq}$`));
    const highlighted = page.locator(`[id="${group.id}-pending-msg-${fourth.seq}"]`);
    await expect(highlighted).toBeVisible({ timeout: TURN_MS });
    await expect(highlighted).toHaveClass(/project-pending-highlight/);
    await expect(highlighted).toContainText('Decision needed #4');

    // "Show fewer" collapses immediately even while the highlight is still active.
    await page.getByRole('button', { name: 'Show fewer' }).click();
    await expect(highlighted).toHaveCount(0);

    // Re-opening the same to-user item from the inbox while already on the same URL re-expands and re-highlights it,
    // and the item remains visible even after the 4s transient highlight fades.
    await bell(page).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('tab', { name: /Needs attention/ })).toHaveAttribute('aria-selected', 'true');
    await dialog.locator('.attention-item.attention-to-user').filter({ hasText: 'Decision needed 4' }).locator('a.attention-title').click();
    await expect(dialog).toBeHidden();
    await expect(highlighted).toBeVisible({ timeout: TURN_MS });
    await expect(highlighted).toHaveClass(/project-pending-highlight/);
    await expect(highlighted).not.toHaveClass(/project-pending-highlight/, { timeout: 6500 });
    await expect(highlighted).toBeVisible();
  });

  test('pending project working state ledger entries appear in Needs attention and For me to handle with click-to-highlight and in-place approval', async ({
    page,
    relay,
  }) => {
    test.setTimeout(TURN_MS * 3);
    const group = await relay.api<{ id: string }>('/api/groups', { body: { name: 'Ledger Project' } });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Ship static site via GitHub Pages', start: 'manual', review: 'manual' },
    });
    const conv = await relay.api<{ id: string }>('/api/conversations', {
      body: {
        title: 'Deploy worker',
        agents: [{ name: 'Claude', provider: 'claude', role: 'Engineer' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
      },
    });
    await relay.api(`/api/conversations/${conv.id}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });

    await page.goto(`${relay.base}/#/c/${conv.id}`);
    await send(page, 'Deploy exclusively to GitHub Pages via Actions e2e:ledger=decision');
    await finishedReply(page, 'Claude');

    const ledgerRes = await relay.api<{ entries: { id: string; state: string; text: string }[] }>(`/api/groups/${group.id}/task/ledger`);
    expect(ledgerRes.entries).toHaveLength(1);
    const pendingEntry = ledgerRes.entries[0]!;
    expect(pendingEntry.state).toBe('pending');

    // Open Notification Inbox from Home: Needs attention is active first with localized "Ledger pending" pill.
    await page.goto(`${relay.base}/#/`);
    await bell(page).click();
    const dialog = page.getByRole('dialog', { name: 'Notifications' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('tab', { name: /Needs attention/ })).toHaveAttribute('aria-selected', 'true');
    const attnLedger = dialog.locator('.attention-item.attention-ledger-review').filter({ hasText: 'Deploy exclusively to GitHub Pages' });
    await expect(attnLedger).toBeVisible({ timeout: TURN_MS });
    await expect(attnLedger.locator('.attention-kind-pill')).toHaveText('Ledger pending');

    // Clicking the inbox item navigates to #/task/<id>/pending/ledger/<entryId> and highlights it inside For me to handle.
    await attnLedger.locator('a.attention-title').click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`#/task/${group.id}/pending/ledger/${pendingEntry.id}$`));
    const highlighted = page.locator(`[id="${group.id}-pending-ledger-${pendingEntry.id}"]`);
    await expect(highlighted).toBeVisible({ timeout: TURN_MS });
    await expect(highlighted).toHaveClass(/project-pending-highlight/);
    await expect(highlighted).toContainText('Deploy exclusively to GitHub Pages');

    // Approving right inside For me to handle activates the ledger entry and clears it from both For me to handle and Needs attention.
    await highlighted.getByRole('button', { name: 'Approve' }).click();
    await expect(highlighted).toHaveCount(0, { timeout: TURN_MS });
    const afterLedger = await relay.api<{ entries: { id: string; state: string }[] }>(`/api/groups/${group.id}/task/ledger`);
    expect(afterLedger.entries[0]?.state).toBe('active');

    await bell(page).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.attention-item.attention-ledger-review')).toHaveCount(0);
  });

  test('the bell badge sums all three tabs (Needs attention + unread Notifications + Suggestions) with urgency tones, breakdown labels, and lazy suggestion read gating', async ({
    page,
    relay,
  }) => {
    test.setTimeout(TURN_MS * 4);

    // 1. Seed 1 Needs-attention item (pending project ledger entry), 1 unread Notification, and 1 unseen Suggestion.
    const group = await relay.api<{ id: string }>('/api/groups', { body: { name: 'Bell Sum Project' } });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Verify bell badge sums all three inbox tabs', start: 'manual', review: 'manual' },
    });
    const conv = await relay.api<{ id: string }>('/api/conversations', {
      body: {
        title: 'Ledger worker',
        agents: [{ name: 'Claude', provider: 'claude', role: 'Engineer' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
      },
    });
    await relay.api(`/api/conversations/${conv.id}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });

    await recordAlerts(page);
    await setFocused(page, false);
    await page.goto(`${relay.base}/#/c/${conv.id}`);
    await send(page, 'Keep CI green on every PR e2e:ledger=decision');
    await finishedReply(page, 'Claude');
    await settled(relay, conv.id);
    // Settle the task-review hand-back so only the pending ledger entry remains in Needs attention (1 item).
    await relay.api(`/api/conversations/${conv.id}/task-review`, { method: 'POST', body: {} });

    // Trigger 1 suggestion from the answered chat.
    await relay.api('/api/suggestions/settings', { method: 'PUT', body: { enabled: true } });
    await relay.api('/api/suggestions/look', { method: 'POST', body: {} });
    await expect
      .poll(async () => (await relay.api<{ suggestions: { state: string }[] }>('/api/suggestions')).suggestions.length, {
        timeout: TURN_MS,
      })
      .toBe(1);

    await page.goto(`${relay.base}/#/`);
    await setFocused(page, true);

    // Bell sums all 3 tabs: 1 Needs attention + 1 unread Notification + 1 Suggestion = 3, with amber attention tone.
    const badge = bell(page).locator('.inbox-badge');
    await expect(badge).toHaveText('3', { timeout: 15_000 });
    await expect(badge).toHaveAttribute('data-tone', 'attention');
    await expect(bell(page)).toHaveAccessibleName('Notifications (3: 1 needs attention, 1 unread, 1 suggestion)');

    // Verify exact Traditional Chinese breakdown label and zero horizontal overflow at 320px.
    await page.setViewportSize({ width: 320, height: 640 });
    await page.evaluate(() => localStorage.setItem('relay:lang', 'zh-TW'));
    await page.reload();
    const zhMenu = page.getByRole('button', { name: '開啟選單（3：需要你處理 1、未讀通知 1、探索建議 1）' });
    await expect(zhMenu).toBeVisible({ timeout: 15_000 });
    await expect(zhMenu.locator('.menu-dot.warn')).toBeVisible();
    await zhMenu.click();
    const zhBell = page.locator('.sidebar .brand').getByRole('button', { name: /^通知收件匣/ });
    await expect(zhBell).toHaveAccessibleName('通知收件匣（3：需要你處理 1、未讀通知 1、探索建議 1）', { timeout: 15_000 });
    await expect(zhBell.locator('.inbox-badge')).toHaveText('3');
    await expect(zhBell.locator('.inbox-badge')).toHaveAttribute('data-tone', 'attention');
    await zhBell.click();
    const zhDialog = page.getByRole('dialog', { name: '通知收件匣' });
    await expect(zhDialog).toBeVisible();
    const overflow320 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow320).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => localStorage.setItem('relay:lang', 'en'));
    await page.reload();

    // Open inbox -> opens onto Needs attention; tab pills show 1, 1, 1 (sum = 3).
    await bell(page).click();
    const dialog = inbox(page);
    await expect(dialog).toBeVisible();
    const tabs = dialog.getByRole('tab');
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.nth(0).locator('.inbox-tab-count')).toHaveText('1');
    await expect(tabs.nth(1).locator('.inbox-tab-count')).toHaveText('1');
    await expect(tabs.nth(2).locator('.inbox-tab-count')).toHaveText('1');

    // Opening onto Needs attention MUST NOT prematurely mark Suggestions as read.
    const summaryBeforeSuggTab = await relay.api<{ suggestions?: { unread: number }; suggestionsCount?: number }>(
      '/api/notifications/summary',
    );
    expect(summaryBeforeSuggTab.suggestions?.unread).toBe(1);
    expect(summaryBeforeSuggTab.suggestionsCount).toBe(1);

    // Switch to Notifications and Mark all as read -> Notifications tab pill disappears (0 unread) while read item stays in history; bell drops 3 -> 2.
    await tabs.nth(1).click();
    await dialog.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(tabs.nth(1).locator('.inbox-tab-count')).toHaveCount(0);
    await expect(dialog.locator('.inbox-item')).toHaveCount(1);
    await expect(badge).toHaveText('2', { timeout: 15_000 });
    await expect(badge).toHaveAttribute('data-tone', 'attention');
    await expect(bell(page)).toHaveAccessibleName('Notifications (2: 1 needs attention, 1 suggestion)');

    // Mark all as read on Notifications MUST NOT mark unseen suggestions as seen on the server.
    const summaryAfterMarkAll = await relay.api<{ suggestions?: { unread: number }; suggestionsCount?: number }>(
      '/api/notifications/summary',
    );
    expect(summaryAfterMarkAll.suggestions?.unread).toBe(1);
    expect(summaryAfterMarkAll.suggestionsCount).toBe(1);

    // Switch to Suggestions -> now marks the suggestion seen (`suggestions.unread` transitions 1 -> 0), while Suggestions tab pill & bell still count the waiting suggestion.
    await tabs.nth(2).click();
    await expect
      .poll(async () => (await relay.api<{ suggestions?: { unread: number } }>('/api/notifications/summary')).suggestions?.unread ?? 0, {
        timeout: 15_000,
      })
      .toBe(0);
    await expect(tabs.nth(2).locator('.inbox-tab-count')).toHaveText('1');
    await expect(badge).toHaveText('2');

    // Approve the pending ledger entry -> Needs attention drops to 0; only 1 already-seen waiting suggestion remains -> calm `idle` badge showing 1.
    await dialog.getByRole('button', { name: 'Close' }).click();
    const ledger = await relay.api<{ entries: { id: string }[] }>(`/api/groups/${group.id}/task/ledger`);
    await relay.api(`/api/groups/${group.id}/task/ledger/${ledger.entries[0]!.id}`, { method: 'PATCH', body: { state: 'active' } });
    await expect(badge).toHaveText('1', { timeout: 15_000 });
    await expect(badge).toHaveAttribute('data-tone', 'idle');
    await expect(bell(page)).toHaveAccessibleName('Notifications (1 suggestion)');

    // Decline the remaining suggestion -> all 3 tabs empty -> bell badge disappears.
    await bell(page).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('tab', { name: /Suggestions/ })).toHaveAttribute('aria-selected', 'true');
    await dialog.getByRole('button', { name: 'Not interested' }).click();
    await dialog.getByRole('button', { name: 'Mark not interested' }).click();
    await expect(badge).toHaveCount(0, { timeout: 15_000 });
    await expect(bell(page)).toHaveAccessibleName('Notifications');
  });
});
