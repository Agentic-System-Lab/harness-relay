import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { expect, test } from '../fixtures';
import {
  chooseChatAction,
  LEAD_REVIEW,
  acceptNextDialog,
  chatId,
  finishedReply,
  openSettingsCategory,
  openTeamChat,
  send,
  submitFirstQuestion,
} from '../support/app';
import { chatWith, CLIS, eachCli, endsTurnNote, member, needsBelowFull, withClis, writtenBy } from '../support/clis';

/** The folders the box holds, as their chips' titles have them (each chip shows its folder's full path). */
const chipPaths = (chips: Locator) => chips.evaluateAll((els) => els.map((el) => el.getAttribute('title')));

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

/*
 * The fake CLIs write only where the real ones could (their permission and sandbox, and the folders
 * Harness Relay passes them), so these tell whether a chat's folders reach each CLI. The open agents'
 * fakes write for real, and Harness Relay's own sandbox refuses what is not theirs to write.
 */
const read = (file: string) => readFileSync(file, 'utf8');

test.describe('a folder the chat was not given', () => {
  eachCli(CLIS, (cli) => {
    test(`${cli.provider}: stays out of reach in edit mode`, async ({ page, relay }) => {
      needsBelowFull(cli.provider);
      // Grok has no sandbox on native Windows (docs/sandboxing.md): nothing keeps it in its folders.
      test.skip(Boolean(cli.unconfinedOn?.includes(process.platform)), `${cli.label} has no sandbox on ${process.platform}`);
      const other = relay.addProject('other');
      // Refused automatically: what is outside the chat's folders is beyond its permission (a CLI
      // without a sandbox asks, and is refused; the others' sandbox refuses it).
      await openTeamChat(page, relay, [member(cli)], { permission: 'edit', approvals: 'deny' });
      await send(page, 'Write next door e2e:write=../other/x.txt');
      const reply = await finishedReply(page, cli.name);
      // A CLI that ends its turn after a refusal says nothing more of it.
      await expect(reply).toContainText(
        cli.decline === 'ends-turn' && cli.outsideWrite.asks ? endsTurnNote(cli) : 'I may not write ../other/x.txt here.',
      );
      expect(existsSync(join(other, 'x.txt'))).toBe(false);
    });
  });

  // The CLIs that ask about it (`outsideWrite`), and write once allowed: not Grok, whose sandbox
  // refuses it all the same, nor the open agents, whose sandbox nothing widens.
  eachCli(
    CLIS.filter((c) => c.outsideWrite.asks && c.outsideWrite.writtenOnceAllowed),
    (cli) => {
      test(`${cli.provider}: asks first, and writes there once the user allows it`, async ({ page, relay }) => {
        needsBelowFull(cli.provider);
        const other = relay.addProject('other');
        await openTeamChat(page, relay, [member(cli)], { permission: 'edit' });
        await send(page, 'Write next door e2e:write=../other/y.txt');
        const card = page.getByRole('region', { name: `@${cli.name} wants to change files` });
        await card.getByRole('button', { name: 'Allow', exact: true }).click();
        await expect(await finishedReply(page, cli.name)).toContainText('I wrote ../other/y.txt.');
        expect(existsSync(join(other, 'y.txt'))).toBe(true);
      });
    },
  );
});

