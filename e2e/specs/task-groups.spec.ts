import { devices, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Conversation, ConversationGroup, ConversationSummary, TaskBoard } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import {
  chatId,
  chooseChatAction,
  chooseToCreate,
  finishedReply,
  moveWithMenu,
  newGroup,
  openMenu,
  openTeamChat,
  rowMenu,
  send,
  sidebarRow,
  submitFirstQuestion,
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

test.describe('projects', () => {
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
    // It needs a goal: the field first, and nothing to confirm until one is written.
    await expect(make.getByRole('textbox')).toBeFocused();
    await expect(make.getByRole('button', { name: 'Make it a project' })).toBeDisabled();
    await make.getByRole('textbox').fill('Ship the v2 API');
    await expect(make.getByRole('button', { name: 'Make it a project' })).toBeEnabled();
    await make.getByRole('button', { name: 'Make it a project' }).click();
    await expect(make).toHaveCount(0);
    // Under Projects now, its name a link to its board.
    await expect(
      page.getByRole('group', { name: 'Projects', exact: true }).getByRole('region', { name: 'Launch', exact: true }),
    ).toBeVisible();
    await expect(launch.locator('.group-task')).toBeVisible();
    await expect(launch.getByRole('link', { name: 'Open the project board of "Launch"' })).toBeVisible();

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
    await expect(card).toContainText('Sent to all chats');
    await expect(card).toContainText('Added the card "The users table has an email column" to In progress');
    await expect(page.locator('.chat-head .task-badge')).toContainText('Launch');

    // The board: the goal, both threads, the card in its column and the message waiting for API (one to
    // every chat starts none: it waits for each one's next turn).
    await card.getByRole('link', { name: 'Board' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Launch' })).toBeVisible();
    await expect(page.locator('.task-goal')).toContainText('Ship the v2 API');
    const threads = page.locator('.task-thread');
    await expect(threads).toHaveCount(2);
    const apiRow = threads.filter({ hasText: 'API' });
    await expect(apiRow).toContainText('1 message waits for it');
    await expect(page.getByRole('region', { name: 'In progress' })).toContainText('The users table has an email column');
    await expect(page.locator('.task-message')).toContainText('Schema · @Claude');

    // What API handles, said by the user, shows on the board.
    await apiRow.getByRole('button', { name: 'Edit what "API" handles' }).click();
    const purpose = apiRow.getByRole('textbox', { name: 'Edit what "API" handles' });
    await purpose.fill('Writes the endpoints');
    await purpose.press('Enter');
    await expect(apiRow).toContainText('Writes the endpoints');

    // A card added by the user, moved to Done from its menu.
    await page.getByRole('textbox', { name: 'Card title' }).fill('Write the docs');
    await page.getByRole('button', { name: 'Add a card' }).click();
    const todo = page.getByRole('region', { name: 'To do' });
    await expect(todo).toContainText('Write the docs');
    await todo.getByRole('combobox', { name: 'Column of "Write the docs"' }).selectOption('done');
    const done = page.getByRole('region', { name: 'Done' });
    await expect(done).toContainText('Write the docs');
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

    // API's member gets the task and the message at its next turn; then it no longer waits.
    await page.goto(`${relay.base}/#/c/${apiChat}`);
    await send(page, 'What changed? e2e:taskread');
    const heard = await finishedReply(page, 'Claude');
    await expect(heard).toContainText('My task group: “Launch”');
    await expect(heard).toContainText('Task messages for me: “The users table has an email column”');
    await page.goto(`${relay.base}/#/task/${launchId}`);
    await expect(page.locator('.task-thread').filter({ hasText: 'API' })).not.toContainText('waits for it');

    // A message to API by name starts API's turn by itself, once Schema's reply is done: Relay's message,
    // tagged, then API's reply; nothing waits for API after it.
    await page.goto(`${relay.base}/#/c/${schema}`);
    await expect(page.locator('.chat-title')).toHaveText('Schema');
    await send(page, 'The endpoints can start e2e:taskmsg=API');
    await expect((await finishedReply(page, 'Claude')).locator('.task-part')).toContainText('Sent to "API"');
    await page.goto(`${relay.base}/#/c/${apiChat}`);
    await expect(page.getByText('Relay, for project messages 1/3')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('The project "Launch" has new messages for this chat: read them first, then carry on.')).toBeVisible();
    await expect.poll(async () => (await relay.api<TaskBoard>(`/api/groups/${launchId}/task`)).waiting, { timeout: 15_000 }).toEqual({});

    // Moving a chat out warns of what it leaves behind.
    await page.goto(`${relay.base}/#/task/${launchId}`);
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
    const dialog = page.getByRole('dialog', { name: 'New project' });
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
    await create.click();
    await expect(dialog).toHaveCount(0);
    // Made a project at once, its board opened.
    const id = await groupId(relay, 'Launch');
    expect((await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.id === id)?.task?.goal).toBe('Ship the v2 API');
    await expect(page).toHaveURL(new RegExp(`#/task/${id}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Launch' })).toBeVisible();
    await expect(page.locator('.task-goal')).toContainText('Ship the v2 API');
    // Under Projects, its name the link to its board, one line while it has no chats.
    const projects = page.getByRole('group', { name: 'Projects', exact: true });
    const launch = projects.getByRole('region', { name: 'Launch', exact: true });
    const board = launch.getByRole('link', { name: 'Open the project board of "Launch"' });
    await expect(board).toContainText('No chats yet');
    await expect(board).toHaveAttribute('href', `#/task/${id}`);

    // With a chat and cards, how many of its cards are done.
    const chat = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Schema');
    await relay.api(`/api/conversations/${chat}/group`, { method: 'PUT', body: { groupId: id, confirmTask: true } });
    await relay.api(`/api/groups/${id}/task/cards`, { body: { title: 'Write the docs', status: 'done' } });
    await relay.api(`/api/groups/${id}/task/cards`, { body: { title: 'Write the endpoints', status: 'doing' } });
    await page.reload();
    await expect(board.locator('.group-count')).toHaveText('1/2');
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
    await expect(menu.locator('.menu-pop-label')).toHaveText(['New chat', 'Rename project', 'Make it a plain group', 'Delete project']);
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

    // The sidebar's ▾ opens the same dialog.
    await chooseToCreate(page, 'New project');
    await expect(dialog.getByRole('textbox', { name: 'Project name' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("the board's New chat starts a chat in the project: New chat names the project in its heading, and the chat's first turn already knows it", async ({
    page,
    relay,
  }) => {
    const id = (await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Launch' } })).id;
    await relay.api(`/api/groups/${id}/task`, { method: 'PUT', body: { task: true, goal: 'Ship v2' } });
    await page.goto(`${relay.base}/#/task/${id}`);
    await expect(page.locator('.task-board')).toContainText('This project has no chats yet. Start one with New chat');
    // No button to make it a plain group on the board: the project's ⋯ has it.
    await expect(page.getByRole('button', { name: 'Make it a plain group' })).toHaveCount(0);
    await page.getByRole('link', { name: 'New chat in the project “Launch”' }).click();
    await expect(page).toHaveURL(new RegExp(`#/new/${id}$`));
    // Its heading names the project; no examples, which are not about the project's work.
    await expect(page.getByRole('heading', { level: 1, name: 'New chat in “Launch”' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Example questions' })).toHaveCount(0);
    await submitFirstQuestion(page, 'Set up the schema e2e:team=claude e2e:taskread');
    await expect(await finishedReply(page, 'Claude')).toContainText('My task group: “Launch”');
    expect(await groupOf(relay, chatId(page))).toBe(id);
    const project = page.getByRole('group', { name: 'Projects', exact: true }).getByRole('region', { name: 'Launch', exact: true });
    await expect(project.locator('.conv-item')).toHaveCount(1);
  });

  test('New project can have the lead member plan its chats: for review first, or started at once; a plan that fails says why', async ({
    page,
    relay,
  }) => {
    test.setTimeout(90_000);
    const newProject = async (name: string, goal: string, start: RegExp) => {
      await chooseToCreate(page, 'New project');
      const dialog = page.getByRole('dialog', { name: 'New project' });
      await dialog.getByRole('textbox', { name: 'Project name' }).fill(name);
      await dialog.getByRole('textbox', { name: 'Goal of the project' }).fill(goal);
      await dialog.getByRole('radio', { name: start }).check();
      await dialog.getByRole('button', { name: 'Create project' }).click();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    };
    const plan = page.getByRole('region', { name: 'The lead member’s plan' });

    // For review: the direction and two chats, one left out, the other started, in the project.
    await newProject('Minesweeper', 'Build a minesweeper web game', /I look first/);
    await expect(plan).toContainText('The fake lead agent splits the work: the rules first, then the page.');
    await expect(plan.locator('.task-plan-title')).toHaveText(['Write the rules', 'Build the page']);
    await plan.getByText('First message').first().click();
    await expect(plan).toContainText('Write down the rules of the game');
    await plan.getByRole('checkbox', { name: 'Start “Write the rules”' }).uncheck();
    await plan.getByRole('button', { name: 'Start 1 chat' }).click();
    await expect(plan).toHaveCount(0);
    await expect(page.locator('.task-thread')).toHaveCount(1);
    await expect(page.locator('.task-thread')).toContainText('Build the page');
    await expect(page.locator('.task-thread')).toContainText('Builds the game page from the rules');
    const mine = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Minesweeper')!.id;
    const chats = (await relay.api<ConversationSummary[]>('/api/conversations')).filter((c) => c.groupId === mine);
    expect(chats.map((c) => c.title)).toEqual(['Build the page']);

    // Started at once: every chat of the plan, without a review; the next New project is for review first again.
    await newProject('Snake', 'Build a snake web game e2e:plan3', /starts them/);
    await expect(page.locator('.task-thread')).toHaveCount(3, { timeout: 30_000 });
    await expect(plan).toHaveCount(0);
    await chooseToCreate(page, 'New project');
    await expect(page.getByRole('radio', { name: /I look first/ })).toBeChecked();
    await page.getByRole('dialog', { name: 'New project' }).getByRole('button', { name: 'Cancel' }).click();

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
    await expect(remove).toContainText('Its board and project messages are deleted with it');
    await remove.getByRole('checkbox', { name: /Also delete the 3 chats in it/ }).check();
    await expect(remove).toContainText('the files in their folders stay');
    await remove.getByRole('button', { name: 'Delete project and 3 chats' }).click();
    await expect(remove).toHaveCount(0);
    await expect(projects.getByRole('region', { name: 'Snake', exact: true })).toHaveCount(0);
    expect((await relay.api<ConversationSummary[]>('/api/conversations')).filter((c) => c.groupId === snake)).toEqual([]);
    const left = (await relay.api<ConversationSummary[]>('/api/conversations')).map((c) => c.title);
    expect(left).not.toContain('Test the game');
    expect(left).not.toContain('Write the rules');
  });

  test("a project's folder: New project suggests one, the board shows it with its Files, and a chat started in it works in it on Approve for me, its team in its own worktree, which its Files panel lists, and shares its work from a reply or its card", async ({
    page,
    relay,
  }) => {
    test.setTimeout(60_000);
    await chooseToCreate(page, 'New project');
    const dialog = page.getByRole('dialog', { name: 'New project' });
    await dialog.getByRole('textbox', { name: 'Project name' }).fill('Minesweeper');
    await dialog.getByRole('textbox', { name: 'Goal of the project' }).fill('Build a minesweeper game');
    // Suggested from its name, made when the project is.
    await expect(dialog.locator('.cwd-chip')).toHaveAttribute('title', /[\\/]Minesweeper$/);
    await dialog.getByRole('radio', { name: /start the chats myself/ }).check();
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
    await page.getByRole('link', { name: 'New chat in the project “Minesweeper”' }).click();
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
    const row = page.locator('.task-thread');
    await expect(row).toHaveCount(1);
    await expect(row.locator('.task-share-row')).toContainText('Has changes not shared yet');
    await expect(row.getByRole('button', { name: 'Share with the project' })).toBeVisible();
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

    await page.goto(
      `${relay.base}/#/task/${(await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Minesweeper')!.id}`,
    );
    await expect(page.locator('.task-message').filter({ hasText: 'Wrote the rules' })).toHaveCount(1);
    // Shared: nothing left, so the row offers no share.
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
    const dialog = page.getByRole('dialog', { name: 'New project' });
    await dialog.getByRole('textbox', { name: 'Project name' }).fill('Newest');
    await dialog.getByRole('textbox', { name: 'Goal of the project' }).fill('Show it first');
    await dialog.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Newest' })).toBeVisible();
    const projects = page.getByRole('group', { name: 'Projects', exact: true });
    await expect(projects.locator('.group-name')).toHaveText(['Newest', 'Older']);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(projects.getByRole('region', { name: 'Newest', exact: true })).toBeInViewport();
    await expect(more).toBeVisible();
  });

  test.describe('on a phone, by touch', () => {
    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
    test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, lang: 'zh-TW' });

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
      await expect(page.locator('.task-thread')).toHaveCount(1);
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
      // Every control of the board is 44 to tap.
      for (const control of [
        page.getByRole('textbox', { name: '卡片標題' }),
        page.getByRole('combobox', { name: '由哪個對話負責', exact: true }),
        page.getByRole('combobox', { name: '「收齊週一到週五的筆記」在哪一欄' }),
        page.getByRole('button', { name: '編輯「整理會議筆記」負責什麼' }),
        page.getByRole('button', { name: '編輯目標' }),
      ]) {
        expect((await control.boundingBox())!.height, await control.evaluate((el) => el.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44);
      }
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
      await page.getByRole('combobox', { name: '「收齊週一到週五的筆記」在哪一欄' }).selectOption('done');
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
});
