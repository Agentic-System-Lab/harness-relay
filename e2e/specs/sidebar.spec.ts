import type { Locator, Page } from '@playwright/test';
import { PROVIDERS, type ConversationGroup, type ConversationSummary, type ProviderStatus } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import {
  chooseChatAction,
  openChatActions,
  acceptNextDialog,
  chatId,
  chooseToCreate,
  finishedReply,
  homePage,
  newGroup,
  openCreateMenu,
  openMoreSettings,
  openNewChat,
  openTeamChat,
  rowMenu,
  send,
  settled,
  sidebarRow as row,
  startChat,
  confirmTeam,
} from '../support/app';
import type { RelayServer } from '../support/relay';
import { REPO, REPO_URL } from '../../src/web/star';
import { withClis } from '../support/clis';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

/** The star's yellow (`--star` in styles.css). */
const YELLOW = 'rgb(250, 204, 21)';

/** The group the server keeps the conversation in (null: Chats, in no group). */
const groupOf = async (relay: RelayServer, id: string) =>
  (await relay.api<ConversationSummary[]>('/api/conversations')).find((c) => c.id === id)?.groupId ?? null;

/** From the end of each section's content (its last row or line) to the next section's title, top to bottom. */
const sectionGaps = (page: Page) =>
  page.evaluate(() => {
    const list = document.getElementById('conv-list')!;
    const sections = [...list.querySelectorAll(':scope > [role="group"], :scope > section')];
    const ends = sections.map((section) => {
      const head = section.querySelector('.sidebar-section-head')!.getBoundingClientRect();
      const parts = [...section.querySelectorAll('.sidebar-section-empty, .group-head, .conv-item')];
      return { top: head.top, end: Math.max(head.bottom, ...parts.map((p) => p.getBoundingClientRect().bottom)) };
    });
    return ends.slice(1).map((next, i) => next.top - ends[i].end);
  });

const groupId = async (relay: RelayServer, name: string) =>
  (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === name)!.id;