test.describe('several working directories', () => {
  test('folders are added and removed in the box, and the chat works in all of them', async ({ page, relay }) => {
    const second = relay.addProject('second');
    const third = relay.addProject('third');
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await page.locator('.chat-options > summary').click();
    const box = page.getByRole('combobox', { name: 'Folders' });
    const chips = page.locator('.cwd-chip');
    await expect.poll(() => chipPaths(chips)).toEqual([relay.workDir]);
    // Shows the folder's full path.
    await expect(chips.first().locator('.cwd-chip-path')).toHaveText(relay.workDir);
    for (const dir of [second, third]) {
      await box.fill(dir);
      await box.press('Enter');
    }
    await expect.poll(() => chipPaths(chips)).toEqual([relay.workDir, second, third]);
    await page.getByRole('button', { name: `Remove ${third}` }).click();
    await expect.poll(() => chipPaths(chips)).toEqual([relay.workDir, second]);

    await page.getByRole('button', { name: 'Allow file changes', exact: true }).click();
    await page.getByRole('radio', { name: 'Start answering right away' }).check();
    // No lead review here (off in every new chat anyway): these tests are about the folders.
    await page.getByRole('checkbox', { name: LEAD_REVIEW }).uncheck();
    await submitFirstQuestion(page, 'Note it in both e2e:write=one.txt e2e:writeother=two.txt');
    const conv = await relay.api<{ settings: { cwd: string; extraCwds?: string[] } }>(`/api/conversations/${chatId(page)}`);
    expect([conv.settings.cwd, ...(conv.settings.extraCwds ?? [])]).toEqual([relay.workDir, second]);

    await expect(await finishedReply(page, 'Claude')).toContainText('I wrote one.txt. I wrote two.txt.');
    expect(existsSync(join(relay.workDir, 'one.txt'))).toBe(true);
    expect(existsSync(join(second, 'two.txt'))).toBe(true);
    expect(existsSync(join(third, 'two.txt'))).toBe(false);
  });

  eachCli(CLIS, (cli) => {
    test(`${cli.provider}: writes in each folder, and the changes card lists them by folder`, async ({ page, relay }) => {
      const second = relay.addProject('second');
      await chatWith(page, relay, cli, { permission: 'edit', extraCwds: [second] });
      await send(page, 'Note it in both e2e:write=one.txt e2e:writeother=two.txt');
      // A CLI that asks before writing in the folders after its first (Cursor), allowed.
      if (cli.otherCwdWriteAsks)
        await page
          .getByRole('region', { name: `@${cli.name} wants to change files` })
          .getByRole('button', { name: 'Allow', exact: true })
          .click();
      const reply = await finishedReply(page, cli.name);
      await expect(reply).toContainText('I wrote one.txt. I wrote two.txt.');
      expect(read(join(relay.workDir, 'one.txt'))).toBe(writtenBy(cli));
      expect(existsSync(join(second, 'two.txt'))).toBe(true);

      const changes = reply.locator('.changes-card');
      await expect(changes).toContainText('Changed 2 files');
      await expect(changes.locator('.changes-repo')).toHaveCount(2);
      await expect(changes.locator('.changes-repo-name')).toHaveText([`📁 ${relay.workDir}`, `📁 ${second}`]);
      await changes.getByRole('button', { name: "View this turn's diff" }).click();
      const diff = page.getByRole('dialog', { name: `@${cli.name}'s changes this turn` });
      // A section for each file, after its folder's name, each folded until opened; or all at once.
      const files = diff.locator('.diff-file-head');
      await expect(files).toHaveCount(2);
      await expect(files.nth(0)).toContainText('/one.txt');
      await expect(files.nth(1)).toContainText('second/two.txt');
      for (const f of await files.all()) await expect(f).toHaveAttribute('aria-expanded', 'false');
      await expect(diff.locator('.diff-view')).toHaveCount(0);
      await diff.getByRole('button', { name: 'Expand all' }).click();
      const line = `+${writtenBy(cli).trimEnd()}`;
      await expect(diff.locator('.diff-view .d-add')).toHaveText([line, line]);
      await diff.getByRole('button', { name: 'Collapse all' }).click();
      await expect(diff.locator('.diff-view')).toHaveCount(0);
    });
  });

  test('the file browser lists every working directory', async ({ page, relay }) => {
    const second = relay.addProject('second');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { extraCwds: [second] });
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    const root = browser.getByRole('combobox', { name: 'Folder' });
    await expect(root.locator('option')).toHaveCount(2);
    await expect(browser.locator('.file-name', { hasText: /^second\.md$/ })).toHaveCount(0);
    await root.selectOption({ index: 1 });
    await expect(browser.locator('.file-name', { hasText: /^second\.md$/ })).toBeVisible();
  });

  test('in parallel mode each member gets a worktree of each folder, and Apply applies them all', async ({ page, relay }) => {
    const second = relay.addProject('second');
    await openTeamChat(
      page,
      relay,
      [
        { name: 'Claude', provider: 'claude' },
        { name: 'Codex', provider: 'codex' },
      ],
      { permission: 'edit', mode: 'parallel', extraCwds: [second] },
    );
    await send(page, 'Try it both ways e2e:write=a.txt e2e:writeother=b.txt');
    const claude = await finishedReply(page, 'Claude');
    const codex = await finishedReply(page, 'Codex');
    for (const reply of [claude, codex]) {
      await expect(reply).toContainText('I wrote a.txt. I wrote b.txt.');
      await expect(reply.locator('.changes-card')).toContainText('in worktree');
      await expect(reply.locator('.changes-repo')).toHaveCount(2);
    }
    expect(existsSync(join(relay.workDir, 'a.txt'))).toBe(false);
    expect(existsSync(join(second, 'b.txt'))).toBe(false);

    acceptNextDialog(page);
    await codex.getByRole('button', { name: 'Apply to folder' }).click();
    await expect.poll(() => existsSync(join(second, 'b.txt'))).toBe(true);
    expect(read(join(relay.workDir, 'a.txt'))).toBe('Written by Codex (OpenAI Codex).\n');
    expect(read(join(second, 'b.txt'))).toBe('Written by Codex (OpenAI Codex).\n');
  });

  test("Settings' default working directories are where new chats start", async ({ page, relay }) => {
    const second = relay.addProject('second');
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await openSettingsCategory(page, 'Advanced');
    const card = page.locator('#settings-cwd');
    const box = card.getByRole('combobox', { name: 'Default folders' });
    await expect.poll(() => chipPaths(card.locator('.cwd-chip'))).toEqual([relay.workDir]);
    await box.fill(second);
    await box.press('Enter');
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(card.locator('.saved-note')).toHaveText('Saved');

    await page.getByRole('button', { name: 'New chat' }).first().click();
    await page.locator('.chat-options > summary').click();
    await expect.poll(() => chipPaths(page.locator('.cwd-chip'))).toEqual([relay.workDir, second]);
  });
});

