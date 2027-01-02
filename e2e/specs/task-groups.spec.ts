import { devices, type Page } from '@playwright/test';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Conversation, ConversationGroup, ConversationSummary, TaskBoard } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import {
  browserSwipe,
  chatId,
  chooseChatAction,
  chooseToCreate,
  expectLinkAffordance,
  finishedReply,
  middle,
  moveWithMenu,
  newGroup,
  openMenu,
  openTeamChat,
  replies,
  rowMenu,
  send,
  settled,
  showTaskList,
  sidebarRow,
  submitFirstQuestion,
  TURN_MS,
  newProjectPage,
} from '../support/app';
import type { RelayServer } from '../support/relay';

/** A conversation's row in a part of the sidebar, by its whole title. */
const row = sidebarRow;

/**
 * A board column's cards show `visible` of them (two and a half on a desktop, one and a half on a phone):
 * down to the middle of the card shown in half, the rest scrolling inside the column, its last card reached so.
 */
async function expectCardsShown(page: Page, column: string, visible: number) {
  const list = page.getByRole('region', { name: column, exact: true }).locator('.task-column-cards');
  const shown = await list.evaluate((el, visible) => {
    const whole = Math.floor(visible);
    const half = el.children[whole]!.getBoundingClientRect();
    return {
      cut: el.getBoundingClientRect().bottom - half.top,
      half: half.height * (visible - whole),
      scrolls: el.scrollHeight > el.clientHeight,
    };
  }, visible);
  expect(shown.scrolls).toBe(true);
  expect(Math.abs(shown.cut - shown.half)).toBeLessThanOrEqual(1);
  await list.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
  const last = list.locator('.task-card').last();
  await last.evaluate((el) => el.closest('.task-column')!.scrollIntoView({ block: 'nearest', inline: 'start', behavior: 'instant' }));
  // Whole, but for a scroll position's rounding on a phone's screen (2.625 pixels to a CSS pixel).
  await expect(last).toBeInViewport({ ratio: 0.99 });
  await list.evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
}

/*
 * Projects, task groups inside (docs/architecture.md, "Task groups"): a new project, or a sidebar group made
 * one, a chat moved in or out only once its warning was confirmed, an agent's task blocks (a message to
 * another thread, a card) and the board that shows them, and the message reaching the other thread at its
 * next turn.
 */

/** The group the server keeps the conversation in (null: Chats, in no group). */
const groupOf = async (relay: RelayServer, id: string) =>
  (await relay.api<ConversationSummary[]>('/api/conversations')).find((c) => c.id === id)?.groupId ?? null;

const groupId = async (relay: RelayServer, name: string) =>
  (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === name)!.id;

/** A project made through the API, with chats of one member each made in it (their ids by title). */
async function projectWithChats(
  relay: RelayServer,
  name: string,
  titles: string[],
): Promise<{ id: string; chats: Record<string, string> }> {
  const project = await relay.api<ConversationGroup>('/api/groups', { body: { name } });
  await relay.api(`/api/groups/${project.id}/task`, { method: 'PUT', body: { task: true, goal: 'Ship v2' } });
  const chats: Record<string, string> = {};
  for (const title of titles) {
    const conv = await relay.api<Conversation>('/api/conversations', {
      body: {
        title,
        groupId: project.id,
        agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'You are Claude.' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 8, permission: 'read-only', cwd: relay.workDir },
      },
    });
    chats[title] = conv.id;
  }
  return { id: project.id, chats };
}

/** In a chat of a project, the user's message, after which the board knows `links` messages sent by name in all. */
async function sendInProject(relay: RelayServer, project: string, chat: string, text: string, links: number) {
  await relay.api(`/api/conversations/${chat}/messages`, { body: { text } });
  await expect
    .poll(async () => (await relay.api<TaskBoard>(`/api/groups/${project}/task`)).links.reduce((n, l) => n + l.count, 0), {
      timeout: 30_000,
    })
    .toBe(links);
}

/** A task on the board's map, by its title. */
const mapNode = (page: Page, title: string) =>
  page.locator('.task-map-node').filter({ has: page.locator('.task-map-node-name', { hasText: new RegExp(`^${title}$`) }) });

/** Whether a task on the map shows whole in the map's own box, which scrolls. */
const shownWhole = (page: Page, title: string) =>
  mapNode(page, title).evaluate((node) => {
    const [shown, task] = [node.closest('.task-map-view')!.getBoundingClientRect(), node.getBoundingClientRect()];
    return task.left >= shown.left && task.right <= shown.right && task.top >= shown.top && task.bottom <= shown.bottom;
  });