test.describe('the sidebar', () => {
  test("the lead agent sorts a new conversation into the user's group", async ({ page, relay }) => {
    const group = await newGroup(page, 'Billing');

    await startChat(page, 'The Billing export drops the last row', { autoConfirm: true });
    await finishedReply(page, 'Claude');
    await expect(group.locator('.conv-link', { hasText: 'The Billing export drops the last row' })).toBeVisible();
    await settled(relay, chatId(page));
  });

  test('a question title uses the available header width on desktop, tablet and phone', async ({ page, relay }) => {
    const question = 'https://github.com/Agentic-System-Lab/harness-relay/releases — summarize the latest changes';
    await openTeamChat(page, relay, [{ name: 'Collector', provider: 'claude' }], { permission: 'full' }, 'New chat');
    await send(page, question);
    await finishedReply(page, 'Collector');
    await relay.api(`/api/conversations/${chatId(page)}/schedule`, {
      method: 'PUT',
      body: { text: question, repeat: { kind: 'daily', time: '09:00' }, approvals: 'deny', missed: 'skip', enabled: true },
    });
    await page.reload();
    const title = page.locator('.chat-title');
    for (const width of [1600, 820, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(title).toHaveAccessibleName(question);
      const menu = page.locator('.chat-head .more-button');
      await expect(menu).toBeInViewport({ ratio: 1 });
      const warning = page.locator(width === 1600 ? '.chat-head-badges .danger' : '.head-warning');
      await expect(warning).toBeInViewport({ ratio: 1 });
      const titleBox = (await title.boundingBox())!;
      const warningBox = (await warning.boundingBox())!;
      expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(warningBox.x + 1);
      const hasRoom = await title.evaluate((el) => {
        // WebKit can return the clipped bounds for a text range in an ellipsized button.
        // Measure the first 45 characters with the same font and padding at their natural width.
        const prefix = el.cloneNode(false) as HTMLElement;
        prefix.textContent = el.textContent!.slice(0, 45) + '…';
        prefix.style.cssText = 'position: fixed; width: max-content; max-width: none; visibility: hidden';
        el.after(prefix);
        const pastOldLimit = prefix.offsetWidth <= el.clientWidth;
        prefix.remove();
        return {
          pastOldLimit,
          clipped: el.scrollWidth > el.clientWidth,
          overflow: getComputedStyle(el).textOverflow,
        };
      });
      expect(hasRoom.pastOldLimit).toBe(width !== 390);
      if (width === 1600) expect(hasRoom.clipped).toBe(false);
      if (width === 390) expect(hasRoom.clipped && hasRoom.overflow === 'ellipsis').toBe(true);
      await menu.click();
      await expect(page.locator('.chat-head-actions')).toBeVisible();
      await menu.click();
      const value = new Promise<string>((resolve) =>
        page.once('dialog', (d) => {
          resolve(d.defaultValue());
          void d.dismiss();
        }),
      );
      await title.click();
      expect(await value).toBe(question);
    }
  });

  test('a conversation can be renamed and deleted', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Old title');
    await expect(page.locator('.conv-link', { hasText: 'Old title' })).toBeVisible();

    acceptNextDialog(page, 'New title');
    await page.locator('.chat-title').click();
    await expect(page.locator('.chat-title')).toHaveText('New title');
    await expect(page.locator('.conv-link', { hasText: 'New title' })).toBeVisible();

    const item = page.locator('.conv-item', { hasText: 'New title' });
    // From its ⋯ menu (shown on hover), Delete last, set apart.
    const menu = await rowMenu(page, item);
    await expect(menu).toHaveAccessibleName('More for "New title"');
    await expect(menu.locator('.menu-pop-label')).toHaveText(['Pin', 'Start a new conversation from here', 'Delete conversation']);
    acceptNextDialog(page);
    await menu.getByRole('menuitem', { name: 'Delete conversation' }).click();
    await expect(page.locator('.conv-item', { hasText: 'New title' })).toHaveCount(0);
    // The chat that was open is gone: the home page opens.
    await expect(homePage(page)).toBeVisible();
    await expect.poll(async () => (await relay.api<{ id: string }[]>('/api/conversations')).some((c) => c.id === id)).toBe(false);
  });

  test("the ▾ beside New chat, and the home page's, offer New project, New automation and New group, each with a line on what it is for; Search has the row under them; New group opens its box, and New automation its page", async ({
    page,
  }) => {
    const sidebar = page.getByRole('complementary');
    const newChat = sidebar.getByRole('button', { name: 'New chat', exact: true });
    const more = sidebar.getByRole('button', { name: 'More to create', exact: true });
    // One row: New chat, the main action, and the ▾ at its right, narrow, the same height.
    const [c, m] = [(await newChat.boundingBox())!, (await more.boundingBox())!];
    expect(c.x + c.width).toBeLessThanOrEqual(m.x + 0.5);
    expect(m.width).toBeLessThan(c.width / 3);
    expect(Math.abs(c.y - m.y)).toBeLessThan(1);
    expect(Math.abs(c.height - m.height)).toBeLessThan(1);
    await expect(more).toHaveAttribute('aria-haspopup', 'menu');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    // Under them, Search and Ask lead share one row.
    const actions = page.locator('.sidebar-actions');
    await expect(actions.getByRole('button')).toHaveText(['Search', 'Ask lead']);

    // Three items, each with its line on what it is for; the first focused, the arrows move, Escape closes it
    // and gives the focus back to the ▾.
    const menu = await openCreateMenu(page);
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(menu).toHaveAccessibleName('More to create');
    await expect(menu.locator('.menu-pop-label')).toHaveText(['New meeting notes', 'New project', 'New automation', 'New group']);
    await expect(menu.locator('.menu-pop-hint')).toHaveCount(4);
    const items = menu.getByRole('menuitem');
    await expect(items.nth(0)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();

    // The home page has the same ▾ beside its main link; its New group opens the sidebar's name field, the
    // sidebar shown again if it was collapsed.
    await sidebar.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(actions).not.toBeInViewport();
    await page.locator('.home-actions').getByRole('button', { name: 'More to create', exact: true }).click();
    await expect(menu.locator('.menu-pop-label')).toHaveText(['New meeting notes', 'New project', 'New automation', 'New group']);
    await menu.getByRole('menuitem', { name: /^New group/ }).click();
    const name = page.getByRole('textbox', { name: 'Group name' });
    await expect(name).toBeInViewport();
    await expect(name).toBeFocused();
    await name.press('Escape');

    // New group from the sidebar's ▾: its name field replaces the entire New chat row (same height, so
    // Search below stays in place); Escape gives New chat back and returns focus to ▾.
    const rowBox = (await sidebar.locator('.new-row').boundingBox())!;
    const searchBoxBefore = (await actions.boundingBox())!;
    await chooseToCreate(page, 'New group');
    await expect(name).toBeFocused();
    await expect(sidebar.locator('.new-row')).toHaveCount(0);
    await expect(actions).toBeVisible();
    const fieldBox = (await sidebar.locator('.sidebar-new-group .sidebar-field').boundingBox())!;
    const searchBoxAfter = (await actions.boundingBox())!;
    expect(Math.abs(fieldBox.y - rowBox.y)).toBeLessThan(1.5);
    expect(Math.abs(fieldBox.height - rowBox.height)).toBeLessThan(1.5);
    expect(Math.abs(fieldBox.width - rowBox.width)).toBeLessThan(1.5);
    expect(Math.abs(searchBoxAfter.y - searchBoxBefore.y)).toBeLessThan(1.5);
    await name.press('Escape');
    await expect(sidebar.locator('.new-row')).toBeVisible();
    await expect(more).toBeFocused();
    await expect(actions).toBeVisible();

    // Search opens a modal dialog with the search input focused; Escape closes it and returns focus (opened from keyboard).
    const searchButton = actions.getByRole('button', { name: 'Search' });
    await searchButton.focus();
    await page.keyboard.press('Enter');
    const searchDialog = page.getByRole('dialog', { name: 'Search conversations' });
    await expect(searchDialog).toBeVisible();
    await expect(searchDialog.getByLabel('Search conversations')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(searchDialog).toHaveCount(0);
    await expect(searchButton).toBeFocused();

    // New automation: its page.
    await chooseToCreate(page, 'New automation');
    await expect(page).toHaveURL(/#\/schedule$/);
    await expect(page.getByRole('heading', { name: 'New automation', exact: true })).toBeVisible();
  });

  test('search finds a conversation by what an agent wrote in it', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Codex', provider: 'codex' }], {}, 'About pelicans');
    await send(page, 'Tell me about pelicans');
    await finishedReply(page, 'Codex');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Something else');

    await page.getByRole('button', { name: 'Search' }).click();
    const dialog = page.getByRole('dialog', { name: 'Search conversations' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Search conversations').fill('Hello from Codex');
    const hit = dialog.locator('.search-hit');
    await expect(hit).toHaveCount(1);
    await expect(hit).toContainText('About pelicans');
    await expect(dialog.getByText('1 conversation matches')).toBeVisible();
    await hit.locator('.conv-link').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.chat-title')).toHaveText('About pelicans');
  });

  test('search modal auto-lists threads in progress, needing your reply, and with new replies in separate sections', async ({
    page,
    relay,
  }) => {
    // 1. An idle, already-seen conversation: opening Search shows the empty quick-switch hint.
    const idleId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Idle chat');
    await send(page, 'Done already');
    await finishedReply(page, 'Claude');
    await page.getByRole('button', { name: 'Search' }).click();
    const emptyDialog = page.getByRole('dialog', { name: 'Search conversations' });
    await expect(emptyDialog.locator('.search-dialog-empty')).toBeVisible();
    await expect(emptyDialog.locator('.search-thread-section')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(emptyDialog).toHaveCount(0);

    // 2. A conversation waiting for the user's answer (Needs your reply).
    const askId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Needs reply chat');
    await send(page, 'Ask me e2e:ask');
    await finishedReply(page, 'Claude');
    await expect(row(page, page, 'Needs reply chat').locator('.conv-status.answer')).toBeVisible();

    // 3. A conversation that finishes deterministically while we are on Idle chat (New replies / unread).
    const unreadId = await openTeamChat(page, relay, [{ name: 'Codex', provider: 'codex' }], {}, 'New reply chat');
    await row(page, page, 'Idle chat').locator('.conv-link').click();
    await expect(page.locator('.chat-title')).toHaveText('Idle chat');
    await relay.api(`/api/conversations/${unreadId}/messages`, { method: 'POST', body: { text: 'Reply while away' } });
    await expect(row(page, page, 'New reply chat').locator('.conv-status.unread')).toBeVisible();

    // 4. A conversation currently in progress (In progress / running); stopped explicitly after assertions.
    const runId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Running chat');
    await send(page, 'Keep working e2e:slow=30');
    // Wait for the sidebar to reflect the new run before clicking another row.
    await expect(row(page, page, 'Running chat').locator('.conv-status.running')).toBeVisible();
    await row(page, page, 'Idle chat').locator('.conv-link').click();
    await expect(page.locator('.chat-title')).toHaveText('Idle chat');
    await expect(row(page, page, 'Running chat').locator('.conv-status.running')).toBeVisible();

    // Open the Search modal: all three sections are auto-listed in order before typing.
    await page.getByRole('button', { name: 'Search' }).click();
    const dialog = page.getByRole('dialog', { name: 'Search conversations' });
    await expect(dialog).toBeVisible();
    const input = dialog.getByLabel('Search conversations');
    await expect(input).toBeFocused();

    const sections = dialog.locator('.search-thread-section');
    await expect(sections).toHaveCount(3);
    await expect(sections.nth(0)).toHaveAttribute('data-section', 'running');
    await expect(sections.nth(0).locator('h3')).toHaveText('In progress');
    await expect(sections.nth(0)).toContainText('Running chat');

    await expect(sections.nth(1)).toHaveAttribute('data-section', 'needsReply');
    await expect(sections.nth(1).locator('h3')).toHaveText('Needs your reply');
    await expect(sections.nth(1)).toContainText('Needs reply chat');

    await expect(sections.nth(2)).toHaveAttribute('data-section', 'unread');
    await expect(sections.nth(2).locator('h3')).toHaveText('New replies');
    await expect(sections.nth(2)).toContainText('New reply chat');

    // Idle chat is already seen, so it is not listed in the quick-switch overview.
    await expect(dialog).not.toContainText('Idle chat');

    // Keyboard navigation between the search box and quick-switch rows (ArrowDown/ArrowUp/End/Home).
    await input.press('ArrowDown');
    await expect(sections.nth(0).locator('.conv-link').first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(sections.nth(1).locator('.conv-link').first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(sections.nth(2).locator('.conv-link').first()).toBeFocused();
    await page.keyboard.press('Home');
    await expect(sections.nth(0).locator('.conv-link').first()).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(input).toBeFocused();

    // Typing replaces the quick-switch sections with search matches; stale results ignore Enter until updated;
    // Clear restores the three sections.
    await input.fill('Done already');
    await expect(dialog.locator('.search-results:not([data-stale]) .search-hit')).toContainText('Idle chat');
    await expect(dialog.locator('.search-thread-section')).toHaveCount(0);
    // Changing the query marks previous results stale immediately so Enter won't open the old hit.
    await input.fill('nonexistent-query-xyz');
    await input.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(page.locator('.chat-title')).toHaveText('Idle chat');
    await dialog.getByRole('button', { name: 'Clear search' }).click();
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
    await expect(dialog.locator('.search-thread-section')).toHaveCount(3);

    // No horizontal overflow at desktop, wide tablet, tablet, or narrow mobile widths.
    for (const width of [1280, 1024, 768, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await dialog.evaluate((el) => ({
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        dialog: el.scrollWidth - el.clientWidth,
      }));
      expect(overflow, `${width}px`).toEqual({ page: 0, dialog: 0 });
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Clicking a running thread switches directly to it, closes the modal, and does not bounce focus back to Search.
    await sections.nth(0).locator('.conv-link', { hasText: 'Running chat' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.chat-title')).toHaveText('Running chat');
    await expect(page.locator('.sidebar-actions').getByRole('button', { name: 'Search' })).not.toBeFocused();

    // Enter on a fresh search result opens that conversation cleanly.
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Search conversations').fill('Done already');
    await expect(dialog.locator('.search-results:not([data-stale]) .search-hit')).toContainText('Idle chat');
    await dialog.getByLabel('Search conversations').press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.chat-title')).toHaveText('Idle chat');

    // Stop the long-running chat so cleanup finishes quickly.
    await relay.api(`/api/conversations/${runId}/stop`, { method: 'POST', body: {} });
    await settled(relay, idleId);
    await settled(relay, askId);
    await settled(relay, unreadId);
    await settled(relay, runId);
  });

  test('a conversation started in the UI is named by its first question: New chat asks for no title', async ({ page }) => {
    await openNewChat(page);
    await openMoreSettings(page);
    await expect(page.getByRole('textbox', { name: /title/i })).toHaveCount(0);
    await startChat(page, 'Plan the spring offsite');
    await confirmTeam(page);
    await finishedReply(page, 'Claude');
    await expect(page.locator('.chat-title')).toHaveText('Plan the spring offsite');
    await expect(page.locator('.conv-link', { hasText: 'Plan the spring offsite' })).toBeVisible();
  });

  test("while its agents reply, a conversation's row shows the app's loader in its state dot's place, and none once they are done", async ({
    page,
    relay,
  }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Busy chat');
    await send(page, 'Take your time e2e:slow=3');
    const dot = row(page, page, 'Busy chat').locator('.status-dot.running');
    // The Logo turning, 12px, centred on the dot's 8px place: the title beside it stays where a dot leaves it.
    await expect(dot.locator('.logo-spinner .logo-dot')).toHaveCount(3);
    const place = await dot.evaluate((d) => {
      const box = d.getBoundingClientRect();
      const spin = d.querySelector('.logo-spinner')!.getBoundingClientRect();
      return {
        width: box.width,
        size: spin.width,
        dx: spin.left + spin.width / 2 - (box.left + box.width / 2),
        dy: spin.top + spin.height / 2 - (box.top + box.height / 2),
      };
    });
    expect(place.width).toBeCloseTo(8, 0);
    expect(place.size).toBeCloseTo(12, 0);
    expect(Math.abs(place.dx)).toBeLessThan(0.5);
    expect(Math.abs(place.dy)).toBeLessThan(0.5);
    await finishedReply(page, 'Claude');
    await expect(dot).toHaveCount(0);
  });

  test('a conversation dragged into a group is kept there, and dragged out goes back to Chats; an empty group takes one line, and where a chat can go lights up while it is dragged', async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Invoice totals');
    const billing = await newGroup(page, 'Billing');
    const other = page.getByRole('region', { name: 'Chats', exact: true });
    const billingId = await groupId(relay, 'Billing');
    // Empty: one line, its name then "No chats yet", and no box to drag into.
    const empty = async () => {
      await expect(billing.locator('.group-head')).toContainText('No chats yet');
      await expect(billing.locator(':scope > :not(.group-head)')).toHaveCount(0);
      await expect(billing).not.toContainText('Drag conversations here');
    };
    await empty();
    // Under Groups; its ⋯ renames it, makes it a project or deletes it.
    const groupsSection = page.getByRole('group', { name: 'Groups', exact: true });
    await expect(groupsSection.getByRole('region', { name: 'Billing', exact: true })).toBeVisible();
    const menu = await rowMenu(page, billing);
    await expect(menu.locator('.menu-pop-label')).toHaveText([
      'Pin',
      'Open group office',
      'Rename group',
      'Make it a project',
      'Delete group',
    ]);
    await page.keyboard.press('Escape');

    /**
     * Holds a row with the mouse and drags it onto `target`'s head. A drag's first move only enters it, and the
     * browser goes on telling the page it is over it while it stays there: here a few small moves do.
     */
    const dragOver = async (from: Locator, target: Locator) => {
      await from.hover();
      await page.mouse.down();
      await target.hover({ position: { x: 12, y: 12 } });
      const box = (await target.boundingBox())!;
      for (const dx of [1, 2, 3]) await page.mouse.move(box.x + 12 + dx, box.y + 12);
    };
    // While it is dragged, every section is outlined as where it can go, and the one under it says what
    // dropping does.
    await dragOver(row(page, other, 'Invoice totals'), billing);
    await expect(billing).toHaveClass(/\bdrop-over\b/);
    await expect(other).toHaveClass(/\bdrop-target\b/);
    await expect(other).not.toHaveClass(/\bdrop-over\b/);
    await expect(billing.locator('.group-head')).toContainText('Drop to move it here');
    await page.mouse.up();
    await expect(row(page, billing, 'Invoice totals')).toBeVisible();
    await expect(billing.locator('.group-count')).toHaveText('1');
    await expect(page.locator('.drop-target')).toHaveCount(0);
    // Chats (the chats in no group) has nothing left, and says so in a line.
    await expect(other).toContainText('Every chat is in a project or a group.');
    await expect.poll(() => groupOf(relay, id)).toBe(billingId);
    // Kept by the server: still there after a reload.
    await page.reload();
    await expect(row(page, billing, 'Invoice totals')).toBeVisible();

    // Dragged out: Chats lights up too, and takes it.
    await dragOver(row(page, billing, 'Invoice totals'), other);
    await expect(other).toHaveClass(/\bdrop-over\b/);
    await expect(other).toContainText('Drop to move it here');
    await page.mouse.up();
    await expect(row(page, other, 'Invoice totals')).toBeVisible();
    await empty();
    await expect.poll(() => groupOf(relay, id)).toBeNull();
  });

  test("a branched conversation's family moves between groups as one", async ({ page, relay }) => {
    const trunk = await openTeamChat(page, relay, [{ name: 'Codex', provider: 'codex' }], {}, 'Trunk');
    await send(page, 'Start here');
    await finishedReply(page, 'Codex');
    await settled(relay, trunk);
    const source = page.locator('.conv-item').filter({ has: page.getByRole('link', { name: /Trunk/ }) });
    await (await rowMenu(page, source)).getByRole('menuitem', { name: 'Start a new conversation from here' }).click();
    const branching = page.getByRole('dialog', { name: 'Start a new conversation from this reply' });
    await branching.getByRole('radio', { name: /Branch off here/ }).check();
    await branching.getByRole('button', { name: 'Create conversation' }).click();
    await expect.poll(() => chatId(page)).not.toBe(trunk);
    const branch = chatId(page);
    const billing = await newGroup(page, 'Billing');
    const other = page.getByRole('region', { name: 'Chats', exact: true });
    const billingId = await groupId(relay, 'Billing');
    const groups = () => Promise.all([groupOf(relay, trunk), groupOf(relay, branch)]);

    // Dragging the branch takes the conversation it came from along, the branch still under it.
    await row(page, other, 'Branch · Trunk').dragTo(billing);
    await expect(billing.locator('.conv-item')).toHaveCount(2);
    await expect(row(page, billing.locator('.conv-children'), 'Branch · Trunk')).toBeVisible();
    await expect(other).toContainText('Every chat is in a project or a group.');
    await expect.poll(groups).toEqual([billingId, billingId]);

    // Moved out from the original's ⋯ → Move to…, which says the family goes along: a list of where it can
    // go, Back first and its group ticked; Chats takes its branch along.
    const menu = await rowMenu(page, row(page, billing, 'Trunk'));
    const moveTo = menu.getByRole('menuitem', { name: /^Move to…/ });
    await expect(moveTo).toContainText('The 2 chats branched with it move together.');
    await moveTo.click();
    await expect(menu).toHaveAccessibleName('Move to…');
    await expect(menu.locator('.menu-pop-label')).toHaveText(['Back', 'Billing', 'Chats']);
    await expect(menu.getByRole('menuitem', { name: 'Back', exact: true })).toBeFocused();
    await expect(menu.getByRole('menuitem', { name: 'Billing It is here now', exact: true })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Chats', exact: true }).click();
    await expect(menu).toHaveCount(0);
    await expect(other.locator('.conv-item')).toHaveCount(2);
    await expect(billing.locator('.group-head')).toContainText('No chats yet');
    await expect.poll(groups).toEqual([null, null]);
  });

  test("the pin in a conversation's top-left corner shows on hover, lists it under Pinned above the groups, the one pinned last first, and unpins it", async ({
    browserName,
    page,
    relay,
  }) => {
    test.setTimeout(90_000);
    // macOS WebKit uses Option+Tab to include buttons in keyboard navigation.
    const tabToButton = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
    const older = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Older chat');
    const newer = await openTeamChat(page, relay, [{ name: 'Codex', provider: 'codex' }], {}, 'Newer chat');
    const billing = await newGroup(page, 'Billing');
    const other = page.getByRole('region', { name: 'Chats', exact: true });
    const pinnedRegion = page.getByRole('region', { name: 'Pinned', exact: true });
    /** Pinned with nothing in it: still there, saying how to pin one. */
    const nothingPinned = async () => {
      await expect(pinnedRegion.locator('.conv-item')).toHaveCount(0);
      await expect(pinnedRegion.locator('.sidebar-section-empty')).toHaveText(
        'No pinned items yet. Choose Pin in a chat, group or project’s menu.',
      );
    };
    const pinnedAt = async (id: string) =>
      (await relay.api<ConversationSummary[]>('/api/conversations')).find((c) => c.id === id)?.pinnedAt;
    const pin = (scope: Locator, title: string) => row(page, scope, title).locator('.conv-pin');
    const headPin = page.locator('.chat-head').getByRole('button', { name: 'Pin', exact: true });
    const headUnpin = page.locator('.chat-head').getByRole('button', { name: 'Unpin', exact: true });
    await nothingPinned();
    const more = page.locator('.chat-head').getByRole('button', { name: 'More', exact: true });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(headPin).toBeHidden();
    await more.focus();
    await page.keyboard.press('Enter');
    const actions = page.locator('.chat-head-actions');
    await expect(actions.getByRole('button')).toHaveText([
      'Pin',
      'Auto-read new replies',
      'Live streaming speech',
      'Share',
      'Files',
      'Automation',
      'Team settings',
      'Office',
      'Preview',
      'Meeting',
      'Computer',
      'Delete conversation',
    ]);
    await page.keyboard.press(tabToButton);
    await expect(headPin).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(actions).toBeHidden();
    await expect(more).toBeFocused();
    await more.click();
    await page.locator('.messages').click({ position: { x: 5, y: 5 } });
    await expect(actions).toBeHidden();

    // Hidden until the pointer is on the conversation; then its middle on the row's top-left corner.
    await page.mouse.move(0, 0);
    await expect(pin(other, 'Older chat')).toHaveCSS('opacity', '0');
    await row(page, other, 'Older chat').hover();
    await expect(pin(other, 'Older chat')).toHaveCSS('opacity', '1');
    const [box, item, title, icon] = await Promise.all([
      pin(other, 'Older chat').boundingBox(),
      row(page, other, 'Older chat').boundingBox(),
      row(page, other, 'Older chat').locator('.conv-title-text').boundingBox(),
      pin(other, 'Older chat').locator('svg').boundingBox(),
    ]);
    expect(Math.abs(box!.x + box!.width / 2 - item!.x)).toBeLessThanOrEqual(6);
    expect(Math.abs(box!.y + box!.height / 2 - item!.y)).toBeLessThanOrEqual(6);
    // Clear of the title, and its icon in the middle of the circle (a button's own padding would push it right).
    expect(box!.x + box!.width).toBeLessThanOrEqual(title!.x + 0.5);
    expect(Math.abs(icon!.x + icon!.width / 2 - (box!.x + box!.width / 2))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(icon!.y + icon!.height / 2 - (box!.y + box!.height / 2))).toBeLessThanOrEqual(0.5);
    // Tilted, in the muted outline, until it is pinned.
    await expect(pin(other, 'Older chat').locator('g')).toHaveAttribute('transform', /rotate\(-45/);
    await expect(pin(other, 'Older chat').locator('svg')).toHaveCSS('fill', 'none');

    await pin(other, 'Older chat').click();
    await expect(row(page, pinnedRegion, 'Older chat')).toBeVisible();
    // Still in its group, its pin shown (filled) without the pointer on it.
    await page.mouse.move(0, 0);
    await expect(row(page, other, 'Older chat')).toBeVisible();
    await expect(pin(other, 'Older chat')).toHaveCSS('opacity', '1');
    await expect(pin(other, 'Older chat')).toHaveAttribute('aria-label', 'Unpin "Older chat"');
    // Upright and yellow once pinned.
    await expect(pin(other, 'Older chat').locator('g')).not.toHaveAttribute('transform', /rotate/);
    await expect(pin(other, 'Older chat').locator('svg')).toHaveCSS('fill', YELLOW);
    await expect.poll(() => pinnedAt(older)).toBeGreaterThan(0);
    // Pinned above the groups.
    const [pinnedBox, billingBox] = await Promise.all([pinnedRegion.boundingBox(), billing.boundingBox()]);
    expect(pinnedBox!.y).toBeLessThan(billingBox!.y);

    // From the keyboard: Tab from the conversation reaches its pin, which shows, and Enter pins it. The one
    // pinned last comes first, whatever was active last; kept by the server.
    await page.mouse.move(0, 0);
    await row(page, other, 'Newer chat').locator('.conv-link').focus();
    await page.keyboard.press(tabToButton);
    await expect(pin(other, 'Newer chat')).toBeFocused();
    await expect(pin(other, 'Newer chat')).toHaveCSS('opacity', '1');
    await page.keyboard.press('Enter');
    await expect(pinnedRegion.locator('.conv-title-text')).toHaveText(['Newer chat', 'Older chat']);
    await expect.poll(() => pinnedAt(newer)).toBeGreaterThan(0);
    await openChatActions(page);
    await expect(headUnpin).toBeVisible();
    // A pinned row's Move to… ticks its family's group: moved to Billing elsewhere, then back from Pinned.
    await relay.api(`/api/conversations/${older}/group`, { method: 'PUT', body: { groupId: await groupId(relay, 'Billing') } });
    await page.reload();
    await expect(pinnedRegion.locator('.conv-title-text')).toHaveText(['Newer chat', 'Older chat']);
    expect(await pinnedAt(newer)).toBeGreaterThan((await pinnedAt(older))!);
    await expect(row(page, billing, 'Older chat')).toBeVisible();
    // Pinned's last row is as far from Projects' title as Billing's last row from Chats' title.
    const [afterPinned, , afterGroups] = await sectionGaps(page);
    expect(Math.abs(afterPinned - afterGroups)).toBeLessThanOrEqual(0.5);
    const menu = await rowMenu(page, row(page, pinnedRegion, 'Older chat'));
    // Its menu's first item unpins it.
    await expect(menu.locator('.menu-pop-label').first()).toHaveText('Unpin');
    await menu.getByRole('menuitem', { name: 'Move to…', exact: true }).click();
    await expect(menu.getByRole('menuitem', { name: 'Billing It is here now', exact: true })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Chats', exact: true }).click();
    await expect(row(page, other, 'Older chat')).toBeVisible();
    await expect.poll(() => groupOf(relay, older)).toBeNull();
    await expect(row(page, pinnedRegion, 'Older chat')).toBeVisible();

    // Its head is a section's, as Chats' is: the same small title in the same place, its first row as far below
    // it, nothing to fold it with and no count; above Projects. Always open, also in a browser that kept it
    // folded before (`relay:collapsedGroups`).
    const pinnedTitle = pinnedRegion.locator('.sidebar-section-title');
    const chatsTitle = other.locator('.sidebar-section-title');
    await expect(pinnedTitle).toHaveText('Pinned');
    await expect(pinnedRegion.locator('.sidebar-section-head').getByRole('button')).toHaveCount(0);
    await expect(pinnedRegion.locator('.group-head, .group-chevron, .group-count')).toHaveCount(0);
    for (const property of ['font-size', 'font-weight', 'color'])
      await expect(pinnedTitle).toHaveCSS(property, await chatsTitle.evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), property));
    const [pinnedHead, chatsHead, pinnedText, chatsText, pinnedFirst, chatsFirst, projects] = await Promise.all([
      pinnedRegion.locator('.sidebar-section-head').boundingBox(),
      other.locator('.sidebar-section-head').boundingBox(),
      pinnedTitle.boundingBox(),
      chatsTitle.boundingBox(),
      pinnedRegion.locator('.conv-item').first().boundingBox(),
      other.locator('.conv-item').first().boundingBox(),
      page.getByRole('group', { name: 'Projects', exact: true }).boundingBox(),
    ]);
    expect(Math.abs(pinnedText!.x - chatsText!.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(pinnedHead!.height - chatsHead!.height)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(pinnedFirst!.x - chatsFirst!.x)).toBeLessThanOrEqual(0.5);
    expect(
      Math.abs(pinnedFirst!.y - (pinnedHead!.y + pinnedHead!.height) - (chatsFirst!.y - (chatsHead!.y + chatsHead!.height))),
    ).toBeLessThanOrEqual(0.5);
    expect(pinnedHead!.y + pinnedHead!.height).toBeLessThanOrEqual(projects!.y);
    await page.evaluate(() => localStorage.setItem('relay:collapsedGroups', JSON.stringify(['pinned'])));
    await page.reload();
    await expect(pinnedRegion.locator('.conv-title-text')).toHaveText(['Newer chat', 'Older chat']);

    // A pin that fails says so, and the conversation stays as it was.
    await page.route('**/api/conversations/*/pin', (route) => route.fulfill({ status: 500, json: { error: 'disk full' } }));
    const said = new Promise<string>((done) => page.once('dialog', (d) => void d.accept().then(() => done(d.message()))));
    await chooseChatAction(page, 'Unpin');
    expect(await said).toBe('Could not change the pin: disk full');
    await expect(pinnedRegion.locator('.conv-title-text')).toHaveText(['Newer chat', 'Older chat']);
    await openChatActions(page);
    await expect(headUnpin).toBeVisible();
    await page.unroute('**/api/conversations/*/pin');

    // Unpinned from the Pinned section, or from its group.
    await pinnedRegion.getByRole('button', { name: 'Unpin "Older chat"' }).click();
    await expect(pinnedRegion.locator('.conv-title-text')).toHaveText(['Newer chat']);
    await expect.poll(() => pinnedAt(older)).toBeUndefined();
    await row(page, other, 'Newer chat').hover();
    await other.getByRole('button', { name: 'Unpin "Newer chat"' }).click();
    await nothingPinned();
    await expect.poll(() => pinnedAt(newer)).toBeUndefined();
    await expect(other.locator('.conv-item')).toHaveCount(2);

    await relay.api(`/api/conversations/${newer}/schedule`, {
      method: 'PUT',
      body: { text: 'Daily check', repeat: { kind: 'daily', time: '08:00' }, approvals: 'deny', missed: 'skip', enabled: true },
    });
    await page.setViewportSize({ width: 911, height: 800 });
    await expect(page.locator('.schedule-badge')).toBeVisible();
    await openChatActions(page);
    await expect(actions.getByRole('button', { name: 'Preview', exact: true })).toBeInViewport({ ratio: 1 });
    const chatTitle = page.locator('.chat-title');
    expect(await chatTitle.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    // While the header's pin is being saved, neither entry point can send a conflicting write.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      `**/api/conversations/${newer}/pin`,
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await headPin.click();
      await expect(actions).toBeHidden();
      await openChatActions(page);
      await expect(pinnedRegion.locator('.conv-title-text')).toHaveText(['Newer chat']);
      await expect(headUnpin).toBeDisabled();
      await expect(pin(other, 'Newer chat')).toBeDisabled();
      await expect(pin(pinnedRegion, 'Newer chat')).toBeDisabled();
      await expect(pin(other, 'Older chat')).toBeEnabled();
    } finally {
      release();
    }
    await expect.poll(() => pinnedAt(newer)).toBeGreaterThan(0);
    await chooseChatAction(page, 'Unpin');
    await nothingPinned();
    await expect.poll(() => pinnedAt(newer)).toBeUndefined();

    // A pinned conversation deleted leaves Pinned too.
    await row(page, other, 'Older chat').hover();
    await pin(other, 'Older chat').click();
    await expect(pinnedRegion.locator('.conv-title-text')).toHaveText(['Older chat']);
    const pinnedMenu = await rowMenu(page, row(page, pinnedRegion, 'Older chat'));
    acceptNextDialog(page);
    await pinnedMenu.getByRole('menuitem', { name: 'Delete conversation' }).click();
    await nothingPinned();
    await expect(row(page, other, 'Older chat')).toHaveCount(0);
  });

  test('with nothing yet, the sidebar shows its four sections, Pinned, Projects, Groups and Chats, each with a line on what it holds and how to start', async ({
    page,
  }) => {
    const list = page.getByRole('navigation', { name: 'Conversations' });
    const sections = list.locator(':scope > [role="group"], :scope > section');
    await expect(sections).toHaveCount(4);
    await expect(sections.nth(0)).toHaveAccessibleName('Pinned');
    await expect(sections.nth(1)).toHaveAccessibleName('Projects');
    await expect(sections.nth(2)).toHaveAccessibleName('Groups');
    await expect(sections.nth(3)).toHaveAccessibleName('Chats');
    await expect(sections.nth(0)).toContainText('No pinned items yet. Choose Pin in a chat, group or project’s menu.');
    await expect(sections.nth(1)).toContainText('No projects yet. Choose New project in the menu beside New chat.');
    await expect(sections.nth(2)).toContainText('No groups yet. Choose New group in the menu beside New chat.');
    await expect(sections.nth(3)).toContainText('No chats yet. Start one with New chat above.');
    // Each line as far from the next section's title.
    const gaps = await sectionGaps(page);
    expect(gaps).toHaveLength(3);
    for (const gap of gaps) expect(Math.abs(gap - gaps[0])).toBeLessThanOrEqual(0.5);
    // Nothing to act on in their heads: what they hold is made from the ▾, and with no chats, Groups has no ⋯
    // (the lead member's suggestions) yet.
    for (const section of await sections.all()) {
      await expect(section.getByRole('button')).toHaveCount(0);
      await expect(section.getByRole('link')).toHaveCount(0);
    }
    await page.getByRole('complementary').getByRole('button', { name: 'New chat' }).click();
    await expect(page).toHaveURL(/#\/new$/);
  });

  test("every CLI's dot, Add a member and the count fit on one line, the chevron ending at the report icon's edge, Open on another device's under it", async ({
    page,
  }) => {
    // Every CLI installed and ready, the widest the line gets ("11/11 ready"), whichever fakes are
    // written yet: the server's answer is changed on the way to the page.
    await page.route('**/api/providers*', async (route) => {
      const res = await route.fetch();
      const list = (await res.json()) as ProviderStatus[];
      await route.fulfill({ response: res, json: list.map((p) => ({ ...p, installed: true, auth: { ...p.auth, loggedIn: true } })) });
    });
    await page.reload();
    const health = page.locator('.provider-health');
    await expect(health.locator('a.health')).toHaveCount(PROVIDERS.length);
    const toggle = health.locator('.health-toggle');
    await expect(toggle).toHaveText(`${PROVIDERS.length}/${PROVIDERS.length} ready`);
    // After the dots, Add a member: Settings' list of members, with those that can still be added.
    const add = health.getByRole('link', { name: 'Add a member' });
    await expect(add).toHaveAttribute('href', '#/settings/overview');

    // Where each drawn line ends: an icon's paths, plus half their stroke (1 of the icon's 24 units).
    const measure = () =>
      page.evaluate(() => {
        const row = document.querySelector('.provider-health') as HTMLElement;
        const end = (svg: Element) =>
          Math.max(...[...svg.querySelectorAll('path')].map((p) => p.getBoundingClientRect().right)) +
          svg.getBoundingClientRect().width / 24;
        const settings = document.querySelector('.settings-link') as HTMLElement;
        return {
          overflow: row.scrollWidth - row.clientWidth,
          chevron: end(document.querySelector('.health-toggle svg')!),
          phoneChevron: end(document.querySelector('.sidebar-bottom .phone-link > svg:last-child')!),
          reportIcon: end(document.querySelector('.report-button svg')!),
          firstDot: document.querySelector('.provider-health .health i')!.getBoundingClientRect().left,
          settingsText: settings.getBoundingClientRect().left + parseFloat(getComputedStyle(settings).paddingLeft),
        };
      });

    // The dots alone: one line, nothing cut off; the first dot under Settings' ⚙, the chevron's tip
    // at the right edge of the report icon under it.
    const layout = (selector: string) =>
      page.locator(selector).evaluate((el) => ({
        icon: el.querySelector('svg')!.getBoundingClientRect().left,
        text: el.querySelector('span')!.getBoundingClientRect().left,
        height: el.getBoundingClientRect().height,
      }));
    expect(await layout('.sidebar-bottom .phone-link')).toEqual(await layout('.sidebar-bottom .settings-link'));
    const dots = await measure();
    expect(dots.overflow).toBe(0);
    expect(Math.abs(dots.firstDot - dots.settingsText)).toBeLessThan(0.5);
    expect(Math.abs(dots.chevron - dots.reportIcon)).toBeLessThan(0.5);
    // Open on another device's chevron right under it.
    expect(Math.abs(dots.phoneChevron - dots.chevron)).toBeLessThan(0.5);

    // With the names, the chevron turned down still ends there (once it has turned).
    await toggle.click();
    await expect(health.locator('a[href="#/settings/antigravity"]')).toContainText('Google Antigravity');
    await expect.poll(async () => Math.abs((await measure()).chevron - dots.reportIcon)).toBeLessThan(0.5);
    expect((await measure()).overflow).toBe(0);
    // Beside the names (or on the toggle's row when the names fill the previous line), the ＋ is centred on its line.
    const centre = (el: Locator) =>
      el.evaluate((node) => {
        const r = node.getBoundingClientRect();
        return r.top + r.height / 2;
      });
    const addCentre = await centre(page.locator('.provider-health .health-add'));
    const nameCentre = await centre(page.locator('.provider-health a.health .health-name').last());
    const toggleCentre = await centre(toggle);
    const peerCentre = Math.abs(addCentre - nameCentre) <= 10 ? nameCentre : toggleCentre;
    expect(Math.abs(addCentre - peerCentre)).toBeLessThanOrEqual(1);
    await add.click();
    await expect(page).toHaveURL(/#\/settings\/overview$/);
    await expect(page.getByRole('region', { name: 'Available members' })).toBeVisible();
    await expect(page.getByRole('button', { name: '＋ Add a member' })).toHaveAttribute('aria-expanded', 'true');
    // Settings asks again for every CLI (`?refresh=1`) as it opens, through the route above: where that is
    // slow (Windows), it is still on its way when the test ends and its server stops, and route.fetch()'s
    // reset connection would fail a test that passed.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('the star left of Report a problem asks for a star on GitHub, shows how, and opens the repository in a new tab', async ({
    page,
  }) => {
    // The repository's page is never loaded: the new tab gets an empty page of the test's instead.
    await page.context().route('https://github.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>e2e</title>' }));
    const star = page.locator('.sidebar').getByRole('button', { name: 'Star us on GitHub' });
    const report = page.locator('.sidebar').getByRole('button', { name: 'Report a problem' });
    const [starBox, reportBox] = [await star.boundingBox(), await report.boundingBox()];
    expect(starBox!.x + starBox!.width).toBeLessThanOrEqual(reportBox!.x);
    expect(Math.abs(starBox!.y - reportBox!.y)).toBeLessThan(0.5);
    // Yellow under the mouse.
    await star.hover();
    await expect(star.locator('svg')).toHaveCSS('fill', YELLOW);

    await star.click();
    const dialog = page.getByRole('dialog', { name: 'Give Harness Relay a star' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('please star its repository on GitHub');
    await expect(dialog).toContainText('click Star at the top right');
    // The picture: the repository's page, its Star button pressed a few times by the pointer (with
    // transform and opacity alone), then the pointer resting on Star.
    const picture = dialog.locator('.star-picture');
    await expect(picture).toContainText(`github.com/${REPO}`);
    await expect(picture.locator('.star-picture-button')).toContainText('Star');
    const played = await picture.evaluate((el) =>
      el.getAnimations({ subtree: true }).map((a) => {
        const effect = a.effect as KeyframeEffect;
        const changed = new Set(effect.getKeyframes().flatMap((k) => Object.keys(k)));
        for (const key of ['offset', 'computedOffset', 'easing', 'composite']) changed.delete(key);
        return { name: (a as CSSAnimation).animationName, iterations: effect.getComputedTiming().iterations, changed: [...changed].sort() };
      }),
    );
    expect(played.map((a) => a.name).sort()).toEqual(['star-filled', 'star-off', 'star-on', 'star-pointer']);
    for (const a of played) {
      expect(a.iterations, a.name).toBe(3);
      expect(
        a.changed.every((p) => p === 'transform' || p === 'opacity'),
        `${a.name} changes ${a.changed.join(', ')}`,
      ).toBe(true);
    }

    const link = dialog.getByRole('link', { name: 'Star it on GitHub' });
    await expect(link).toHaveAttribute('href', REPO_URL);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // Its star is yellow, filled.
    await expect(link.locator('svg')).toHaveCSS('fill', YELLOW);
    const opened = page.context().waitForEvent('page');
    await link.click();
    const tab = await opened;
    await tab.waitForLoadState();
    expect(tab.url()).toBe(REPO_URL);
    await tab.close();
    await page.bringToFront();
    await expect(dialog.getByRole('status')).toHaveText('Thank you for your support!');
    await dialog.getByRole('button', { name: 'Later' }).click();
    await expect(dialog).toBeHidden();

    // Opened again from the keyboard, it has not thanked the user yet; Escape closes it, and focus goes
    // back to the star (a click focuses no button in WebKit, so the keyboard opens it here).
    await star.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('status')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(star).toBeFocused();

    // × and a click beside the dialog close it too.
    await star.click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await star.click();
    await expect(dialog).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(dialog).toBeHidden();
  });

  test('with reduced motion, the star dialog shows the pointer resting on Star, the press not played', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.sidebar').getByRole('button', { name: 'Star us on GitHub' }).click();
    const dialog = page.getByRole('dialog', { name: 'Give Harness Relay a star' });
    await expect(dialog).toBeVisible();
    expect(await dialog.locator('.star-picture').evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    const shown = (selector: string) => dialog.locator(selector).evaluate((el) => getComputedStyle(el).opacity);
    expect(await shown('.star-picture-pointer')).toBe('1');
    expect(await shown('.star-picture-off')).toBe('1');
    expect(await shown('.star-picture-on')).toBe('0');
    expect(await shown('.star-picture-filled')).toBe('0');
  });

  test('chat header top-right menu deletes regular, branched, automation, and meeting notes conversations across desktop and mobile', async ({
    page,
    relay,
  }) => {
    const more = page.locator('.chat-head').getByRole('button', { name: 'More', exact: true });
    const actions = page.locator('.chat-head-actions');
    const deleteBtn = actions.getByRole('button', { name: 'Delete conversation', exact: true });

    // 1. Regular chat (also check mobile 320px/390px touch height >= 44px and zero horizontal overflow).
    const regularId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Regular head delete');
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 740 });
      await more.click();
      await expect(actions).toBeVisible();
      await expect(deleteBtn).toBeVisible();
      await expect(actions.locator('.chat-head-actions-divider')).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      expect(overflow, `overflow at ${width}px`).toBe(false);
      if (width <= 600) {
        const box = await deleteBtn.boundingBox();
        expect(Math.round(box?.height ?? 0), `touch height at ${width}px`).toBeGreaterThanOrEqual(44);
      }
      await more.click();
      await expect(actions).toBeHidden();
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Dismissing confirm keeps the conversation intact.
    await more.click();
    page.once('dialog', (d) => void d.dismiss());
    await deleteBtn.click();
    await expect(page).toHaveURL(new RegExp(`#/c/${regularId}$`));

    // Accepting confirm deletes it and returns to Home.
    await more.click();
    acceptNextDialog(page);
    await deleteBtn.click();
    await expect(homePage(page)).toBeVisible();
    await expect.poll(async () => (await relay.api<{ id: string }[]>('/api/conversations')).some((c) => c.id === regularId)).toBe(false);

    // 2. Branched chat warns that child branches are kept and preserves the child.
    const parentId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Parent head delete');
    await send(page, 'Hello');
    await finishedReply(page, 'Claude');
    const parentConv = await settled(relay, parentId);
    const parentMsg = parentConv.messages.find((m) => m.author.kind === 'agent')!;
    const branchRes = await relay.api<{ id: string }>(`/api/conversations/${parentId}/messages/${parentMsg.id}/branch`, {
      body: { kind: 'branch' },
    });
    await page.goto(`${relay.base}/#/c/${parentId}`);
    await expect(page.locator('.sidebar').getByText('Branch · Parent head delete')).toBeVisible();
    await more.click();
    const confirmText = new Promise<string>((resolve) =>
      page.once('dialog', (d) => {
        resolve(d.message());
        void d.accept();
      }),
    );
    await deleteBtn.click();
    expect(await confirmText).toContain('branched from it');
    await expect(homePage(page)).toBeVisible();
    await expect.poll(async () => (await relay.api<{ id: string }[]>('/api/conversations')).some((c) => c.id === parentId)).toBe(false);
    expect((await relay.api<{ id: string }[]>('/api/conversations')).some((c) => c.id === branchRes.id)).toBe(true);

    // 3. Automation conversation can be deleted directly from the chat header ⋯ menu.
    const autoId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Daily automation');
    await relay.api(`/api/conversations/${autoId}/schedule`, {
      method: 'PUT',
      body: { text: 'Check status', repeat: { kind: 'daily', time: '09:00' }, approvals: 'deny', missed: 'skip', enabled: true },
    });
    await page.goto(`${relay.base}/#/c/${autoId}`);
    await expect(page.locator('.schedule-badge')).toBeVisible();
    await more.click();
    await expect(deleteBtn).toBeVisible();
    acceptNextDialog(page);
    await deleteBtn.click();
    await expect(homePage(page)).toBeVisible();
    await expect.poll(async () => (await relay.api<{ id: string }[]>('/api/conversations')).some((c) => c.id === autoId)).toBe(false);

    // 4. Meeting notes conversation can be deleted directly from the chat header ⋯ menu.
    const meetingId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Weekly sync meeting');
    await relay.api(`/api/conversations/${meetingId}/meeting`, { body: {} });
    await page.goto(`${relay.base}/#/c/${meetingId}`);
    await expect(page.locator('.chat-meeting-icon')).toBeVisible();
    await more.click();
    await expect(deleteBtn).toBeVisible();
    acceptNextDialog(page);
    await deleteBtn.click();
    await expect(homePage(page)).toBeVisible();
    await expect.poll(async () => (await relay.api<{ id: string }[]>('/api/conversations')).some((c) => c.id === meetingId)).toBe(false);
  });

  test('projects and groups can be pinned, and projects, groups, chats within groups/projects, standalone chats, and pinned items can be drag-reordered', async ({
    page,
    relay,
  }) => {
    test.setTimeout(90_000);
    // Create 2 projects, 2 plain groups, 2 chats inside a group, 2 chats inside a project, and 2 standalone chats.
    const projA = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Alpha Project' } });
    await relay.api(`/api/groups/${projA.id}/task`, { method: 'PUT', body: { task: true, goal: 'Ship alpha' } });
    const projB = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Beta Project' } });
    await relay.api(`/api/groups/${projB.id}/task`, { method: 'PUT', body: { task: true, goal: 'Ship beta' } });
    const grpA = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Design Group' } });
    const grpB = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Ops Group' } });

    const chat1 = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Standalone One');
    const chat2 = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Standalone Two');
    const gChat1 = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Design Spec');
    const gChat2 = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Design Audit');
    const pChat1 = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Alpha API');
    const pChat2 = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Alpha UI');
    await relay.api(`/api/conversations/${gChat1}/group`, { method: 'PUT', body: { groupId: grpA.id } });
    await relay.api(`/api/conversations/${gChat2}/group`, { method: 'PUT', body: { groupId: grpA.id } });
    await relay.api(`/api/conversations/${pChat1}/group`, { method: 'PUT', body: { groupId: projA.id, confirmTask: true } });
    await relay.api(`/api/conversations/${pChat2}/group`, { method: 'PUT', body: { groupId: projA.id, confirmTask: true } });

    await page.goto(`${relay.base}/#/c/${chat1}`);
    const pinnedRegion = page.getByRole('region', { name: 'Pinned', exact: true });
    const projectsGroup = page.getByRole('group', { name: 'Projects', exact: true });
    const groupsGroup = page.getByRole('group', { name: 'Groups', exact: true });
    const chatsRegion = page.getByRole('region', { name: 'Chats', exact: true });

    const dragToEdge = async (from: Locator, target: Locator, edge: 'before' | 'after') => {
      await from.scrollIntoViewIfNeeded();
      await target.scrollIntoViewIfNeeded();
      const fromBox = (await from.boundingBox())!;
      const box = (await target.boundingBox())!;
      await from.dragTo(target, {
        sourcePosition: { x: Math.min(36, Math.max(12, Math.floor(fromBox.width / 4))), y: Math.max(4, Math.floor(fromBox.height / 2)) },
        targetPosition: {
          x: Math.min(36, Math.max(12, Math.floor(box.width / 4))),
          y: edge === 'before' ? 4 : Math.max(4, Math.floor(box.height - 4)),
        },
      });
    };

    // 1. Default order: projects newest first (Beta, Alpha), plain groups creation order (Design, Ops).
    await expect(projectsGroup.locator('.group-name')).toHaveText(['Beta Project', 'Alpha Project']);
    await expect(groupsGroup.locator('.group-name')).toHaveText(['Design Group', 'Ops Group']);

    // 2. Drag-reorder Projects: move Alpha Project before Beta Project.
    await dragToEdge(
      projectsGroup.getByRole('region', { name: 'Alpha Project', exact: true }).locator('.group-head'),
      projectsGroup.getByRole('region', { name: 'Beta Project', exact: true }),
      'before',
    );
    await expect(projectsGroup.locator('.group-name')).toHaveText(['Alpha Project', 'Beta Project']);

    // 3. Drag-reorder Groups: move Ops Group before Design Group.
    await dragToEdge(
      groupsGroup.getByRole('region', { name: 'Ops Group', exact: true }).locator('.group-head'),
      groupsGroup.getByRole('region', { name: 'Design Group', exact: true }),
      'before',
    );
    await expect(groupsGroup.locator('.group-name')).toHaveText(['Ops Group', 'Design Group']);

    // 4. Drag-reorder conversations inside a Group (Design Group).
    const designSec = groupsGroup.getByRole('region', { name: 'Design Group', exact: true });
    const designBefore = await designSec.locator('.conv-title-text').allTextContents();
    expect(designBefore).toHaveLength(2);
    await dragToEdge(row(page, designSec, designBefore[1]!), row(page, designSec, designBefore[0]!), 'before');
    await expect(designSec.locator('.conv-title-text')).toHaveText([designBefore[1]!, designBefore[0]!]);

    // 5. Drag-reorder conversations inside a Project (Alpha Project) — never prompts for project move confirmation.
    const alphaSec = projectsGroup.getByRole('region', { name: 'Alpha Project', exact: true });
    const alphaBefore = await alphaSec.locator('.conv-title-text').allTextContents();
    expect(alphaBefore).toHaveLength(2);
    await dragToEdge(row(page, alphaSec, alphaBefore[1]!), row(page, alphaSec, alphaBefore[0]!), 'before');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(alphaSec.locator('.conv-title-text')).toHaveText([alphaBefore[1]!, alphaBefore[0]!]);

    // 6. Drag-reorder standalone Chats.
    const chatsBefore = await chatsRegion.locator('.conv-title-text').allTextContents();
    expect(chatsBefore).toHaveLength(2);
    await dragToEdge(row(page, chatsRegion, chatsBefore[1]!), row(page, chatsRegion, chatsBefore[0]!), 'before');
    await expect(chatsRegion.locator('.conv-title-text')).toHaveText([chatsBefore[1]!, chatsBefore[0]!]);

    // 7. Pin a Chat, a Group (via corner pin on hover), and a Project (via ⋯ menu).
    await row(page, chatsRegion, 'Standalone One').hover();
    await row(page, chatsRegion, 'Standalone One').locator('.conv-pin').click();
    const designHead = designSec.locator('.group-head');
    await designHead.hover();
    await designHead.locator('.conv-pin').click();
    await (await rowMenu(page, alphaSec)).getByRole('menuitem', { name: 'Pin', exact: true }).click();

    // Pinned lists all 3 items (most recently pinned first: Alpha Project, Design Group, Standalone One).
    const pinnedLabels = () =>
      pinnedRegion
        .locator(':scope > .pinned-item-node')
        .evaluateAll((nodes) => nodes.map((n) => (n.querySelector('.group-name, .conv-title-text')?.textContent ?? '').trim()));
    await expect.poll(pinnedLabels).toEqual(['Alpha Project', 'Design Group', 'Standalone One']);

    // Expanding a pinned plain group shows its chats right inside Pinned.
    await pinnedRegion.locator('.pinned-group-node .group-toggle', { hasText: 'Design Group' }).click();
    await expect(pinnedRegion.locator('.pinned-group-children .conv-title-text')).toHaveText([designBefore[1]!, designBefore[0]!]);
    // Collapse it back to keep Pinned compact before dragging.
    await pinnedRegion.locator('.pinned-group-node .group-toggle', { hasText: 'Design Group' }).click();
    await expect(pinnedRegion.locator('.pinned-group-children')).toHaveCount(0);

    // 8. Drag-reorder mixed Pinned items: move Standalone One above Alpha Project.
    await dragToEdge(
      pinnedRegion.locator('.pinned-item-node', { hasText: 'Standalone One' }).locator('.conv-item'),
      pinnedRegion.locator('.pinned-item-node', { hasText: 'Alpha Project' }),
      'before',
    );
    await expect.poll(pinnedLabels).toEqual(['Standalone One', 'Alpha Project', 'Design Group']);

    // 9. Reload persists ALL 5 reordered scopes and all pins.
    await page.reload();
    await expect.poll(pinnedLabels).toEqual(['Standalone One', 'Alpha Project', 'Design Group']);
    await expect(projectsGroup.locator('.group-name')).toHaveText(['Alpha Project', 'Beta Project']);
    await expect(groupsGroup.locator('.group-name')).toHaveText(['Ops Group', 'Design Group']);
    await expect(designSec.locator('.conv-title-text')).toHaveText([designBefore[1]!, designBefore[0]!]);
    await expect(alphaSec.locator('.conv-title-text')).toHaveText([alphaBefore[1]!, alphaBefore[0]!]);
    await expect(chatsRegion.locator('.conv-title-text')).toHaveText([chatsBefore[1]!, chatsBefore[0]!]);

    // 10. Pin button on TaskBoard header reflects pinned state and can unpin the project.
    await pinnedRegion.locator('.pinned-group-node .group-link', { hasText: 'Alpha Project' }).click();
    await expect(page).toHaveURL(new RegExp(`#/task/${projA.id}$`));
    const taskPin = page.locator('.task-head .task-pin');
    await expect(taskPin).toHaveAttribute('aria-pressed', 'true');
    await taskPin.click();
    await expect(taskPin).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(pinnedLabels).toEqual(['Standalone One', 'Design Group']);
    void chat2;
  });
});
