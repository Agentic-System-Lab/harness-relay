import { devices, type Locator, type Page } from '@playwright/test';
import type { ConversationGroup, ConversationSummary } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { finishedReply, openTeamChat, send } from '../support/app';
import type { RelayServer } from '../support/relay';

/*
 * Task groups (docs/architecture.md, "Task groups"): a sidebar group made a task group, a chat moved in
 * or out only once its warning was confirmed, an agent's task blocks (a message to another thread, a
 * card) and the board that shows them, and the message reaching the other thread at its next turn.
 */

/** Makes a group in the sidebar, as the user does, and returns its section. */
async function newGroup(page: Page, name: string): Promise<Locator> {
  await page.getByRole('button', { name: 'New group' }).click();
  const field = page.getByRole('textbox', { name: 'Group name' });
  await field.fill(name);
  await field.press('Enter');
  const group = page.getByRole('region', { name, exact: true });
  await expect(group).toBeVisible();
  return group;
}

/** A conversation's row in a part of the sidebar, by its whole title. */
const row = (page: Page, scope: Page | Locator, title: string) =>
  scope.locator('.conv-item').filter({ has: page.locator('.conv-title-text').getByText(title, { exact: true }) });

/** Moves a chat with the folder menu on its row (shown on hover with a mouse). */
async function moveWithMenu(page: Page, scope: Page | Locator, title: string, groupId: string): Promise<void> {
  const r = row(page, scope, title);
  await r.hover();
  await r.locator('.conv-move select').selectOption(groupId);
}

/** The group the server keeps the conversation in (null: Other). */
const groupOf = async (relay: RelayServer, id: string) =>
  (await relay.api<ConversationSummary[]>('/api/conversations')).find((c) => c.id === id)?.groupId ?? null;

const groupId = async (relay: RelayServer, name: string) =>
  (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === name)!.id;

