import { existsSync, mkdirSync, readFileSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { Download, Locator, Page } from '@playwright/test';
import { FILE_LIMITS } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import {
  TURN_MS,
  chooseChatAction,
  acceptNextDialog,
  finishedReply,
  openTeamChat,
  replies,
  send,
  settled,
  startChat,
  confirmTeam,
} from '../support/app';
import { CLIS, eachCli, eachHalf, endsTurnNote, logged, member, needsBelowFull, teamOf, teams, withClis } from '../support/clis';
import { toneWav } from '../support/media';
import {
  sampleDocx,
  sampleEncryptedDocx,
  sampleIworkCover,
  sampleOdp,
  sampleOds,
  sampleOdt,
  samplePptx,
  sampleRtf,
  sampleXlsx,
} from '../support/office';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

/**
 * A ZIP file's entries, by name (a folder's ends with `/`), with each one's bytes: read from its central
 * directory, which follows the data, and each file's local header, as any unzip tool reads them.
 */
function zipEntries(zip: Buffer): Map<string, Buffer> {
  // The end of the central directory: its 22 bytes come last (this archive has no comment).
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end), 'the end of the central directory').toBe(0x06054b50);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(at), 'a central directory header').toBe(0x02014b50);
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    expect(zip.readUInt32LE(local), 'a local file header').toBe(0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    entries.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return entries;
}

/** Clicks a folder's download button, and returns the ZIP file the browser saved, and its entries. */
async function downloadZip(page: Page, button: Locator): Promise<{ download: Download; entries: Map<string, Buffer> }> {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(await download.failure()).toBeNull();
  return { download, entries: zipEntries(readFileSync(await download.path())) };
}