test.describe('desktop default chats folder', () => {
  test.use({
    serverEnv: async ({}, use) => {
      const fakeHome = realpathSync(mkdtempSync(join(tmpdir(), 'relay-e2e-chats-')));
      const chats = join(fakeHome, 'harnessrelay', 'chats');
      mkdirSync(chats, { recursive: true });
      try {
        await use({ RELAY_DEFAULT_CWD: chats });
      } finally {
        rmSync(fakeHome, { recursive: true, force: true });
      }
    },
  });

  test('starts in ~/harnessrelay/chats with full path shown and Approve for me allowed across viewports', async ({ page, serverEnv }) => {
    const expected = serverEnv.RELAY_DEFAULT_CWD!;
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await openSettingsCategory(page, 'Advanced');
    const card = page.locator('#settings-cwd');
    const settingsChips = card.locator('.cwd-chip');
    await expect.poll(() => chipPaths(settingsChips)).toEqual([expected]);
    await expect(settingsChips.first().locator('.cwd-chip-path')).toHaveText(expected);

    await page.getByRole('button', { name: 'New chat' }).first().click();
    await expect(page.locator('.chat-options > summary')).toContainText(expected);
    await page.locator('.chat-options > summary').click();
    const chatChips = page.locator('.cwd-chip');
    await expect.poll(() => chipPaths(chatChips)).toEqual([expected]);
    await expect(chatChips.first().locator('.cwd-chip-path')).toHaveText(expected);
    await expect(page.getByRole('button', { name: 'Approve for me', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // Verify full-path chip & summary stay overflow-free across phone, tablet, and desktop widths.
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `new chat horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
    }

    await page.goto(`${page.url().split('#')[0]}#/settings/cwd`);
    await expect(card.locator('.cwd-chip-path').first()).toHaveText(expected);
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `settings horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
});

/*
 * The system's folder dialog, from the working directories box. Linux finds its dialog (zenity) on
 * the PATH in a graphical session, so there the fake one (`e2e/fake-cli/fake-dialog.cjs`) stands in
 * for it, answering with the folders E2E_FAKE_PICK names from where it opens. macOS and Windows open
 * their own by their full paths (AppleScript, PowerShell), which a test cannot answer.
 */
test.describe('the folder dialog', () => {
  test.skip(process.platform !== 'linux', 'only Linux finds its folder dialog on the PATH, where a fake one can stand in');
  const DISPLAY = ':e2e';

  test.describe('choosing folders', () => {
    test.use({ serverEnv: { DISPLAY, E2E_FAKE_PICK: JSON.stringify(['../second', '../third']) } });

    test('adds the folders chosen in it to the box, and the chat starts in all of them', async ({ page, relay }) => {
      const second = relay.addProject('second');
      const third = relay.addProject('third');
      await page.getByRole('button', { name: 'New chat' }).first().click();
      await page.locator('.chat-options > summary').click();
      const chips = page.locator('.cwd-chip');
      await expect.poll(() => chipPaths(chips)).toEqual([relay.workDir]);
      // The button shows once the box's list has told it the server has a dialog.
      await page.getByRole('combobox', { name: 'Folders' }).click();
      await page.getByRole('button', { name: 'Choose folders…' }).click();
      await expect.poll(() => chipPaths(chips)).toEqual([relay.workDir, second, third]);

      // Opened inside the last folder, with several folders allowed and the title in English.
      const opened = relay.fakeLog().filter((e) => e.cli === 'zenity');
      expect(opened).toHaveLength(1);
      expect(opened[0]!.args).toEqual(
        expect.arrayContaining(['--directory', '--multiple', `--filename=${relay.workDir}/`, '--title=Choose a folder']),
      );

      await page.getByRole('button', { name: 'Allow file changes', exact: true }).click();
      await page.getByRole('radio', { name: 'Start answering right away' }).check();
      await page.getByRole('checkbox', { name: LEAD_REVIEW }).uncheck();
      await submitFirstQuestion(page, 'Check the three folders');
      const conv = await relay.api<{ settings: { cwd: string; extraCwds?: string[] } }>(`/api/conversations/${chatId(page)}`);
      expect([conv.settings.cwd, ...(conv.settings.extraCwds ?? [])]).toEqual([relay.workDir, second, third]);
    });
  });

  test.describe('in Chinese, on a server without a UTF-8 locale', () => {
    // Cancelled; a server that a service started may have no LANG.
    test.use({ lang: 'zh-TW', serverEnv: { DISPLAY, E2E_FAKE_PICK: '[]', LANG: 'C', LC_ALL: '', LC_CTYPE: '' } });

    test('opens with the title in Chinese and a UTF-8 character set, and Cancel adds nothing', async ({ page, relay }) => {
      await page.getByRole('button', { name: '新對話' }).first().click();
      await page.locator('.chat-options > summary').click();
      await expect(page.getByRole('heading', { name: '新對話' })).toBeVisible();
      const chips = page.locator('.cwd-chip');
      await expect.poll(() => chipPaths(chips)).toEqual([relay.workDir]);
      const box = page.getByRole('combobox', { name: '資料夾' });
      await box.click();
      const pick = page.getByRole('button', { name: '選擇資料夾…' });
      await pick.click();
      await expect.poll(() => relay.fakeLog().filter((e) => e.cli === 'zenity').length).toBe(1);
      // The button shows while the box has the focus, which it gave up for the dialog.
      await box.click();
      await expect(pick).toBeEnabled();
      await expect.poll(() => chipPaths(chips)).toEqual([relay.workDir]);
      const [opened] = relay.fakeLog().filter((e) => e.cli === 'zenity');
      expect(opened!.args).toContain('--title=選擇資料夾');
      expect(opened!.env).toEqual({ LANG: 'C', LC_CTYPE: 'C.UTF-8' });
    });
  });
});