test.describe('projects', () => {
  test('a message too long to send is asked for again in the same reply; its card says why and folds what it said, which scrolls inside', async ({
    page,
    relay,
  }) => {
    const { id, chats } = await projectWithChats(relay, 'Summaries', ['Hooks', 'Compare']);
    // The board knows one message sent by name: the short one sent again, never the long one, nor one cut.
    await sendInProject(relay, id, chats['Hooks']!, 'Here is the hooks summary e2e:tasklong=Compare', 1);
    await page.goto(`${relay.base}/#/c/${chats['Hooks']}`);
    const reply = await finishedReply(page, 'Claude');
    await expect(reply).toContainText(
      "Something this reply wrote for the project was not sent or applied (this reply's project card says why), so Harness Relay asked @Claude to write it again.",
    );
    const lines = reply.locator('.task-part li');
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toContainText(
      /^Not sent to "Compare": 5,6\d\d characters, over the 4,000 a message holds \(a message is never sent cut\)/,
    );
    await expect(lines.nth(1)).toContainText('Sent to "Compare"');
    await expect(lines.nth(1)).toContainText('In short: the summary fits in one message now.');
    // What it wrote, taken out of the reply's text, folded on its line.
    await expect(reply).not.toContainText('<task-message');
    const summary = lines.nth(0).locator('.task-part-fold > summary');
    await expect(summary).toHaveText(/^Show what it wrote \(5,6\d\d characters\)$/);
    const quote = lines.nth(0).locator('.task-part-fold > .task-part-quote');
    await expect(quote).toBeHidden();
    await summary.click();
    await expect(quote).toBeVisible();
    await expect(quote).toContainText('Here is the hooks summary');
    expect((await quote.boundingBox())!.height).toBeLessThanOrEqual(260.5);
    expect(await quote.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test('a member can send me an action and I can handle it from the project overview', async ({ page, relay }) => {
    const thread = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Planning');
    const project = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'My actions' } });
    const base = `/api/groups/${project.id}/task`;
    await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Review the release' } });
    const created = (await relay.api<TaskBoard>(base)).since;
    await relay.api(`/api/conversations/${thread}/group`, { method: 'PUT', body: { groupId: project.id, confirmTask: true } });
    await send(page, 'Please choose a release date e2e:taskmsg=user');
    const reply = await finishedReply(page, 'Claude');
    await expect(reply.locator('.task-part')).toContainText('Sent to you');
    const boardLink = reply.getByRole('link', { name: 'Board' });
    await expectLinkAffordance(boardLink, '.task-link-text');
    await boardLink.click();
    // The reply's Board opens the project at its Board section (below For me to handle and Tasks), focused.
    await expect(page).toHaveURL(new RegExp(`#/task/${project.id}/board$`));
    const boardHeading = page.getByRole('heading', { name: 'Board', exact: true });
    await expect(boardHeading).toBeFocused();
    await expect(boardHeading).toBeInViewport();
    // Opened by its link alone (a new tab, a reload), the tasks come in after the page (on their map): it still opens there.
    await page.reload();
    await expect(page.locator('.task-map-node')).toHaveCount(1);
    await expect(boardHeading).toBeFocused();
    await expect(boardHeading).toBeInViewport();
    expect(await page.locator('.task-page').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    // The project's own link, in the sidebar, opens the page's top, as its address now says.
    await page.getByRole('link', { name: 'Open the project "My actions"' }).click();
    await expect(page).toHaveURL(new RegExp(`#/task/${project.id}$`));
    await expect.poll(() => page.locator('.task-page').evaluate((el) => el.scrollTop)).toBe(0);
    const pending = page.getByRole('region', { name: 'For me to handle' });
    await expect(pending).toContainText('Please choose a release date');
    const sourceLink = pending.getByRole('link', { name: 'Open source task' });
    await expect(sourceLink).toHaveAttribute('href', `#/c/${thread}`);
    await expectLinkAffordance(sourceLink, '.task-link-text');
    await expect(page.locator('.project-dates time').first()).toHaveAttribute('datetime', new Date(created).toISOString());
    const saved = await relay.api<TaskBoard>(base);
    await expect(page.locator('.project-dates time').last()).toHaveAttribute('datetime', new Date(saved.updatedAt).toISOString());
    await expect(page.getByRole('region', { name: 'Project progress' })).toContainText('No cards yet');

    await page.getByRole('combobox', { name: 'Recipient', exact: true }).selectOption({ label: 'Me' });
    const result = page.locator('.task-message-result');
    await expect(result).toHaveCount(1);
    await pending.getByRole('button', { name: 'Mark as handled' }).click();
    await expect(pending).toContainText('Nothing to handle');
    await expect(result).toContainText('Handled');
    await page.reload();
    await expect(pending).toContainText('Nothing to handle');
    const composer = page.locator('.task-composer');
    await expect(composer.getByRole('combobox').locator('option')).toHaveText(['Ask the project (Lead member)', 'All tasks', 'Planning']);
    await composer.getByRole('combobox').selectOption({ label: 'All tasks' });
    await composer.getByRole('textbox').fill('Confirm launch time');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('.task-message').filter({ hasText: 'Confirm launch time' })).toContainText('All tasks');
    await expect(pending).toContainText('Nothing to handle');
  });

  test("a link to a project's Board opens the page there below the menu button's band, and keeps it there while the tasks come in, until the user scrolls", async ({
    page,
    relay,
  }) => {
    // A tablet's width: the menu button floats, the page's band under it.
    await page.setViewportSize({ width: 768, height: 800 });
    const project = await projectWithChats(relay, 'Launch', ['Plan', 'Design', 'Build', 'Test', 'Ship']);
    for (const n of [1, 2, 3, 4, 5, 6])
      await relay.api(`/api/groups/${project.id}/task/messages`, { body: { text: `Status update ${n}: on track for Friday` } });
    // The chats listed only when the test says (as on a slow start), and the browser's own scroll anchoring off (Safari
    // before 18 has none), so that only the page keeps the board in place.
    let listed = () => {};
    let gate = Promise.resolve();
    const hold = () => (gate = new Promise((resolve) => (listed = resolve)));
    await page.route(/\/api\/conversations(\?[^/]*)?$/, async (route) => {
      await gate;
      await route.continue();
    });
    const scroller = page.locator('.task-page');
    const heading = page.getByRole('heading', { name: 'Board', exact: true });
    /** The Board heading's distance below the page's top edge. */
    const below = () => heading.evaluate((el) => el.getBoundingClientRect().top - el.closest('.task-page')!.getBoundingClientRect().top);
    /** How far it is from `at` below the page's top edge (WebKit scrolls by whole pixels: within a pixel and a half). */
    const off = (at: number) => async () => Math.abs((await below()) - at);
    /** 8 below the band (56). */
    const offBand = off(64);
    const open = async () => {
      hold();
      await page.goto(`${relay.base}/#/task/${project.id}/board`);
      await page.reload();
      await expect(heading).toBeFocused();
      await page.addStyleTag({ content: '* { overflow-anchor: none !important; }' });
      // The tasks not there yet (they come in on their map, which the board opens on).
      await expect(page.locator('.task-map-node')).toHaveCount(0);
    };

    await open();
    // Below the band (56) by 8, not under the menu button; the page goes on below it.
    await expect.poll(offBand).toBeLessThan(1.5);
    const center = await heading.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.left + 24, box.top + box.height / 2));
    });
    expect(center).toBe(true);
    expect(await scroller.evaluate((el) => el.scrollTop + el.clientHeight < el.scrollHeight - 1)).toBe(true);
    listed();
    await expect(page.locator('.task-map-node')).toHaveCount(5);
    await expect.poll(offBand).toBeLessThan(1.5);
    await expect(heading).toBeFocused();

    // Once the user scrolls, the page stays where they took it.
    await open();
    await page.mouse.move(400, 400);
    await page.mouse.wheel(0, -120);
    await expect.poll(below).toBeGreaterThan(150);
    const before = await below();
    listed();
    await expect(page.locator('.task-map-node')).toHaveCount(5);
    expect(await below()).toBeGreaterThan(before + 200);

    // Wider, with sticky top band: 8 below the 56px band (64 from the page's top edge), the page going on below it.
    await page.setViewportSize({ width: 1280, height: 640 });
    await open();
    listed();
    await expect(page.locator('.task-map-node')).toHaveCount(5);
    expect(await scroller.evaluate((el) => el.scrollTop + el.clientHeight < el.scrollHeight - 1)).toBe(true);
    await expect.poll(off(64)).toBeLessThan(1.5);
    await expect(heading).toBeFocused();
  });

  test('processes pending messages from an idle task’s menu and opens a question for a real answer', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Release review');
    const project = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Launch' } });
    const base = `/api/groups/${project.id}/task`;
    await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Prepare the release' } });
    await relay.api(`/api/conversations/${id}/group`, { method: 'PUT', body: { groupId: project.id, confirmTask: true } });
    await relay.api(`${base}/messages`, { body: { text: 'The release notes are ready for review.' } });
    await page.goto(`${relay.base}/#/task/${project.id}`);
    await showTaskList(page);
    const task = page.locator('.task-thread');
    await expect(task).toContainText('1 message waits for it');
    const more = task.getByRole('button', { name: 'More for "Release review"' });
    const process = page.getByRole('menuitem', { name: 'Process pending messages now' });
    await expect(process).toHaveCount(0);
    await more.scrollIntoViewIfNeeded();
    await expect(more).toBeInViewport({ ratio: 1 });
    await more.focus();
    await more.press('ArrowDown');
    await expect(process).toBeFocused();
    await page.locator('.task-page').dispatchEvent('scroll');
    await expect(process).toBeFocused();
    await expect(process.locator('svg')).toBeVisible();
    await process.press('Escape');
    await expect(more).toBeFocused();
    await more.press('Enter');
    const processed = page.waitForRequest((req) => req.url().endsWith('/task-read'));
    await process.press('Enter');
    await expect(task.locator('.task-waiting-count')).toHaveCount(0);
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Edit task purpose' })).toBeVisible();
    await expect(process).toHaveCount(0);
    await page.keyboard.press('Escape');
    // Replaying an uncertain delivery also succeeds once the messages have been read.
    const readPath = `/api/conversations/${id}/task-read`;
    await relay.api(readPath, { body: (await processed).postDataJSON() });
    await expect(relay.api(readPath, { body: { groupId: project.id } })).rejects.toThrow(/: 409 /);
    const chat = await settled(relay, id);
    expect(chat.messages.filter((m) => m.author.kind === 'user')).toHaveLength(1);
    expect(relay.fakeLog().some((turn) => turn.prompt?.includes('The release notes are ready for review.'))).toBe(true);

    await task.getByRole('link', { name: 'Release review' }).click();
    await send(page, 'Choose the release date e2e:ask');
    await expect((await finishedReply(page, 'Claude')).locator('.ask-card')).toContainText('Waiting for your answer');
    await relay.api(`${base}/messages`, { body: { text: 'The rollout checklist is ready.' } });
    await page.goto(`${relay.base}/#/task/${project.id}`);
    await showTaskList(page);
    await expect(task).toContainText('1 message waits for it');
    const answer = task.getByRole('link', { name: 'Go to answer' });
    await expect(answer).toHaveAttribute('href', `#/c/${id}`);
    await expectLinkAffordance(answer, '.task-link-text');
    // The question waits in For me to handle too, until it is answered in the chat.
    const pending = page.getByRole('region', { name: 'For me to handle' });
    await expect(pending.locator('.project-pending-head .group-count')).toHaveText('1');
    const decision = pending.locator('.project-pending-decision');
    await expect(decision).toContainText('Release review');
    await expect(decision).toContainText('Answer needed');
    const pendingAnswer = pending.getByRole('link', { name: 'Go to answer: Release review' });
    await expect(pendingAnswer).toHaveAttribute('href', `#/c/${id}`);
    await expectLinkAffordance(pendingAnswer, '.task-link-text');
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Edit task purpose' })).toBeVisible();
    await expect(process).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(relay.api(readPath, { body: { groupId: project.id } })).rejects.toThrow(/: 409 /);
    await answer.click();
    await expect(page.locator('.ask-card')).toContainText('Waiting for your answer');
    await send(page, 'Option B');
    await expect(await finishedReply(page, 'Claude')).toContainText('Thanks, Claude got your answer: “Option B”.');
    await expect.poll(async () => (await relay.api<TaskBoard>(base)).waiting).toEqual({});
    await page.goto(`${relay.base}/#/task/${project.id}`);
    await expect(pending).toContainText('Nothing to handle');
  });

  test('a task waiting for the user to allow a command is in For me to handle until it is decided', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Release review');
    const project = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Launch' } });
    await relay.api(`/api/groups/${project.id}/task`, { method: 'PUT', body: { task: true, goal: 'Prepare the release' } });
    await relay.api(`/api/conversations/${id}/group`, { method: 'PUT', body: { groupId: project.id, confirmTask: true } });
    await send(page, 'Print a line e2e:approve');
    await expect(page.getByRole('region', { name: '@Claude wants to run a command' })).toBeVisible();
    await page.goto(`${relay.base}/#/task/${project.id}`);
    await showTaskList(page);
    const task = page.locator('.task-thread');
    await expect(task).toContainText('Needs your decision');
    const pending = page.getByRole('region', { name: 'For me to handle' });
    await expect(pending.locator('.project-pending-head .group-count')).toHaveText('1');
    const decision = pending.locator('.project-pending-decision');
    await expect(decision).toContainText('Release review');
    await expect(decision).toContainText('Needs your decision');
    await pending.getByRole('link', { name: 'Review decision: Release review' }).click();
    await expect(page).toHaveURL(new RegExp(`#/c/${id}$`));
    await page.getByRole('region', { name: '@Claude wants to run a command' }).getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(await finishedReply(page, 'Claude')).toContainText('The command ran: e2e-approval.');
    // Back on the board, without a reload: it left the list as the chat's status changed.
    await page.goBack();
    await expect(pending).toContainText('Nothing to handle');
    await showTaskList(page);
    await expect(task).not.toContainText('Needs your decision');
  });

  test('a task Relay stopped at the relay limit is in For me to handle until the user lets the team continue', async ({ page, relay }) => {
    test.setTimeout(TURN_MS * 2);
    const members = [
      { name: 'Alice', provider: 'claude' as const },
      { name: 'Bob', provider: 'claude' as const },
    ];
    const id = await openTeamChat(page, relay, members, { mode: 'relay', maxHops: 1 }, 'Release notes');
    const project = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Launch' } });
    await relay.api(`/api/groups/${project.id}/task`, { method: 'PUT', body: { task: true, goal: 'Prepare the release' } });
    await relay.api(`/api/conversations/${id}/group`, { method: 'PUT', body: { groupId: project.id, confirmTask: true } });
    await send(page, 'Draft the notes e2e:handoff=Bob');
    await expect(page.locator('.msg-system').last()).toContainText('Reached the relay limit (1 hand-offs)', { timeout: TURN_MS });
    await page.goto(`${relay.base}/#/task/${project.id}`);
    await showTaskList(page);
    const task = page.locator('.task-thread');
    await expect(task).toContainText('Back to you');
    const pending = page.getByRole('region', { name: 'For me to handle' });
    await expect(pending.locator('.project-pending-head .group-count')).toHaveText('1');
    const decision = pending.locator('.project-pending-decision');
    await expect(decision).toContainText('Release notes');
    await expect(decision).toContainText('Back to you: relay reached its hand-off limit; paused for you to check in.');
    await pending.getByRole('link', { name: 'Pick it up: Release notes' }).click();
    await expect(page).toHaveURL(new RegExp(`#/c/${id}$`));
    await page.getByRole('button', { name: 'Let the team continue' }).click();
    await expect(replies(page, 'Alice')).toHaveCount(2, { timeout: TURN_MS });
    await finishedReply(page, 'Alice');
    // Back on the board, without a reload: it left the list as the chat's status changed.
    await page.goBack();
    await expect(pending).toContainText('Nothing to handle');
    await showTaskList(page);
    await expect(task).not.toContainText('Back to you');
  });

  test('a task handed back at the project wake cap explains why and processes pending messages from For me to handle or the chat', async ({
    page,
    relay,
  }) => {
    test.setTimeout(TURN_MS * 3);
    // Relax rolling wake window & batch delay so both back-to-back consecutive wake-cap cycles run immediately.
    await relay.api('/api/settings/limits', {
      method: 'PUT',
      body: { taskWakeBatchSeconds: 0, taskWakesPerWindow: 20 },
    });
    const project = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Loop guard' } });
    await relay.api(`/api/groups/${project.id}/task`, { method: 'PUT', body: { task: true, goal: 'Coordinate schema and API' } });
    const schemaId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { mode: 'roundtable', rounds: 1 }, 'Schema');
    const apiId = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { mode: 'roundtable', rounds: 1 }, 'API');
    for (const id of [schemaId, apiId]) {
      await relay.api(`/api/conversations/${id}/group`, { method: 'PUT', body: { groupId: project.id, confirmTask: true } });
    }
    const apiSummary = async () => (await relay.api<ConversationSummary[]>('/api/conversations')).find((c) => c.id === apiId)!;
    let schemaReplies = 0;
    const triggerWakeCap = async (tag: string) => {
      await page.goto(`${relay.base}/#/c/${schemaId}`);
      await expect(page.locator('.chat-title')).toHaveText('Schema');
      for (let i = 1; i <= 4; i++) {
        await send(page, `${tag} update ${i} e2e:taskmsg=API`);
        await expect(replies(page, 'Claude')).toHaveCount(++schemaReplies, { timeout: TURN_MS });
        await expect((await finishedReply(page, 'Claude')).locator('.task-part')).toContainText('Sent to "API"', { timeout: TURN_MS });
        if (i <= 3) {
          await expect
            .poll(
              async () => {
                const [board, summary] = await Promise.all([relay.api<TaskBoard>(`/api/groups/${project.id}/task`), apiSummary()]);
                return !board.waiting[apiId] && !summary.running;
              },
              { timeout: TURN_MS },
            )
            .toBe(true);
        } else {
          await expect
            .poll(
              async () => {
                const summary = await apiSummary();
                return Boolean(summary.handedBack && summary.handBackReason === 'task-wakes' && !summary.running);
              },
              { timeout: TURN_MS },
            )
            .toBe(true);
        }
      }
    };

    // First time: trigger the 3-wake cap, inspect For me to handle, then process directly from the chat note.
    await triggerWakeCap('First');
    await page.goto(`${relay.base}/#/task/${project.id}`);
    const pending = page.getByRole('region', { name: 'For me to handle' });
    await expect(pending.locator('.project-pending-head .group-count')).toHaveText('1');
    const decision = pending.locator('.project-pending-decision');
    await expect(decision).toContainText('API');
    await expect(decision).toContainText('1 message waits for it');
    await expect(decision).toContainText('Back to you: other tasks triggered this task several times in a row; paused to avoid a loop.');
    await expect(pending.getByRole('button', { name: 'Process pending messages now: API' })).toBeVisible();
    await pending.getByRole('link', { name: 'Pick it up: API' }).click();
    await expect(page).toHaveURL(new RegExp(`#/c/${apiId}$`));
    const note = page.locator('.msg-system').last();
    await expect(note).toContainText(
      'Other tasks triggered this task 3 times in a row; paused to avoid a loop. Messages wait — press "Process pending messages now" or reply.',
    );
    const inChatBtn = note.getByRole('button', { name: 'Process pending messages now' });
    await expect(inChatBtn).toBeVisible();
    await inChatBtn.click();
    await expect(inChatBtn).toHaveCount(0);
    await expect.poll(async () => (await relay.api<TaskBoard>(`/api/groups/${project.id}/task`)).waiting, { timeout: TURN_MS }).toEqual({});
    await expect.poll(async () => (await apiSummary()).running, { timeout: TURN_MS }).toBe(false);

    // Second time: the user's processing reset the wake cap; now process directly from For me to handle on the board.
    await triggerWakeCap('Second');
    await page.goto(`${relay.base}/#/task/${project.id}`);
    await expect(decision).toContainText('1 message waits for it');
    await pending.getByRole('button', { name: 'Process pending messages now: API' }).click();
    await expect(pending).toContainText('Nothing to handle', { timeout: TURN_MS });
    await expect.poll(async () => (await relay.api<TaskBoard>(`/api/groups/${project.id}/task`)).waiting, { timeout: TURN_MS }).toEqual({});
    await expect.poll(async () => (await apiSummary()).running, { timeout: TURN_MS }).toBe(false);
  });

  test('searches retained project messages beyond the board preview and opens a match in context', async ({ page, relay }) => {
    const project = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Archive' } });
    const base = `/api/groups/${project.id}/task`;
    await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Find earlier decisions' } });
    const needle = '當時約定使用 PostgreSQL 儲存訂單';
    for (const text of ['First proposal', needle, 'Decision confirmed', ...Array.from({ length: 100 }, (_, i) => `Follow-up ${i}`)]) {
      await relay.api(`${base}/messages`, { body: { text } });
    }
    await page.goto(`${relay.base}/#/task/${project.id}`);
    await expect(page.locator('.task-message')).toHaveCount(100);
    // Project messages default to newest first, and allow switching to oldest first and back.
    const sortSelect = page.getByRole('combobox', { name: 'Sort', exact: true });
    await expect(sortSelect).toHaveValue('newest');
    await expect(page.locator('.task-message').first()).toContainText('Follow-up 99');
    await expect(page.locator('.task-message').last()).toContainText('Follow-up 0');
    await sortSelect.selectOption('oldest');
    await expect(page.locator('.task-message').first()).toContainText('Follow-up 0');
    await expect(page.locator('.task-message').last()).toContainText('Follow-up 99');
    await sortSelect.selectOption('newest');
    await expect(page.locator('.task-message').first()).toContainText('Follow-up 99');
    const search = page.getByRole('searchbox', { name: 'Search messages' });
    await expect(search).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Search messages|Close search)$/ })).toHaveCount(0);
    // Search results also respect the active Sort control (newest first by default, switchable to oldest first).
    await search.fill('Follow-up');
    const match = page.locator('.task-message-result');
    await expect(match).toHaveCount(100);
    await expect(match.first()).toContainText('Follow-up 99');
    await sortSelect.selectOption('oldest');
    await expect(match.first()).toContainText('Follow-up 0');
    await sortSelect.selectOption('newest');
    await expect(match.first()).toContainText('Follow-up 99');
    await search.fill('訂單');
    await expect(match).toHaveCount(1);
    await expect(match.locator('mark')).toHaveText('訂單');
    await page.getByRole('combobox', { name: 'Sender', exact: true }).selectOption({ label: 'You' });
    await page.getByRole('combobox', { name: 'Recipient', exact: true }).selectOption({ label: 'All tasks' });
    await search.fill('postgresql');
    await expect(match.locator('mark')).toHaveText('PostgreSQL');
    await match.click();
    await expect(page.locator('.task-message.selected')).toContainText(needle);
    await expect(page.locator('.task-message').filter({ hasText: 'Decision confirmed' })).toBeAttached();
    await page.getByRole('button', { name: 'Back to results' }).click();
    await expect(search).toHaveValue('postgresql');
    await expect(match).toHaveCount(1);
    await search.fill('');
    await page.getByRole('combobox', { name: 'Sender', exact: true }).selectOption('');
    await page.getByRole('combobox', { name: 'Recipient', exact: true }).selectOption('');
    await expect(page.locator('.task-message')).toHaveCount(100);
    await expect(search).toBeVisible();
  });

  test('filters and sorts project cards while keeping the full board progress and the active search on refresh', async ({
    page,
    relay,
  }) => {
    const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Release cards' } });
    const base = `/api/groups/${group.id}/task`;
    await relay.api(base, { method: 'PUT', body: { task: true, goal: 'Ship the release' } });
    const first = await relay.api<{ id: string }>(`${base}/cards`, { body: { title: 'Step 10', notes: '等待簽核' } });
    await relay.api(`${base}/cards`, { body: { title: 'Step 2', notes: 'Approved' } });
    await relay.api(`${base}/cards`, { body: { title: 'Closeout', status: 'done', notes: '簽核完成' } });
    await page.goto(`${relay.base}/#/task/${group.id}`);

    const search = page.getByRole('searchbox', { name: 'Search cards' });
    const sort = page.getByRole('combobox', { name: 'Sort cards' });
    const todo = page.getByRole('region', { name: 'To do', exact: true });
    const names = todo.locator('.task-card-title');
    await expect(names).toHaveText(['Step 10', 'Step 2']);
    await sort.selectOption('title');
    await expect(names).toHaveText(['Step 2', 'Step 10']);
    await search.fill('簽核');
    await expect(names).toHaveText(['Step 10']);
    await expect(page.locator('.task-card-match-count')).toHaveText('Showing 2 of 3 cards');
    const prog = page.getByRole('region', { name: 'Project progress' });
    await expect(prog).toContainText('No execution tasks yet');
    await expect(prog.getByRole('progressbar')).toHaveCount(0);
    await expect(prog.locator('.project-card-counts')).toContainText('To do 2');
    await expect(prog.locator('.project-card-counts')).toContainText('Done 1');

    await relay.api(`${base}/cards/${first.id}`, { method: 'PATCH', body: { notes: 'Approved' } });
    await expect(todo.getByText('No matching cards')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Blocked', exact: true }).getByText('No cards')).toBeAttached();
    await expect(search).toHaveValue('簽核');
    await expect(sort).toHaveValue('title');
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(search).toBeFocused();
    await expect(names).toHaveText(['Step 2', 'Step 10']);
    await sort.selectOption('updated');
    await expect(names).toHaveText(['Step 10', 'Step 2']);
    await sort.selectOption('board');
    await expect(names).toHaveText(['Step 10', 'Step 2']);

    // A live update moves this card and removes its search match while the user is typing.
    await search.fill('Step 10');
    await todo.getByRole('button', { name: 'Edit "Step 10"' }).click();
    const notes = todo.getByRole('textbox', { name: 'Notes (optional)' });
    await notes.fill('My draft');
    await relay.api(`${base}/cards/${first.id}`, { method: 'PATCH', body: { title: 'Renamed by team', status: 'doing' } });
    await expect(todo.getByRole('combobox', { name: 'Status', exact: true })).toHaveValue('doing');
    await expect(notes).toHaveValue('My draft');
    const save = page.waitForRequest((request) => request.method() === 'PATCH' && request.url().endsWith(`/cards/${first.id}`));
    await todo.getByRole('button', { name: 'Save' }).click();
    expect((await save).postDataJSON()).toEqual({ notes: 'My draft' });
    await search.fill('My draft');
    await expect(page.getByRole('region', { name: 'In progress', exact: true })).toContainText('Renamed by team');
  });

  test('a group made a project: chats move in only after its warning, agents message each other (one sent a chat by name starts it), and the board shows it all', async ({
    page,
    relay,
  }) => {
    test.setTimeout(90_000);
    const schema = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { mode: 'relay' }, 'Schema');
    const apiChat = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { mode: 'relay' }, 'API');
    const launch = await newGroup(page, 'Launch');
    const launchId = await groupId(relay, 'Launch');
    const other = page.getByRole('region', { name: 'Chats', exact: true });

    // Made a project from its ⋯: the dialog says what changes, and takes the goal.
    await (await rowMenu(page, launch)).getByRole('menuitem', { name: 'Make it a project' }).click();
    const make = page.getByRole('dialog', { name: 'Make "Launch" a project' });
    await expect(make).toContainText('A project splits a complex task into several subtasks (chats)');
    await expectLinkAffordance(make.getByRole('link', { name: 'See goal examples' }), '.task-link-text');
    // It needs a goal: the field first, and nothing to confirm until one is written.
    await expect(make.getByRole('textbox')).toBeFocused();
    await expect(make.getByRole('button', { name: 'Make it a project' })).toBeDisabled();
    await make.getByRole('textbox').fill('Ship the v2 API');
    await expect(make.getByRole('button', { name: 'Make it a project' })).toBeEnabled();
    await make.getByRole('radio', { name: /start the tasks myself/ }).check();
    // Goes on automatically by default (placed above manual review), so its messages go out at once.
    const review = make.getByRole('group', { name: 'Task review' });
    const autoOpt = review.getByRole('radio', { name: /^Go on automatically/ });
    const manualOpt = review.getByRole('radio', { name: /^Notify me to review each task/ });
    await expect(autoOpt).toBeChecked();
    const [autoBox, manualBox] = await Promise.all([autoOpt.boundingBox(), manualOpt.boundingBox()]);
    expect(autoBox!.y + autoBox!.height).toBeLessThanOrEqual(manualBox!.y + 1);
    await make.getByRole('button', { name: 'Make it a project' }).click();
    await expect(make).toHaveCount(0);
    // Under Projects now, its name a link to its board.
    await expect(
      page.getByRole('group', { name: 'Projects', exact: true }).getByRole('region', { name: 'Launch', exact: true }),
    ).toBeVisible();
    await expect(launch.locator('.group-task')).toBeVisible();
    await expect(launch.getByRole('link', { name: 'Open the project "Launch"' })).toBeVisible();

    // Moving a chat in from its ⋯ → Move to… warns first; Cancel leaves it where it was.
    await moveWithMenu(page, row(page, other, 'Schema'), 'Launch');
    const warning = page.getByRole('dialog', { name: 'Move "Schema" into the project "Launch"?' });
    await expect(warning).toContainText('From their next turn, its members see the goal and board of "Launch"');
    await expect(warning.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await warning.getByRole('button', { name: 'Cancel' }).click();
    await expect(warning).toHaveCount(0);
    await expect(row(page, other, 'Schema')).toBeVisible();
    expect(await groupOf(relay, schema)).toBeNull();
    // The server refuses the move without the warning confirmed, too.
    await expect(relay.api(`/api/conversations/${schema}/group`, { method: 'PUT', body: { groupId: launchId } })).rejects.toThrow(/: 409 /);

    await moveWithMenu(page, row(page, other, 'Schema'), 'Launch');
    await page
      .getByRole('dialog', { name: 'Move "Schema" into the project "Launch"?' })
      .getByRole('button', { name: 'Move into the project' })
      .click();
    await expect(row(page, launch, 'Schema')).toBeVisible();
    await expect.poll(() => groupOf(relay, schema)).toBe(launchId);

    // Dragged in, it warns too.
    await row(page, other, 'API').dragTo(launch);
    await page
      .getByRole('dialog', { name: 'Move "API" into the project "Launch"?' })
      .getByRole('button', { name: 'Move into the project' })
      .click();
    await expect.poll(() => groupOf(relay, apiChat)).toBe(launchId);

    // An agent of Schema sends every chat a message and adds a card: its reply shows what it did.
    await row(page, launch, 'Schema').locator('.conv-link').click();
    // Schema's chat open first: typed sooner, the words would go into the message box of API, still on screen.
    await expect(page).toHaveURL(new RegExp(`#/c/${schema}$`));
    await expect(page.locator('.chat-title')).toHaveText('Schema');
    await send(page, 'The users table has an email column e2e:taskmsg e2e:taskcard');
    const reply = await finishedReply(page, 'Claude');
    await expect(reply).not.toContainText('<task-message');
    const card = reply.locator('.task-part');
    await expect(card).toContainText('Project "Launch"');
    await expect(card).toContainText('Sent to all tasks');
    await expect(card).toContainText('Added the card "The users table has an email column" to In progress');
    await expect(page.locator('.chat-head .task-badge')).toContainText('Launch');

    // The board: the goal, both threads, the card in its column and the message waiting for API (one to
    // every chat starts none: it waits for each one's next turn).
    await card.getByRole('link', { name: 'Board' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Launch' })).toBeVisible();
    await expect(page.locator('.task-goal')).toContainText('Ship the v2 API');
    await showTaskList(page);
    const threads = page.locator('.task-thread');
    await expect(threads).toHaveCount(2);
    const apiRow = threads.filter({ hasText: 'API' });
    await expect(apiRow).toContainText('1 message waits for it');
    await expect(page.getByRole('region', { name: 'In progress' })).toContainText('The users table has an email column');
    await expect(page.locator('.task-message')).toContainText('Schema · @Claude');

    // What API handles, said by the user, shows on the board.
    await apiRow.getByRole('button', { name: 'More for "API"' }).click();
    await page.getByRole('menuitem', { name: 'Edit task purpose' }).click();
    const purpose = apiRow.getByRole('textbox', { name: 'Edit what "API" handles' });
    await purpose.fill('Unsaved change');
    await apiRow.getByRole('button', { name: 'More for "API"' }).click();
    const cancelPurpose = page.getByRole('menuitem', { name: 'Cancel', exact: true });
    await expect(cancelPurpose).toBeEnabled();
    await cancelPurpose.press('Escape');
    await purpose.click();
    await expect(purpose).toHaveValue('Unsaved change');
    await page
      .locator('.task-section-head')
      .filter({ has: page.getByRole('heading', { name: 'Tasks', exact: true }) })
      .getByRole('heading')
      .click();
    await expect(purpose).toHaveCount(0);
    await apiRow.getByRole('button', { name: 'More for "API"' }).click();
    await page.getByRole('menuitem', { name: 'Edit task purpose' }).click();
    await expect(purpose).not.toHaveValue('Unsaved change');
    await purpose.fill('Writes the endpoints');
    await purpose.press('Enter');
    await expect(apiRow).toContainText('Writes the endpoints');

    // A card added by the user, assigned and moved to Done together in its editor.
    await page.getByRole('textbox', { name: 'Card title' }).fill('Write the docs');
    await page.getByRole('button', { name: 'Add a card' }).click();
    const todo = page.getByRole('region', { name: 'To do' });
    await expect(todo).toContainText('Write the docs');
    const times = todo.locator('.task-card time');
    const created = await times.first().getAttribute('datetime');
    expect(created).toBeTruthy();
    await expect(times.nth(1)).toHaveAttribute('datetime', created!);
    await expect(todo).toContainText(/Created\s+\S.*Updated\s+\S/s);
    await expect(todo.getByRole('combobox')).toHaveCount(0);
    const editCard = todo.getByRole('button', { name: 'Edit "Write the docs"' });
    await editCard.click();
    const status = todo.getByRole('combobox', { name: 'Status', exact: true });
    const assignee = todo.getByRole('combobox', { name: 'Assigned task', exact: true });
    await status.selectOption('done');
    await assignee.selectOption(apiChat);
    await todo.getByRole('button', { name: 'Cancel' }).click();
    await expect(todo.locator('.task-card-credit')).toContainText('To do · Not assigned to a task');
    await editCard.click();
    await expect(status).toHaveValue('todo');
    await expect(assignee).toHaveValue('');
    await status.selectOption('done');
    await assignee.selectOption(apiChat);
    const patch = page.waitForRequest((req) => req.method() === 'PATCH' && req.url().includes('/task/cards/'));
    await todo.getByRole('button', { name: 'Save' }).click();
    expect((await patch).postDataJSON()).toEqual({ status: 'done', threadId: apiChat });
    const done = page.getByRole('region', { name: 'Done' });
    await expect(done).toContainText('Write the docs');
    await expect(done.locator('.task-card-credit')).toContainText('Done · API');
    // Its pencil edits its title and notes in place; Escape leaves it as it was, Save keeps the change.
    await done.getByRole('button', { name: 'Edit "Write the docs"' }).click();
    await done.getByRole('textbox', { name: 'Card title' }).fill('Write the API docs');
    await done.getByRole('textbox', { name: 'Card title' }).press('Escape');
    await expect(done).toContainText('Write the docs');
    await expect(done.getByRole('button', { name: 'Edit "Write the docs"' })).toBeFocused();
    await done.getByRole('button', { name: 'Edit "Write the docs"' }).click();
    await done.getByRole('textbox', { name: 'Card title' }).fill('Write the API docs');
    await done.getByRole('textbox', { name: 'Notes (optional)' }).fill('Endpoints and errors');
    await done.getByRole('button', { name: 'Save' }).click();
    await expect(done.locator('.task-card-title')).toHaveText('Write the API docs');
    await expect(done.locator('.task-card-notes')).toHaveText('Endpoints and errors');
    const savedCard = (await relay.api<TaskBoard>(`/api/groups/${launchId}/task`)).cards.find((c) => c.title === 'Write the API docs')!;
    expect(savedCard.updatedAt).toBeGreaterThan(savedCard.createdAt);
    await expect(done.locator('time').first()).toHaveAttribute('datetime', created!);
    await expect(done.locator('time').nth(1)).toHaveAttribute('datetime', new Date(savedCard.updatedAt).toISOString());

    // Clicking an agent-created card opens its thread directly at the message that wrote it.
    const doing = page.getByRole('region', { name: 'In progress' });
    const emailCard = doing.locator('.task-card').filter({ hasText: 'The users table has an email column' });
    const metaBox = (await emailCard.locator('.task-card-meta').boundingBox())!;
    await page.mouse.click(metaBox.x + metaBox.width / 2, metaBox.y + metaBox.height / 2);
    await expect(page).toHaveURL(new RegExp(`#/c/${schema}/.+`));
    const targetMsgId = new URL(page.url()).hash.split('/')[3]!;
    await expect(page.locator(`#msg-${targetMsgId}`)).toBeVisible();
    await expect(page.locator(`#msg-${targetMsgId}`)).toHaveClass(/flash/);

    // API's member gets the task and the message at its next turn; then it no longer waits.
    await page.goto(`${relay.base}/#/c/${apiChat}`);
    const purposeNote = page.locator('.messages-inner > .task-purpose-note');
    await expect(purposeNote).toHaveText('This task handles: Writes the endpoints');
    const purposePath = `/api/conversations/${apiChat}/task-purpose`;
    await relay.api(purposePath, { method: 'PUT', body: { purpose: '' } });
    await expect(purposeNote).toHaveCount(0);
    await relay.api(purposePath, { method: 'PUT', body: { purpose: 'Writes and documents the endpoints' } });
    await expect(purposeNote).toHaveText('This task handles: Writes and documents the endpoints');
    await send(page, 'What changed? e2e:taskread');
    const heard = await finishedReply(page, 'Claude');
    await expect(heard).toContainText('My task group: “Launch”');
    expect(relay.fakeLog().some((turn) => turn.prompt?.includes('Writes and documents the endpoints'))).toBe(true);
    await expect(heard).toContainText('Task messages for me: “The users table has an email column”');
    await page.goto(`${relay.base}/#/task/${launchId}`);
    await showTaskList(page);
    await expect(page.locator('.task-thread').filter({ hasText: 'API' })).not.toContainText('waits for it');

    // A message to API by name starts API's turn by itself, once Schema's reply is done: Relay's message,
    // tagged, then API's reply; nothing waits for API after it.
    await page.goto(`${relay.base}/#/c/${schema}`);
    await expect(page.locator('.chat-title')).toHaveText('Schema');
    await send(page, 'The endpoints can start e2e:taskmsg=API');
    await expect((await finishedReply(page, 'Claude')).locator('.task-part')).toContainText('Sent to "API"');
    await page.goto(`${relay.base}/#/c/${apiChat}`);
    await expect(page.getByText('Relay, for project messages 1/3')).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByText('The project "Launch" has new messages for this chat: read them first, then carry on.', { exact: true }),
    ).toBeVisible();
    await expect.poll(async () => (await relay.api<TaskBoard>(`/api/groups/${launchId}/task`)).waiting, { timeout: 15_000 }).toEqual({});

    // Moving a chat out warns of what it leaves behind.
    await page.goto(`${relay.base}/#/task/${launchId}`);
    await showTaskList(page);
    await expect(page.locator('.task-thread')).toHaveCount(2);
    await moveWithMenu(page, row(page, launch, 'Schema'), 'Chats');
    const out = page.getByRole('dialog', { name: 'Move "Schema" out of the project "Launch"?' });
    await expect(out).toContainText('Cards it handles are left to nobody');
    await out.getByRole('button', { name: 'Move out of the project' }).click();
    await expect.poll(() => groupOf(relay, schema)).toBeNull();
    await expect(page.locator('.task-thread')).toHaveCount(1);

    // Made a plain group again from its ⋯ (the board has no button for it): the open board says it is gone.
    const plainMenu = await rowMenu(page, launch);
    page.once('dialog', (d) => {
      expect(d.message()).toContain('cannot be undone');
      void d.accept();
    });
    await plainMenu.getByRole('menuitem', { name: 'Make it a plain group' }).click();
    await expect(page.locator('.task-board')).toContainText('This project is gone', { timeout: 10_000 });
    await expect(launch.locator('.group-task')).toHaveCount(0);
    await expect(
      page.getByRole('group', { name: 'Groups', exact: true }).getByRole('region', { name: 'Launch', exact: true }),
    ).toBeVisible();
  });

  test("New project, from the home page's ▾ or the sidebar's, needs a name and a goal, then opens its board; the sidebar shows how far its board is, and its ⋯ makes it a plain group", async ({
    page,
    relay,
  }) => {
    await page.locator('.home-actions').getByRole('button', { name: 'More to create', exact: true }).click();
    await openMenu(page)
      .getByRole('menuitem', { name: /^New project/ })
      .click();
    const dialog = newProjectPage(page);
    const name = dialog.getByRole('textbox', { name: 'Project name' });
    const goal = dialog.getByRole('textbox', { name: 'Goal of the project' });
    const create = dialog.getByRole('button', { name: 'Create project' });
    // Its name first; nothing to create until both are written.
    await expect(name).toBeFocused();
    await expect(create).toBeDisabled();
    await name.fill('Launch');
    await expect(create).toBeDisabled();
    await goal.fill('Ship the v2 API');
    await expect(create).toBeEnabled();
    await dialog.locator('details.chat-options.more-settings > summary').click();
    await dialog.getByRole('radio', { name: /start the tasks myself/ }).check();
    await create.click();
    await expect(dialog).toHaveCount(0);
    // Made a project at once, its board opened; New project starts afresh after it.
    const id = await groupId(relay, 'Launch');
    expect((await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.id === id)?.task?.goal).toBe('Ship the v2 API');
    await expect(page).toHaveURL(new RegExp(`#/task/${id}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Launch' })).toBeVisible();
    await expect(page.locator('.task-goal')).toContainText('Ship the v2 API');
    // Under Projects, its name the link to its board, one line while it has no chats.
    const projects = page.getByRole('group', { name: 'Projects', exact: true });
    const launch = projects.getByRole('region', { name: 'Launch', exact: true });
    const board = launch.getByRole('link', { name: 'Open the project "Launch"' });
    await expect(board).toContainText('No tasks yet');
    await expect(board).toHaveAttribute('href', `#/task/${id}`);

    // With a chat in the project, the sidebar shows completed execution tasks out of total execution tasks (never card-only).
    const chat = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Schema');
    await relay.api(`/api/conversations/${chat}/group`, { method: 'PUT', body: { groupId: id, confirmTask: true } });
    await relay.api(`/api/groups/${id}/task/cards`, { body: { title: 'Write the docs', status: 'done' } });
    await relay.api(`/api/groups/${id}/task/cards`, { body: { title: 'Write the endpoints', status: 'doing' } });
    await page.reload();
    await expect(board.locator('.group-count')).toHaveText('0/1');
    await expect(row(page, launch, 'Schema')).toBeVisible();

    // On a desktop a column shows two and a half cards, the rest scrolling inside it; one with fewer, all of them.
    // Every column that scrolls has one height, the lowest of theirs: To do's taller cards show fewer.
    for (const title of ['Write the schema', 'Write the endpoints, their unit tests and a Dockerfile at the root', 'Review the API'])
      await relay.api(`/api/groups/${id}/task/cards`, { body: { title, status: 'doing' } });
    for (const title of [
      'Write the migration for the users table, with its rollback and a test that runs both',
      'Document every endpoint with a request and a response example, and each error it returns',
      'Check the API against the spec endpoint by endpoint, and list everything that differs',
    ])
      await relay.api(`/api/groups/${id}/task/cards`, { body: { title, status: 'todo' } });
    await page.goto(`${relay.base}/#/task/${id}`);
    await expect(page.getByRole('region', { name: 'In progress', exact: true }).locator('.task-card')).toHaveCount(4);
    await expect(page.getByRole('region', { name: 'To do', exact: true }).locator('.task-card')).toHaveCount(3);
    await expectCardsShown(page, 'In progress', 2.5);
    const heights = await page
      .locator('.task-column-cards')
      .evaluateAll((lists) => lists.flatMap((l) => (l.scrollHeight > l.clientHeight ? [l.getBoundingClientRect().height] : [])));
    expect(heights).toHaveLength(2);
    expect(Math.abs(heights[0]! - heights[1]!)).toBeLessThanOrEqual(1);
    const done = page.getByRole('region', { name: 'Done', exact: true }).locator('.task-column-cards');
    expect(await done.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);

    // Its ⋯ makes it a plain group, after the board's own warning: under Groups then, its chat still in it.
    const menu = await rowMenu(page, launch);
    await expect(menu.locator('.menu-pop-label')).toHaveText([
      'Pin',
      'Open project office',
      'New task',
      'Share project',
      'Rename project',
      'Make it a plain group',
      'Delete project',
    ]);
    page.once('dialog', (d) => {
      expect(d.message()).toContain('cannot be undone');
      void d.accept();
    });
    await menu.getByRole('menuitem', { name: 'Make it a plain group' }).click();
    const plain = page.getByRole('group', { name: 'Groups', exact: true }).getByRole('region', { name: 'Launch', exact: true });
    await expect(plain).toBeVisible();
    await expect(row(page, plain, 'Schema')).toBeVisible();
    await expect(projects).toContainText('No projects yet.');
    await expect.poll(async () => (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.id === id)?.task).toBeUndefined();

    // Deleted from its ⋯, its dialog asks whether its chat goes too: unticked, the chat goes back to Chats.
    await (await rowMenu(page, plain)).getByRole('menuitem', { name: 'Delete group' }).click();
    const remove = page.getByRole('dialog', { name: 'Delete the group "Launch"?' });
    await expect(remove.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(remove.getByRole('checkbox', { name: /Also delete the 1 chat in it/ })).not.toBeChecked();
    await expect(remove).toContainText('Unticked, its chats move back to Chats');
    await remove.getByRole('button', { name: 'Delete group', exact: true }).click();
    await expect(remove).toHaveCount(0);
    await expect(row(page, page.getByRole('region', { name: 'Chats', exact: true }), 'Schema')).toBeVisible();
    expect((await relay.api<ConversationGroup[]>('/api/groups')).some((g) => g.id === id)).toBe(false);

    // The sidebar's ▾ opens the same page, empty again.
    await chooseToCreate(page, 'New project');
    await expect(page).toHaveURL(/#\/new-project$/);
    await expect(page.getByRole('heading', { level: 1, name: 'New project' })).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Project name' })).toBeFocused();
    await expect(dialog.getByRole('textbox', { name: 'Project name' })).toHaveValue('');
  });

  test("the board's New task starts a chat in the project: the heading names the project, and the chat's first turn already knows it", async ({
    page,
    relay,
  }) => {
    const id = (await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Launch' } })).id;
    await relay.api(`/api/groups/${id}/task`, { method: 'PUT', body: { task: true, goal: 'Ship v2' } });
    await page.goto(`${relay.base}/#/task/${id}`);
    // Its sections in the page's order: its progress, what waits for the user, the tasks, then the board they share and
    // the messages.
    await expect(page.locator('.task-board h2')).toHaveText([
      'Project progress',
      'For me to handle',
      'Tasks',
      'Project working state ledger',
      'Linked projects & lead relay',
      'Board',
      'Project messages',
    ]);
    await expect(page.getByRole('region', { name: 'Tasks', exact: true })).toContainText('No tasks yet. Choose New task');
    await expect(page.locator('.task-composer')).toHaveCount(1);
    await expect(page.locator('.task-composer').getByRole('combobox').locator('option')).toHaveText(['Ask the project (Lead member)']);
    // No button to make it a plain group on the board: the project's ⋯ has it.
    await expect(page.getByRole('button', { name: 'Make it a plain group' })).toHaveCount(0);
    await page.getByRole('link', { name: 'New task in the project “Launch”' }).click();
    await expect(page).toHaveURL(new RegExp(`#/new/${id}$`));
    // Its heading names the project; no examples, which are not about the project's work.
    await expect(page.getByRole('heading', { level: 1, name: 'New task in “Launch”' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Example questions' })).toHaveCount(0);
    await submitFirstQuestion(page, 'Set up the schema e2e:team=claude e2e:taskread');
    await expect(await finishedReply(page, 'Claude')).toContainText('My task group: “Launch”');
    expect(await groupOf(relay, chatId(page))).toBe(id);
    const project = page.getByRole('group', { name: 'Projects', exact: true }).getByRole('region', { name: 'Launch', exact: true });
    await expect(project.locator('.conv-item')).toHaveCount(1);
  });

  test('New project can have the lead member plan its chats: for review first, changed by hand, or started at once; a plan that fails says why', async ({
    page,
    relay,
  }) => {
    test.setTimeout(90_000);
    const newProject = async (name: string, goal: string, start: RegExp) => {
      await chooseToCreate(page, 'New project');
      const dialog = newProjectPage(page);
      await dialog.getByRole('textbox', { name: 'Project name' }).fill(name);
      await dialog.getByRole('textbox', { name: 'Goal of the project' }).fill(goal);
      const more = dialog.locator('details.chat-options.more-settings');
      if (!(await more.evaluate((el) => el.hasAttribute('open')))) {
        await more.locator('> summary').click();
      }
      await dialog.getByRole('radio', { name: start }).check();
      await dialog.getByRole('button', { name: 'Create project' }).click();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    };
    const plan = page.getByRole('region', { name: 'The lead member’s plan' });

    // For review: the direction and two chats, one left out, the other started, in the project.
    await newProject('Minesweeper', 'Build a minesweeper web game', /I look first/);
    await expect(plan).toContainText('The fake lead agent splits the work: the rules first, then the page.');
    // Under what waits for the user, right above the tasks it proposes.
    await expect(page.locator('.task-board h2')).toHaveText([
      'Project progress',
      'For me to handle',
      'The lead member’s plan',
      'Tasks',
      'Project working state ledger',
      'Linked projects & lead relay',
      'Board',
      'Project messages',
    ]);
    await expect(plan.locator('.task-plan-title')).toHaveText(['Write the rules', 'Build the page']);
    await plan.getByText('First message').first().click();
    await expect(plan).toContainText('Write down the rules of the game');
    // What each chat depends on, among those that start: none once the chat it depended on is left out.
    await expect(plan.locator('.task-depends-line')).toHaveText(['Depends on: Write the rules']);

    // Changed by hand: a task's pencil, at the right of its title's first line, opens it in its box.
    const pencil = plan.getByRole('button', { name: 'Edit “Build the page”' });
    const place = await pencil.evaluate((el) => {
      const box = el.closest('li')!;
      const title = box.querySelector('.task-plan-title')!;
      const t = title.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      const tick = box.querySelector('.task-plan-pick input')!.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(title).lineHeight);
      return {
        size: [b.width, b.height],
        middle: b.top + b.height / 2 - (t.top + line / 2),
        tick: tick.top + tick.height / 2 - (t.top + line / 2),
        rowHeight: box.querySelector('.task-plan-head')!.getBoundingClientRect().height - t.height,
        right: box.getBoundingClientRect().right - parseFloat(getComputedStyle(box).paddingRight) - 1 - (b.right - 7),
      };
    });
    expect(place.size).toEqual([28, 28]);
    expect(Math.abs(place.middle)).toBeLessThanOrEqual(1);
    expect(Math.abs(place.tick)).toBeLessThanOrEqual(1);
    expect(place.rowHeight).toBeLessThanOrEqual(0.5);
    // Its drawing (14 in the middle of 28) ends at the box's content edge.
    expect(Math.abs(place.right)).toBeLessThanOrEqual(1);
    await pencil.click();
    const editor = plan.getByRole('form', { name: 'Edit “Build the page”' });
    const title = editor.getByRole('textbox', { name: 'Title' });
    await expect(title).toBeFocused();
    await expect(editor.getByRole('checkbox', { name: 'Write the rules' })).toBeChecked();
    // Start waits for it: what starts is the plan as saved.
    const start = plan.getByRole('button', { name: 'Start 2 tasks' });
    await expect(start).toBeDisabled();
    await expect(plan).toContainText('Save or cancel the task you’re editing to start.');
    // A title another task of the plan has is refused before it is sent.
    await title.fill('write the RULES');
    await expect(editor).toContainText('Another task in the plan is already called “write the RULES”.');
    await expect(editor.getByRole('button', { name: 'Save' })).toBeDisabled();
    await title.fill('Build the game page');
    await editor
      .getByRole('textbox', { name: 'First message' })
      .fill('Build the game page from what Write the rules wrote e2e:team=claude');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toHaveCount(0);
    await expect(plan.getByRole('button', { name: 'Edit “Build the game page”' })).toBeFocused();
    await expect(plan.locator('.task-plan-title')).toHaveText(['Write the rules', 'Build the game page']);
    await expect(start).toBeEnabled();
    // Renamed, a task that names it follows: what it depends on, and, ticked, its words.
    await plan.getByRole('button', { name: 'Edit “Write the rules”' }).click();
    const rules = plan.getByRole('form', { name: 'Edit “Write the rules”' });
    await rules.getByRole('textbox', { name: 'Title' }).fill('Write the game rules');
    await expect(
      rules.getByRole('checkbox', { name: 'Also change “Write the rules” to the new title in the other task that mentions it' }),
    ).toBeChecked();
    await rules.getByRole('button', { name: 'Save' }).click();
    await expect(plan.locator('.task-plan-title')).toHaveText(['Write the game rules', 'Build the game page']);
    await expect(plan.locator('.task-depends-line')).toHaveText(['Depends on: Write the game rules']);
    await plan.locator('.task-plan-message summary').nth(1).click();
    await expect(plan.locator('.task-plan-message').nth(1)).toContainText('Build the game page from what Write the game rules wrote');
    // Escape leaves it as it was, back on its pencil.
    await plan.getByRole('button', { name: 'Edit “Write the game rules”' }).click();
    await plan.getByRole('form', { name: 'Edit “Write the game rules”' }).getByRole('textbox', { name: 'Title' }).fill('Not kept');
    await page.keyboard.press('Escape');
    await expect(plan.getByRole('form')).toHaveCount(0);
    await expect(plan.getByRole('button', { name: 'Edit “Write the game rules”' })).toBeFocused();
    await expect(plan.locator('.task-plan-title')).toHaveText(['Write the game rules', 'Build the game page']);
    // Saved for every page: the plan as changed after a reload.
    await page.reload();
    await expect(plan.locator('.task-plan-title')).toHaveText(['Write the game rules', 'Build the game page']);

    await plan.getByRole('checkbox', { name: 'Start “Write the game rules”' }).uncheck();
    await expect(plan.locator('.task-depends-line')).toHaveCount(0);
    await plan.getByRole('button', { name: 'Start 1 task' }).click();
    await expect(plan).toHaveCount(0);
    await showTaskList(page);
    await expect(page.locator('.task-thread')).toHaveCount(1);
    await expect(page.locator('.task-thread')).toContainText('Build the game page');
    await expect(page.locator('.task-thread')).toContainText('Builds the game page from the rules');
    const mine = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Minesweeper')!.id;
    const chats = (await relay.api<ConversationSummary[]>('/api/conversations')).filter((c) => c.groupId === mine);
    expect(chats.map((c) => c.title)).toEqual(['Build the game page']);

    // Started at once: every chat of the plan, without a review; the next New project defaults to clarify first again.
    await newProject('Snake', 'Build a snake web game e2e:plan3', /starts them/);
    await expect(page.locator('.task-map-node')).toHaveCount(3, { timeout: 30_000 });
    await showTaskList(page);
    await expect(page.locator('.task-thread')).toHaveCount(3);
    // Each depending on the one before it, as the plan said (made at once, the chats' order may vary).
    const planned = (title: string) =>
      page
        .locator('.task-thread')
        .filter({ has: page.locator('.task-thread-title', { hasText: title }) })
        .locator('.task-depends-line');
    await expect(planned('Build the page')).toHaveText('Depends on: Write the rules');
    await expect(planned('Test the game')).toHaveText('Depends on: Build the page');
    await expect(planned('Write the rules')).toHaveCount(0);
    await expect(plan).toHaveCount(0);
    await chooseToCreate(page, 'New project');
    await page.locator('details.chat-options.more-settings > summary').click();
    await expect(page.getByRole('radio', { name: /Clarify requirements with the lead member first/ })).toBeChecked();

    // No plan: why, Plan again and Not now.
    await newProject('Tetris', 'Build a tetris game e2e:planfail', /I look first/);
    await expect(plan).toContainText('Couldn’t plan');
    await expect(plan.getByRole('button', { name: 'Plan again' })).toBeVisible();
    await plan.getByRole('button', { name: 'Not now' }).click();
    await expect(plan).toHaveCount(0);

    // Deleted with its chats: ticked, the dialog says what goes and its button counts them; the chats are gone.
    const snake = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Snake')!.id;
    const projects = page.getByRole('group', { name: 'Projects', exact: true });
    await (
      await rowMenu(page, projects.getByRole('region', { name: 'Snake', exact: true }))
    )
      .getByRole('menuitem', { name: 'Delete project' })
      .click();
    const remove = page.getByRole('dialog', { name: 'Delete the project "Snake"?' });
    await expect(remove).toContainText('Its board, project messages and goal attachments are deleted with it');
    await remove.getByRole('checkbox', { name: /Also delete the 3 chats in it/ }).check();
    await expect(remove).toContainText('the files in their folders stay');
    await remove.getByRole('button', { name: 'Delete project and 3 chats' }).click();
    await expect(remove).toHaveCount(0, { timeout: 30_000 });
    await expect(projects.getByRole('region', { name: 'Snake', exact: true })).toHaveCount(0);
    expect((await relay.api<ConversationSummary[]>('/api/conversations')).filter((c) => c.groupId === snake)).toEqual([]);
    const left = (await relay.api<ConversationSummary[]>('/api/conversations')).map((c) => c.title);
    expect(left).not.toContain('Test the game');
    expect(left).not.toContain('Write the rules');
  });

  test('a planned task’s editor left open takes in what changed meanwhile, keeps what the user changed, says why a save was refused, and closes saying so when the plan is replaced', async ({
    page,
    relay,
  }) => {
    test.setTimeout(60_000);
    const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Minesweeper' } });
    const board = `/api/groups/${group.id}/task`;
    await relay.api(board, { method: 'PUT', body: { task: true, goal: 'Build a minesweeper web game' } });
    await relay.api(`${board}/plan`, { body: { mode: 'review' } });
    await page.goto(`${relay.base}/#/task/${group.id}`);
    const plan = page.getByRole('region', { name: 'The lead member’s plan' });
    await expect(plan.locator('.task-plan-title')).toHaveText(['Write the rules', 'Build the page']);
    type Planned = { title: string; purpose: string; message: string; dependsOn?: string[] };
    const stored = async () => (await relay.api<{ plan: { version: string; threads: Planned[] } }>(board)).plan;

    // "Build the page" open, what it handles changed by the user.
    await plan.getByRole('button', { name: 'Edit “Build the page”' }).click();
    const build = plan.getByRole('form', { name: 'Edit “Build the page”' });
    const purpose = build.getByRole('textbox', { name: 'What it handles (optional)' });
    const message = build.getByRole('textbox', { name: 'First message' });
    await purpose.fill('Builds the board, the timer and the flags');
    // Another page changes its first message: the board's next look brings it into the field the user left alone.
    const first = await stored();
    const named = 'Build the game page from what Write the rules wrote e2e:team=claude';
    await relay.api(`${board}/plan/threads/1`, {
      method: 'PUT',
      body: { ...first.threads[1], version: first.version, message: named },
    });
    await expect(build).toContainText('This task changed while you were editing it', { timeout: 10_000 });
    await expect(message).toHaveValue(named);
    await expect(purpose).toHaveValue('Builds the board, the timer and the flags');

    // Another editor on this page renames the task it names: its words follow into the open one too.
    await plan.getByRole('button', { name: 'Edit “Write the rules”' }).click();
    const rules = plan.getByRole('form', { name: 'Edit “Write the rules”' });
    await rules.getByRole('textbox', { name: 'Title' }).fill('Rules');
    await rules.getByRole('button', { name: 'Save' }).click();
    await expect(rules).toHaveCount(0);
    await expect(message).toHaveValue('Build the game page from what Rules wrote e2e:team=claude');
    await expect(build.getByRole('checkbox', { name: 'Rules' })).toBeChecked();
    await expect(purpose).toHaveValue('Builds the board, the timer and the flags');
    await build.getByRole('button', { name: 'Save' }).click();
    await expect(build).toHaveCount(0);
    expect((await stored()).threads[1]).toEqual({
      title: 'Build the page',
      purpose: 'Builds the board, the timer and the flags',
      message: 'Build the game page from what Rules wrote e2e:team=claude',
      dependsOn: ['Rules'],
    });

    // A save on a plan that moved before the page saw it: refused, merged, and Save again.
    let held: string | undefined;
    await page.route(`**${board}`, async (route) =>
      held !== undefined && route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: held })
        : route.continue(),
    );
    await page.route(`**${board}/plan/threads/*`, async (route) => {
      held = undefined;
      await route.continue();
    });
    held = JSON.stringify(await relay.api(board));
    await plan.getByRole('button', { name: 'Edit “Build the page”' }).click();
    await message.fill('Build the page from what Rules wrote e2e:team=claude');
    const moved = await stored();
    await relay.api(`${board}/plan/threads/0`, {
      method: 'PUT',
      body: { ...moved.threads[0], version: moved.version, purpose: 'Writes the rules down' },
    });
    await build.getByRole('button', { name: 'Save' }).click();
    await expect(build).toContainText('The plan was just updated; this task didn’t change. Save again.');
    await expect(message).toHaveValue('Build the page from what Rules wrote e2e:team=claude');
    await build.getByRole('button', { name: 'Save' }).click();
    await expect(build).toHaveCount(0);
    expect((await stored()).threads.map((thread) => thread.purpose)).toEqual([
      'Writes the rules down',
      'Builds the board, the timer and the flags',
    ]);

    // Refused by the server: said in the editor, which stays open with what was typed.
    await page.route(`**${board}/plan/threads/*`, (route) =>
      route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Refused for the test.' }) }),
    );
    await plan.getByRole('button', { name: 'Edit “Build the page”' }).click();
    await message.fill('Kept while refused');
    await build.getByRole('button', { name: 'Save' }).click();
    await expect(build.getByRole('alert')).toHaveText('Refused for the test.');
    await expect(message).toHaveValue('Kept while refused');
    await page.unroute(`**${board}/plan/threads/*`);

    // Planned again from elsewhere while it is open: the editor closes and the board says what was not kept.
    await relay.api(`${board}/plan`, { body: { mode: 'review', request: 'Smaller steps' } });
    await expect(build).toHaveCount(0, { timeout: 10_000 });
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: 'While you were editing, the plan was replaced, started or set aside, so your unsaved changes weren’t kept.' }),
    ).toBeVisible({ timeout: 10_000 });
    // Planned again from this page, nothing is said: the user asked for it.
    await expect(plan.locator('.task-plan-title')).toHaveText(['Write the rules', 'Build the page'], { timeout: 10_000 });
    await plan.getByRole('button', { name: 'Edit “Write the rules”' }).click();
    await plan.getByRole('button', { name: 'Plan again' }).click();
    await expect(plan.getByRole('form')).toHaveCount(0);
    await expect(plan.locator('.task-plan-title')).toHaveText(['Write the rules', 'Build the page'], { timeout: 10_000 });
    await expect(page.getByText('While you were editing')).toHaveCount(0);
  });

  test("a project's folder: New project suggests one, the board shows it with its Files, and a chat started in it works in it on Approve for me, its team in its own worktree, which its Files panel lists, and shares its work from a reply or its card", async ({
    page,
    relay,
  }) => {
    test.setTimeout(120_000);
    await chooseToCreate(page, 'New project');
    const dialog = newProjectPage(page);
    await dialog.getByRole('textbox', { name: 'Project name' }).fill('Minesweeper');
    await dialog.getByRole('textbox', { name: 'Goal of the project' }).fill('Build a minesweeper game');
    // Suggested from its name, made when the project is.
    await expect(dialog.locator('.cwd-chip')).toHaveAttribute('title', /[\\/]Minesweeper$/);
    await dialog.locator('details.chat-options.more-settings > summary').click();
    await dialog.getByRole('radio', { name: /start the tasks myself/ }).check();
    await dialog.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Minesweeper' })).toBeVisible();
    const root = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Minesweeper')!.task!.root!;
    await expect(page.locator('.task-root')).toContainText(root);

    // The board's Files: the project's folder.
    await page.getByRole('button', { name: 'Files of “Minesweeper”' }).click();
    const files = page.getByRole('dialog', { name: 'Files' });
    await expect(files.locator('.file-crumbs')).toHaveText('Minesweeper');
    await page.keyboard.press('Escape');
    await expect(files).toHaveCount(0);

    // A chat started from the board works in the project's folder, on Approve for me, its team in its own worktree.
    await page.getByRole('link', { name: 'New task in the project “Minesweeper”' }).click();
    await submitFirstQuestion(page, 'Write the rules e2e:team=claude');
    await finishedReply(page, 'Claude');
    const chat = await relay.api<Conversation>(`/api/conversations/${chatId(page)}`);
    expect(chat.settings).toMatchObject({ cwd: root, permission: 'edit', approvals: 'auto' });
    expect(existsSync(join(root, 'chats'))).toBe(false);
    // Its Files panel opens at the project's folder, and lists the chat's worktree beside it.
    await chooseChatAction(page, 'Files');
    await expect(files.locator('.file-crumbs')).toHaveText('Minesweeper');
    await expect(files.getByRole('combobox', { name: 'Folder' })).toContainText("This chat's worktree");
    await page.keyboard.press('Escape');

    // Its team settings: its working directory is the project's folder, and Full access asks first (declined: unchanged).
    await chooseChatAction(page, 'Team settings');
    const drawer = page.getByRole('dialog', { name: 'Team settings' });
    await expect(drawer).toContainText('This chat works in the project’s folder');
    await expect(drawer.getByRole('button', { name: 'Approve for me', exact: true })).toHaveAttribute('aria-pressed', 'true');
    page.once('dialog', (d) => {
      expect(d.message()).toContain('Full access has no sandbox');
      void d.dismiss();
    });
    await drawer.getByRole('button', { name: 'Full access', exact: true }).click();
    await expect(drawer.getByRole('button', { name: 'Full access', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);

    // Its member writes in the team's worktree, not the project's folder, and shares it: checked, then in the project's
    // folder, said on its card and to the other chats.
    await send(page, 'Wrote the rules e2e:write=rules.md e2e:share');
    const reply = await finishedReply(page, 'Claude');
    await expect(reply.locator('.task-part')).toContainText('Shared with the project’s folder');
    await expect(reply.locator('.task-part')).toContainText('rules.md');
    expect(existsSync(join(root, 'rules.md'))).toBe(true);

    // A reply that only writes: its card shares the team's work with the project (asked first), not applies it.
    await send(page, 'Took notes e2e:write=notes.md');
    let notes = await finishedReply(page, 'Claude');
    expect(existsSync(join(root, 'notes.md'))).toBe(false);
    // The board says so on the chat's row, with Share with the project; a chat with nothing to share has neither.
    const chatUrl = page.url();
    const minesweeper = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Minesweeper')!.id;
    await page.goto(`${relay.base}/#/task/${minesweeper}`);
    // On the map the board opens on, the task's box says so, short: its whole note on hover and to a screen reader,
    // which reads it once.
    const box = page.locator('.task-map-node');
    await expect(box).toHaveCount(1);
    const unshared = box.locator('.task-map-unshared');
    await expect(unshared.locator('span[aria-hidden]')).toHaveText('Unshared changes');
    await expect(unshared).toHaveAttribute('title', 'Has changes not shared yet');
    await expect(box).toHaveAccessibleName(/Has changes not shared yet/);
    await expect(box).not.toHaveAccessibleName(/Unshared changes/);
    await showTaskList(page);
    const row = page.locator('.task-thread');
    await expect(row).toHaveCount(1);
    await expect(row.locator('.task-share-row')).toContainText('Has changes not shared yet');
    await expect(row.getByRole('button', { name: 'Share with the project' })).toBeVisible();
    // A page left open on the project's map sees the mark go once the chat shares, without a reload.
    const board = await page.context().newPage();
    await board.goto(`${relay.base}/#/task/${minesweeper}`);
    await expect(board.locator('.task-views').getByRole('radio', { name: 'Map', exact: true })).toBeChecked();
    await expect(board.locator('.task-map-node .task-map-unshared')).toHaveCount(1);
    await page.goto(chatUrl);
    notes = await finishedReply(page, 'Claude');
    await expect(notes.getByRole('button', { name: 'Apply to folder' })).toHaveCount(0);
    page.once('dialog', (d) => {
      expect(d.message()).toContain('checks them first');
      void d.accept();
    });
    await notes.getByRole('button', { name: 'Share with the project' }).click();
    await expect(notes.locator('.changes-card [role="status"]')).toContainText('Shared with the project’s folder: 1 file');
    expect(existsSync(join(root, 'notes.md'))).toBe(true);
    await expect(board.locator('.task-map-node')).toHaveCount(1);
    await expect(board.locator('.task-map-node .task-map-unshared')).toHaveCount(0, { timeout: 10_000 });
    await board.close();

    await page.goto(
      `${relay.base}/#/task/${(await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Minesweeper')!.id}`,
    );
    await expect(page.locator('.task-message').filter({ hasText: 'Wrote the rules' })).toHaveCount(1);
    // Shared: nothing left, so the map (always the default view) says nothing, and the row offers no share.
    await expect(box).toHaveCount(1);
    await expect(box.locator('.task-map-unshared')).toHaveCount(0);
    await showTaskList(page);
    await expect(page.locator('.task-thread')).toHaveCount(1);
    await expect(page.locator('.task-thread .task-share-row')).toHaveCount(0);
    await page.getByRole('button', { name: 'Files of “Minesweeper”' }).click();
    await expect(files.locator('.file-row').filter({ hasText: 'rules.md' })).toHaveCount(1);
    await expect(files.locator('.file-row').filter({ hasText: 'notes.md' })).toHaveCount(1);
  });

  test("a new project is listed first and the sidebar's list goes back to its top to show it; a scroll hint at the list's foot says more is below", async ({
    page,
    relay,
  }) => {
    // An older project and groups enough to scroll the list.
    const older = (await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Older' } })).id;
    await relay.api(`/api/groups/${older}/task`, { method: 'PUT', body: { task: true, goal: 'Something earlier' } });
    for (let i = 1; i <= 16; i++) await relay.api('/api/groups', { body: { name: `Group ${i}` } });
    await page.reload();
    const list = page.locator('.conv-list');
    const more = page.getByRole('button', { name: 'Scroll the list down' });
    await expect(page.getByRole('region', { name: 'Group 16', exact: true })).toBeAttached();
    // More below: the scroll hint, which scrolls the list down; at the list's foot, none.
    await expect(more).toBeVisible();
    await more.click();
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
    await list.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await expect(more).toHaveCount(0);

    // Made from the ▾ while the list is scrolled down: first under Projects, the list back at its top.
    await chooseToCreate(page, 'New project');
    const dialog = newProjectPage(page);
    await dialog.getByRole('textbox', { name: 'Project name' }).fill('Newest');
    await dialog.getByRole('textbox', { name: 'Goal of the project' }).fill('Show it first');
    await dialog.locator('details.chat-options.more-settings > summary').click();
    await dialog.getByRole('radio', { name: /start the tasks myself/ }).check();
    await dialog.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Newest' })).toBeVisible();
    const projects = page.getByRole('group', { name: 'Projects', exact: true });
    await expect(projects.locator('.group-name')).toHaveText(['Newest', 'Older']);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(projects.getByRole('region', { name: 'Newest', exact: true })).toBeInViewport();
    await expect(more).toBeVisible();
  });

  test('the board shows its tasks as a map of which reached which (always the default) or as a list, its columns scrolling sideways inside its own box where they do not fit', async ({
    page,
    relay,
    browserName,
  }) => {
    test.setTimeout(90_000);
    const { id, chats } = await projectWithChats(relay, 'Launch', ['Research', 'Plan', 'Build', 'Notes']);
    // Research sends Plan a message by name, then Build; Plan sends Build one and adds a card it handles.
    await sendInProject(relay, id, chats.Research!, 'Findings are ready e2e:taskmsg=Plan', 1);
    await sendInProject(relay, id, chats.Research!, 'Prices are in e2e:taskmsg=Build', 2);
    await sendInProject(relay, id, chats.Plan!, 'Build the API e2e:taskmsg=Build e2e:taskcard=Build', 3);
    await expect
      .poll(async () => (await relay.api<TaskBoard>(`/api/groups/${id}/task`)).cards.map((c) => c.threadId))
      .toEqual([chats.Build]);

    await page.goto(`${relay.base}/#/task/${id}`);
    const views = page.getByRole('radiogroup', { name: 'Show tasks as' });
    // The map first, and always what the board opens on — even after switching to the list.
    await expect(views.getByRole('radio')).toHaveText(['Map', 'Office', 'List']);
    await expect(views.getByRole('radio', { name: 'Map' })).toBeChecked();
    await expect(page.locator('.task-thread')).toHaveCount(0);
    await views.getByRole('radio', { name: 'List' }).click();
    await expect(page.locator('.task-thread')).toHaveCount(4);
    await page.reload();
    await expect(views.getByRole('radio', { name: 'Map' })).toBeChecked();
    await expect(page.locator('.task-thread')).toHaveCount(0);
    await expect(page.getByText('Select a task for its details.')).toBeVisible();

    // In columns: each task right of those that reached it; the line from Research past Plan to Build goes
    // through a waypoint in Plan's column; an arrow into each task that received.
    const map = page.getByRole('group', { name: 'Map of the tasks in "Launch"' });
    const view = page.locator('.task-map-view');
    // Its columns fit: nothing to scroll to, no side fading.
    expect(await view.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])).toEqual([0, 0]);
    await expect(page.locator('.task-map-more')).toHaveCount(0);
    const box = async (title: string) => (await mapNode(page, title).boundingBox())!;
    // With room to spare, each column at its widest, 240.
    expect(Math.round((await box('Research')).width)).toBe(240);
    expect((await box('Research')).x + (await box('Research')).width).toBeLessThan((await box('Plan')).x);
    expect((await box('Plan')).x + (await box('Plan')).width).toBeLessThan((await box('Build')).x);
    await expect(map.locator('.task-map-line')).toHaveCount(3);
    await expect(map.locator('.task-map-arrow')).toHaveCount(3);
    await expect(map.locator('.task-map-waypoint')).toHaveCount(1);
    // That line passes through the waypoint: level with it, where it crosses Plan's column.
    const through = await map.evaluate((el) => {
      const way = el.querySelector('.task-map-waypoint')!.getBoundingClientRect();
      const svg = el.querySelector('svg.task-map-lines')!.getBoundingClientRect();
      const x = (way.left + way.right) / 2 - svg.left;
      // Each line's point nearest the waypoint's middle, across.
      return [...el.querySelectorAll<SVGPathElement>('.task-map-path')].map((path) => {
        let best = { dx: Infinity, y: 0 };
        for (let at = 0; at <= path.getTotalLength(); at += 0.5) {
          const pt = path.getPointAtLength(at);
          if (Math.abs(pt.x - x) < best.dx) best = { dx: Math.abs(pt.x - x), y: pt.y + svg.top };
        }
        return { ...best, top: way.top, bottom: way.bottom };
      });
    });
    expect(
      through.some((p) => p.dx < 1 && p.y >= p.top - 1 && p.y <= p.bottom + 1),
      JSON.stringify(through),
    ).toBe(true);
    await expect(page.locator('.task-map-legend')).toContainText('Arrows point to the task that received');
    await expect(page.locator('.task-map-legend')).not.toContainText('Dotted');
    // A task that reached none, and was reached by none, apart.
    const loose = page.locator('.task-map-unlinked');
    await expect(loose.getByRole('heading', { name: 'Not connected yet' })).toBeVisible();
    await expect(loose.locator('.task-map-node-name')).toHaveText(['Notes']);

    // Selected, a task's own lines stand out, and a right-side drawer opens with its row and connections.
    await mapNode(page, 'Plan').click();
    await expect(mapNode(page, 'Plan')).toHaveAttribute('aria-pressed', 'true');
    await expect(map.locator('.task-map-line.on')).toHaveCount(2);
    await expect(map.locator('.task-map-line.off')).toHaveCount(1);
    await expect(mapNode(page, 'Notes')).toHaveClass(/\bdim\b/);
    // Right-side drawer geometry on desktop: anchored to right edge, full height, room for scrim on the left,
    // and its header title & Close button vertically centered within 1px.
    const details = page.getByRole('dialog', { name: 'Task details', exact: true });
    await expect(details).toBeVisible();
    await expect
      .poll(() => details.evaluate((el) => Math.abs(el.getBoundingClientRect().right - window.innerWidth)))
      .toBeLessThanOrEqual(1);
    const drawerGeo = await details.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const h = el.querySelector('.task-map-drawer-head h2')!.getBoundingClientRect();
      const c = el.querySelector('.task-map-drawer-head .relay-dialog-close')!.getBoundingClientRect();
      return {
        right: Math.abs(r.right - window.innerWidth),
        top: Math.abs(r.top),
        height: Math.abs(r.height - window.innerHeight),
        width: r.width,
        left: r.left,
        headAlign: Math.abs(h.top + h.height / 2 - (c.top + c.height / 2)),
        overflowX: el.scrollWidth - el.clientWidth,
      };
    });
    expect(drawerGeo.right).toBeLessThanOrEqual(1);
    expect(drawerGeo.top).toBeLessThanOrEqual(1);
    expect(drawerGeo.height).toBeLessThanOrEqual(1);
    expect(drawerGeo.width).toBeLessThanOrEqual(520.5);
    expect(drawerGeo.left).toBeGreaterThanOrEqual(47);
    expect(drawerGeo.headAlign).toBeLessThanOrEqual(1);
    expect(drawerGeo.overflowX).toBeLessThanOrEqual(0);
    // Its row, as the list has it: the task opens from its title, and its ⋯ has the list's actions.
    const planLink = details.getByRole('link', { name: 'Plan', exact: true });
    await expect(planLink).toHaveAttribute('href', `#/c/${chats.Plan}`);
    await expectLinkAffordance(planLink, '.conv-title-text');
    await details.getByRole('button', { name: 'More for "Plan"' }).click();
    await expect(page.getByRole('menuitem', { name: 'Edit task purpose' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Edit what it depends on' })).toBeVisible();
    // Escape closes only the ⋯ menu, leaving the task details drawer open.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: 'Edit task purpose' })).toHaveCount(0);
    await expect(details).toBeVisible();
    // Escape inside the inline purpose editor (even from its Save button) closes only the editor, leaving the drawer open.
    await details.getByRole('button', { name: 'More for "Plan"' }).click();
    await page.getByRole('menuitem', { name: 'Edit task purpose' }).click();
    await expect(details.getByRole('textbox', { name: 'Edit what "Plan" handles' })).toBeFocused();
    await details.getByRole('button', { name: 'Save' }).focus();
    await page.keyboard.press('Escape');
    await expect(details.getByRole('textbox', { name: 'Edit what "Plan" handles' })).toHaveCount(0);
    await expect(details).toBeVisible();
    const sent = details.locator('.task-map-relations').filter({ has: page.getByRole('heading', { name: 'Sent to' }) });
    const received = details.locator('.task-map-relations').filter({ has: page.getByRole('heading', { name: 'Received from' }) });
    await expect(sent.locator('li')).toHaveText([/^Build\s*1 message, 1 card · /]);
    await expect(received.locator('li')).toHaveText([/^Research\s*1 message · /]);
    await expectLinkAffordance(sent.getByRole('button', { name: 'Build' }), '.task-map-goto-text');
    await expectLinkAffordance(received.getByRole('button', { name: 'Research' }), '.task-map-goto-text');
    // On to another task from there, by keyboard: the drawer switches in place and focus goes to its title link.
    await sent.getByRole('button', { name: 'Build' }).focus();
    await page.keyboard.press('Enter');
    await expect(mapNode(page, 'Build')).toHaveAttribute('aria-pressed', 'true');
    await expect(details.getByRole('link', { name: 'Build', exact: true })).toBeFocused();
    await expect(
      details
        .locator('.task-map-relations')
        .filter({ has: page.getByRole('heading', { name: 'Received from' }) })
        .locator('li'),
    ).toHaveCount(2);
    // Escape closes the drawer, clears selection, and returns focus to the last selected task node (Build).
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    await expect(mapNode(page, 'Build')).toHaveAttribute('aria-pressed', 'false');
    await expect(mapNode(page, 'Build')).toBeFocused();
    // Clicking Close or clicking the dimmed scrim also closes the drawer and clears selection.
    await mapNode(page, 'Plan').click();
    await expect(details).toBeVisible();
    await details.getByRole('button', { name: 'Close' }).click();
    await expect(details).toHaveCount(0);
    await expect(mapNode(page, 'Plan')).toHaveAttribute('aria-pressed', 'false');
    await mapNode(page, 'Plan').click();
    await expect(details).toBeVisible();
    await page.mouse.click(24, 200);
    await expect(details).toHaveCount(0);
    await expect(mapNode(page, 'Plan')).toHaveAttribute('aria-pressed', 'false');
    // Unlinked tasks under "Not connected yet" also open the details drawer and restore focus on Escape.
    await mapNode(page, 'Notes').click();
    await expect(details).toBeVisible();
    await expect(details.getByRole('link', { name: 'Notes', exact: true })).toBeVisible();
    await expect(details).toContainText('Not connected to another task yet.');
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    await expect(mapNode(page, 'Notes')).toBeFocused();
    // The mouse on a task while the drawer is closed shows its lines too, until it leaves.
    await mapNode(page, 'Plan').hover();
    await expect(map.locator('.task-map-line.on')).toHaveCount(2);
    await page.mouse.move(1, 1);
    await expect(map.locator('.task-map-line.on, .task-map-line.off')).toHaveCount(0);

    // Tablet portrait (768x1024): still opens as a right-side drawer with room for the scrim on the left.
    await page.setViewportSize({ width: 768, height: 1024 });
    await mapNode(page, 'Plan').click();
    await expect(details).toBeVisible();
    await expect
      .poll(() => details.evaluate((el) => Math.abs(el.getBoundingClientRect().right - window.innerWidth)))
      .toBeLessThanOrEqual(1);
    const tabletGeo = await details.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        right: Math.abs(r.right - window.innerWidth),
        height: Math.abs(r.height - window.innerHeight),
        left: r.left,
        overflowX: el.scrollWidth - el.clientWidth,
      };
    });
    expect(tabletGeo.right).toBeLessThanOrEqual(1);
    expect(tabletGeo.height).toBeLessThanOrEqual(1);
    expect(tabletGeo.left).toBeGreaterThanOrEqual(47);
    expect(tabletGeo.overflowX).toBeLessThanOrEqual(0);
    await details.getByRole('button', { name: 'Close' }).click();
    await expect(details).toHaveCount(0);

    // Still the map after a reload.
    await page.reload();
    await expect(views.getByRole('radio', { name: 'Map' })).toBeChecked();
    await expect(map).toBeVisible();

    // Too narrow for its columns at their narrowest: the same columns, each 160 wide or more, scrolling sideways inside
    // the map's own box, its right side fading out; the page does not scroll sideways.
    await page.setViewportSize({ width: 360, height: 800 });
    await expect.poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
    await expect(map.locator('.task-map-waypoint')).toHaveCount(1);
    await expect(map.locator('.task-map-line')).toHaveCount(3);
    expect((await box('Research')).width).toBeGreaterThanOrEqual(160);
    expect((await box('Research')).x + (await box('Research')).width).toBeLessThan((await box('Plan')).x);
    expect((await box('Plan')).x + (await box('Plan')).width).toBeLessThan((await box('Build')).x);
    const [researchNarrow, buildNarrow] = [await box('Research'), await box('Build')];
    expect(Math.abs(researchNarrow.y + researchNarrow.height / 2 - (buildNarrow.y + buildNarrow.height / 2))).toBeLessThanOrEqual(1);
    await expect(page.locator('.task-map-more.right')).toHaveCount(1);
    await expect(page.locator('.task-map-more.left')).toHaveCount(0);
    expect(await page.locator('.task-page').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    // Reached by the keyboard, a task partly past the box's side comes into its sight, unselected.
    expect(await shownWhole(page, 'Plan')).toBe(false);
    await mapNode(page, 'Research').focus();
    // macOS WebKit uses Option+Tab to include buttons in keyboard navigation.
    const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
    await page.keyboard.press(tab);
    await expect(mapNode(page, 'Plan')).toBeFocused();
    await expect.poll(() => shownWhole(page, 'Plan')).toBe(true);
    await expect(mapNode(page, 'Plan')).toHaveAttribute('aria-pressed', 'false');
    // On to Build, at the map's end; then to Notes, with no line, listed below the box: the box stays where it is.
    await page.keyboard.press(tab);
    await expect(mapNode(page, 'Build')).toBeFocused();
    await expect.poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThanOrEqual(1);
    const end = await view.evaluate((el) => el.scrollLeft);
    await page.keyboard.press(tab);
    await expect(mapNode(page, 'Notes')).toBeFocused();
    expect(
      await view.evaluate(async (el) => {
        for (let i = 0; i < 5; i++) await new Promise((done) => requestAnimationFrame(() => done(undefined)));
        return el.scrollLeft;
      }),
    ).toBe(end);
    // On a phone width (360px): opens as a bottom-up sheet growing from the bottom, with rounded top corners.
    await view.evaluate((el) => el.scrollTo({ left: 0, behavior: 'instant' }));
    await mapNode(page, 'Research').click();
    await expect(details).toBeVisible();
    await expect
      .poll(() => details.evaluate((el) => Math.abs(el.getBoundingClientRect().bottom - window.innerHeight)))
      .toBeLessThanOrEqual(1);
    const sheetGeo = await details.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return {
        left: Math.abs(r.left),
        width: Math.abs(r.width - window.innerWidth),
        bottom: Math.abs(r.bottom - window.innerHeight),
        top: r.top,
        radiusTopLeft: s.borderTopLeftRadius,
        radiusTopRight: s.borderTopRightRadius,
        radiusBottomLeft: s.borderBottomLeftRadius,
        overflowX: el.scrollWidth - el.clientWidth,
      };
    });
    expect(sheetGeo.left).toBeLessThanOrEqual(1);
    expect(sheetGeo.width).toBeLessThanOrEqual(1);
    expect(sheetGeo.bottom).toBeLessThanOrEqual(1);
    expect(sheetGeo.top).toBeGreaterThanOrEqual(48);
    expect(sheetGeo.radiusTopLeft).toBe('14px');
    expect(sheetGeo.radiusTopRight).toBe('14px');
    expect(sheetGeo.radiusBottomLeft).toBe('0px');
    expect(sheetGeo.overflowX).toBeLessThanOrEqual(0);
    // Out of the box's sight, a task selected from another's details scrolls into it: the map's box alone.
    await details
      .locator('.task-map-relations')
      .filter({ has: page.getByRole('heading', { name: 'Sent to' }) })
      .getByRole('button', { name: 'Build' })
      .click();
    await expect(mapNode(page, 'Build')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => shownWhole(page, 'Build')).toBe(true);
    await expect(page.locator('.task-map-more.left')).toHaveCount(1);
    await expect(page.locator('.task-map-more.right')).toHaveCount(0);
    await details.getByRole('button', { name: 'Close' }).click();
    await expect(details).toHaveCount(0);
    // Clicked with the mouse where it shows, a task partly past the box's side scrolls into it whole as well, the page
    // staying where it is and its lines highlighted behind the sheet.
    await view.evaluate((el) => el.scrollTo({ left: 0, behavior: 'instant' }));
    await view.scrollIntoViewIfNeeded();
    expect(await shownWhole(page, 'Plan')).toBe(false);
    const pageAt = await page.locator('.task-page').evaluate((el) => el.scrollTop);
    const [part, shown] = [await box('Plan'), (await view.boundingBox())!];
    await page.mouse.click((part.x + shown.x + shown.width) / 2, part.y + part.height / 2);
    await expect(mapNode(page, 'Plan')).toHaveAttribute('aria-pressed', 'true');
    await expect(details).toBeVisible();
    await expect.poll(() => shownWhole(page, 'Plan')).toBe(true);
    await expect(map.locator('.task-map-line.on')).toHaveCount(2);
    expect(await page.locator('.task-page').evaluate((el) => el.scrollTop)).toBe(pageAt);
    expect(await page.locator('.task-page').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await details.getByRole('button', { name: 'Close' }).click();
    await expect(details).toHaveCount(0);
    await views.getByRole('radio', { name: 'List' }).click();
    await expect(page.locator('.task-thread')).toHaveCount(4);
    await expect(map).toHaveCount(0);
    await page.reload();
    await expect(views.getByRole('radio', { name: 'Map' })).toBeChecked();
    await expect(page.locator('.task-thread')).toHaveCount(0);
  });

  test('a map taller than its box scrolls up and down inside it, 560 high at most, the page staying put, its sides fading where there is more', async ({
    page,
    relay,
  }) => {
    test.setTimeout(60_000);
    const parts = Array.from({ length: 9 }, (_, i) => `Part ${i + 1}`);
    const { id, chats } = await projectWithChats(relay, 'Launch', ['Plan', ...parts]);
    for (const part of parts)
      await relay.api(`/api/conversations/${chats[part]}/task-depends`, { method: 'PUT', body: { dependsOn: [chats.Plan] } });
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto(`${relay.base}/#/task/${id}`);
    const map = page.getByRole('group', { name: 'Map of the tasks in "Launch"' });
    const view = page.locator('.task-map-view');
    await expect(map.locator('.task-map-line.dotted')).toHaveCount(9);
    // Nine tasks in a column: taller than the box, which is 560 high and scrolls down inside; nothing sideways.
    expect(await view.evaluate((el) => el.clientHeight)).toBe(560);
    expect(await view.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
    expect(await view.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect(page.locator('.task-map-more.bottom')).toHaveCount(1);
    await expect(page.locator('.task-map-more.top')).toHaveCount(0);
    // The wheel over the map scrolls the map, not the page.
    const scroller = page.locator('.task-page');
    await view.evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
    const pageAt = await scroller.evaluate((el) => el.scrollTop);
    await mapNode(page, 'Plan').hover();
    await page.mouse.wheel(0, 150);
    await expect.poll(() => view.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(page.locator('.task-map-more.top')).toHaveCount(1);
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(pageAt);
    await view.evaluate((el) => el.scrollTo({ top: 0 }));
    await expect(page.locator('.task-map-more.top')).toHaveCount(0);
    // Clicked with the mouse, a task opens its details drawer and highlights its line without scrolling the page.
    const details = page.getByRole('dialog', { name: 'Task details', exact: true });
    await mapNode(page, 'Part 1').click();
    await expect(details).toBeVisible();
    await expect(mapNode(page, 'Part 1')).toHaveAttribute('aria-pressed', 'true');
    await expect(map.locator('.task-map-line.on')).toHaveCount(1);
    await expect(mapNode(page, 'Part 1')).not.toHaveClass(/\bdim\b/);
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(pageAt);
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    // A task cut by the box's bottom, clicked just above that edge: the box scrolls it into sight whole and opens its
    // drawer, keeping it highlighted even though the next task scrolled under the pointer's old coordinates.
    const cutAtBottom = () =>
      view.evaluate((el) => {
        const nodes = [...el.querySelectorAll<HTMLElement>('.task-map-node')];
        nodes.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
        const [task, below] = nodes.slice(-2) as [HTMLElement, HTMLElement];
        const [r, o] = [task.getBoundingClientRect(), el.getBoundingClientRect()];
        el.scrollTo({ top: el.scrollTop + r.top + r.height / 2 - o.bottom, behavior: 'instant' });
        return [task, below].map((node) => node.querySelector('.task-map-node-name')!.textContent!) as [string, string];
      });
    const [cut, next] = await cutAtBottom();
    const [part, shown] = [(await mapNode(page, cut).boundingBox())!, (await view.boundingBox())!];
    const [x, y] = [part.x + part.width / 2, shown.y + shown.height - 3];
    await page.mouse.click(x, y);
    await expect(details).toBeVisible();
    await expect(details.getByRole('link', { name: cut, exact: true })).toBeVisible();
    await expect(mapNode(page, cut)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => shownWhole(page, cut)).toBe(true);
    await expect(mapNode(page, next)).toHaveClass(/\bdim\b/);
    await expect(mapNode(page, cut)).not.toHaveClass(/\bdim\b/);
    // Closing the drawer clears selection; moving the pointer away leaves nothing dimmed.
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    await expect(map.locator('.task-map-node[aria-pressed="true"]')).toHaveCount(0);
    await page.mouse.move(1, 1);
    await expect(map.locator('.task-map-node.dim')).toHaveCount(0);
    await view.evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
    // Selected from Plan's details drawer, the last part, below the box's sight, scrolls into it.
    expect(await shownWhole(page, 'Part 9')).toBe(false);
    await mapNode(page, 'Plan').click();
    await details
      .locator('.task-map-relations')
      .filter({ has: page.getByRole('heading', { name: 'Needed by' }) })
      .getByRole('button', { name: 'Part 9' })
      .click();
    await expect(mapNode(page, 'Part 9')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => shownWhole(page, 'Part 9')).toBe(true);
    await expect(page.locator('.task-map-more.bottom')).toHaveCount(0);
    await expect(page.locator('.task-map-more.top')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    // On a shorter screen (a phone on its side, a small window), the box is 60% of its height.
    await page.setViewportSize({ width: 1280, height: 600 });
    await expect.poll(() => view.evaluate((el) => el.clientHeight)).toBe(360);
    // When task details overflow vertically, the drawer body scrolls cleanly with its header pinned (desktop & phone).
    for (const [width, height] of [
      [1280, 420],
      [390, 420],
    ] as const) {
      await page.setViewportSize({ width, height });
      await mapNode(page, 'Plan').click();
      await expect(details).toBeVisible();
      await expect
        .poll(() => details.evaluate((el) => Math.abs(el.getBoundingClientRect().bottom - window.innerHeight)))
        .toBeLessThanOrEqual(1);
      const scrollState = await details.evaluate((el) => {
        const head = el.querySelector<HTMLElement>('.task-map-drawer-head')!;
        const body = el.querySelector<HTMLElement>('.task-map-drawer-body')!;
        const headTopBefore = head.getBoundingClientRect().top;
        body.scrollTop = body.scrollHeight;
        return {
          overflowY: body.scrollHeight - body.clientHeight,
          scrolledTo: body.scrollTop,
          headShift: Math.abs(head.getBoundingClientRect().top - headTopBefore),
        };
      });
      expect(scrollState.overflowY, `${width}x${height}`).toBeGreaterThan(0);
      expect(scrollState.scrolledTo, `${width}x${height}`).toBeGreaterThan(0);
      expect(scrollState.headShift, `${width}x${height}`).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await expect(details).toHaveCount(0);
    }
  });

  test('a new task can depend on tasks of the project: the map draws it at once, dotted, and its row changes it, never into a loop', async ({
    page,
    relay,
  }) => {
    test.setTimeout(60_000);
    const { id, chats } = await projectWithChats(relay, 'Launch', ['Research', 'Plan']);
    await page.goto(`${relay.base}/#/task/${id}`);
    await page.getByRole('link', { name: 'New task in the project “Launch”' }).click();
    const picker = page.getByRole('group', { name: 'Depends on (optional)' });
    await expect(picker.getByRole('checkbox')).toHaveCount(2);
    await picker.getByRole('checkbox', { name: 'Research' }).check();
    await submitFirstQuestion(page, 'Build the API e2e:team=claude');
    const built = chatId(page);
    // Depending on Research from the moment it was made, before its first turn has answered.
    const board = await relay.api<TaskBoard>(`/api/groups/${id}/task`);
    expect(board.threads.find((th) => th.id === built)?.dependsOn).toEqual([chats.Research]);
    const title = board.threads.find((th) => th.id === built)!.title;

    // On the map, which the board opens on, at once: a dotted line from Research, Plan apart; the legend says what dots are.
    await page.goto(`${relay.base}/#/task/${id}`);
    await expect(page.getByRole('radiogroup', { name: 'Show tasks as' }).getByRole('radio', { name: 'Map' })).toBeChecked();
    const map = page.getByRole('group', { name: 'Map of the tasks in "Launch"' });
    await expect(map.locator('.task-map-line.dotted')).toHaveCount(1);
    await expect(page.locator('.task-map-unlinked .task-map-node-name')).toHaveText(['Plan']);
    await expect(page.locator('.task-map-legend')).toContainText('Dotted: depends on');
    const box = async (t: string) => (await mapNode(page, t).boundingBox())!;
    expect((await box('Research')).x + (await box('Research')).width).toBeLessThan((await box(title)).x);

    // Its details drawer lists what it depends on; its ⋯ there adds Plan (Escape cancels editor without closing drawer).
    await mapNode(page, title).click();
    const details = page.getByRole('dialog', { name: 'Task details', exact: true });
    const dependsOn = details.locator('.task-map-relations').filter({ has: page.getByRole('heading', { name: 'Depends on' }) });
    await expect(dependsOn.locator('li')).toHaveText(['Research']);
    await details.getByRole('button', { name: `More for "${title}"` }).click();
    await page.getByRole('menuitem', { name: 'Edit what it depends on' }).click();
    const editor = details.getByRole('group', { name: `What "${title}" depends on` });
    await expect(editor.getByRole('checkbox', { name: 'Research' })).toBeChecked();
    await editor.getByRole('checkbox', { name: 'Plan' }).check();
    await details.getByRole('button', { name: 'Save' }).click();
    await expect(map.locator('.task-map-line.dotted')).toHaveCount(2);
    await expect(page.locator('.task-map-unlinked')).toHaveCount(0);
    await expect(dependsOn.locator('li')).toHaveText(['Research', 'Plan']);

    // Switch to Research from inside the drawer: needed by it, which it cannot depend on in turn.
    await dependsOn.getByRole('button', { name: 'Research' }).click();
    await expect(details.locator('.task-map-relations').filter({ has: page.getByRole('heading', { name: 'Needed by' }) })).toContainText(
      title,
    );
    await details.getByRole('button', { name: 'More for "Research"' }).click();
    await page.getByRole('menuitem', { name: 'Edit what it depends on' }).click();
    const loop = details.locator('.task-depends-option').filter({ hasText: title });
    await expect(loop.getByRole('checkbox')).toBeDisabled();
    await expect(loop).toContainText('depends on this task');
    // Escape cancels the dependency editor while keeping the task details drawer open.
    await page.keyboard.press('Escape');
    await expect(details.getByRole('group', { name: 'What "Research" depends on' })).toHaveCount(0);
    await expect(details).toBeVisible();
    await details.getByRole('button', { name: 'Close' }).click();
    await expect(details).toHaveCount(0);
    await expect(
      relay.api(`/api/conversations/${chats.Research}/task-depends`, { method: 'PUT', body: { dependsOn: [built] } }),
    ).rejects.toThrow(/: 400 /);

    // The list says it on its row.
    await page.getByRole('radiogroup', { name: 'Show tasks as' }).getByRole('radio', { name: 'List' }).click();
    await expect(page.locator('.task-thread').filter({ hasText: title }).locator('.task-depends-line')).toHaveText(
      'Depends on: Research, Plan',
    );
  });

  test('complex task map defaults to compact density, zooms and fits to view, highlights full lineage, isolates a chain, filters status, and expands fullscreen with side-by-side details', async ({
    page,
    relay,
  }) => {
    test.setTimeout(60_000);
    // 8 linked tasks arranged in two parallel chains:
    // Chain 1 (4 layers): Spec -> Core -> UI -> Release
    // Chain 2 (4 layers): Audio -> Mix -> VFX -> QA (with Spec -> QA cross-link)
    const names = ['Spec', 'Core', 'UI', 'Release', 'Audio', 'Mix', 'VFX', 'QA'];
    const { id, chats } = await projectWithChats(relay, 'BigGame', names);
    const dep = (child: string, parents: string[]) =>
      relay.api(`/api/conversations/${chats[child]}/task-depends`, {
        method: 'PUT',
        body: { dependsOn: parents.map((p) => chats[p]!) },
      });
    await dep('Core', ['Spec']);
    await dep('UI', ['Core']);
    await dep('Release', ['UI']);
    await dep('Mix', ['Audio']);
    await dep('VFX', ['Mix']);
    await dep('QA', ['VFX']);

    // Assign cards so we can verify compact vs detailed card list preview AND Active / Needs attention filters:
    // Spec has 1 done card (finished), Core has 1 blocked card (attention), UI has 1 doing card (active).
    await relay.api(`/api/groups/${id}/task/cards`, { method: 'POST', body: { title: 'Spec doc', status: 'done', threadId: chats.Spec } });
    await relay.api(`/api/groups/${id}/task/cards`, {
      method: 'POST',
      body: { title: 'Physics fix', status: 'blocked', threadId: chats.Core },
    });
    await relay.api(`/api/groups/${id}/task/cards`, { method: 'POST', body: { title: 'HUD layout', status: 'doing', threadId: chats.UI } });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${relay.base}/#/task/${id}`);
    const map = page.getByRole('group', { name: 'Map of the tasks in "BigGame"' });
    await expect(map.locator('.task-map-node')).toHaveCount(8);

    // 1. 8 linked tasks (>= 7) defaults to Compact density: progress bar shows, inline card preview list is hidden.
    const densityGroup = page.getByRole('radiogroup', { name: 'Node density' });
    await expect(densityGroup.getByRole('radio', { name: 'Compact' })).toBeChecked();
    await expect(map).toHaveClass(/\bcompact\b/);
    await expect(map.locator('.task-map-node-card-list')).toHaveCount(0);
    await expect(mapNode(page, 'Core').locator('.task-map-node-cards-ratio')).toHaveText('0/1');

    // Switching to Detailed reveals the inline assigned card preview titles.
    await densityGroup.getByRole('radio', { name: 'Detailed' }).click();
    await expect(map).not.toHaveClass(/\bcompact\b/);
    await expect(mapNode(page, 'Core').locator('.task-map-node-card-list')).toContainText('Physics fix');
    await densityGroup.getByRole('radio', { name: 'Compact' }).click();

    // 2. Full upstream & downstream lineage highlighting on hover: hovering Core lights Spec (direct), UI (direct),
    // and Release (2-hop downstream chain), while Audio/Mix/VFX/QA dim.
    await mapNode(page, 'Core').hover();
    await expect(map.locator('.task-map-line.on')).toHaveCount(2); // Spec->Core, Core->UI
    await expect(map.locator('.task-map-line.chain')).toHaveCount(1); // UI->Release
    await expect(map.locator('.task-map-line.off')).toHaveCount(3); // Audio->Mix->VFX->QA
    await expect(mapNode(page, 'Release')).toHaveClass(/\bchain\b/);
    await expect(mapNode(page, 'Release')).not.toHaveClass(/\bdim\b/);
    await expect(mapNode(page, 'Audio')).toHaveClass(/\bdim\b/);
    await page.mouse.move(1, 1);

    // 3. Clicking Core opens the details drawer showing transitive upstream/downstream counts + "Show only this chain".
    await mapNode(page, 'Core').click();
    const details = page.getByRole('dialog', { name: 'Task details', exact: true });
    await expect(details).toBeVisible();
    await expect(details).toContainText('1 upstream · 2 downstream');
    await details.getByRole('button', { name: 'Show only this chain' }).click();
    // Inline isolation closes the modal drawer and re-lays out ONLY the 4 tasks in Core's chain.
    await expect(details).toHaveCount(0);
    await expect(map.locator('.task-map-node')).toHaveCount(4);
    await expect(page.locator('.task-map-focus-bar')).toContainText('Showing only "Core" and its chain');
    await expect(mapNode(page, 'Audio')).toHaveCount(0);
    await page.locator('.task-map-focus-bar').getByRole('button', { name: 'Show all tasks' }).click();
    await expect(map.locator('.task-map-node')).toHaveCount(8);

    // 4. Status quick filters: Active hides finished Spec (all cards done), Needs attention shows blocked Core.
    const filterGroup = page.getByRole('radiogroup', { name: 'Filter tasks by status' });
    await filterGroup.getByRole('radio', { name: /Active/ }).click();
    await expect(mapNode(page, 'Spec')).toHaveCount(0);
    await expect(mapNode(page, 'Core')).toHaveCount(1);
    await filterGroup.getByRole('radio', { name: /Needs attention/ }).click();
    await expect(page.locator('.task-map-unlinked .task-map-node-name')).toHaveText(['Core']);
    await page.getByRole('button', { name: 'Show all tasks' }).click();
    await expect(map.locator('.task-map-node')).toHaveCount(8);

    // 5. Zoom controls & Fit to view: zoom icons stay uncrushed (>= 12px), zoom out drops below 100%, reset returns to 100%,
    // Fit on an already-fitting map stays at 100%, Fit on a narrow viewport fits cleanly, and repeated Fit clicks are idempotent.
    for (const label of ['Zoom out', 'Zoom in']) {
      const iconBox = await page.getByRole('button', { name: label }).locator('svg').boundingBox();
      expect(iconBox?.width ?? 0, `${label} icon width`).toBeGreaterThanOrEqual(12);
    }
    await page.getByRole('button', { name: 'Fit' }).click();
    await expect(page.locator('.task-map-zoom-pct')).toHaveText('100%');
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await expect(page.locator('.task-map-zoom-pct')).toHaveText('85%');
    await page.locator('.task-map-zoom-pct').click();
    await expect(page.locator('.task-map-zoom-pct')).toHaveText('100%');

    await page.setViewportSize({ width: 640, height: 800 });
    const view = page.locator('.task-map-view');
    await expect.poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
    // Drag-to-pan on empty canvas margin moves scrollLeft smoothly without selecting a node.
    const viewBox = (await view.boundingBox())!;
    await page.mouse.move(viewBox.x + viewBox.width - 20, viewBox.y + 8);
    await page.mouse.down();
    await page.mouse.move(viewBox.x + 20, viewBox.y + 8, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => view.evaluate((el) => el.scrollLeft)).toBeGreaterThan(20);
    await page.getByRole('button', { name: 'Fit' }).click();
    await expect.poll(() => page.locator('.task-map-zoom-pct').textContent()).not.toBe('100%');
    const fittedPct = await page.locator('.task-map-zoom-pct').textContent();
    await expect.poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(2);
    // Clicking Fit repeatedly must stay idempotent (never progressively shrink toward 35%).
    await page.getByRole('button', { name: 'Fit' }).click();
    await page.getByRole('button', { name: 'Fit' }).click();
    await expect(page.locator('.task-map-zoom-pct')).toHaveText(fittedPct!);
    await page.locator('.task-map-zoom-pct').click();

    // 6. Fullscreen expanded canvas: desktop (> 820px) shows non-blocking side-by-side details without scrim;
    // filtering out the selected task clears selection (never dimming the remaining visible map);
    // Escape closes details pane first, then closes fullscreen and restores focus to the Expand button.
    await page.setViewportSize({ width: 1280, height: 900 });
    const expandBtn = page.getByRole('button', { name: 'Expand' });
    await expandBtn.click();
    const fs = page.getByRole('dialog', { name: 'Task map · BigGame' });
    await expect(fs).toBeVisible();
    await fs.locator('.task-map-node').filter({ hasText: 'Spec' }).click();
    const aside = fs.locator('.task-map-fs-aside');
    await expect(aside).toBeVisible();
    await expect(page.locator('.task-map-drawer-scrim')).toHaveCount(0);
    // Filtering to Active hides finished Spec: selection clears automatically so zero visible nodes remain dimmed.
    await fs
      .getByRole('radiogroup', { name: 'Filter tasks by status' })
      .getByRole('radio', { name: /Active/ })
      .click();
    await expect(aside).toHaveCount(0);
    await expect(fs.locator('.task-map-node.dim')).toHaveCount(0);
    await fs.getByRole('radiogroup', { name: 'Filter tasks by status' }).getByRole('radio', { name: 'All' }).click();
    // Navigating to a linked task inside the side-by-side details updates selection live on the left canvas.
    await fs.locator('.task-map-node').filter({ hasText: 'Core' }).click();
    await expect(aside).toBeVisible();
    await aside.getByRole('button', { name: 'UI' }).click();
    await expect(fs.locator('.task-map-node').filter({ hasText: 'UI' })).toHaveAttribute('aria-pressed', 'true');
    // First Escape closes the side-by-side details pane; second Escape closes fullscreen and returns focus to Expand.
    await page.keyboard.press('Escape');
    await expect(aside).toHaveCount(0);
    await expect(fs).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(fs).toHaveCount(0);
    await expect(expandBtn).toBeFocused();

    // Narrow phone (320px): toolbar wraps cleanly with zero page horizontal overflow, and fullscreen details use bottom sheet.
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await page.locator('.task-page').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'Expand' }).click();
    await expect(fs).toBeVisible();
    expect(await fs.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await fs.locator('.task-map-node').filter({ hasText: 'Core' }).click();
    await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Task details', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(fs).toHaveCount(0);
  });

  test('completed requirements-clarification chat is excluded from Active and Needs attention filters and never accumulates waiting broadcast counts', async ({
    page,
    relay,
  }) => {
    const project = await relay.api<{ id: string }>('/api/groups', { body: { name: 'Game' } });
    await relay.api(`/api/groups/${project.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Ship LAN multiplayer', start: 'clarify' },
    });
    const clarify = await relay.api<{ conversationId: string }>(`/api/groups/${project.id}/task/clarify`, { method: 'POST', body: {} });
    const discId = clarify.conversationId;
    await page.goto(`${relay.base}/#/c/${discId}`);
    await finishedReply(page, 'Lead member');

    // Create two linked execution tasks: Spec (all cards done => finished) -> LAN E2E (blocked card => needs attention).
    const makeTask = async (title: string) => {
      const created = await relay.api<Conversation>('/api/conversations', {
        body: {
          title,
          groupId: project.id,
          agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'You are Claude.' }],
          settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
        },
      });
      return created.id;
    };
    const specId = await makeTask('Spec');
    const e2eId = await makeTask('LAN E2E');
    await relay.api(`/api/conversations/${e2eId}/task-depends`, { method: 'PUT', body: { dependsOn: [specId] } });
    await relay.api(`/api/groups/${project.id}/task/cards`, {
      method: 'POST',
      body: { title: 'Spec card', status: 'done', threadId: specId },
    });
    await relay.api(`/api/groups/${project.id}/task/cards`, {
      method: 'POST',
      body: { title: 'E2E check', status: 'blocked', threadId: e2eId },
    });

    // Send broadcast project messages: they must never accumulate on the discovery chat.
    for (let i = 1; i <= 3; i++) {
      await relay.api(`/api/groups/${project.id}/task/messages`, { body: { text: `Broadcast update ${i}` } });
    }

    // Confirm inside the discovery chat that requirements clarification shows completed and hides the composer.
    await page.goto(`${relay.base}/#/c/${discId}`);
    await expect(page.locator('.discovery-bar-heading')).toContainText('Requirements clarified');
    await expect(page.locator('.composer')).toHaveCount(0);

    // Open the project Task Map on desktop and mobile widths: completed discovery appears under All (with zero
    // waiting-message badge), and is excluded from both Active and Needs attention filters & counts.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${relay.base}/#/task/${project.id}`);
    const filterGroup = page.getByRole('radiogroup', { name: 'Filter tasks by status' });
    await expect(filterGroup.getByRole('radio', { name: /Active/ })).toContainText('1');
    await expect(filterGroup.getByRole('radio', { name: /Needs attention/ })).toContainText('1');

    // All shows Clarify requirements as an unlinked completed node with no waiting mail badge.
    const discNode = page.locator('.task-map-unlinked .task-map-node').filter({ hasText: 'Clarify requirements' });
    await expect(discNode).toHaveCount(1);
    await expect(discNode.locator('.task-map-waiting')).toHaveCount(0);

    // Active hides both finished Spec and completed Clarify requirements, showing only LAN E2E.
    await filterGroup.getByRole('radio', { name: /Active/ }).click();
    await expect(page.locator('.task-map-unlinked .task-map-node-name')).toHaveText(['LAN E2E']);

    // Needs attention hides completed Clarify requirements too, showing only LAN E2E.
    await filterGroup.getByRole('radio', { name: /Needs attention/ }).click();
    await expect(page.locator('.task-map-unlinked .task-map-node-name')).toHaveText(['LAN E2E']);

    // Mobile width (390px) keeps the same clean filter counts and layout without horizontal overflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('.task-map-unlinked .task-map-node-name')).toHaveText(['LAN E2E']);
    expect(await page.locator('.task-page').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    // List view & MessageComposer: discovery row shows no waiting messages, and composer omits discovery from recipients.
    await showTaskList(page);
    const discRow = page.locator('.task-thread').filter({ hasText: 'Clarify requirements' });
    await expect(discRow).toHaveCount(1);
    await expect(discRow.locator('.task-waiting-count')).toHaveCount(0);
    const toSelect = page.locator('.task-composer-to select');
    await expect(toSelect.locator('option', { hasText: 'Clarify requirements' })).toHaveCount(0);
  });

  test.describe('on a phone, by touch', () => {
    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
    test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, lang: 'zh-TW' });

    test('a message too long to send: its line on the reply’s card wraps, what it said folds under a line 44 to tap, the page never sideways', async ({
      page,
      relay,
    }) => {
      const { id, chats } = await projectWithChats(relay, '摘要', ['整理', '對比']);
      await sendInProject(relay, id, chats['整理']!, '摘要好了 e2e:tasklong=對比', 1);
      await page.goto(`${relay.base}/#/c/${chats['整理']}`);
      const reply = await finishedReply(page, 'Claude');
      const line = reply.locator('.task-part li').first();
      await expect(line).toContainText(/^沒有傳給「對比」：訊息有 5,6\d\d 字，超過一則最多的 4,000 字，不會截斷送出/);
      const summary = line.locator('.task-part-fold > summary');
      await expect(summary).toHaveText(/^顯示它寫的內容（5,6\d\d 字）$/);
      expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await summary.tap();
      await expect(line.locator('.task-part-fold > .task-part-quote')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    test('the map of tasks keeps its columns as on a desktop, scrolling sideways inside its own box by touch, its tasks and buttons 44 to tap, the page never sideways', async ({
      page,
      relay,
      browserName,
    }) => {
      test.setTimeout(60_000);
      const { id, chats } = await projectWithChats(relay, '產品化', ['市場研究', '定位']);
      await sendInProject(relay, id, chats['市場研究']!, '競品定價已整理好 e2e:taskmsg=定位', 1);
      await page.goto(`${relay.base}/#/task/${id}`);
      const views = page.getByRole('radiogroup', { name: '任務的顯示方式' });
      await expect(views.getByRole('radio')).toHaveText(['關聯圖', '辦公室', '列表']);
      await expect(views.getByRole('radio', { name: '關聯圖' })).toBeChecked();
      const map = page.getByRole('group', { name: '專案「產品化」的任務關聯圖' });
      const view = page.locator('.task-map-view');
      await expect(map.locator('.task-map-line')).toHaveCount(1);
      // As on a desktop: 定位 right of 市場研究, each at least 160 wide, past the box's right side, which fades out.
      const [from, to] = [(await mapNode(page, '市場研究').boundingBox())!, (await mapNode(page, '定位').boundingBox())!];
      expect(from.width).toBeGreaterThanOrEqual(160);
      expect(from.x + from.width).toBeLessThan(to.x);
      expect(from.y).toBe(to.y);
      expect(await view.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
      await expect(page.locator('.task-map-more.right')).toHaveCount(1);
      await expect(page.locator('.task-map-more.left')).toHaveCount(0);
      // Tapped, though partly past the box's right side: the box alone scrolls to show it whole, that side no longer
      // fading; its details rise from the bottom as a sheet (matching the onboarding tour).
      expect(await shownWhole(page, '定位')).toBe(false);
      await mapNode(page, '定位').tap();
      await expect(mapNode(page, '定位')).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => shownWhole(page, '定位')).toBe(true);
      await expect(page.locator('.task-map-more.right')).toHaveCount(0);
      await expect(page.locator('.task-map-more.left')).toHaveCount(1);
      const details = page.getByRole('dialog', { name: '任務詳情', exact: true });
      await expect(details).toBeVisible();
      await expect(details.getByRole('link', { name: '定位', exact: true })).toBeInViewport();
      await expect(details.locator('.task-map-relations li')).toHaveText([/^市場研究\s*1 則訊息 · /]);
      await expectLinkAffordance(details.getByRole('link', { name: '定位', exact: true }), '.conv-title-text');
      await expectLinkAffordance(details.getByRole('button', { name: '市場研究' }), '.task-map-goto-text');
      // Bottom sheet geometry on phone: anchored to bottom, full width, grows up from bottom (top >= 48), rounded top
      // corners, header aligned within 1px, and Close's ::after touch reach >= 44px.
      await expect
        .poll(() => details.evaluate((el) => Math.abs(el.getBoundingClientRect().bottom - window.innerHeight)))
        .toBeLessThanOrEqual(1);
      const mobileSheet = await details.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        const h = el.querySelector('.task-map-drawer-head h2')!.getBoundingClientRect();
        const closeBtn = el.querySelector('.task-map-drawer-head .relay-dialog-close')!;
        const c = closeBtn.getBoundingClientRect();
        const reach = parseFloat(getComputedStyle(closeBtn, '::after').height);
        return {
          left: Math.abs(r.left),
          width: Math.abs(r.width - window.innerWidth),
          bottom: Math.abs(r.bottom - window.innerHeight),
          top: r.top,
          radiusTop: s.borderTopLeftRadius,
          headAlign: Math.abs(h.top + h.height / 2 - (c.top + c.height / 2)),
          closeReach: reach,
          overflowX: el.scrollWidth - el.clientWidth,
        };
      });
      expect(mobileSheet.left).toBeLessThanOrEqual(1);
      expect(mobileSheet.width).toBeLessThanOrEqual(1);
      expect(mobileSheet.bottom).toBeLessThanOrEqual(1);
      expect(mobileSheet.top).toBeGreaterThanOrEqual(48);
      expect(mobileSheet.radiusTop).toBe('14px');
      expect(mobileSheet.headAlign).toBeLessThanOrEqual(1);
      expect(mobileSheet.closeReach).toBeGreaterThanOrEqual(44);
      expect(mobileSheet.overflowX).toBeLessThanOrEqual(0);
      for (const control of [
        views.getByRole('radio', { name: '關聯圖' }),
        views.getByRole('radio', { name: '列表' }),
        page.getByRole('radiogroup', { name: '篩選任務狀態' }).getByRole('radio', { name: '全部' }),
        page.getByRole('radiogroup', { name: '節點顯示密度' }).getByRole('radio', { name: '詳細' }),
        page.getByRole('button', { name: '全覽' }),
        page.getByRole('button', { name: '放大檢視' }),
        mapNode(page, '市場研究'),
        mapNode(page, '定位'),
        details.getByRole('link', { name: '定位', exact: true }),
        details.getByRole('button', { name: '「定位」的更多動作' }),
        details.getByRole('button', { name: '市場研究' }),
        details.getByRole('button', { name: '只看相關任務' }),
      ]) {
        expect((await control.boundingBox())!.height, await control.evaluate((el) => el.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44);
      }
      // Phone inline toolbar stays strictly 2 rows: Row 1 holds views, density, Fit and Expand; Row 2 holds the status filter.
      const row1Boxes = await Promise.all([
        views.getByRole('radio', { name: '關聯圖' }).boundingBox(),
        page.getByRole('radiogroup', { name: '節點顯示密度' }).getByRole('radio', { name: '詳細' }).boundingBox(),
        page.getByRole('button', { name: '全覽' }).boundingBox(),
        page.getByRole('button', { name: '放大檢視' }).boundingBox(),
      ]);
      const row2Box = (await page.getByRole('radiogroup', { name: '篩選任務狀態' }).boundingBox())!;
      for (const box of row1Boxes) {
        expect(Math.abs(box!.y + box!.height / 2 - (row1Boxes[0]!.y + row1Boxes[0]!.height / 2))).toBeLessThanOrEqual(4);
      }
      expect(row1Boxes[2]!.width).toBeGreaterThanOrEqual(44);
      expect(row1Boxes[3]!.width).toBeGreaterThanOrEqual(44);
      expect(row2Box.y).toBeGreaterThanOrEqual(row1Boxes[0]!.y + row1Boxes[0]!.height - 4);
      expect(await page.locator('.task-page').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      // Its line runs from 市場研究's right edge to its arrow at 定位's left (its shape, without its stroke).
      const ends = await map.evaluate((el) => {
        const box = el.querySelector<SVGPathElement>('.task-map-path')!.getBBox();
        const svg = el.querySelector('svg.task-map-lines')!.getBoundingClientRect();
        const [a, b] = [...el.querySelectorAll('.task-map-node')].map((node) => node.getBoundingClientRect());
        return { left: svg.left + box.x, right: svg.left + box.x + box.width, from: a!.right, to: b!.left };
      });
      expect(Math.abs(ends.left - ends.from), JSON.stringify(ends)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(ends.right + 7 - ends.to), JSON.stringify(ends)).toBeLessThanOrEqual(0.5);
      // From its details sheet, 市場研究, now partly past the box's left side: switches in place and scrolls into the box whole.
      expect(await shownWhole(page, '市場研究')).toBe(false);
      await details.getByRole('button', { name: '市場研究' }).tap();
      await expect(mapNode(page, '市場研究')).toHaveAttribute('aria-pressed', 'true');
      await expect(details.getByRole('link', { name: '市場研究', exact: true })).toBeFocused();
      await expect.poll(() => shownWhole(page, '市場研究')).toBe(true);
      await expect(page.locator('.task-map-more.left')).toHaveCount(0);
      // On the narrowest phone (320px), the open sheet fits with zero horizontal overflow and keeps link cues intact;
      // on a tablet (1024px), it adapts to the right-side drawer with zero overflow.
      await page.setViewportSize({ width: 320, height: 640 });
      await expect
        .poll(() =>
          details.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return { bottom: Math.abs(r.bottom - window.innerHeight), overflowX: el.scrollWidth - el.clientWidth };
          }),
        )
        .toEqual({ bottom: expect.any(Number), overflowX: 0 });
      expect(await details.evaluate((el) => Math.abs(el.getBoundingClientRect().bottom - window.innerHeight))).toBeLessThanOrEqual(1);
      expect(await page.locator('.task-page').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      await expectLinkAffordance(details.getByRole('link', { name: '市場研究', exact: true }), '.conv-title-text');
      await expectLinkAffordance(details.getByRole('button', { name: '定位' }), '.task-map-goto-text');
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect
        .poll(() => details.evaluate((el) => Math.abs(el.getBoundingClientRect().right - window.innerWidth)))
        .toBeLessThanOrEqual(1);
      const tabletSheet = await details.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return {
          right: Math.abs(r.right - window.innerWidth),
          height: Math.abs(r.height - window.innerHeight),
          overflowX: el.scrollWidth - el.clientWidth,
        };
      });
      expect(tabletSheet.right).toBeLessThanOrEqual(1);
      expect(tabletSheet.height).toBeLessThanOrEqual(1);
      expect(tabletSheet.overflowX).toBeLessThanOrEqual(0);
      await details.getByRole('button', { name: '關閉' }).tap();
      await expect(details).toHaveCount(0);
      // At tablet touch width (1024x768), fullscreen opens a side-by-side details aside whose ⋯ button keeps >= 44x44 touch target.
      await page.getByRole('button', { name: '放大檢視' }).tap();
      const fsTablet = page.getByRole('dialog', { name: '任務關聯圖 · 產品化' });
      await expect(fsTablet).toBeVisible();
      await fsTablet.locator('.task-map-node').filter({ hasText: '定位' }).tap();
      const tabletAside = fsTablet.locator('.task-map-fs-aside');
      await expect(tabletAside).toBeVisible();
      const moreBox = (await tabletAside.getByRole('button', { name: '「定位」的更多動作' }).boundingBox())!;
      expect(moreBox.width).toBeGreaterThanOrEqual(44);
      expect(moreBox.height).toBeGreaterThanOrEqual(44);
      await fsTablet.locator('.task-map-fs-head').getByRole('button', { name: '關閉' }).tap();
      await expect(fsTablet).toHaveCount(0);
      // On the narrowest phone, the same columns in the same box; on a tablet, where they fit, nothing to scroll.
      const board = page.locator('.task-page');
      for (const [width, height, scrolls] of [
        [320, 640, true],
        [1024, 768, false],
      ] as const) {
        await page.setViewportSize({ width, height });
        await expect.poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth > 0)).toBe(scrolls);
        const [a, b] = [(await mapNode(page, '市場研究').boundingBox())!, (await mapNode(page, '定位').boundingBox())!];
        expect(a.width, `${width}`).toBeGreaterThanOrEqual(160);
        expect(a.x + a.width, `${width}`).toBeLessThan(b.x);
        expect(a.y, `${width}`).toBe(b.y);
        expect(await board.evaluate((el) => el.scrollWidth - el.clientWidth), `${width}`).toBeLessThanOrEqual(0);
        if (!scrolls) await expect(page.locator('.task-map-more')).toHaveCount(0);
      }
      await page.setViewportSize(viewport);
      // A finger's swipe scrolls the map, not the page, and back the other way scrolls it back without opening the sidebar.
      if (browserName === 'chromium') {
        // The tablet had no overflow. Wait for the phone layout to expose the scrollable columns again.
        await view.scrollIntoViewIfNeeded();
        await expect(page.locator('.task-map-more.right')).toBeVisible();
        await browserSwipe(page, ...(await middle(view, 0.5, 0.2)), -150);
        await expect.poll(() => view.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
        await expect(page.locator('.task-map-more.left')).toHaveCount(1);
        await browserSwipe(page, ...(await middle(view, 0.5, 0.2)), 150);
        await expect.poll(() => view.evaluate((el) => el.scrollLeft)).toBe(0);
        // The drawer opens a frame or two after a swipe it takes.
        const drawer = await page.locator('.app').evaluate(async (el) => {
          for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(() => done(undefined)));
          return el.classList.contains('sidebar-open');
        });
        expect(drawer).toBe(false);
      }
    });

    test("a planned task's Edit is 44 to tap, in the middle of its title's first line also once it wraps, and its editor fits the phone", async ({
      page,
      relay,
    }) => {
      const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: '踩地雷' } });
      await relay.api(`/api/groups/${group.id}/task`, { method: 'PUT', body: { task: true, goal: '做一個踩地雷網頁遊戲' } });
      await relay.api(`/api/groups/${group.id}/task/plan`, { body: { mode: 'review' } });
      await page.goto(`${relay.base}/#/task/${group.id}`);
      const plan = page.getByRole('region', { name: '首席成員的規劃' });
      await expect(plan.locator('.task-plan-title')).toHaveText(['Write the rules', 'Build the page']);
      /** Where a task's Edit is: its size, its middle and its checkbox's against its title's first line, past its box. */
      const place = (title: string) =>
        plan.getByRole('button', { name: `編輯「${title}」` }).evaluate((el) => {
          const box = el.closest('li')!;
          const name = box.querySelector('.task-plan-title')!;
          const t = name.getBoundingClientRect();
          const b = el.getBoundingClientRect();
          const tick = box.querySelector('.task-plan-pick input')!.getBoundingClientRect();
          const pick = box.querySelector('.task-plan-pick')!.getBoundingClientRect();
          const line = parseFloat(getComputedStyle(name).lineHeight);
          return {
            size: [b.width, b.height],
            lines: Math.round(t.height / line),
            middle: b.top + b.height / 2 - (t.top + line / 2),
            tick: tick.top + tick.height / 2 - (t.top + line / 2),
            pick: pick.height,
            rowHeight: box.querySelector('.task-plan-head')!.getBoundingClientRect().height - pick.height,
            // The box's right edge to Edit's drawing (14 in the middle of 44), the box's padding (12) between.
            right: box.getBoundingClientRect().right - (b.right - 15),
          };
        });
      const one = await place('Build the page');
      expect(one.size).toEqual([44, 44]);
      expect(one.lines).toBe(1);
      expect(one.pick).toBeGreaterThanOrEqual(44);
      for (const off of [one.middle, one.tick]) expect(Math.abs(off)).toBeLessThanOrEqual(1);
      expect(one.rowHeight).toBeLessThanOrEqual(0.5);
      expect(Math.abs(one.right - 13)).toBeLessThanOrEqual(1);

      // Changed by touch: its fields and buttons 44 to tap, a long title that wraps, nothing sideways.
      await plan.getByRole('button', { name: '編輯「Build the page」' }).tap();
      const editor = plan.getByRole('form', { name: '編輯「Build the page」' });
      const title = editor.getByRole('textbox', { name: '標題' });
      for (const control of [
        title,
        editor.getByRole('textbox', { name: '負責什麼（選填）' }),
        editor.getByRole('checkbox', { name: 'Write the rules' }).locator('xpath=..'),
        editor.getByRole('button', { name: '取消' }),
        editor.getByRole('button', { name: '儲存' }),
      ]) {
        expect((await control.boundingBox())!.height, await control.evaluate((el) => el.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44);
      }
      await expect(plan).toContainText('儲存或取消正在編輯的任務後，才能開始。');
      const long = '做出踩地雷的遊戲頁面，包含難度選擇、計時器、插旗與重新開始';
      await title.fill(long);
      await editor.getByRole('button', { name: '儲存' }).tap();
      await expect(plan.locator('.task-plan-title')).toHaveText(['Write the rules', long]);
      const wrapped = await place(long);
      expect(wrapped.lines).toBeGreaterThan(1);
      for (const off of [wrapped.middle, wrapped.tick]) expect(Math.abs(off)).toBeLessThanOrEqual(1);
      expect(wrapped.rowHeight).toBeLessThanOrEqual(0.5);
      expect(await page.locator('.task-page').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

      // The narrowest phone: the editor, its long choices included, fits inside its box, nothing sideways.
      await page.setViewportSize({ width: 320, height: 740 });
      await plan.getByRole('button', { name: '編輯「Write the rules」' }).tap();
      const narrow = plan.getByRole('form', { name: '編輯「Write the rules」' });
      await expect(narrow.getByRole('checkbox', { name: new RegExp(long) })).toBeVisible();
      const fits = await narrow.evaluate((form) => {
        const box = form.getBoundingClientRect();
        return {
          inside: box.left >= 0 && box.right <= innerWidth,
          over: [...form.querySelectorAll('*')]
            .filter((el) => el.getBoundingClientRect().right > box.right + 0.5)
            .map((el) => el.outerHTML.slice(0, 80)),
        };
      });
      expect(fits).toEqual({ inside: true, over: [] });
      for (const button of [narrow.getByRole('button', { name: '取消' }), narrow.getByRole('button', { name: '儲存' })])
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await page.locator('.task-page').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    });

    test("the board keeps its columns in one row that scrolls sideways, nothing scrolls under the menu button, its controls are 44 to tap, and a move from a chat's ⋯ menu warns first", async ({
      page,
      relay,
    }) => {
      test.setTimeout(60_000);
      const chat = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { mode: 'relay' }, '整理會議筆記');
      const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: '本週會議摘要' } });
      await relay.api(`/api/groups/${group.id}/task`, { method: 'PUT', body: { task: true, goal: '把會議筆記整理成一頁摘要' } });
      await relay.api(`/api/groups/${group.id}/task/cards`, { body: { title: '收齊週一到週五的筆記', status: 'doing' } });

      // A chat's ⋯ is there without hovering on a touch screen: its Move to… asks first.
      await page.getByRole('button', { name: '開啟選單' }).click();
      await moveWithMenu(page, sidebarRow(page, page, '整理會議筆記'), '本週會議摘要');
      const warning = page.getByRole('dialog', { name: '把「整理會議筆記」移進專案「本週會議摘要」？' });
      await expect(warning).toBeVisible();
      await warning.getByRole('button', { name: '移進專案' }).click();
      await expect.poll(() => groupOf(relay, chat)).toBe(group.id);

      await page.goto(`${relay.base}/#/task/${group.id}`);
      await showTaskList(page, '列表');
      await expect(page.locator('.task-thread')).toHaveCount(1);
      await expect(page.getByRole('heading', { name: '任務', exact: true })).toBeVisible();
      const nav = page.getByRole('navigation', { name: '專案頁區段' });
      // The shortcuts in the order of the page's sections: the tasks before the board.
      await expect(nav.getByRole('button')).toHaveText(['總覽', '待處理', '任務', '看板', '訊息']);
      await expect(page.locator('.task-board h2')).toHaveText([
        '專案進度',
        '待我處理',
        '任務',
        '專案工作狀態帳本',
        '關聯專案與首席通訊',
        '看板',
        '專案訊息',
      ]);
      for (const [label, heading] of [
        ['訊息', '專案訊息'],
        ['任務', '任務'],
        ['待處理', '待我處理'],
        ['總覽', '本週會議摘要'],
        ['看板', '看板'],
      ]) {
        const shortcut = nav.getByRole('button', { name: label, exact: true });
        await shortcut.tap();
        await expect(shortcut).toHaveAttribute('aria-current', 'location');
        const target = page.getByRole('heading', { name: heading, exact: true });
        await expect(target).toBeFocused();
        await expect(target).toBeInViewport();
      }
      const createCard = page.getByRole('button', { name: '新增卡片', exact: true });
      const title = page.getByRole('textbox', { name: '卡片標題', exact: true });
      await expect(title).toBeHidden();
      await createCard.tap();
      await title.fill('還沒送出的草稿');
      await page.getByRole('button', { name: '收合新增卡片' }).tap();
      await createCard.tap();
      await expect(title).toHaveValue('還沒送出的草稿');
      const scroller = page.locator('.task-page');
      expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      // One row: the four columns side by side, at least 220 wide each; the row scrolls sideways by itself.
      const columns = page.locator('.task-column');
      await expect(columns).toHaveCount(4);
      const [first, second] = await Promise.all([columns.nth(0).boundingBox(), columns.nth(1).boundingBox()]);
      expect(Math.abs(first!.y - second!.y)).toBeLessThan(1);
      expect(second!.x).toBeGreaterThan(first!.x + first!.width - 1);
      expect(first!.width).toBeGreaterThanOrEqual(220);
      const row = page.locator('.task-columns');
      expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
      await row.evaluate((el) => el.scrollTo({ left: el.scrollWidth, behavior: 'instant' }));
      await expect(page.getByRole('region', { name: '完成' })).toBeInViewport();
      expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(0);
      await row.evaluate((el) => el.scrollTo({ left: 0, behavior: 'instant' }));
      const taskMenu = page
        .locator('.task-thread')
        .filter({ has: page.getByRole('link', { name: '整理會議筆記', exact: true }) })
        .getByRole('button', { name: /整理會議筆記/ });
      // Every control of the board is 44 to tap.
      for (const control of [
        page.getByRole('textbox', { name: '卡片標題' }),
        page.getByRole('combobox', { name: '由哪個任務負責', exact: true }),
        taskMenu,
        page.getByRole('button', { name: '專案設定' }),
      ]) {
        expect((await control.boundingBox())!.height, await control.evaluate((el) => el.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44);
      }
      await taskMenu.tap();
      await page.getByRole('menuitem', { name: '編輯任務分工' }).tap();
      const purpose = page.getByRole('textbox', { name: '編輯「整理會議筆記」負責什麼' });
      await purpose.fill('未儲存的修改');
      await page.getByRole('heading', { name: '任務', exact: true }).tap();
      await expect(purpose).toHaveCount(0);
      await expect(page.locator('.task-thread').filter({ hasText: '未儲存的修改' })).toHaveCount(0);
      // Project settings: a drawer the screen's width, its name first; a goal changed and closed asks before it is thrown away.
      const adjust = page.getByRole('button', { name: '專案設定' });
      await adjust.tap();
      const dialog = page.getByRole('dialog', { name: '專案設定' });
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBe(0);
      expect(box.width).toBe(page.viewportSize()!.width);
      await expect(dialog.getByRole('textbox', { name: '專案名稱' })).toBeFocused();
      const goal = dialog.getByRole('textbox', { name: '專案目標' });
      await goal.fill('草稿');
      await goal.press('Escape');
      await page.getByRole('alertdialog').getByRole('button', { name: '放棄' }).tap();
      await expect(dialog).toHaveCount(0);
      await expect(adjust).toBeFocused();
      await expect(page.locator('.task-goal')).not.toContainText('草稿');
      // A card's Edit and Delete: icons at its top right, 44 each by touch, Delete last at the card's edge,
      // in the middle of the title's first line without making its row taller; Delete asks first.
      const edit = page.getByRole('button', { name: '編輯「收齊週一到週五的筆記」' });
      const del = page.getByRole('button', { name: '刪除「收齊週一到週五的筆記」' });
      // In the middle of the screen, clear of the band at its top, its column at the row's start (where the
      // row stops a column at).
      await del.evaluate((el) => el.closest('.task-column')!.scrollIntoView({ block: 'center', inline: 'start', behavior: 'instant' }));
      await expect(del).toBeInViewport({ ratio: 1 });
      const place = await del.evaluate((el) => {
        const card = el.closest('.task-card')!;
        const [pencil, trash] = [...card.querySelectorAll('.task-card-tools button')].map((b) => b.getBoundingClientRect());
        const title = card.querySelector('.task-card-title')!;
        const t = title.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(title).lineHeight);
        const head = card.querySelector('.task-card-head')!.getBoundingClientRect();
        return {
          sizes: [pencil!.width, pencil!.height, trash!.width, trash!.height],
          order: trash!.left >= pencil!.right - 0.5,
          right: card.getBoundingClientRect().right - trash!.right,
          middle: trash!.top + trash!.height / 2 - (t.top + line / 2),
          rowHeight: head.height - t.height,
        };
      });
      expect(place.sizes).toEqual([44, 44, 44, 44]);
      expect(place.order).toBe(true);
      expect(Math.abs(place.right)).toBeLessThanOrEqual(4);
      expect(Math.abs(place.middle)).toBeLessThanOrEqual(1);
      expect(place.rowHeight).toBeLessThanOrEqual(0.5);
      await expect(edit).toBeVisible();
      page.once('dialog', (d) => void d.dismiss());
      await del.tap();
      await expect(page.locator('.task-card')).toHaveCount(1);
      // A card moved to Done by touch.
      await edit.tap();
      const form = page.locator('.task-card-form');
      const status = form.getByRole('combobox', { name: '狀態', exact: true });
      const assignee = form.getByRole('combobox', { name: '負責任務', exact: true });
      for (const control of [status, assignee]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await status.selectOption('done');
      await assignee.selectOption(chat);
      await form.getByRole('button', { name: '儲存' }).tap();
      await expect(page.getByRole('region', { name: '完成' })).toContainText('收齊週一到週五的筆記');
      // On a phone a column shows one and a half cards, the rest scrolling inside it.
      for (const title of ['寫出摘要的大綱', '請每個人確認自己的部分', '寄給團隊'])
        await relay.api(`/api/groups/${group.id}/task/cards`, { body: { title, status: 'todo' } });
      await expect(page.getByRole('region', { name: '待辦', exact: true }).locator('.task-card')).toHaveCount(3, { timeout: 10_000 });
      await expectCardsShown(page, '待辦', 1.5);

      // Scrolled, nothing passes beneath the menu button: a band of the page's colour is under it, and
      // once the title has gone, the task's name is in it, in the middle of the button's height.
      for (const text of ['週一的筆記在 notes/mon.md', '週三的會議改到週四', '摘要請控制在一頁內'])
        await relay.api(`/api/groups/${group.id}/task/messages`, { body: { text } });
      await expect(page.locator('.task-message')).toHaveCount(3);
      const band = page.locator('.task-band');
      await scroller.evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
      await expect(band).toHaveClass(/\btop\b/);
      await scroller.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
      await expect(band).toHaveClass(/\bnamed\b/);
      const under = await page.evaluate(() => {
        const button = document.querySelector('.menu-button')!.getBoundingClientRect();
        const name = document.querySelector('.task-band-name')!.getBoundingClientRect();
        const band = document.querySelector('.task-band')!.getBoundingClientRect();
        // What lies beneath the button at its corners and middle: the band, never the page's content.
        const points = [
          [button.left + 2, button.top + 2],
          [button.right - 2, button.top + 2],
          [button.left + 2, button.bottom - 2],
          [button.right - 2, button.bottom - 2],
          [button.left + button.width / 2, button.top + button.height / 2],
        ];
        const beneath = points.map(([x, y]) => {
          const el = document.elementsFromPoint(x!, y!).find((e) => !e.closest('.menu-button'))!;
          return el.closest('.task-band') ? 'band' : el.className;
        });
        return {
          beneath,
          bandTop: band.top,
          bandBottom: band.bottom,
          buttonBottom: button.bottom,
          name: name.top + name.height / 2,
          button: button.top + button.height / 2,
          nameLeft: name.left,
          buttonRight: button.right,
        };
      });
      expect(under.beneath).toEqual(['band', 'band', 'band', 'band', 'band']);
      expect(under.bandTop).toBe(0);
      expect(under.bandBottom).toBeGreaterThan(under.buttonBottom);
      expect(Math.abs(under.name - under.button)).toBeLessThanOrEqual(1);
      expect(under.nameLeft - under.buttonRight).toBeGreaterThanOrEqual(4);
      await expect(page.locator('.task-band-name')).toHaveText('本週會議摘要');
      // Back at the top, the band is empty again: the title says it.
      await scroller.evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
      await expect(band).toHaveClass(/\btop\b/);
    });
  });

  test('shows assigned cards and their statuses on map nodes and task rows, and jumps to a card on the board even when filtered', async ({
    page,
    relay,
  }) => {
    const { id, chats } = await projectWithChats(relay, 'CardVisibility', ['Backend', 'Frontend', 'Docs']);
    await relay.api(`/api/conversations/${chats.Frontend}/task-depends`, { method: 'PUT', body: { dependsOn: [chats.Backend] } });

    // Seed 6 cards for Backend across all 4 statuses, 2 for Frontend, 0 for Docs.
    const seeded: { title: string; status: 'todo' | 'doing' | 'blocked' | 'done'; threadId: string }[] = [
      { title: 'Archive old logs', status: 'done', threadId: chats.Backend! },
      { title: 'Add healthcheck', status: 'done', threadId: chats.Backend! },
      { title: 'Write migration', status: 'todo', threadId: chats.Backend! },
      { title: 'Build auth endpoint', status: 'doing', threadId: chats.Backend! },
      { title: 'Unblock OAuth scope', status: 'blocked', threadId: chats.Backend! },
      { title: 'Document error codes', status: 'todo', threadId: chats.Backend! },
      { title: 'Wire login form', status: 'doing', threadId: chats.Frontend! },
      { title: 'Polish empty state', status: 'todo', threadId: chats.Frontend! },
    ];
    const created: { id: string; title: string }[] = [];
    for (const card of seeded) {
      const res = await relay.api<{ id: string }>(`/api/groups/${id}/task/cards`, { body: card });
      created.push({ id: res.id, title: card.title });
    }

    await page.goto(`${relay.base}/#/task/${id}`);

    // Map node: Backend shows 2/6, prioritizes blocked + doing first, and collapses the remaining 4 as "+4 more".
    const backendNode = mapNode(page, 'Backend');
    await expect(backendNode.locator('.task-map-node-cards-ratio')).toHaveText('2/6');
    await expect(backendNode.locator('.task-map-node-card-title')).toHaveText(['Unblock OAuth scope', 'Build auth endpoint']);
    await expect(backendNode.locator('.task-map-node-cards-more')).toHaveText('+4 more');
    // Frontend has 2 cards (<= 3): shows both without an overflow label.
    const frontendNode = mapNode(page, 'Frontend');
    await expect(frontendNode.locator('.task-map-node-cards-ratio')).toHaveText('0/2');
    await expect(frontendNode.locator('.task-map-node-card-title')).toHaveText(['Wire login form', 'Polish empty state']);
    await expect(frontendNode.locator('.task-map-node-cards-more')).toHaveCount(0);
    // Docs has 0 cards: no card summary block.
    await expect(mapNode(page, 'Docs').locator('.task-map-node-cards')).toHaveCount(0);

    // Select Backend on the map: details drawer shows all 4 prioritized cards + expand toggle for the remaining 2.
    await backendNode.click();
    const details = page.getByRole('dialog', { name: 'Task details', exact: true });
    await expect(details.locator('.task-thread-cards-count')).toHaveText('6');
    await expect(details.locator('.task-thread-card-title')).toHaveText([
      'Unblock OAuth scope',
      'Build auth endpoint',
      'Write migration',
      'Document error codes',
    ]);
    await details.getByRole('button', { name: 'Show 2 more cards' }).click();
    await expect(details.locator('.task-thread-card-item')).toHaveCount(6);
    await expectLinkAffordance(details.getByRole('link', { name: 'Backend', exact: true }), '.conv-title-text');
    await expectLinkAffordance(details.locator('.task-thread-card-item').first(), '.task-thread-card-title');
    await expectLinkAffordance(details.locator('.task-thread-card-item.task-status-done').first(), '.task-thread-card-title');
    await expectLinkAffordance(details.locator('.task-map-goto').first(), '.task-map-goto-text');

    // Filter the board so "Unblock OAuth scope" is hidden, then reopen the drawer and click that card:
    // the drawer closes, the filter clears, and the target card is highlighted and focused on the board.
    await details.getByRole('button', { name: 'Close' }).click();
    await expect(details).toHaveCount(0);
    const search = page.getByRole('searchbox', { name: 'Search cards' });
    await search.fill('Polish empty state');
    const oauthCardId = created.find((c) => c.title === 'Unblock OAuth scope')!.id;
    await expect(page.locator(`#task-card-${oauthCardId}`)).toHaveCount(0);
    await backendNode.click();
    await expect(details).toBeVisible();
    await details.getByRole('button', { name: 'Jump to card "Unblock OAuth scope" (Blocked) on the board' }).click();
    await expect(details).toHaveCount(0);
    await expect(search).toHaveValue('');
    const targetCard = page.locator(`#task-card-${oauthCardId}`);
    await expect(targetCard).toBeVisible();
    await expect(targetCard).toHaveClass(/\btask-card-highlight\b/);
    await expect(targetCard).toBeFocused();
    await expectLinkAffordance(targetCard.locator('.task-card-link'), '.task-card-link-text');
    // Unlinked manual cards stay plain text (no link wrapper, underline, or icon).
    const unlinked = await relay.api<{ id: string }>(`/api/groups/${id}/task/cards`, {
      body: { title: 'Manual follow-up', status: 'todo' },
    });
    const unlinkedCard = page.locator(`#task-card-${unlinked.id}`);
    await expect(unlinkedCard).toBeVisible({ timeout: 10_000 });
    await expect(unlinkedCard.locator('.task-card-link')).toHaveCount(0);
    await expect(unlinkedCard.locator('.task-link-icon')).toHaveCount(0);

    // Switch to List view: both Backend and Frontend rows show their assigned cards, status pills, and link cues.
    await showTaskList(page);
    const backendRow = page.locator('.task-thread').filter({ has: page.getByRole('link', { name: 'Backend', exact: true }) });
    await expect(backendRow.locator('.task-thread-cards-count')).toHaveText('6');
    await expect(backendRow.locator('.task-card-status-pill').first()).toHaveText('Blocked');
    await expectLinkAffordance(backendRow.getByRole('link', { name: 'Backend', exact: true }), '.conv-title-text');
    await expectLinkAffordance(backendRow.locator('.task-thread-card-item').first(), '.task-thread-card-title');
    const docsRow = page.locator('.task-thread').filter({ has: page.getByRole('link', { name: 'Docs', exact: true }) });
    await expect(docsRow.locator('.task-thread-cards')).toHaveCount(0);
  });

  test('jumping to a card inside an overflowing column scrolls both the column and the project page, never the app shell', async ({
    page,
    relay,
  }) => {
    const { id, chats } = await projectWithChats(relay, 'NestedScroll', ['Backend']);
    const titles = ['Todo card 1', 'Todo card 2', 'Todo card 3', 'Todo card 4', 'Todo card 5'];
    let lastCardId = '';
    for (const title of titles) {
      const res = await relay.api<{ id: string }>(`/api/groups/${id}/task/cards`, {
        body: { title, status: 'todo', threadId: chats.Backend! },
      });
      lastCardId = res.id;
    }

    await page.setViewportSize({ width: 1280, height: 640 });
    await page.goto(`${relay.base}/#/task/${id}`);

    // Ensure the project page starts at the top and both `.task-page` and `.task-column-cards` overflow.
    const todoList = page.getByRole('region', { name: 'To do', exact: true }).locator('.task-column-cards');
    await expect.poll(() => todoList.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    await expect.poll(() => page.locator('.task-page').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    await page.locator('.task-page').evaluate((el) => el.scrollTo(0, 0));
    await todoList.evaluate((el) => el.scrollTo(0, 0));

    await mapNode(page, 'Backend').click();
    const details = page.getByRole('dialog', { name: 'Task details', exact: true });
    await details.getByRole('button', { name: 'Jump to card "Todo card 5" (To do) on the board' }).click();
    await expect(details).toHaveCount(0);
    const targetCard = page.locator(`#task-card-${lastCardId}`);
    await expect(targetCard).toBeInViewport();
    await expect(targetCard).toBeFocused();

    const state = await page.evaluate((cardId) => {
      const app = document.querySelector('.app')!;
      const taskPage = document.querySelector('.task-page')!;
      const card = document.getElementById(`task-card-${cardId}`)!;
      const col = card.closest('.task-column-cards')!;
      return {
        winY: Math.round(window.scrollY),
        appTop: Math.round(app.scrollTop),
        pageTop: Math.round(taskPage.scrollTop),
        colTop: Math.round(col.scrollTop),
      };
    }, lastCardId);
    expect(state.winY).toBe(0);
    expect(state.appTop).toBe(0);
    expect(state.pageTop).toBeGreaterThan(0);
    expect(state.colTop).toBeGreaterThan(0);
  });

  test('messages waiting for a task whose cards are all done are said quietly, as kept for its next turn, on its box and its row', async ({
    page,
    relay,
  }) => {
    const { id, chats } = await projectWithChats(relay, 'QuietWaiting', ['Research', 'Launch']);
    const research = await relay.api<{ id: string }>(`/api/groups/${id}/task/cards`, {
      body: { title: 'Positioning draft', status: 'done', threadId: chats.Research },
    });
    await relay.api(`/api/groups/${id}/task/cards`, { body: { title: 'Final positioning', status: 'done', threadId: chats.Research } });
    await relay.api(`/api/groups/${id}/task/cards`, { body: { title: 'Launch post', status: 'doing', threadId: chats.Launch } });
    // Sent to every task: it waits for each one's next turn, starting none.
    await relay.api(`/api/groups/${id}/task/messages`, { body: { text: 'The launch moved to Friday' } });
    await expect
      .poll(async () => (await relay.api<TaskBoard>(`/api/groups/${id}/task`)).waiting)
      .toEqual({ [chats.Research!]: 1, [chats.Launch!]: 1 });

    await page.goto(`${relay.base}/#/task/${id}`);
    // Its cards all done: the envelope muted, saying the message is kept for its next turn.
    const done = mapNode(page, 'Research').locator('.task-map-waiting');
    await expect(done).toHaveClass(/\blater\b/);
    await expect(done).toHaveAttribute('title', 'Done · 1 new message kept for its next turn');
    await expect(done.locator('.visually-hidden')).toHaveText('Done · 1 new message kept for its next turn');
    const doneColour = await done.evaluate((el) => getComputedStyle(el).color);
    // Still at work on a card: the envelope as before, in the info colour, something it has yet to read.
    const going = mapNode(page, 'Launch').locator('.task-map-waiting');
    await expect(going).not.toHaveClass(/\blater\b/);
    await expect(going).toHaveAttribute('title', '1 message waits for it');
    expect(await going.evaluate((el) => getComputedStyle(el).color)).not.toBe(doneColour);

    // The row in the map's details drawer, and in the list, says the same.
    await mapNode(page, 'Research').click();
    const details = page.getByRole('dialog', { name: 'Task details', exact: true });
    await expect(details.locator('.task-waiting-later')).toHaveText('Done · 1 new message kept for its next turn');
    await expect(details.locator('.task-waiting-count')).toHaveCount(0);
    await details.getByRole('button', { name: 'Close' }).click();
    await expect(details).toHaveCount(0);
    await showTaskList(page);
    const taskRow = (title: string) => page.locator('.task-thread').filter({ has: page.getByRole('link', { name: title, exact: true }) });
    await expect(taskRow('Research').locator('.task-waiting-later')).toHaveText('Done · 1 new message kept for its next turn');
    await expect(taskRow('Launch').locator('.task-waiting-count')).toHaveText('1 message waits for it');
    await expect(taskRow('Launch').locator('.task-waiting-later')).toHaveCount(0);

    // A card of it open again: its work is not over, and the message waits for it as before (the board looks again).
    await relay.api(`/api/groups/${id}/task/cards/${research.id}`, { method: 'PATCH', body: { status: 'doing' } });
    await expect(taskRow('Research').locator('.task-waiting-count')).toHaveText('1 message waits for it', { timeout: 15_000 });
    await expect(taskRow('Research').locator('.task-waiting-later')).toHaveCount(0);
    // Its box on the map too: the envelope back in the info colour, saying the message waits for it.
    await page.locator('.task-views').getByRole('radio', { name: 'Map', exact: true }).click();
    await expect(done).not.toHaveClass(/\blater\b/);
    await expect(done).toHaveAttribute('title', '1 message waits for it');
    expect(await done.evaluate((el) => getComputedStyle(el).color)).not.toBe(doneColour);
  });

  test('shows proposed automations in For me to handle and saved automations on the project overview, jumping directly to the task', async ({
    page,
    relay,
  }) => {
    const { id, chats } = await projectWithChats(relay, 'Daily Check', ['Build Watcher']);
    const watcherId = chats['Build Watcher']!;

    // Trigger a reply that proposes a daily 08:00 automation ("Check the build").
    await relay.api(`/api/conversations/${watcherId}/messages`, { body: { text: 'e2e:propose Set up a daily build check' } });
    await expect
      .poll(async () => (await relay.api<TaskBoard>(`/api/groups/${id}/task`)).scheduleProposals.length, { timeout: TURN_MS })
      .toBe(1);

    await page.goto(`${relay.base}/#/task/${id}`);

    // Before creation: no saved automations section yet; the proposal appears in For me to handle.
    await expect(page.locator('.project-automations')).toHaveCount(0);
    const pending = page.getByRole('region', { name: 'For me to handle' });
    const proposalItem = pending.locator('.project-pending-schedule');
    await expect(proposalItem).toBeVisible();
    await expect(proposalItem).toContainText('Build Watcher');
    await expect(proposalItem).toContainText('Every day at 08:00');
    await expect(proposalItem).toContainText('Check the build');

    // Clicking Review automation jumps straight into the task at the proposal message.
    await proposalItem.getByRole('link', { name: 'Review automation: Build Watcher' }).click();
    await expect(page).toHaveURL(new RegExp(`#/c/${watcherId}/`));
    const proposalCard = page.locator('.schedule-proposal');
    await expect(proposalCard).toBeVisible();
    await proposalCard.getByRole('button', { name: 'Create automation' }).click();
    await expect(proposalCard).toContainText('Automation created');

    // Back on the project overview: For me to handle is clear, and Automations shows the summary & cadence.
    await page.goto(`${relay.base}/#/task/${id}`);
    await expect(pending.locator('.project-pending-schedule')).toHaveCount(0);
    const automations = page.getByRole('region', { name: 'Automations' });
    await expect(automations).toBeVisible();
    const card = automations.locator('.project-automation-card');
    await expect(card).toContainText('Every day at 08:00');
    await expect(card).toContainText('Check the build');
    await expect(card).toContainText('Build Watcher');

    // Clicking the automation card jumps directly into the corresponding task.
    await card.click();
    await expect(page).toHaveURL(new RegExp(`#/c/${watcherId}$`));
  });

  test('pins the lead planning waiting status at the top of the project page across viewports and while scrolling', async ({
    page,
    relay,
  }) => {
    test.setTimeout(60_000);
    const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Pinned Planning' } });
    const longGoal =
      'e2e:slowplan=30 ' +
      Array.from(
        { length: 8 },
        (_, i) =>
          `Milestone ${i + 1}: Coordinate architecture, API design, implementation, verification, and release notes across multiple teams.`,
      ).join('\n');
    await relay.api(`/api/groups/${group.id}/task`, { method: 'PUT', body: { task: true, goal: longGoal } });
    await relay.api(`/api/groups/${group.id}/task/plan`, { body: { mode: 'review' } });

    await page.goto(`${relay.base}/#/task/${group.id}`);
    const banner = page.locator('.task-plan-sticky .task-plan.working');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('The lead member is planning which tasks this project needs…');
    const stopBtn = banner.getByRole('button', { name: 'Stop' });
    await expect(stopBtn).toBeVisible();

    for (const vp of [
      { width: 1280, height: 800, mobile: false },
      { width: 768, height: 900, mobile: true },
      { width: 390, height: 844, mobile: true },
      { width: 320, height: 640, mobile: true },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.locator('.task-page').evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));

      const topMetrics = await page.evaluate(() => {
        const pageEl = document.querySelector('.task-page')!;
        const sticky = document.querySelector('.task-plan-sticky')!.getBoundingClientRect();
        const card = document.querySelector('.task-plan.working')!.getBoundingClientRect();
        const head = document.querySelector('.task-head')!.getBoundingClientRect();
        const btn = document.querySelector('.task-plan.working button')!.getBoundingClientRect();
        return {
          bannerAboveHead: card.bottom <= head.top + 1,
          inViewport: card.top >= 0 && card.bottom <= window.innerHeight,
          noOverflow: pageEl.scrollWidth <= pageEl.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1,
          stickyTop: sticky.top,
          btnHeight: btn.height,
        };
      });
      expect(topMetrics.bannerAboveHead).toBe(true);
      expect(topMetrics.inViewport).toBe(true);
      expect(topMetrics.noOverflow).toBe(true);
      if (vp.width <= 600) expect(topMetrics.btnHeight).toBeGreaterThanOrEqual(44);

      // Scroll down past the header: the banner stays pinned cleanly beneath the 56px sticky top bar whenever the bar is visible (always on <= 820px, and once scrolled past h1 on desktop).
      await page.locator('.task-page').evaluate((el) => el.scrollTo({ top: 600, behavior: 'instant' }));
      await page.waitForTimeout(50);
      const scrolled = await page.evaluate(() => {
        const sticky = document.querySelector('.task-plan-sticky')!.getBoundingClientRect();
        const bandEl = document.querySelector('.task-band')!;
        const band = bandEl.getBoundingClientRect();
        const card = document.querySelector('.task-plan.working')!.getBoundingClientRect();
        return {
          stickyTop: sticky.top,
          bandBottom: band.height > 0 ? band.bottom : 0,
          bandNamed: bandEl.classList.contains('named'),
          cardTop: card.top,
          cardBottom: card.bottom,
        };
      });
      if (vp.mobile || scrolled.bandNamed) {
        expect(scrolled.stickyTop).toBeGreaterThanOrEqual(scrolled.bandBottom - 1);
        expect(scrolled.stickyTop).toBeLessThanOrEqual(scrolled.bandBottom + 2);
      } else {
        expect(scrolled.stickyTop).toBeGreaterThanOrEqual(-1);
        expect(scrolled.stickyTop).toBeLessThanOrEqual(2);
      }
      expect(scrolled.cardBottom).toBeLessThanOrEqual(vp.height);
    }

    // Stop dismisses the pinned waiting banner cleanly.
    await stopBtn.click();
    await expect(banner).toHaveCount(0, { timeout: 10_000 });

    // Adjustment planning also pins cleanly at the top of the project page and stays sticky while scrolling.
    await relay.api(`/api/groups/${group.id}/task/adjustments`, {
      body: { version: null, request: 'e2e:slowadjust=30 Review tasks' },
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.task-page').evaluate((el) => el.scrollTo({ top: 500, behavior: 'instant' }));
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('The lead member is reviewing the project…');
    const adjScrolled = await page.evaluate(() => {
      const sticky = document.querySelector('.task-plan-sticky')!.getBoundingClientRect();
      const band = document.querySelector('.task-band')!.getBoundingClientRect();
      return { stickyTop: sticky.top, bandBottom: band.bottom };
    });
    expect(adjScrolled.stickyTop).toBeGreaterThanOrEqual(adjScrolled.bandBottom - 1);
    expect(adjScrolled.stickyTop).toBeLessThanOrEqual(adjScrolled.bandBottom + 2);
    await banner.getByRole('button', { name: 'Stop' }).click();
    await expect(banner).toHaveCount(0, { timeout: 10_000 });
  });

  test('hierarchical project progress tracks execution tasks first and never shows false 100% when other tasks have no cards or await review', async ({
    page,
    relay,
  }) => {
    test.setTimeout(90_000);
    const project = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Progress Check' } });
    await relay.api(`/api/groups/${project.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Ship multi-stage build', review: 'manual', skipAdjustmentReview: true },
    });
    const makeTask = async (title: string) =>
      (
        await relay.api<Conversation>('/api/conversations', {
          body: {
            title,
            groupId: project.id,
            agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'You are Claude.' }],
            settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
          },
        })
      ).id;

    const backend = await makeTask('Backend');
    const frontend = await makeTask('Frontend');
    const qa = await makeTask('QA');
    await relay.api(`/api/conversations/${qa}/task-depends`, { method: 'PUT', body: { dependsOn: [frontend] } });

    // Backend finishes a turn and creates a done card, but waits for manual review -> 0/3 tasks done (never 100%).
    await relay.api(`/api/conversations/${backend}/messages`, { body: { text: 'Finish API e2e:taskcard' } });
    await expect
      .poll(async () => (await relay.api<ConversationSummary[]>('/api/conversations')).find((c) => c.id === backend)?.handBackReason, {
        timeout: 30_000,
      })
      .toBe('task-review');
    const firstCard = (await relay.api<TaskBoard>(`/api/groups/${project.id}/task`)).cards[0]!;
    await relay.api(`/api/groups/${project.id}/task/cards/${firstCard.id}`, { method: 'PATCH', body: { status: 'done' } });

    await page.goto(`${relay.base}/#/task/${project.id}`);
    const prog = page.getByRole('region', { name: 'Project progress' });
    await expect(prog).toContainText('0 of 3 tasks done');
    await expect(prog).not.toContainText('100%');
    await expect(prog).toContainText('Needs attention 1');
    await expect(prog).toContainText('Waiting to start 2');
    await expect(prog).toContainText('2 unfinished tasks have no cards yet');
    await expect(prog).toContainText('Board cards');
    await expect(prog.locator('.project-card-counts')).toContainText('Done 1');
    const sidebarLink = page.getByRole('link', { name: 'Open the project "Progress Check"' });
    await expect(sidebarLink.locator('.group-count')).toHaveText('0/3');

    // Approve Backend -> 1 of 3 tasks done (33%), still never 100% even though the only card on the board is done.
    await relay.api(`/api/conversations/${backend}/task-review`, { method: 'POST', body: {} });
    await page.reload();
    await expect(prog).toContainText('1 of 3 tasks done · 33%');
    await expect(prog.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '33');
    await expect(sidebarLink.locator('.group-count')).toHaveText('1/3');

    // Frontend also finishes its turn with a done card, awaiting review -> 1 done + 0.5 bounded credit = 50% (1/3 tasks).
    await relay.api(`/api/conversations/${frontend}/messages`, { body: { text: 'Finish UI' } });
    await expect
      .poll(async () => (await relay.api<ConversationSummary[]>('/api/conversations')).find((c) => c.id === frontend)?.handBackReason, {
        timeout: 30_000,
      })
      .toBe('task-review');
    await relay.api(`/api/groups/${project.id}/task/cards`, { body: { title: 'UI done', status: 'done', threadId: frontend } });
    await page.reload();
    await expect(prog).toContainText('1 of 3 tasks done · 50%');
    await expect(prog.locator('.project-progress-done')).toBeVisible();
    await expect(prog.locator('.project-progress-attention')).toBeVisible();
    await expect(prog.locator('.project-progress-pending')).toBeVisible();
    await expect(prog).toContainText('1 unfinished task has no cards yet');

    // Verify clean responsive containment across desktop, tablet, and narrow phone widths in both languages.
    for (const lang of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.reload();
      const region = page.getByRole('region', { name: lang === 'en' ? 'Project progress' : '專案進度' });
      await expect(region).toBeVisible();
      for (const width of [1280, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        const overflow = await page.evaluate(() => {
          const vw = window.innerWidth;
          const bad: string[] = [];
          if (document.documentElement.scrollWidth > vw + 1) bad.push(`doc=${document.documentElement.scrollWidth}/${vw}`);
          for (const sel of [
            '.task-page',
            '.project-progress',
            '.project-progress-head',
            '.project-progress-bar',
            '.project-card-summary',
          ]) {
            for (const el of document.querySelectorAll<HTMLElement>(sel)) {
              const r = el.getBoundingClientRect();
              if (r.left < -1 || r.right > vw + 1) bad.push(`${sel} right=${Math.round(r.right)}/${vw}`);
              if (el.scrollWidth > el.clientWidth + 1) bad.push(`${sel} sw=${el.scrollWidth}/${el.clientWidth}`);
            }
          }
          return bad;
        });
        expect(overflow, `${lang} ${width}px`).toEqual([]);
      }
    }
  });

  test('multi-folder project: create with extra folders, browse all in Files, add and remove extra folders in Project settings, and keep layout clean across viewports', async ({
    page,
    relay,
  }) => {
    test.setTimeout(90_000);
    const primaryDir = join(relay.workDir, 'mf-primary');
    const extraDirA = join(relay.workDir, 'mf-extra-a');
    const extraDirB = join(relay.workDir, 'mf-extra-b');
    mkdirSync(primaryDir, { recursive: true });
    mkdirSync(extraDirA, { recursive: true });
    mkdirSync(extraDirB, { recursive: true });
    writeFileSync(join(primaryDir, 'frontend.txt'), 'frontend\n');
    writeFileSync(join(extraDirA, 'backend.txt'), 'backend\n');
    writeFileSync(join(extraDirB, 'shared.txt'), 'shared\n');
    const realPrimary = realpathSync(primaryDir);
    const realA = realpathSync(extraDirA);
    const realB = realpathSync(extraDirB);

    // Create a multi-folder project via New project page.
    await chooseToCreate(page, 'New project');
    const form = newProjectPage(page);
    await form.getByRole('textbox', { name: 'Project name' }).fill('Fullstack');
    await form.getByRole('textbox', { name: 'Goal of the project' }).fill('Build frontend and backend together');
    // Replace suggested folder with primaryDir, then add extraDirA.
    await expect(form.locator('.cwd-chip')).toHaveCount(1);
    await form.locator('.cwd-chip-remove').first().click();
    const folderInput = form.getByRole('combobox', { name: 'Project folders' });
    await folderInput.fill(primaryDir);
    await folderInput.press('Enter');
    await folderInput.fill(extraDirA);
    await folderInput.press('Enter');
    await expect(form.locator('.cwd-chip')).toHaveCount(2);
    await folderInput.press('Escape');
    await folderInput.blur();
    await form.locator('details.chat-options.more-settings > summary').click();
    await form.getByRole('radio', { name: /start the tasks myself/ }).check();
    await form.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Fullstack' })).toBeVisible();

    // Board collapses multi-folder list by default; clicking expands uniform chips for every folder.
    const rootLine = page.locator('.task-root');
    const toggle = rootLine.getByRole('button', { name: 'Folders (2)' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(rootLine.locator('.task-root-chip')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(rootLine.locator('.task-root-chip')).toHaveCount(2);
    await expect(rootLine).toContainText(realPrimary);
    await expect(rootLine).toContainText(realA);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(rootLine.locator('.task-root-chip')).toHaveCount(0);

    // Board Files switches between both folders and labels each folder distinctly.
    await page.getByRole('button', { name: 'Files of “Fullstack”' }).click();
    const files = page.getByRole('dialog', { name: 'Files' });
    await expect(files.locator('.file-row').filter({ hasText: 'frontend.txt' })).toHaveCount(1);
    const folderSelect = files.getByRole('combobox', { name: 'Folder' });
    await expect(folderSelect.locator('option[value="cwd"]')).toContainText('mf-primary');
    await expect(folderSelect.locator('option[value="cwd:1"]')).toContainText('mf-extra-a');
    await folderSelect.selectOption('cwd:1');
    await expect(files.locator('.file-row').filter({ hasText: 'backend.txt' })).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(files).toHaveCount(0);

    // A task started in the project inherits both folders and shows them read-only in Team settings.
    await page.getByRole('link', { name: 'New task in the project “Fullstack”' }).click();
    await submitFirstQuestion(page, 'Inspect both folders e2e:team=claude');
    await finishedReply(page, 'Claude');
    const convId = chatId(page);
    const createdConv = await relay.api<Conversation>(`/api/conversations/${convId}`);
    expect(createdConv.settings.cwd).toBe(realPrimary);
    expect(createdConv.settings.extraCwds).toEqual([realA]);

    await chooseChatAction(page, 'Team settings');
    const teamDrawer = page.getByRole('dialog', { name: 'Team settings' });
    await expect(teamDrawer.locator('.cwd-readonly-list .cwd-chip-locked')).toHaveCount(2);
    await page.keyboard.press('Escape');

    // Return to board, open Project settings: primary folder is locked, extra folders can be added & removed.
    const fullstackId = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Fullstack')!.id;
    await page.goto(`${relay.base}/#/task/${fullstackId}`);
    await page.getByRole('button', { name: 'Project settings' }).click();
    const settingsDrawer = page.getByRole('dialog', { name: 'Project settings' });
    await expect(settingsDrawer.locator('.cwd-chip-locked')).toHaveCount(1);
    await expect(settingsDrawer.locator('.cwd-chip-locked')).toHaveAttribute('title', realPrimary);
    await expect(settingsDrawer.locator('.cwd-chip')).toHaveCount(2);

    // Add extraDirB and remove extraDirA, then save.
    const settingsFolderInput = settingsDrawer.getByRole('combobox', { name: 'Project folders' });
    await settingsFolderInput.fill(extraDirB);
    await settingsFolderInput.press('Enter');
    await expect(settingsDrawer.locator('.cwd-chip')).toHaveCount(3);
    await settingsDrawer.getByRole('button', { name: `Remove ${realA}` }).click();
    await expect(settingsDrawer.locator('.cwd-chip')).toHaveCount(2);
    await settingsDrawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(settingsDrawer).toHaveCount(0);

    // Board and existing task both reflect [realPrimary, realB]; expand toggle to inspect uniform chips.
    await expect(rootLine.getByRole('button', { name: 'Folders (2)' })).toHaveAttribute('aria-expanded', 'false');
    await rootLine.getByRole('button', { name: 'Folders (2)' }).click();
    await expect(rootLine.locator('.task-root-chip')).toHaveCount(2);
    await expect(rootLine).toContainText(realPrimary);
    await expect(rootLine).toContainText(realB);
    await expect(rootLine).not.toContainText(realA);
    const syncedConv = await relay.api<Conversation>(`/api/conversations/${convId}`);
    expect(syncedConv.settings.cwd).toBe(realPrimary);
    expect(syncedConv.settings.extraCwds).toEqual([realB]);

    // Verify responsive containment across desktop, tablet, and narrow phones in both languages (collapsed & expanded).
    for (const lang of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.reload();
      const langToggle = page.locator('.task-root .task-root-toggle');
      await expect(langToggle).toHaveAttribute('aria-expanded', 'false');
      await langToggle.click();
      await expect(page.locator('.task-root .task-root-chip')).toHaveCount(2);
      await expect(page.locator('.task-root')).toContainText(realB);
      for (const width of [1280, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        const overflow = await page.evaluate(() => {
          const vw = window.innerWidth;
          const bad: string[] = [];
          if (document.documentElement.scrollWidth > vw + 1) bad.push(`doc=${document.documentElement.scrollWidth}/${vw}`);
          for (const sel of ['.task-page', '.task-root', '.task-root-list', '.task-root-chip']) {
            for (const el of document.querySelectorAll<HTMLElement>(sel)) {
              const r = el.getBoundingClientRect();
              if (r.left < -1 || r.right > vw + 1) bad.push(`${sel} right=${Math.round(r.right)}/${vw}`);
            }
          }
          const rootEl = document.querySelector<HTMLElement>('.task-root');
          const progressEl = document.querySelector<HTMLElement>('.project-progress');
          if (rootEl && progressEl && rootEl.getBoundingClientRect().bottom > progressEl.getBoundingClientRect().top + 1) {
            bad.push('task-root-below-progress');
          }
          return bad;
        });
        expect(overflow, `${lang} ${width}px`).toEqual([]);
      }
    }
  });
});