test.describe('files and changes', () => {
  test('in edit mode an agent changes files, and the chat shows what changed', async ({ page, relay }) => {
    await startChat(page, 'Write the plan down e2e:write=notes/plan.md', { permission: 'edit' });
    await confirmTeam(page);
    const reply = await finishedReply(page, 'Claude');
    await expect(reply).toContainText('I wrote notes/plan.md.');

    // The file is in the working directory, which became a git repository for the snapshots.
    expect(readFileSync(join(relay.workDir, 'notes', 'plan.md'), 'utf8')).toBe('Written by Claude (Anthropic Claude Code).\n');
    expect(existsSync(join(relay.workDir, '.git'))).toBe(true);

    const changes = reply.locator('.changes-card');
    await expect(changes).toContainText('Changed 1 file');
    await expect(changes.locator('.changes-files')).toContainText('notes/plan.md');
    await changes.getByRole('button', { name: "View this turn's diff" }).click();
    const diff = page.getByRole('dialog', { name: "@Claude's changes this turn" });
    // A section for each file, folded: its status, path and counts, its lines only once it is opened.
    await expect(diff.locator('.diff-files-head')).toContainText('Changed 1 file');
    const file = diff.getByRole('button', { name: /notes\/plan\.md/ });
    await expect(file).toHaveAttribute('aria-expanded', 'false');
    await expect(file).toContainText('A');
    await expect(file).toContainText('+1');
    await expect(diff).not.toContainText('Written by Claude (Anthropic Claude Code).');
    // One file: nothing to open all at once.
    await expect(diff.getByRole('button', { name: 'Expand all' })).toHaveCount(0);
    await file.click();
    await expect(file).toHaveAttribute('aria-expanded', 'true');
    await expect(diff.locator('.d-add')).toHaveText(['+Written by Claude (Anthropic Claude Code).']);
    await file.click();
    await expect(diff.locator('.diff-view')).toHaveCount(0);
    await diff.getByRole('button', { name: 'Close' }).click();
    await expect(diff).toBeHidden();

    // In Files: the folders by name only, and under each file who of the team changed it, in that member's colour.
    await page.evaluate(() => {
      const copied: string[] = [];
      (window as unknown as { e2eCopied: string[] }).e2eCopied = copied;
      navigator.clipboard.writeText = async (text: string) => void copied.push(text);
    });
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    const top = relay.workDir.split(/[\\/]/).pop()!;
    await expect(browser.locator('.file-crumbs')).toHaveText(top);
    await expect(browser).not.toContainText(relay.workDir);
    const row = (name: string) =>
      browser.locator('.file-row').filter({ has: page.locator('.file-name', { hasText: new RegExp(`^${name}$`) }) });
    await expect(row('notes').locator('.file-sub')).toHaveText('Claude changed files in it just now');
    await expect(row('README.md').locator('.file-sub')).toHaveText('Not changed yet');
    await browser.getByRole('button', { name: 'notes', exact: true }).click();
    await expect(browser.locator('.file-crumbs')).toHaveText(`${top}›notes`);
    await expect(row('plan.md').locator('.file-sub')).toHaveText('Changed by Claude just now');
    await expect(row('plan.md').locator('.file-sub-dot')).toHaveCSS('background-color', 'rgb(217, 119, 87)');
    // The whole path is under ⋯, to copy.
    await browser.locator('.file-crumbs-row').getByRole('button', { name: 'More actions' }).click();
    await browser.locator('.file-crumbs-row').getByRole('button', { name: 'Copy path' }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { e2eCopied: string[] }).e2eCopied))
      .toEqual([join(relay.workDir, 'notes')]);
    // Escape closes the menu first (the focus back on ⋯), then the files.
    await page.keyboard.press('Escape');
    await expect(browser.locator('.file-crumbs-row').getByRole('button', { name: 'Copy path' })).toBeHidden();
    await expect(browser.locator('.file-crumbs-row').getByRole('button', { name: 'More actions' })).toBeFocused();
    await expect(browser).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(browser).toBeHidden();
  });

  // A read-only chat as each CLI is set up for it: without file tools (Claude Code, Pi), or its write
  // refused without a card by its own rules (Cursor) or by its sandbox (Copilot, whose working
  // directories are read-only there), or asking (`readOnlyWriteAsks`), declined by the user. (That a
  // write the user allows still cannot reach the folder: sandbox.spec.ts.)
  eachCli(CLIS, (cli) => {
    test(`${cli.provider}: in a read-only chat no file is written`, async ({ page, relay }) => {
      needsBelowFull(cli.provider);
      await openTeamChat(page, relay, [member(cli)]);
      await send(page, 'Write it e2e:write=out.txt');
      if (cli.readOnlyWriteAsks) {
        const card = page.getByRole('region', { name: `@${cli.name} wants to change files` });
        await card.getByRole('button', { name: 'Decline' }).click();
      }
      const reply = await finishedReply(page, cli.name);
      // A CLI that ends its turn after a refusal says nothing more of it.
      await expect(reply).toContainText(
        cli.decline === 'ends-turn' && cli.readOnlyWriteAsks ? endsTurnNote(cli) : 'I may not write out.txt here.',
      );
      await expect(reply.locator('.changes-card')).toHaveCount(0);
      if (!cli.readOnlyWriteAsks) await expect(reply.locator('.approval-done')).toHaveCount(0);
      expect(existsSync(join(relay.workDir, 'out.txt'))).toBe(false);
    });
  });

  test('a document a reply made gets a result card: its name and first lines, Open in Files and Download; code gets none', async ({
    page,
    relay,
  }) => {
    await startChat(page, 'Write the summary e2e:write=notes/summary.md', { permission: 'edit' });
    await confirmTeam(page);
    const reply = await finishedReply(page, 'Claude');
    const card = reply.getByRole('region', { name: 'summary.md' });
    await expect(card.locator('.result-card-preview')).toHaveText('Written by Claude (Anthropic Claude Code).');
    await expect(card.locator('.result-card-head')).toContainText('MD · 43 B');
    // A line longer than the card stays inside it, cut with an ellipsis, on a desktop and on a phone.
    const line = card.locator('.result-card-preview p').first();
    await line.evaluate((p) => (p.textContent = 'A very long first line of a document '.repeat(12)));
    const inside = () =>
      line.evaluate((p) => {
        const [text, box] = [p.getBoundingClientRect(), p.closest('.result-card')!.getBoundingClientRect()];
        return { inside: text.right <= box.right && text.left >= box.left, cut: p.scrollWidth > p.clientWidth };
      });
    expect(await inside()).toEqual({ inside: true, cut: true });
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await inside()).toEqual({ inside: true, cut: true });
    await page.setViewportSize(size);
    const download = card.getByRole('link', { name: 'Download' });
    await expect(download).toHaveAttribute('download', 'summary.md');
    await expect(download).toHaveAttribute('href', /\/files\/download\?root=cwd&path=notes%2Fsummary\.md$/);
    // Above the list of what changed, which still has it.
    expect(
      await reply.evaluate((el) => {
        const [result, changes] = [el.querySelector('.result-cards'), el.querySelector('.changes-card')];
        return Boolean(result && changes && result.compareDocumentPosition(changes) & Node.DOCUMENT_POSITION_FOLLOWING);
      }),
    ).toBe(true);

    // Open: the Files panel, on the file.
    await card.getByRole('button', { name: 'Open' }).click();
    const browser = page.getByRole('dialog', { name: 'Files' });
    await expect(browser).toContainText('Written by Claude (Anthropic Claude Code).');
    await expect(browser).toContainText('summary.md');
    await page.keyboard.press('Escape');
    await expect(browser).toHaveCount(0);

    // A turn that changes code only: what changed, and no result card.
    await send(page, '@Claude fix it e2e:write=src/fix.ts');
    const second = replies(page, 'Claude').last();
    await expect(second.locator('.changes-card')).toContainText('src/fix.ts', { timeout: TURN_MS });
    await expect(second.locator('.result-card')).toHaveCount(0);
    expect(readFileSync(join(relay.workDir, 'notes', 'summary.md'), 'utf8')).toBe('Written by Claude (Anthropic Claude Code).\n');
  });

  test("a PDF is drawn page by page in Files, and a reply's PDF shows its first lines on its result card", async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'broken.pdf'), 'not a PDF at all\n');
    await startChat(page, 'Write the report e2e:pdf=notes/report.pdf', { permission: 'edit' });
    await confirmTeam(page);
    const reply = await finishedReply(page, 'Claude');
    // Its first page's lines, read by pdf.js (the fake's SAMPLE_PAGES).
    const card = reply.getByRole('region', { name: 'report.pdf' });
    await expect(card.locator('.result-card-preview p')).toHaveText([
      'Quarterly summary',
      'Revenue up 12% on last quarter',
      'Next: hire two engineers',
    ]);
    await expect(card.locator('.result-card-head')).toContainText('PDF ·');

    // Open: its pages drawn in the Files panel, the count in its title line, and nothing to edit.
    await card.getByRole('button', { name: 'Open' }).click();
    const browser = page.getByRole('dialog', { name: 'Files' });
    await expect(browser.locator('.preview-title')).toContainText('2 pages');
    const pages = browser.locator('canvas.pdf-page');
    await expect(pages).toHaveCount(2);
    await expect(browser.getByRole('img', { name: 'Page 1 of 2' })).toHaveClass(/drawn/);
    const inked = await pages.first().evaluate((canvas: HTMLCanvasElement) => {
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 128) dark++;
      return dark;
    });
    expect(inked, 'the first page has its text drawn').toBeGreaterThan(200);
    await expect(browser.getByRole('button', { name: 'Edit' })).toHaveCount(0);

    // A file named .pdf that is not one: shown as what cannot be shown, with Download.
    await browser
      .locator('.file-crumbs')
      .getByRole('button', { name: relay.workDir.split(/[\\/]/).pop()!, exact: true })
      .click();
    await browser.locator('.file-list').getByText('broken.pdf', { exact: true }).click();
    await expect(browser.locator('.preview-unshown')).toContainText("This file can't be shown here.");
    await expect(browser.locator('.preview-unshown').getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'broken.pdf');
  });

  test('a video or audio file a reply links to plays under its link, and Files plays audio', async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'voice.wav'), toneWav(20));
    writeFileSync(join(relay.workDir, 'clip.mp4'), 'not a video\n');
    writeFileSync(join(relay.workDir, 'broken.mp3'), 'not a sound\n');
    // The check whether gone.wav is there (it is not) answers only once its Play was pressed.
    let pressed!: () => void;
    const pressedGone = new Promise<void>((resolve) => (pressed = resolve));
    await page.route(/\/download\?path=gone\.wav$/, async (route) => {
      await pressedGone;
      await route.continue();
    });
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Listen and watch\n[Voice](voice.wav) and [Clip](clip.mp4) and [Gone](gone.wav)');
    await finishedReply(page, 'Claude');
    const reply = replies(page, 'Claude').first();

    // The link still downloads it; Play beside it plays it under the link, at once, from the click.
    await expect(reply.getByRole('link', { name: 'Voice' })).toHaveAttribute('download', 'voice.wav');
    const play = reply.getByRole('button', { name: 'Play voice.wav' });
    await expect(play).toHaveText('Play');
    await expect(reply.locator('audio, video')).toHaveCount(0);
    await play.click();
    const player = reply.locator('.reply-player audio');
    await expect(player).toHaveAttribute('src', /\/media\?path=voice\.wav$/);
    await expect.poll(() => player.evaluate((a: HTMLAudioElement) => !a.paused && a.currentTime > 0), { timeout: 10_000 }).toBe(true);
    const hide = reply.getByRole('button', { name: 'Hide player for voice.wav' });
    await expect(hide).toHaveText('Hide player');
    await expect(hide).toHaveAttribute('aria-controls', (await reply.locator('.reply-player').getAttribute('id'))!);

    // The team's next turn leaves it open and playing: the same player, not one made anew.
    await player.evaluate((a) => void ((a as unknown as { e2eMark: boolean }).e2eMark = true));
    await send(page, 'In a table e2e:links=table\n[Voice](voice.wav)');
    await expect(replies(page, 'Claude')).toHaveCount(2);
    const second = await finishedReply(page, 'Claude');
    expect(await player.evaluate((a: HTMLAudioElement) => (a as unknown as { e2eMark?: boolean }).e2eMark === true && !a.paused)).toBe(
      true,
    );
    // One opened in a table's cell keeps room for its controls (the cell would shrink it to a play button).
    await second.locator('table').getByRole('button', { name: 'Play voice.wav' }).click();
    await expect.poll(async () => (await second.locator('table .reply-player audio').boundingBox())?.width).toBe(240);
    await second.locator('table').getByRole('button', { name: 'Hide player for voice.wav' }).click();
    await hide.click();
    await expect(reply.locator('.reply-player')).toHaveCount(0);
    await expect(play).toBeVisible();

    // A video the browser cannot play says so under its link.
    await reply.getByRole('button', { name: 'Play clip.mp4' }).click();
    await expect(reply.locator('.reply-player')).toHaveText("⚠ Can't play clip.mp4");
    await expect(reply.getByRole('link', { name: 'Clip' })).toHaveAttribute('download', 'clip.mp4');
    await reply.getByRole('button', { name: 'Hide player for clip.mp4' }).click();

    // Played before the check found it missing: the check closes its player, as it takes its Play away.
    await reply.getByRole('button', { name: 'Play gone.wav' }).click();
    await expect(reply.getByRole('button', { name: 'Hide player for gone.wav' })).toBeVisible();
    await expect(reply.locator('.reply-player')).toHaveCount(1);
    pressed();
    await expect(reply.locator('.file-missing')).toBeVisible();
    await expect(reply.locator('.reply-player')).toHaveCount(0);
    await expect(reply.getByRole('button', { name: /gone\.wav/ })).toHaveCount(0);

    // Files plays an audio file, with Open in a new tab and Download.
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    await browser.locator('.file-list').getByText('voice.wav', { exact: true }).click();
    const audio = browser.locator('.preview-media audio');
    await expect(audio).toHaveAttribute('src', /\/files\/raw\?.*path=voice\.wav/);
    await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.duration)).toBeCloseTo(20, 1);
    await expect(browser.getByRole('link', { name: 'Open in a new tab' })).toBeVisible();
    await expect(browser.locator('.preview-head').getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'voice.wav');
    // One the browser cannot play says so, with its download.
    await browser.locator('.file-list').getByText('broken.mp3', { exact: true }).click();
    await expect(browser.locator('.preview-unshown')).toContainText("This file can't be played here.");
    await expect(browser.locator('.preview-unshown').getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'broken.mp3');
  });

  test('grok: a read-only chat that refuses automatically says why', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }], { approvals: 'deny' });
    await send(page, 'Write it e2e:write=out.txt');
    const reply = await finishedReply(page, 'Grok');
    await expect(reply).toContainText('I may not write out.txt here.');
    await reply.locator('details.tool-group > summary').first().click();
    await expect(reply.locator('.tool-error')).toHaveText('Not allowed in read-only mode; Grok was told to use read-only tools');
    expect(existsSync(join(relay.workDir, 'out.txt'))).toBe(false);
  });

  // The CLIs in two teams, each in a chat of its own: those that cannot run below full access here in
  // one with full access (`teams()`).
  eachHalf((half) => {
    test(half.title('every CLI writes in edit mode, and each turn records its own change'), async ({ page, relay }) => {
      for (const team of teams(teamOf(half.clis), 'edit')) {
        await openTeamChat(
          page,
          relay,
          team.members.map((c) => member(c)),
          { permission: team.permission },
        );
        await send(page, `Each of you, write a file ${team.members.map((c) => `e2e:write=${c.provider}.txt@${c.provider}`).join(' ')}`);
        for (const c of team.members) {
          const reply = await finishedReply(page, c.name);
          await expect(reply.locator('.changes-files')).toContainText(`${c.provider}.txt`);
          expect(existsSync(join(relay.workDir, `${c.provider}.txt`))).toBe(true);
        }
      }
    });
  });

  test('in parallel mode each member works in its own worktree, and a result can be applied', async ({ page, relay }) => {
    await openTeamChat(
      page,
      relay,
      [
        { name: 'Claude', provider: 'claude' },
        { name: 'Codex', provider: 'codex' },
      ],
      { permission: 'edit', mode: 'parallel' },
    );
    await send(page, 'Try it both ways e2e:write=result.txt');
    const claude = await finishedReply(page, 'Claude');
    const codex = await finishedReply(page, 'Codex');
    await expect(claude.locator('.changes-card')).toContainText('in worktree');
    await expect(codex.locator('.changes-card')).toContainText('in worktree');
    // Nothing reached the working directory yet.
    expect(existsSync(join(relay.workDir, 'result.txt'))).toBe(false);

    acceptNextDialog(page);
    await codex.getByRole('button', { name: 'Apply to folder' }).click();
    await expect.poll(() => existsSync(join(relay.workDir, 'result.txt'))).toBe(true);
    expect(readFileSync(join(relay.workDir, 'result.txt'), 'utf8')).toBe('Written by Codex (OpenAI Codex).\n');
  });

  test('a second chat writing in the same folder meanwhile works in a worktree of its own, and Apply brings its changes in', async ({
    page,
    relay,
  }) => {
    // The first chat writes in the folder, and takes its time.
    const first = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' }, 'First chat');
    await send(page, 'Take your time e2e:write=first.txt e2e:slow=120');
    await expect.poll(() => existsSync(join(relay.workDir, 'first.txt'))).toBe(true);

    // The second one, meanwhile, in the same folder: not refused, in a worktree of its own, saying why.
    await openTeamChat(page, relay, [{ name: 'Codex', provider: 'codex' }], { permission: 'edit' }, 'Second chat');
    await send(page, 'Meanwhile e2e:write=second.txt');
    await expect(page.locator('.msg-system').filter({ hasText: 'Conversation "First chat" is changing' })).toBeVisible();
    const codex = await finishedReply(page, 'Codex');
    const card = codex.locator('.changes-card');
    await expect(card).toContainText("in this chat's worktree · relay/");
    expect(existsSync(join(relay.workDir, 'second.txt'))).toBe(false);
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    const roots = browser.getByRole('combobox', { name: 'Folder' });
    await expect(roots.locator('option', { hasText: "This chat's worktree" })).toHaveCount(1);
    // There, the file Codex wrote in it, saying so; read only, as a worktree is in Files.
    await roots.selectOption({ label: "This chat's worktree" });
    const second = browser.locator('.file-row').filter({ has: page.locator('.file-name', { hasText: /^second\.txt$/ }) });
    await expect(second.locator('.file-sub')).toHaveText('Changed by Codex just now');
    await second.locator('.file-item').click();
    await expect(browser.locator('.code-text')).toContainText('Written by Codex (OpenAI Codex).');
    await expect(browser.locator('.file-locked')).toContainText("This file can't be changed right now. It's read-only for now.");
    await expect(browser.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(browser).toHaveCount(0);

    // Not applied while the first chat writes there; once it is done, it is.
    acceptNextDialog(page);
    await card.getByRole('button', { name: 'Apply to folder' }).click();
    await expect(page.getByRole('alert')).toContainText('Conversation "First chat" is changing');
    expect(existsSync(join(relay.workDir, 'second.txt'))).toBe(false);
    await relay.api(`/api/conversations/${first}/stop`, { method: 'POST', body: {} });
    await settled(relay, first);
    acceptNextDialog(page);
    await card.getByRole('button', { name: 'Apply to folder' }).click();
    await expect.poll(() => existsSync(join(relay.workDir, 'second.txt'))).toBe(true);
    expect(readFileSync(join(relay.workDir, 'second.txt'), 'utf8')).toBe('Written by Codex (OpenAI Codex).\n');
    await expect(page.locator('.msg-system').filter({ hasText: "Applied the team's changes" })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Apply to folder' })).toHaveCount(0);
  });

  test('the file browser shows the working directory and previews a file', async ({ page, relay }) => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    const notebook = JSON.stringify({
      nbformat: 4,
      metadata: { kernelspec: { language: 'python' } },
      cells: [
        {
          cell_type: 'markdown',
          source: [
            '# Baseline\n',
            '![Diagram][d] ![Missing](attachment:missing.jpg) ![External](https://example.com/image.png)\n\n[d]: attachment:my%20diagram.png',
          ],
          attachments: { 'my diagram.png': { 'image/png': png } },
        },
        {
          cell_type: 'code',
          execution_count: 2,
          source: 'print(42)',
          outputs: [
            { output_type: 'stream', name: 'stdout', text: '42\n' },
            {
              output_type: 'display_data',
              data: {
                'text/plain': 'Plot',
                'image/png': png,
              },
            },
          ],
        },
        ...Array.from({ length: 40 }, (_, i) => ({ cell_type: 'markdown', source: `## Section ${i + 1}` })),
      ],
    });
    writeFileSync(join(relay.workDir, 'src', 'baseline.ipynb'), notebook);
    writeFileSync(join(relay.workDir, 'src', 'data.bin'), Buffer.from([0, 1, 2, 0, 255, 0]));
    writeFileSync(join(relay.workDir, 'src', 'dot.png'), Buffer.from(png, 'base64'));
    writeFileSync(join(relay.workDir, 'src', 'table.csv'), 'date,text\r\n2026-12-08,Hello\r\n');
    writeFileSync(join(relay.workDir, 'src', 'empty.txt'), '');
    writeFileSync(join(relay.workDir, 'src', 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])); // café in Latin-1
    writeFileSync(join(relay.workDir, 'src', 'gone.txt'), 'soon gone\n');
    writeFileSync(
      join(relay.workDir, 'src', 'long.ts'),
      Array.from(
        { length: 120 },
        // About 140 characters: past an 800-pixel window in any system's monospace font, Windows' narrower
        // Consolas included, in which the lines of 90 fitted.
        (_, i) =>
          `export const line${i + 1} = compute(${i + 1}, { label: 'a value that runs well past a narrow window, whichever monospace font draws it' });`,
      ).join('\n'),
    );
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    // What Copy contents puts on the clipboard, caught as it is written.
    await page.evaluate(() => {
      const copied: string[] = [];
      (window as unknown as { e2eCopied: string[] }).e2eCopied = copied;
      navigator.clipboard.writeText = async (text: string) => void copied.push(text);
    });
    const copied = () => page.evaluate(() => (window as unknown as { e2eCopied: string[] }).e2eCopied.splice(0));
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    await expect(browser).toBeVisible();
    const list = browser.locator('.file-list');
    const copyContents = browser.locator('.preview-actions').getByRole('button', { name: 'Copy contents' });
    // Whatever it says (Copied for a moment after a click), so that its absence is not that moment's.
    const copyButton = browser.locator('.preview-actions .file-copy-button');
    await expect(list.locator('.file-name', { hasText: /^README\.md$/ })).toBeVisible();
    // Up one level: a bent arrow turning up, drawn as an icon, not a ↑ that reads as Upload; off at the working directory itself.
    const up = browser.getByRole('button', { name: 'Up one level' });
    await expect(up).toHaveAttribute('title', 'Up one level');
    await expect(up.locator('svg')).toBeVisible();
    await expect(up).toHaveText('');
    await expect(up).toBeDisabled();
    await list.locator('.file-name', { hasText: /^src$/ }).click();
    await expect(up).toBeEnabled();
    await list.locator('.file-name', { hasText: /^hello\.ts$/ }).click();
    await expect(browser.locator('.code-text')).toContainText('export function hello(name: string): string {');
    // Highlighted as TypeScript (src/web/highlight.ts): its keywords and types in their own colours.
    await expect(browser.locator('.code-text.hljs .hljs-keyword').first()).toHaveText('export');
    await expect(browser.locator('.code-text.hljs .hljs-built_in, .code-text.hljs .hljs-type').first()).toHaveText('string');
    // Copy contents copies the file as it is, then says so for a moment.
    await expect(copyContents).toHaveAttribute('title', 'Copy everything in hello.ts');
    await copyContents.click();
    await expect.poll(copied).toEqual([readFileSync(join(relay.workDir, 'src', 'hello.ts'), 'utf8')]);
    await expect(browser.locator('.preview-actions').getByRole('button', { name: 'Copied' })).toBeVisible();
    await expect(copyContents).toBeVisible();
    // Its line breaks as the file has them (CRLF), not as the page shows them (CSV opens in table preview).
    await list.getByText('table.csv', { exact: true }).click();
    await expect(browser.locator('.table-preview table')).toContainText('2026-12-08');
    await expect(browser.locator('.table-preview table')).toContainText('Hello');
    await copyContents.click();
    await expect.poll(copied).toEqual(['date,text\r\n2026-12-08,Hello\r\n']);

    // What cannot be shown says so, with Download in its place, and has nothing to copy; nor has an image or an empty file.
    await list.getByText('data.bin', { exact: true }).click();
    await expect(browser.locator('.preview-unshown')).toContainText("This file can't be shown here.");
    await expect(browser.locator('.preview-unshown').getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'data.bin');
    await expect(copyButton).toHaveCount(0);
    await list.getByText('dot.png', { exact: true }).click();
    await expect(browser.getByRole('img', { name: 'dot.png' })).toHaveJSProperty('naturalWidth', 1);
    await expect(copyButton).toHaveCount(0);
    await list.getByText('empty.txt', { exact: true }).click();
    await expect(browser.locator('.preview-empty')).toHaveText('This file is empty.');
    await expect(copyButton).toHaveCount(0);
    // Text that is not UTF-8 shows U+FFFD for what could not be read: copying that would not be the file.
    await list.getByText('latin1.txt', { exact: true }).click();
    await expect(browser.locator('.code-text')).toContainText('caf\uFFFD');
    await expect(copyButton).toHaveCount(0);
    // A file that failed to load again (gone): what the panel still holds is no longer the file.
    await list.getByText('gone.txt', { exact: true }).click();
    await expect(copyContents).toBeVisible();
    await expect(browser.locator('.preview-actions .file-edit-button')).toBeVisible();
    unlinkSync(join(relay.workDir, 'src', 'gone.txt'));
    await browser.locator('.preview').getByRole('button', { name: 'Refresh' }).click();
    await expect(browser.locator('.preview')).toContainText("Couldn't open this file.");
    await expect(copyButton).toHaveCount(0);
    // Nor Edit, whose editor would not open on what is no longer the file.
    await expect(browser.locator('.preview-actions .file-edit-button')).toHaveCount(0);

    await list.getByText('baseline.ipynb', { exact: true }).click();
    await expect(browser.getByRole('heading', { name: 'Baseline' })).toBeVisible();
    // Shown rendered, a notebook copies its source: the file as it is.
    await copyContents.click();
    await expect.poll(copied).toEqual([notebook]);
    await expect(browser.locator('.preview-title')).toContainText('42 cells');
    await expect(browser.getByRole('img', { name: 'Diagram' })).toHaveJSProperty('naturalWidth', 1);
    await expect(browser.getByText('Missing', { exact: true })).toBeVisible();
    await expect(browser.getByRole('link', { name: 'Missing' })).toHaveCount(0);
    await expect(browser.getByRole('link', { name: 'External' })).toHaveAttribute('href', 'https://example.com/image.png');
    await expect(browser.getByRole('img', { name: 'External' })).toHaveCount(0);
    const lastCell = browser.getByRole('heading', { name: 'Section 40', exact: true });
    await expect(lastCell).toHaveCount(0);
    await browser.getByRole('button', { name: 'Show 2 more cells' }).click();
    await expect(lastCell).toBeVisible();
    // On a wide screen the list stays beside the file, under the title, with no Back to the list; the
    // notebook scrolls in its own box under the file's name and actions, which stay.
    await expect(browser.getByRole('heading', { name: 'Files' })).toBeVisible();
    await expect(browser.getByRole('button', { name: 'Back to the list' })).toBeHidden();
    await expect(list).toBeVisible();
    expect(await browser.locator('.notebook-preview').evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect(await browser.locator('.preview-pane').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    await expect(browser.locator('.notebook-prompt')).toHaveText('[2]:');
    await expect(browser.locator('.code-text .hljs-built_in')).toHaveText('print');
    await expect(browser.locator('.notebook-output pre')).toHaveText('42');
    await expect(browser.getByRole('img', { name: 'Plot' })).toHaveJSProperty('naturalWidth', 1);
    await browser.getByRole('radio', { name: 'Source' }).click();
    await expect(browser.locator('.code-text')).toHaveText(notebook);
    await browser.getByRole('radio', { name: 'Preview' }).click();
    await expect(browser.getByRole('heading', { name: 'Baseline' })).toBeVisible();
    // Preview / Source toggle sits to the left of the Edit button.
    const segBox = (await browser.locator('.preview-actions .segmented').boundingBox())!;
    const editBox = (await browser.locator('.preview-actions .file-edit-button').boundingBox())!;
    expect(segBox.x + segBox.width).toBeLessThanOrEqual(editBox.x + 1);
    await browser.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(browser.getByRole('textbox', { name: 'Contents of baseline.ipynb' })).toHaveValue(notebook);
    // While it is edited, its text box is there to select: no Copy contents.
    await expect(copyButton).toHaveCount(0);
    await browser.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(copyContents).toBeVisible();

    // A notebook still being written falls back to its original text on refresh.
    writeFileSync(join(relay.workDir, 'src', 'baseline.ipynb'), '{"cells":');
    await browser.locator('.preview').getByRole('button', { name: 'Refresh' }).click();
    await expect(browser.locator('.warn-line')).toContainText('Showing its source');
    await expect(browser.locator('.code-text')).toHaveText('{"cells":');

    // Even a valid notebook followed by enough whitespace to be truncated obeys the preview limit.
    writeFileSync(join(relay.workDir, 'src', 'baseline.ipynb'), notebook.padEnd(FILE_LIMITS.maxPreviewBytes + 1));
    await browser.locator('.preview').getByRole('button', { name: 'Refresh' }).click();
    await expect(browser.locator('.warn-line')).toContainText('only the first');
    await expect(browser.getByRole('radio', { name: 'Preview' })).toHaveCount(0);
    await expect(browser.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    // Only its beginning came: nothing to copy that would pass for the whole file (Download has it all).
    await expect(copyButton).toHaveCount(0);

    // A narrow window with a mouse (the desktop app's, a browser's): the list and the file take turns, and a code
    // file reads as a page, as on a phone: its long lines wrap, so there is no sideways scrollbar to reach.
    await page.setViewportSize({ width: 800, height: 700 });
    await browser.getByRole('button', { name: 'Back to the list', exact: true }).click();
    await list.getByText('long.ts', { exact: true }).click();
    const code = browser.locator('.code-view');
    await expect(code).toContainText('line120');
    expect(await code.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])).toEqual([0, 0]);
    const pane = browser.locator('.preview-pane');
    expect(await pane.evaluate((el) => [el.scrollWidth - el.clientWidth <= 1, el.scrollHeight > el.clientHeight])).toEqual([true, true]);
    await expect(browser.locator('.preview-actions')).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(browser).toBeHidden();
  });

  for (const lang of ['en', 'zh-TW'] as const)
    test.describe(lang, () => {
      test.use({ lang });
      test(`a file's Copy contents keeps its actions on one line at any width: named, as an icon, or under ⋯ (${lang})`, async ({
        page,
        relay,
      }) => {
        test.setTimeout(90_000);
        writeFileSync(join(relay.workDir, 'notes.md'), '# Notes\n\nSome text.\n');
        await page.setViewportSize({ width: 1280, height: 800 });
        await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
        const files = lang === 'en' ? 'Files' : '檔案';
        const name = lang === 'en' ? 'Copy contents' : '複製內容';
        await chooseChatAction(page, files);
        const browser = page.getByRole('dialog', { name: files });
        // A Markdown file has the most actions: Edit, Preview / Source, Copy contents, Download, refresh and ⋯.
        await browser.locator('.file-list').getByTitle('notes.md', { exact: true }).click();
        const actions = browser.locator('.preview-actions');
        await expect(actions.locator('.segmented')).toBeVisible();
        const row = actions.locator('.file-copy-button');
        const menu = actions.locator('.more-menu-list');
        // Where the panel has one column or two, from a desktop to a phone held sideways and back.
        const places = new Set<string | undefined>();
        for (const width of [1280, 1024, 960, 940, 900, 880, 860, 850, 840, 834, 827, 821, 820, 768, 700, 640, 600, 595, 575, 561]) {
          await page.setViewportSize({ width, height: 800 });
          await expect(actions).toBeInViewport();
          const r = await actions.evaluate((el) => {
            const kids = [...el.children].filter((c) => (c as HTMLElement).offsetParent);
            const box = el.getBoundingClientRect();
            return {
              lines: new Set(kids.map((c) => Math.round((c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2) / 4))).size,
              fits: Math.round(Math.max(...kids.map((c) => c.getBoundingClientRect().right))) <= Math.round(box.right),
              cut: [...el.querySelectorAll('.segmented button')].some((b) => b.scrollWidth > b.clientWidth),
              label: (el.querySelector('.file-copy-button .action-label') as HTMLElement | null)?.getBoundingClientRect().width ?? 0,
              // The file's name and notes beside them, or above them where they do not fit beside it.
              title: el.parentElement!.querySelector('.preview-title')!.getBoundingClientRect().width,
            };
          });
          expect(r, `${width}px`).toMatchObject({ lines: 1, fits: true, cut: false });
          // Never squeezed to a few letters a line: 12rem at the least (design language 3, buttons).
          expect(r.title, `${width}px: the file's name keeps its room`).toBeGreaterThanOrEqual(191.5);
          places.add((await actions.getAttribute('class'))?.match(/copy-(label|icon|menu)/)?.[1]);
          // Exactly one Copy contents: in the row (named or an icon, named for a screen reader and in its title either way), or under ⋯.
          const inRow = await row.isVisible();
          if (inRow) await expect(row, `${width}px`).toHaveAccessibleName(name);
          if (width === 1280) expect(r.label, 'named on a wide screen').toBeGreaterThan(1);
          await actions.locator('.more-menu-button').click();
          await expect(menu).toBeVisible();
          const box = (await menu.boundingBox())!;
          expect(box.x, `${width}px: ⋯'s menu on the screen`).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, `${width}px: ⋯'s menu on the screen`).toBeLessThanOrEqual(width);
          await expect(menu.getByRole('button', { name, exact: true }), `${width}px`).toHaveCount(inRow ? 0 : 1);
          await actions.locator('.more-menu-button').click();
          await expect(menu).toBeHidden();
        }
        // Beside a conversation, the panel has too little room for it named at some of these widths (on main, 21px
        // to spare at 827px): it moved, it did not stay named and push the row onto two lines.
        expect(places.has(undefined), 'always placed').toBe(false);
        expect(places.size, [...places].join(', ')).toBeGreaterThan(1);

        // To the fraction of a pixel, as a zoomed page's widths are: the head given exactly the width of the actions
        // with Copy contents named, then a quarter of a pixel less. One line either way.
        await page.setViewportSize({ width: 1280, height: 800 });
        await expect(actions).toHaveClass(/copy-label/);
        const head = browser.locator('.preview-head');
        const need = await actions.evaluate((el) => el.getBoundingClientRect().width);
        const narrow = (width: number) =>
          head.evaluate((h, w) => {
            h.style.boxSizing = 'content-box';
            h.style.paddingInline = '0';
            h.style.width = `${w}px`;
            h.style.maxWidth = 'none';
          }, width);
        const oneLine = () =>
          actions.evaluate((el) => {
            const kids = [...el.children].filter((c) => (c as HTMLElement).offsetParent);
            return new Set(kids.map((c) => Math.round((c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2) / 4))).size;
          });
        await narrow(need - 0.25);
        await expect(actions).toHaveClass(/copy-(icon|menu)/);
        expect(await oneLine(), 'a quarter of a pixel short').toBe(1);
        await narrow(need);
        await expect(actions).toHaveClass(/copy-label/);
        expect(await oneLine(), 'exactly its width').toBe(1);
        // Copied, with its check, measured as it is at rest: still named after the panel renders again.
        await page.evaluate(() => {
          navigator.clipboard.writeText = async () => undefined;
        });
        await row.click();
        await expect(row).toHaveClass(/copy-done/);
        await browser.getByRole('searchbox', { name: lang === 'en' ? 'Filter this folder' : '篩選這個資料夾' }).fill('n');
        // Read at once, not waited for: it would be named again once Copied is over anyway.
        expect(await row.getAttribute('class'), 'still Copied').toMatch(/copy-done/);
        expect(await actions.getAttribute('class'), 'named while Copied shows').toMatch(/copy-label/);
        await expect(row).not.toHaveClass(/copy-done/);
        await expect(actions).toHaveClass(/copy-label/);
        // As an icon beside named Edit and Download, as tall as they are.
        await narrow(need - 0.25);
        await expect(actions).toHaveClass(/copy-(icon|menu)/);
        if (await row.isVisible()) {
          const heights = await actions.evaluate((el) =>
            ['.file-edit-button', '.file-copy-button'].map((s) => el.querySelector(s)!.getBoundingClientRect().height),
          );
          expect(Math.abs(heights[0] - heights[1]), `Edit ${heights[0]}px, Copy contents ${heights[1]}px`).toBeLessThanOrEqual(0.5);
        }
      });
    });

  test('nothing in a file scrolls sideways at any width: code wraps under its numbers, and a table too wide goes a row under another', async ({
    page,
    relay,
  }) => {
    test.setTimeout(120_000);
    const word = 'a_value_that_runs_well_past_a_narrow_window_whichever_monospace_font_draws_it';
    const columns = Array.from({ length: 16 }, (_, i) => `Column ${i}`);
    writeFileSync(
      join(relay.workDir, 'long.ts'),
      Array.from({ length: 30 }, (_, i) => `export const line${i + 1} = '${word} ${word}';`).join('\n'),
    );
    // Saved on Windows: its line ends are CRLF.
    writeFileSync(join(relay.workDir, 'rows.csv'), [columns.join(','), columns.map((c) => `${c} value`).join(',')].join('\r\n') + '\r\n');
    writeFileSync(
      join(relay.workDir, 'wide.md'),
      [
        '# Wide',
        `| ${columns.join(' | ')} |`,
        `| ${columns.map(() => '---').join(' | ')} |`,
        `| ${columns.map((c) => `${c} value`).join(' | ')} |`,
        '',
        '| Name | Value |',
        '| --- | --- |',
        '| short | a few words that wrap in a narrow column |',
        '',
        `| ${columns.join(' | ')} |`,
        `| ${columns.map(() => '---').join(' | ')} |`,
        '',
        '```',
        `${word} ${word}`,
        '```',
      ].join('\n'),
    );
    writeFileSync(
      join(relay.workDir, 'wide.ipynb'),
      JSON.stringify({
        nbformat: 4,
        metadata: { kernelspec: { language: 'python' } },
        cells: [
          { cell_type: 'code', execution_count: 1, source: `print('${word} ${word}')`, outputs: [] },
          ...Array.from({ length: 39 }, (_, i) => ({ cell_type: 'markdown', source: `Note ${i + 1}` })),
          // The 41st cell: shown only once the user asks for more cells.
          {
            cell_type: 'markdown',
            source: [
              `| ${columns.join(' | ')} |`,
              `| ${columns.map(() => '---').join(' | ')} |`,
              `| ${columns.map((c) => `${c} value`).join(' | ')} |`,
            ].join('\n'),
          },
        ],
      }),
    );
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    const back = browser.getByRole('button', { name: 'Back to the list', exact: true });
    /** Whatever in the panel, or the page, scrolls sideways or is wider than it can scroll. */
    const sideways = () =>
      page.evaluate(() => {
        const found: string[] = [];
        const doc = document.scrollingElement!;
        if (doc.scrollWidth > doc.clientWidth + 1) found.push('the page');
        for (const el of document.querySelectorAll<HTMLElement>('.file-browser, .file-browser *')) {
          const x = getComputedStyle(el).overflowX;
          if ((x === 'auto' || x === 'scroll' || el.matches('.file-browser')) && el.scrollWidth > el.clientWidth + 1)
            found.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`);
        }
        return found;
      });
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const name of ['long.ts', 'rows.csv', 'wide.md', 'wide.ipynb']) {
        if (await back.isVisible()) await back.click();
        await browser.locator('.file-list').getByTitle(name, { exact: true }).click();
        await expect(browser.locator('.preview-title strong')).toHaveText(name);
        await expect(browser.locator('.code-view, .preview-markdown, .notebook-preview, .table-preview').first()).toBeVisible();
        expect(await sideways(), `${width}px, ${name}`).toEqual([]);
        if (name === 'long.ts') {
          // Each line's number on its first row only, its text the file's own.
          const first = browser.locator('.code-line').first();
          expect(await first.evaluate((el) => el.getClientRects().length), `${width}px: the line wraps`).toBeGreaterThan(1);
          expect(await first.evaluate((el) => getComputedStyle(el, '::before').content)).toMatch(/"1"/);
          expect(await browser.locator('.code-text').evaluate((el) => el.textContent)).toBe(
            readFileSync(join(relay.workDir, 'long.ts'), 'utf8'),
          );
        }
        if (name === 'rows.csv') {
          // Sixteen columns go a row under another in table preview, each cell under its column's name.
          const csvTable = browser.locator('.table-preview table');
          await expect(csvTable).toHaveClass(/\bstacked\b/);
          await expect(csvTable.locator('td').nth(3)).toHaveAttribute('data-label', 'Column 3');
          await expect(csvTable.locator('thead')).toBeHidden();
          // Source view keeps CRLF as one line end: two lines, no empty row between them, and no sideways scroll.
          await browser.getByRole('radio', { name: 'Source' }).click();
          await expect(browser.locator('.code-line')).toHaveCount(2);
          expect(await browser.locator('.code-text').evaluate((el) => el.textContent!.split('\n').length)).toBe(3);
          expect(await sideways(), `${width}px, ${name} source`).toEqual([]);
        }
        if (name === 'wide.md') {
          // The sixteen columns go a row under another at every width here, each cell under its column's name;
          // the two fit as a table.
          const [wide, narrow] = [browser.locator('.preview-markdown table').first(), browser.locator('.preview-markdown table').nth(1)];
          await expect(wide).toHaveClass(/\bstacked\b/);
          await expect(narrow).not.toHaveClass(/\bstacked\b/);
          await expect(wide.locator('td').nth(3)).toHaveAttribute('data-label', 'Column 3');
          await expect(wide.locator('thead')).toBeHidden();
          // A table of a header alone, too wide: its header shows, a cell under another.
          const headerOnly = browser.locator('.preview-markdown table').nth(2);
          await expect(headerOnly).toHaveClass(/\bstacked\b/);
          await expect(headerOnly.getByText('Column 15', { exact: true })).toBeVisible();
          if (width === 390) {
            // Measured again when the Markdown is shown again after its source…
            await browser.getByRole('radio', { name: 'Source' }).click();
            await browser.getByRole('radio', { name: 'Preview' }).click();
            await expect(wide).toHaveClass(/\bstacked\b/);
            await expect(narrow).not.toHaveClass(/\bstacked\b/);
            // …when a font loads (here a wider header stands for one, a style change no observer sees)…
            await narrow
              .locator('th')
              .first()
              .evaluate((el) => (el.style.paddingLeft = '1000px'));
            await page.evaluate(() => document.fonts.dispatchEvent(new Event('loadingdone')));
            await expect(narrow).toHaveClass(/\bstacked\b/);
            // …and when what a table holds changes on its own, as a formula typeset later does.
            await browser.getByRole('radio', { name: 'Source' }).click();
            await browser.getByRole('radio', { name: 'Preview' }).click();
            await expect(narrow).not.toHaveClass(/\bstacked\b/);
            await narrow.evaluate((table) => {
              for (const row of table.querySelectorAll('tr'))
                for (let i = 0; i < 14; i++) row.append(document.createElement(row.parentElement!.tagName === 'THEAD' ? 'th' : 'td'));
              for (const cell of table.querySelectorAll('th, td')) if (!cell.textContent) cell.textContent = 'another column';
            });
            await expect(narrow).toHaveClass(/\bstacked\b/);
          }
        }
        if (name === 'wide.ipynb' && width === 390) {
          // A table in a cell shown later is measured too.
          await browser.getByRole('button', { name: 'Show 1 more cell' }).click();
          await expect(browser.locator('.notebook-preview table')).toHaveClass(/\bstacked\b/);
          expect(await sideways(), `${width}px, all of ${name}`).toEqual([]);
        }
      }
    }
    // Back at a desktop's width, editing wraps the long lines too.
    if (await back.isVisible()) await back.click();
    await browser.locator('.file-list').getByTitle('long.ts', { exact: true }).click();
    await browser.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = browser.getByRole('textbox', { name: 'Contents of long.ts' });
    await expect(editor).toBeVisible();
    expect(await editor.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  });

  test('a text file is edited and saved in Files, and a save over a newer version offers to reload', async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'queue.csv'), 'date,text\r\n2026-11-23,Hello\r\n');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    await browser.locator('.file-list .file-name', { hasText: /^queue\.csv$/ }).click();
    await expect(browser.locator('.table-preview tbody')).toContainText('2026-11-23');
    await expect(browser.locator('.table-preview tbody')).toContainText('Hello');

    // Edit, then Save: the file keeps its CRLF line breaks, and the preview shows what was saved.
    await browser.getByRole('button', { name: 'Edit', exact: true }).click();
    const box = browser.getByRole('textbox', { name: 'Contents of queue.csv' });
    await expect(box).toBeFocused();
    await expect(browser.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    // What the box holds: the file with LF line breaks, as a browser's text box gives them.
    await expect(box).toHaveValue('date,text\n2026-11-23,Hello\n');
    await box.fill('date,text\n2026-11-23,Hello\n2026-11-24,From the phone\n');
    await expect(browser.getByText('Not saved')).toBeVisible();
    await browser.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(box).toHaveCount(0);
    await expect(browser.locator('.table-preview tbody')).toContainText('2026-11-24');
    await expect(browser.locator('.table-preview tbody')).toContainText('From the phone');
    expect(readFileSync(join(relay.workDir, 'queue.csv'), 'utf8')).toBe('date,text\r\n2026-11-23,Hello\r\n2026-11-24,From the phone\r\n');

    // Changed meanwhile (an agent, another device): the save is refused, and Reload shows the new version.
    await browser.getByRole('button', { name: 'Edit', exact: true }).click();
    await box.fill('date,text\n2026-11-23,Hello\n2026-11-24,From the phone\nmine\n');
    writeFileSync(join(relay.workDir, 'queue.csv'), 'date,text\n2026-11-25,Written by an agent\n');
    await box.press('ControlOrMeta+s');
    const alert = browser.getByRole('alert');
    await expect(alert).toContainText('changed after you started editing');
    expect(readFileSync(join(relay.workDir, 'queue.csv'), 'utf8')).toBe('date,text\n2026-11-25,Written by an agent\n');
    await alert.getByRole('button', { name: 'Reload' }).click();
    await expect(box).toHaveValue('date,text\n2026-11-25,Written by an agent\n');
    await box.fill('date,text\n2026-11-25,Written by an agent\n2026-11-26,Again\n');
    await box.press('ControlOrMeta+s');
    await expect(box).toHaveCount(0);
    expect(readFileSync(join(relay.workDir, 'queue.csv'), 'utf8')).toBe('date,text\n2026-11-25,Written by an agent\n2026-11-26,Again\n');

    // Unsaved changes: closing asks first (the dialogs' own question), and staying keeps them.
    await browser.getByRole('button', { name: 'Edit', exact: true }).click();
    await box.fill('draft');
    await page.keyboard.press('Escape');
    const asked = page.getByRole('alertdialog', { name: 'Discard what you typed?' });
    await expect(asked).toContainText("Once this closes, what you just typed won't be kept.");
    await expect(asked.getByRole('button', { name: 'Keep editing' })).toBeFocused();
    // Escape again answers Keep editing: the files stay open, what was typed with them.
    await page.keyboard.press('Escape');
    await expect(asked).toHaveCount(0);
    await expect(browser).toBeVisible();
    await expect(box).toHaveValue(/draft/);
    await browser.getByRole('button', { name: 'Cancel', exact: true }).click();
    await asked.getByRole('button', { name: 'Discard' }).click();
    await expect(box).toHaveCount(0);
    expect(readFileSync(join(relay.workDir, 'queue.csv'), 'utf8')).not.toContain('draft');
  });

  test('a new file and uploaded files go into the folder on screen, replacing a file only once confirmed', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    const list = browser.locator('.file-list');
    await list.locator('.file-name', { hasText: /^src$/ }).click();
    await expect(list.locator('.file-name', { hasText: /^hello\.ts$/ })).toBeVisible();

    // A new file opens in the editor.
    await browser.getByRole('button', { name: 'New file' }).click();
    const name = browser.getByRole('textbox', { name: "The new file's name" });
    await name.fill('a/b.md');
    await name.press('Enter');
    await expect(browser.getByRole('alert')).toContainText('A name cannot have / or \\.');
    await name.fill('notes.md');
    await name.press('Enter');
    const box = browser.getByRole('textbox', { name: 'Contents of notes.md' });
    await expect(box).toBeFocused();
    await box.fill('# Notes\n');
    await browser.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(box).toHaveCount(0);
    expect(readFileSync(join(relay.workDir, 'src', 'notes.md'), 'utf8')).toBe('# Notes\n');
    await expect(list.locator('.file-name', { hasText: /^notes\.md$/ })).toBeVisible();

    // Two files picked, one of them named as a file there: declining uploads only the other.
    const hello = readFileSync(join(relay.workDir, 'src', 'hello.ts'), 'utf8');
    const picker = browser.locator('input[type="file"]:not([webkitdirectory])');
    let asked = '';
    page.once('dialog', (d) => {
      asked = d.message();
      void d.dismiss();
    });
    await picker.setInputFiles([
      { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
      { name: 'hello.ts', mimeType: 'text/plain', buffer: Buffer.from('export const replaced = true;\n') },
    ]);
    await expect.poll(() => asked).toContain('This folder already has:\nhello.ts');
    await expect(browser.getByRole('status')).toHaveText('Uploaded 1 file.');
    expect(readFileSync(join(relay.workDir, 'src', 'photo.png'))).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(readFileSync(join(relay.workDir, 'src', 'hello.ts'), 'utf8')).toBe(hello);
    await expect(list.locator('.file-name', { hasText: /^photo\.png$/ })).toBeVisible();

    // Accepted, it replaces it.
    acceptNextDialog(page);
    await picker.setInputFiles({ name: 'hello.ts', mimeType: 'text/plain', buffer: Buffer.from('export const replaced = true;\n') });
    await expect.poll(() => readFileSync(join(relay.workDir, 'src', 'hello.ts'), 'utf8')).toBe('export const replaced = true;\n');

    // Dropped on the list: into the folder on screen.
    const drop = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['dropped\n'], 'dropped.txt', { type: 'text/plain' }));
      return data;
    });
    const pane = browser.locator('.file-pane');
    await pane.dispatchEvent('dragenter', { dataTransfer: drop });
    await expect(pane).toHaveClass(/dropping/);
    await pane.dispatchEvent('drop', { dataTransfer: drop });
    await expect(list.locator('.file-name', { hasText: /^dropped\.txt$/ })).toBeVisible();
    expect(readFileSync(join(relay.workDir, 'src', 'dropped.txt'), 'utf8')).toBe('dropped\n');
  });

  test('a folder is uploaded into Files from the menu or by dropping it, keeping subfolders and empty folders, skipping .git, and confirming replacements', async ({
    page,
    relay,
  }, testInfo) => {
    const site = testInfo.outputPath('site');
    mkdirSync(join(site, 'css'), { recursive: true });
    mkdirSync(join(site, '.git'), { recursive: true });
    writeFileSync(join(site, 'index.html'), '<h1>Hi</h1>\n');
    writeFileSync(join(site, 'css', 'style.css'), 'h1 { color: teal; }\n');
    writeFileSync(join(site, '.git', 'HEAD'), 'ref: refs/heads/main\n');

    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    const list = browser.locator('.file-list');

    // Upload button offers Files… and Folder…; Escape closes only the menu, not the Files dialog.
    const uploadBtn = browser.getByRole('button', { name: 'Upload files or a folder' });
    await uploadBtn.click();
    const menu = browser.getByRole('menu', { name: 'Upload files or a folder' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Files…', 'Folder…']);
    await expect(menu.getByRole('menuitem', { name: 'Files…' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Folder…' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(browser).toBeVisible();
    await expect(uploadBtn).toBeFocused();

    // An empty folder picked via the dialog says so (not in WebKit, where Playwright gives a folder picker no empty folder).
    if (testInfo.project.name !== 'webkit') {
      const empty = testInfo.outputPath('empty');
      mkdirSync(empty, { recursive: true });
      await uploadBtn.click();
      const none = page.waitForEvent('filechooser');
      await menu.getByRole('menuitem', { name: 'Folder…' }).click();
      await (await none).setFiles(empty);
      await expect(browser.getByRole('alert')).toContainText('That folder has no files to upload.');
    }

    // Uploading a folder keeps its nested subfolders and skips .git.
    await uploadBtn.click();
    const chooser = page.waitForEvent('filechooser');
    await menu.getByRole('menuitem', { name: 'Folder…' }).click();
    await (await chooser).setFiles(site);
    // WebKit's folder picker leaves out dot-folders by itself, so .git is skipped by Chromium/Firefox only.
    await expect(browser.getByRole('status')).toHaveText(/^Uploaded 2 files( \(\.git was skipped\))?\.$/);
    expect(readFileSync(join(relay.workDir, 'site', 'index.html'), 'utf8')).toBe('<h1>Hi</h1>\n');
    expect(readFileSync(join(relay.workDir, 'site', 'css', 'style.css'), 'utf8')).toBe('h1 { color: teal; }\n');
    expect(existsSync(join(relay.workDir, 'site', '.git'))).toBe(false);
    await expect(list.locator('.file-name', { hasText: /^site$/ })).toBeVisible();

    // Uploading the same folder again with a changed file and a new file: declining keeps existing files and uploads new ones.
    writeFileSync(join(site, 'index.html'), '<h1>Updated</h1>\n');
    writeFileSync(join(site, 'extra.txt'), 'brand new\n');
    let asked = '';
    page.once('dialog', (d) => {
      asked = d.message();
      void d.dismiss();
    });
    await uploadBtn.click();
    const chooser2 = page.waitForEvent('filechooser');
    await menu.getByRole('menuitem', { name: 'Folder…' }).click();
    await (await chooser2).setFiles(site);
    await expect.poll(() => asked).toContain('exists already.');
    await expect(browser.getByRole('status')).toHaveText(/^Uploaded 1 file( \(\.git was skipped\))?\.$/);
    expect(readFileSync(join(relay.workDir, 'site', 'index.html'), 'utf8')).toBe('<h1>Hi</h1>\n');
    expect(readFileSync(join(relay.workDir, 'site', 'extra.txt'), 'utf8')).toBe('brand new\n');

    // Accepting replaces the existing files too.
    acceptNextDialog(page);
    await uploadBtn.click();
    const chooser3 = page.waitForEvent('filechooser');
    await menu.getByRole('menuitem', { name: 'Folder…' }).click();
    await (await chooser3).setFiles(site);
    await expect.poll(() => readFileSync(join(relay.workDir, 'site', 'index.html'), 'utf8')).toBe('<h1>Updated</h1>\n');
    // The upload over (the panel takes no drop while one runs): the file on disk can come before the rest.
    await expect(browser.getByRole('status')).toHaveText(/^Uploaded 3 files( \(\.git was skipped\))?\.$/);

    // Drag-and-drop a folder with nested files, an empty subfolder and a `.git` folder.
    await browser.locator('.file-pane').evaluate((el) => {
      const makeFile = (name: string, text: string) => ({
        name,
        isFile: true,
        isDirectory: false,
        file: (ok: (f: File) => void) => ok(new File([text], name, { type: 'text/plain' })),
      });
      const makeDir = (name: string, children: unknown[]) => ({
        name,
        isFile: false,
        isDirectory: true,
        createReader: () => {
          let done = false;
          return {
            readEntries: (ok: (entries: unknown[]) => void) => {
              if (done) ok([]);
              else {
                done = true;
                ok(children);
              }
            },
          };
        },
      });
      const bundle = makeDir('bundle', [
        makeDir('sub', [makeFile('data.txt', 'nested drop\n')]),
        makeDir('empty-sub', []),
        makeDir('.git', [makeFile('HEAD', 'ref: refs/heads/main\n')]),
      ]);
      const ev = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'dataTransfer', {
        value: {
          types: ['Files'],
          files: [],
          items: [{ kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => bundle }],
        },
      });
      el.dispatchEvent(ev);
    });
    await expect(browser.getByRole('status')).toHaveText('Uploaded 1 file and 1 folder (.git was skipped).');
    expect(readFileSync(join(relay.workDir, 'bundle', 'sub', 'data.txt'), 'utf8')).toBe('nested drop\n');
    expect(existsSync(join(relay.workDir, 'bundle', 'empty-sub'))).toBe(true);
    expect(existsSync(join(relay.workDir, 'bundle', '.git'))).toBe(false);
    await expect(list.locator('.file-name', { hasText: /^bundle$/ })).toBeVisible();
  });

  test('a save waits while a run writes in the folder', async ({ page, relay }) => {
    writeFileSync(join(relay.workDir, 'queue.csv'), 'date,text\n');
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    await browser.locator('.file-list .file-name', { hasText: /^queue\.csv$/ }).click();
    await browser.getByRole('button', { name: 'Edit', exact: true }).click();
    const box = browser.getByRole('textbox', { name: 'Contents of queue.csv' });
    await box.fill('date,text\n2026-11-23,Mine\n');

    // The team writes in the folder meanwhile: the save is refused, saying why, and the text stays.
    await relay.api(`/api/conversations/${id}/messages`, { body: { text: 'Take your time e2e:slow=120' } });
    await expect
      .poll(async () => (await relay.api<{ id: string; running?: boolean }[]>('/api/conversations')).find((c) => c.id === id)?.running)
      .toBe(true);
    await browser.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(browser.getByRole('alert')).toContainText('A run is changing files in this folder');
    await expect(box).toHaveValue('date,text\n2026-11-23,Mine\n');
    expect(readFileSync(join(relay.workDir, 'queue.csv'), 'utf8')).toBe('date,text\n');

    // Once it is stopped, the same save goes through.
    await relay.api(`/api/conversations/${id}/stop`, { method: 'POST', body: {} });
    await settled(relay, id);
    await browser.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(box).toHaveCount(0);
    expect(readFileSync(join(relay.workDir, 'queue.csv'), 'utf8')).toBe('date,text\n2026-11-23,Mine\n');
  });

  test('a folder downloads as a ZIP file of its files, without .git', async ({ page, relay }) => {
    // Edit mode makes the working directory a git repository at the first turn.
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    await send(page, 'Write the plan down e2e:write=notes/plan.md');
    await finishedReply(page, 'Claude');
    expect(existsSync(join(relay.workDir, '.git'))).toBe(true);

    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    // The whole working directory, named after its folder.
    const all = await downloadZip(page, browser.getByRole('button', { name: 'Download "Folder" as a ZIP file' }));
    expect(all.download.suggestedFilename()).toBe('work.zip');
    expect([...all.entries.keys()].sort()).toEqual([
      'work/',
      'work/README.md',
      'work/notes/',
      'work/notes/plan.md',
      'work/src/',
      'work/src/hello.ts',
      'work/src/lib/',
      'work/src/lib/math.ts',
    ]);
    expect(all.entries.get('work/src/hello.ts')!.toString('utf8')).toBe(readFileSync(join(relay.workDir, 'src', 'hello.ts'), 'utf8'));
    expect(all.entries.get('work/notes/plan.md')!.toString('utf8')).toBe('Written by Claude (Anthropic Claude Code).\n');

    // A folder of the list, from its row.
    const src = await downloadZip(page, browser.getByRole('button', { name: 'Download "src" as a ZIP file' }));
    expect(src.download.suggestedFilename()).toBe('src.zip');
    expect([...src.entries.keys()].sort()).toEqual(['src/', 'src/hello.ts', 'src/lib/', 'src/lib/math.ts']);
    expect(src.entries.get('src/lib/math.ts')!.toString('utf8')).toBe(readFileSync(join(relay.workDir, 'src', 'lib', 'math.ts'), 'utf8'));
  });

  test('a file and a folder are deleted in Files once confirmed, and the file on screen goes with them', async ({ page, relay }) => {
    mkdirSync(join(relay.workDir, 'drafts', 'old'), { recursive: true });
    writeFileSync(join(relay.workDir, 'drafts', 'old', 'a.md'), '# A\n');
    writeFileSync(join(relay.workDir, 'drafts', 'b.md'), '# B\n');
    writeFileSync(join(relay.workDir, 'scratch.txt'), 'scratch\n');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    const list = browser.locator('.file-list');
    const row = (name: string) => list.locator('.file-name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) });

    // Declined, nothing goes.
    let asked = '';
    page.once('dialog', (d) => {
      asked = d.message();
      void d.dismiss();
    });
    await browser.getByRole('button', { name: 'Delete scratch.txt' }).click();
    await expect.poll(() => asked).toBe('Delete "scratch.txt"? This cannot be undone.');
    await expect(row('scratch.txt')).toBeVisible();
    expect(existsSync(join(relay.workDir, 'scratch.txt'))).toBe(true);

    // Agreed to, the file goes from the list and the disk.
    acceptNextDialog(page);
    await browser.getByRole('button', { name: 'Delete scratch.txt' }).click();
    await expect(browser.getByRole('status')).toHaveText('Deleted "scratch.txt".');
    await expect(row('scratch.txt')).toHaveCount(0);
    expect(existsSync(join(relay.workDir, 'scratch.txt'))).toBe(false);

    // A folder goes with all it holds, and a file of it on screen closes.
    await row('drafts').click();
    await row('b.md').click();
    await expect(browser.locator('.preview-pane')).toContainText('B');
    await browser.getByRole('button', { name: 'Up one level' }).click();
    page.once('dialog', (d) => {
      asked = d.message();
      void d.accept();
    });
    await browser.getByRole('button', { name: 'Delete drafts' }).click();
    await expect.poll(() => asked).toBe('Delete the folder "drafts" and everything in it? This cannot be undone.');
    await expect(row('drafts')).toHaveCount(0);
    expect(existsSync(join(relay.workDir, 'drafts'))).toBe(false);
    await expect(browser.locator('.preview-pane')).toContainText('Pick a file');
    await expect(row('README.md')).toBeVisible();
  });

  test('a folder attached to a message reaches the agent by its path, without .git or node_modules, and downloads as a ZIP file', async ({
    page,
    relay,
  }, testInfo) => {
    const site = testInfo.outputPath('site');
    mkdirSync(join(site, 'css'), { recursive: true });
    mkdirSync(join(site, '.git'), { recursive: true });
    mkdirSync(join(site, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(site, 'index.html'), '<h1>Hi</h1>\n');
    writeFileSync(join(site, 'css', 'style.css'), 'h1 { color: teal; }\n');
    writeFileSync(join(site, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(site, 'node_modules', 'x', 'index.js'), 'module.exports = 1;\n');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);

    // The paperclip offers files or a folder; Escape closes its menu, as a press outside it does.
    const clip = page.getByRole('button', { name: 'Attach files or a folder' });
    await clip.click();
    const menu = page.getByRole('menu', { name: 'Attach files or a folder' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Files…', 'Folder…']);
    await expect(menu.getByRole('menuitem', { name: 'Files…' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Folder…' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(clip).toBeFocused();
    // The arrow keys open it from the paperclip too.
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Files…' })).toBeFocused();
    await page.locator('.chat-head').click();
    await expect(menu).toHaveCount(0);

    // An empty folder says so (not in WebKit, where Playwright gives a folder picker no empty folder).
    if (testInfo.project.name !== 'webkit') {
      const empty = testInfo.outputPath('empty');
      mkdirSync(empty, { recursive: true });
      await clip.click();
      const none = page.waitForEvent('filechooser');
      await menu.getByRole('menuitem', { name: 'Folder…' }).click();
      await (await none).setFiles(empty);
      await expect(page.locator('.composer-notice')).toHaveText('That folder has no files to attach.');
    }

    // Folder… opens the folder dialog.
    await clip.click();
    const chooser = page.waitForEvent('filechooser');
    await menu.getByRole('menuitem', { name: 'Folder…' }).click();
    await (await chooser).setFiles(site);
    const chip = page.locator('.attach-tray .attach-folder');
    await expect(chip).toContainText('site');
    await expect(chip).toContainText('2 files');
    // WebKit's folder picker leaves out folders whose names start with a dot by itself.
    await expect(chip).toHaveAttribute('title', /^site\/\nLeft out: (\.git, )?node_modules$/);
    await send(page, 'What is in the folder?');
    await finishedReply(page, 'Claude');
    const [prompt] = await logged(relay, (e) => e.cli === 'claude' && e.prompt?.includes('site/ (a folder of 2 files'));
    const path = /site\/ \(a folder of 2 files, [^)]*\): (.+)/.exec(prompt!.prompt!)![1]!.trim();
    expect(readFileSync(join(path, 'css', 'style.css'), 'utf8')).toBe('h1 { color: teal; }\n');
    expect(existsSync(join(path, '.git'))).toBe(false);

    const link = page.locator('.msg-attachments').getByRole('link', { name: /site/ });
    await expect(link).toContainText('2 files');
    await expect(link).toHaveAttribute('download', 'site.zip');
    // WebKit under Playwright downloads nothing a link opens.
    if (testInfo.project.name === 'webkit') return;
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    expect(download.suggestedFilename()).toBe('site.zip');
    const entries = zipEntries(readFileSync(await download.path()));
    expect([...entries.keys()].sort()).toEqual(['site/', 'site/css/', 'site/css/style.css', 'site/index.html']);
    expect(entries.get('site/index.html')!.toString('utf8')).toBe('<h1>Hi</h1>\n');
  });

  test('a folder too large to zip in full is offered without what git ignores', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' });
    await send(page, 'Write the plan down e2e:write=notes/plan.md');
    await finishedReply(page, 'Claude');
    // An ignored file over the ZIP's limit, made by setting its length: nothing is written, and the
    // server only looks at its size.
    writeFileSync(join(relay.workDir, '.gitignore'), 'build/\n');
    mkdirSync(join(relay.workDir, 'build'));
    writeFileSync(join(relay.workDir, 'build', 'huge.bin'), '');
    truncateSync(join(relay.workDir, 'build', 'huge.bin'), FILE_LIMITS.zipBytes + 1);

    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    const button = browser.getByRole('button', { name: 'Download "Folder" as a ZIP file' });
    // Declined, nothing is downloaded.
    let asked = '';
    page.once('dialog', (d) => {
      asked = d.message();
      void d.dismiss();
    });
    let downloads = 0;
    page.on('download', () => downloads++);
    await button.click();
    await expect.poll(() => asked).toContain('is too large to zip in full');
    expect(asked).toContain('Download only the files git does not ignore? 5 files');
    await expect(button).toBeEnabled();
    expect(downloads).toBe(0);

    acceptNextDialog(page);
    const { download, entries } = await downloadZip(page, button);
    expect(download.suggestedFilename()).toBe('work.zip');
    expect([...entries.keys()].sort()).toEqual([
      'work/',
      'work/.gitignore',
      'work/README.md',
      'work/notes/plan.md',
      'work/src/hello.ts',
      'work/src/lib/math.ts',
    ]);
  });

  test('CSV and TSV files preview as tables with Preview/Source toggle, Copy contents, batching, truncation, and unreadable fallback', async ({
    page,
    relay,
  }) => {
    const rawCsv = 'item,note,price\r\n"Widget, ""Pro""","Line 1\nLine 2",120\r\nPlain,OK,45\r\n';
    writeFileSync(join(relay.workDir, 'sales.csv'), rawCsv);
    writeFileSync(join(relay.workDir, 'items.tsv'), 'item\tdesc\n"12" screen\tmatte\nMouse\twireless\n');
    writeFileSync(
      join(relay.workDir, 'many.csv'),
      ['id,label', ...Array.from({ length: 115 }, (_, i) => `${i + 1},Row ${i + 1}`)].join('\n') + '\n',
    );
    writeFileSync(join(relay.workDir, 'broken.csv'), 'a,b\n"unclosed,2\n');
    // Over 512 KB: truncated preview still parses complete rows into a table, with a warning and no Copy/Edit.
    const bigRow = '2026-12-24,alpha,beta,gamma,delta,epsilon,zeta,eta,theta,iota\n';
    writeFileSync(
      join(relay.workDir, 'large.csv'),
      'date,c1,c2,c3,c4,c5,c6,c7,c8,c9\n' + bigRow.repeat(Math.ceil((FILE_LIMITS.maxPreviewBytes + 4096) / bigRow.length)),
    );

    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await page.evaluate(() => {
      const copied: string[] = [];
      (window as unknown as { e2eCopied: string[] }).e2eCopied = copied;
      navigator.clipboard.writeText = async (text: string) => void copied.push(text);
    });
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    const list = browser.locator('.file-list');

    // CSV: table preview by default, quoted values preserved, Copy contents copies the exact raw file.
    await list.getByTitle('sales.csv', { exact: true }).click();
    await expect(browser.locator('.preview-title')).toContainText('2 rows · 3 columns');
    const table = browser.locator('.table-preview table');
    await expect(table).not.toHaveClass(/\bstacked\b/);
    await expect(table.locator('thead th')).toHaveText(['item', 'note', 'price']);
    await expect(table.locator('tbody tr').first().locator('td')).toHaveText(['Widget, "Pro"', 'Line 1\nLine 2', '120']);
    await expect(browser.getByRole('radio', { name: 'Preview' })).toHaveAttribute('aria-checked', 'true');
    await browser.getByRole('button', { name: 'Copy contents' }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { e2eCopied: string[] }).e2eCopied)).toEqual([rawCsv]);
    // Switching to Source shows numbered raw lines and line count.
    await browser.getByRole('radio', { name: 'Source' }).click();
    await expect(browser.locator('.preview-title')).toContainText('4 lines');
    await expect(browser.locator('.code-view')).toContainText('Widget, ""Pro""');
    await browser.getByRole('radio', { name: 'Preview' }).click();
    await expect(table).toBeVisible();

    // TSV: Unix-style unescaped quote cell parses cleanly as a table.
    await list.getByTitle('items.tsv', { exact: true }).click();
    await expect(browser.locator('.preview-title')).toContainText('2 rows · 2 columns');
    await expect(browser.locator('.table-preview tbody tr').first().locator('td')).toHaveText(['"12" screen', 'matte']);

    // Batching: shows the first 100 rows and loads the remaining 15 on click.
    await list.getByTitle('many.csv', { exact: true }).click();
    await expect(browser.locator('.preview-title')).toContainText('115 rows · 2 columns');
    await expect(browser.locator('.table-preview tbody tr')).toHaveCount(100);
    await browser.getByRole('button', { name: 'Show 15 more rows' }).click();
    await expect(browser.locator('.table-preview tbody tr')).toHaveCount(115);

    // Truncated (> 512 KB) CSV: warning banner + table preview + '+' count, no Copy contents or Edit.
    await list.getByTitle('large.csv', { exact: true }).click();
    await expect(browser.locator('.warn-line')).toContainText('only the first 512 KB are shown');
    await expect(browser.locator('.preview-title')).toContainText(/\+ rows · 10 columns/);
    await expect(browser.locator('.table-preview tbody tr')).toHaveCount(100);
    await expect(browser.getByRole('button', { name: 'Copy contents' })).toHaveCount(0);
    await expect(browser.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);

    // Malformed CSV: falls back to raw source with notice, no Preview/Source toggle.
    await list.getByTitle('broken.csv', { exact: true }).click();
    await expect(browser.locator('.warn-line')).toHaveText('Could not preview this table. Showing its source.');
    await expect(browser.getByRole('radio', { name: 'Preview' })).toHaveCount(0);
    await expect(browser.locator('.code-view')).toContainText('"unclosed,2');
  });

  test('Office, OpenDocument, RTF, and Apple iWork files preview with native-Office difference notices, sheet tabs, slide cards, encrypted fallback, and ResultCard lines', async ({
    page,
    relay,
  }) => {
    writeFileSync(join(relay.workDir, 'report.docx'), sampleDocx());
    writeFileSync(join(relay.workDir, 'budget.xlsx'), sampleXlsx());
    writeFileSync(join(relay.workDir, 'deck.pptx'), samplePptx());
    writeFileSync(join(relay.workDir, 'brief.odt'), sampleOdt());
    writeFileSync(join(relay.workDir, 'sheet.ods'), sampleOds());
    writeFileSync(join(relay.workDir, 'slides.odp'), sampleOdp());
    writeFileSync(join(relay.workDir, 'memo.rtf'), sampleRtf());
    writeFileSync(join(relay.workDir, 'proposal.pages'), sampleIworkCover());
    writeFileSync(join(relay.workDir, 'secret.docx'), sampleEncryptedDocx());
    writeFileSync(join(relay.workDir, 'corrupt.docx'), 'not a zip archive');

    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await chooseChatAction(page, 'Files');
    const browser = page.getByRole('dialog', { name: 'Files' });
    const list = browser.locator('.file-list');

    // .docx: explicit native-Office notice, heading, safe-only link, local PNG image, table, no Edit/Copy/Source.
    await list.getByTitle('report.docx', { exact: true }).click();
    await expect(browser.locator('.office-notice')).toContainText('Simplified preview (differs from native Office)');
    await expect(browser.locator('.office-doc h1')).toHaveText('Q4 Launch Summary');
    await expect(browser.locator('.office-doc a', { hasText: 'live metrics' })).toHaveAttribute('href', 'https://example.com/report');
    await expect(browser.locator('.office-doc a', { hasText: 'blocked link' })).toHaveCount(0);
    await expect(browser.locator('.office-doc')).toContainText('blocked link');
    await expect(browser.locator('.office-doc img')).toHaveCount(1);
    await expect(browser.locator('.office-doc table thead th')).toHaveText(['Owner', 'Milestone', 'Target Region', 'Verification Notes']);
    await expect(browser.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect(browser.getByRole('button', { name: 'Copy contents' })).toHaveCount(0);
    await expect(browser.getByRole('radio', { name: 'Preview' })).toHaveCount(0);

    // .xlsx: spreadsheet notice, sheet count & shape in title, sheet tabs switch cleanly.
    await list.getByTitle('budget.xlsx', { exact: true }).click();
    await expect(browser.locator('.office-notice')).toContainText('Formulas are not recalculated');
    await expect(browser.locator('.preview-title')).toContainText('2 sheets · 1 row · 4 columns');
    await expect(browser.locator('.table-preview tbody tr').first().locator('td')).toHaveText(['Q1', '2026-01-01', '1250', 'TRUE']);
    await browser.getByRole('tab', { name: 'Team' }).click();
    await expect(browser.locator('.preview-title')).toContainText('2 sheets · 1 row · 2 columns');
    await expect(browser.locator('.table-preview tbody tr').first().locator('td')).toHaveText(['Bob', 'Design Lead']);

    // .pptx: presentation notice, slide count, slide cards with bullets, embedded image, table, and speaker notes.
    await list.getByTitle('deck.pptx', { exact: true }).click();
    await expect(browser.locator('.office-notice')).toContainText('Slide positioning, themes, shapes, animations');
    await expect(browser.locator('.preview-title')).toContainText('2 slides');
    await expect(browser.locator('.office-slide')).toHaveCount(2);
    await expect(browser.locator('.office-slide').first()).toContainText('Product Roadmap 2027');
    await expect(browser.locator('.office-slide').first().locator('.office-slide-notes')).toContainText('zero-dependency browser parsing');
    await expect(browser.locator('.office-slide').nth(1).locator('table')).toContainText('12 KB');

    // .odt / .ods / .odp
    await list.getByTitle('brief.odt', { exact: true }).click();
    await expect(browser.locator('.office-doc h1')).toHaveText('Design Brief');
    await expect(browser.locator('.office-doc table')).toContainText('Ready');

    await list.getByTitle('sheet.ods', { exact: true }).click();
    await expect(browser.locator('.preview-title')).toContainText('1 sheet · 1 row · 2 columns');
    await expect(browser.locator('.table-preview tbody tr').first().locator('td')).toHaveText(['Hosting', '42']);

    await list.getByTitle('slides.odp', { exact: true }).click();
    await expect(browser.locator('.office-slide')).toHaveCount(1);
    await expect(browser.locator('.office-slide').first()).toContainText('OpenDeck Intro');
    await expect(browser.locator('.office-slide-notes')).toContainText('Speaker reminder');

    // .rtf: rendered as Office document (never plain-text editor / Copy contents even though ASCII text).
    await list.getByTitle('memo.rtf', { exact: true }).click();
    await expect(browser.locator('.office-notice')).toContainText('Simplified preview (differs from native Office)');
    await expect(browser.locator('.office-doc')).toContainText('Meeting Memo');
    await expect(browser.locator('.office-doc')).toContainText('Hello world and 中文 (é).');
    await expect(browser.locator('.office-doc table')).toContainText('Val 2');
    await expect(browser.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect(browser.getByRole('button', { name: 'Copy contents' })).toHaveCount(0);

    // Apple iWork (.pages): explicit embedded-cover limitation notice + cover image.
    await list.getByTitle('proposal.pages', { exact: true }).click();
    await expect(browser.locator('.office-notice')).toContainText('Embedded cover preview only');
    await expect(browser.locator('.preview-title')).toContainText('Cover preview');
    await expect(browser.locator('.office-cover-image')).toBeVisible();

    // Encrypted & corrupt Office files show clear fallback messages + Download button.
    await list.getByTitle('secret.docx', { exact: true }).click();
    await expect(browser.locator('.preview-unshown')).toContainText('password-protected');
    await expect(browser.locator('.preview-unshown').getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'secret.docx');

    await list.getByTitle('corrupt.docx', { exact: true }).click();
    await expect(browser.locator('.preview-unshown')).toContainText("can't be shown here");
    await expect(browser.locator('.preview-unshown').getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'corrupt.docx');

    await browser.getByRole('button', { name: 'Close' }).click();

    // ResultCard: a .docx created by a reply shows its opening 3 lines and opens in Files on click.
    await startChat(page, 'Write the quarterly report e2e:write=notes/quarterly.docx', { permission: 'edit' });
    await confirmTeam(page);
    await finishedReply(page, 'Claude');
    writeFileSync(join(relay.workDir, 'notes', 'quarterly.docx'), sampleDocx());
    await page.reload();
    const card = page.getByRole('region', { name: 'quarterly.docx' });
    await expect(card.locator('.result-card-preview p')).toHaveText([
      'Q4 Launch Summary',
      'Status: On track — see live metrics and blocked link',
      'Verify API latency',
    ]);
    await card.getByRole('button', { name: 'Open' }).click();
    await expect(page.getByRole('dialog', { name: 'Files' }).locator('.office-doc h1')).toHaveText('Q4 Launch Summary');
  });
});