test.describe('task groups', () => {
  test('a group made a task group: chats move in only after its warning, agents message each other, and the board shows it all', async ({
    page,
    relay,
  }) => {
    test.setTimeout(90_000);
    const schema = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { mode: 'relay' }, 'Schema');
    const apiChat = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { mode: 'relay' }, 'API');
    const launch = await newGroup(page, 'Launch');
    const launchId = await groupId(relay, 'Launch');
    const other = page.getByRole('region', { name: 'Other', exact: true });

    // Made a task group from its board icon: the dialog says what changes, and takes the goal.
    await launch.locator('.group-head').hover();
    await launch.getByRole('button', { name: 'Make it a task group' }).click();
    const make = page.getByRole('dialog', { name: 'Make "Launch" a task group' });
    await expect(make).toContainText('A task group splits one piece of work across several chats');
    // It needs a goal: the field first, and nothing to confirm until one is written.
    await expect(make.getByRole('textbox')).toBeFocused();
    await expect(make.getByRole('button', { name: 'Make it a task group' })).toBeDisabled();
    await make.getByRole('textbox').fill('Ship the v2 API');
    await expect(make.getByRole('button', { name: 'Make it a task group' })).toBeEnabled();
    await make.getByRole('button', { name: 'Make it a task group' }).click();
    await expect(make).toHaveCount(0);
    await expect(launch.locator('.group-task')).toBeVisible();
    await expect(launch.getByRole('link', { name: 'Open the task board of "Launch"' })).toBeVisible();

    // Moving a chat in warns first; Cancel leaves it where it was.
    await moveWithMenu(page, other, 'Schema', launchId);
    const warning = page.getByRole('dialog', { name: 'Move "Schema" into the task group "Launch"?' });
    await expect(warning).toContainText('From their next turn, its members see the goal and board of "Launch"');
    await expect(warning.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await warning.getByRole('button', { name: 'Cancel' }).click();
    await expect(warning).toHaveCount(0);
    await expect(row(page, other, 'Schema')).toBeVisible();
    expect(await groupOf(relay, schema)).toBeNull();
    // The server refuses the move without the warning confirmed, too.
    await expect(relay.api(`/api/conversations/${schema}/group`, { method: 'PUT', body: { groupId: launchId } })).rejects.toThrow(/: 409 /);

    await moveWithMenu(page, other, 'Schema', launchId);
    await page
      .getByRole('dialog', { name: 'Move "Schema" into the task group "Launch"?' })
      .getByRole('button', { name: 'Move into the task group' })
      .click();
    await expect(row(page, launch, 'Schema')).toBeVisible();
    await expect.poll(() => groupOf(relay, schema)).toBe(launchId);

    // Dragged in, it warns too.
    await row(page, other, 'API').dragTo(launch);
    await page
      .getByRole('dialog', { name: 'Move "API" into the task group "Launch"?' })
      .getByRole('button', { name: 'Move into the task group' })
      .click();
    await expect.poll(() => groupOf(relay, apiChat)).toBe(launchId);

    // An agent of Schema sends API a message and adds a card: its reply shows what it did.
    await row(page, launch, 'Schema').locator('.conv-link').click();
    // Schema's chat open first: typed sooner, the words would go into the message box of API, still on screen.
    await expect(page).toHaveURL(new RegExp(`#/c/${schema}$`));
    await expect(page.locator('.chat-title')).toHaveText('Schema');
    await send(page, 'The users table has an email column e2e:taskmsg=API e2e:taskcard');
    const reply = await finishedReply(page, 'Claude');
    await expect(reply).not.toContainText('<task-message');
    const card = reply.locator('.task-part');
    await expect(card).toContainText('Task group "Launch"');
    await expect(card).toContainText('Sent to "API"');
    await expect(card).toContainText('Added the card "The users table has an email column" to In progress');
    await expect(page.locator('.chat-head .task-badge')).toContainText('Launch');

    // The board: the goal, both threads, the card in its column and the message waiting for API.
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

    // Moving a chat out warns of what it leaves behind.
    await moveWithMenu(page, launch, 'Schema', '');
    const out = page.getByRole('dialog', { name: 'Move "Schema" out of the task group "Launch"?' });
    await expect(out).toContainText('Cards it handles are left to nobody');
    await out.getByRole('button', { name: 'Move out of the task group' }).click();
    await expect.poll(() => groupOf(relay, schema)).toBeNull();
    await expect(page.locator('.task-thread')).toHaveCount(1);

    // Made a plain group again from the board.
    page.once('dialog', (d) => {
      expect(d.message()).toContain('cannot be undone');
      void d.accept();
    });
    await page.getByRole('button', { name: 'Make it a plain group' }).click();
    await expect(page.locator('.task-board')).toContainText('This task group is gone');
    await expect(launch.locator('.group-task')).toHaveCount(0);
  });

  test.describe('on a phone, by touch', () => {
    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
    test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, lang: 'zh-TW' });

    test('the board keeps its columns in one row that scrolls sideways, nothing scrolls under the menu button, its controls are 44 to tap, and a move from the folder menu warns first', async ({
      page,
      relay,
    }) => {
      test.setTimeout(60_000);
      const chat = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { mode: 'relay' }, '整理會議筆記');
      const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: '本週會議摘要' } });
      await relay.api(`/api/groups/${group.id}/task`, { method: 'PUT', body: { task: true, goal: '把會議筆記整理成一頁摘要' } });
      await relay.api(`/api/groups/${group.id}/task/cards`, { body: { title: '收齊週一到週五的筆記', status: 'doing' } });

      // The folder menu is there without hovering on a touch screen: the move asks first.
      await page.getByRole('button', { name: '開啟選單' }).click();
      await page.locator('.conv-item', { hasText: '整理會議筆記' }).locator('.conv-move select').selectOption(group.id);
      const warning = page.getByRole('dialog', { name: '把「整理會議筆記」移進任務群組「本週會議摘要」？' });
      await expect(warning).toBeVisible();
      await warning.getByRole('button', { name: '移進任務群組' }).click();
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
