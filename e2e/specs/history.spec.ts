import { expect, test } from '../fixtures';
import {
  acceptNextDialog,
  chatId,
  expectLinkAffordance,
  finishedReply,
  moveWithMenu,
  openTeamChat,
  replies,
  rowMenu,
  send,
  settled,
} from '../support/app';
import { withClis } from '../support/clis';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

test.describe("changing a chat's history", () => {
  test('a message can be edited and sent again: what came after it is replaced', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Frist question');
    await expect(await finishedReply(page, 'Claude')).toContainText('You said: “Frist question”.');
    await settled(relay, id);

    const message = page.locator('.msg-user', { hasText: 'Frist question' });
    await message.hover();
    await message.getByRole('button', { name: 'Edit', exact: true }).click();
    const box = page.getByRole('textbox', { name: 'Edit message' });
    await expect(page.locator('.edit-box')).toContainText('Resending deletes everything after this message');
    await box.fill('First question');
    await page.locator('.edit-box').getByRole('button', { name: 'Send', exact: true }).click();

    await expect(page.locator('.msg-user')).toHaveText([/First question/]);
    await expect(replies(page, 'Claude')).toHaveCount(1);
    await expect(await finishedReply(page, 'Claude')).toContainText('You said: “First question”.');
    const conv = await settled(relay, id);
    expect(conv.messages.map((m) => m.author.kind)).toEqual(['user', 'agent']);
  });

  test('Retry on a finished reply lets the member answer again', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }]);
    await send(page, 'Say it twice');
    const first = await finishedReply(page, 'Grok');
    await settled(relay, id);
    const before = relay.fakeLog().filter((e) => e.cli === 'grok' && e.prompt?.includes('Say it twice')).length;

    await first.hover();
    await first.getByRole('button', { name: 'Retry' }).click();
    await expect.poll(() => relay.fakeLog().filter((e) => e.cli === 'grok' && e.prompt?.includes('Say it twice')).length).toBe(before + 1);
    await settled(relay, id);
    await expect(replies(page, 'Grok')).toHaveCount(1);
    await expect(await finishedReply(page, 'Grok')).toContainText('You said: “Say it twice”.');
  });

  test('a conversation branched from a reply goes on by itself, and the original stays as it was', async ({ page, relay }) => {
    const original = await openTeamChat(page, relay, [{ name: 'Codex', provider: 'codex' }], {}, 'Trunk');
    await send(page, 'Start here');
    const reply = await finishedReply(page, 'Codex');
    await settled(relay, original);

    await reply.hover();
    await reply.getByRole('button', { name: 'Branch conversation' }).click();
    // Picking how only picks it; Create conversation makes it.
    const branching = page.getByRole('dialog', { name: 'Start a new conversation from this reply' });
    await expect(branching.getByRole('radio', { name: /Take the history, ask another way/ })).toBeChecked();
    await branching.getByRole('radio', { name: /Branch off here/ }).check();
    expect(chatId(page)).toBe(original);
    await branching.getByRole('button', { name: 'Create conversation' }).click();
    await expect.poll(() => chatId(page)).not.toBe(original);
    const branch = chatId(page);
    await expect(page.locator('.chat-head')).toContainText('Continued from');
    await expectLinkAffordance(page.locator('.chat-head a.branch-source'), '.branch-source-text');
    await expect(page.locator('.msg-user', { hasText: 'Start here' })).toBeVisible();

    await send(page, 'Only in the branch');
    await expect(await finishedReply(page, 'Codex')).toContainText('You said: “Only in the branch”.');
    await settled(relay, branch);
    const trunk = await relay.api<{ messages: { parts: { type: string; text?: string }[] }[] }>(`/api/conversations/${original}`);
    expect(JSON.stringify(trunk.messages)).not.toContain('Only in the branch');
    // In the sidebar, the branch is listed with its original.
    await expect(page.locator('.conv-item')).toHaveCount(2);
  });
  test('new topics from the sidebar and from a reply keep the selected history as separate roots', async ({ page, relay }) => {
    const id = await openTeamChat(page, relay, [{ name: 'Codex', provider: 'codex' }], {}, 'Customer interviews');
    const source = page.locator('.conv-item').filter({ has: page.locator(`a[href="#/c/${id}"]`) });
    // From its ⋯ menu in the sidebar; closed, the focus is back on the ⋯.
    const fromSidebar = async () =>
      (await rowMenu(page, source)).getByRole('menuitem', { name: 'Start a new conversation from here' }).click();
    const dialog = page.getByRole('dialog');
    await fromSidebar();
    await expect(dialog).toContainText('Once a member has finished a reply');
    await page.keyboard.press('Escape');
    await expect(source.getByRole('button', { name: 'More for "Customer interviews"' })).toBeFocused();
    await send(page, 'Interview findings');
    await finishedReply(page, 'Codex');
    await settled(relay, id);
    await send(page, 'Sales objections');
    await finishedReply(page, 'Codex');
    await settled(relay, id);
    await fromSidebar();
    await expect(dialog).toContainText('Sales objections');
    // The choices come with the reply found: the focus on the one picked.
    await expect(dialog.getByRole('radio', { name: /Take the history, ask another way/ })).toBeFocused();
    await dialog.getByRole('button', { name: 'Create conversation' }).click();
    await expect.poll(() => chatId(page)).not.toBe(id);
    await expect(page.locator('.composer-row textarea')).toBeFocused();
    await expect(page.locator('.msg-user')).toHaveCount(2);
    await page.locator('.head-branch a').click();
    const first = replies(page, 'Codex').first();
    await first.hover();
    await first.getByRole('button', { name: 'Branch conversation' }).click();
    await expect(dialog).toContainText('Interview findings');
    await page.setViewportSize({ width: 667, height: 320 });
    const childOption = dialog.getByRole('radio', { name: /Branch off here/ });
    await childOption.scrollIntoViewIfNeeded();
    await expect(childOption).toBeInViewport({ ratio: 1 });
    // On a screen this low, Create conversation stays in reach under what scrolls.
    await expect(dialog.getByRole('button', { name: 'Create conversation' })).toBeInViewport({ ratio: 1 });
    await dialog.getByRole('button', { name: 'Create conversation' }).click();
    await expect.poll(() => chatId(page)).not.toBe(id);
    await expect(page.locator('.msg-user')).toHaveText([/Interview findings/]);
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.locator('.conv-item')).toHaveCount(3);
    await expect(page.locator('.conv-children')).toHaveCount(0);

    const topicId = chatId(page);
    await relay.api('/api/groups', { body: { name: 'Sales' } });
    await page.reload();
    const topic = page.locator('.conv-item').filter({ has: page.locator(`a[href="#/c/${topicId}"]`) });
    await moveWithMenu(page, topic, 'Sales');
    await expect(page.getByRole('region', { name: 'Sales', exact: true }).locator('.conv-item')).toHaveCount(1);
    await expect(page.getByRole('region', { name: 'Chats', exact: true }).locator('.conv-item')).toHaveCount(2);
    const menu = await rowMenu(page, source);
    acceptNextDialog(page);
    await menu.getByRole('menuitem', { name: 'Delete conversation' }).click();
    await expect(page.locator('.head-branch')).toContainText('Customer interviews (deleted)');
    await expect(page.locator('.head-branch a.branch-source')).toHaveCount(0);
    await expect(page.locator('.head-branch .inline-link-icon')).toHaveCount(0);
    await send(page, 'Prepare a sales brief');
    await expect(await finishedReply(page, 'Codex')).toContainText('Prepare a sales brief');
    const saved = await settled(relay, topicId);
    expect(saved.messages.filter((m) => m.author.kind === 'user')).toHaveLength(2);
  });
});
