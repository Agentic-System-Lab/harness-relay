import { copyFileSync, existsSync, linkSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { acceptNextDialog, finishedReply, openChatActions, openTeamChat, send } from '../support/app';
import { fakeCuaIn } from '../support/fake-cli';
import type { RelayServer } from '../support/relay';

/*
 * The chat's computer (Cua): Settings' Computer row, an agent's screenshot of it (Claude Code's fake,
 * `e2e:mcp`), its panel beside the chat (the screen, taking control, the user's clicks and keys, handing it
 * back), an agent refused while the user has it, the agent's hand-over through its card, and deleting it;
 * Settings' download of the desktop image, with its progress; Settings' Roll back to the copy of Cua an update
 * kept; Cua's own viewer through Harness Relay's proxy, its powers following control; and the computer beside
 * Harness Relay (`RELAY_COMPUTER`, the Docker setup's), which every chat shares and Harness Relay only connects to.
 * The fake Cua CLI (`e2e/fake-cli/fake-cua.cjs`) stands in for cua and its computer: it is linked into the
 * server's own Cua folder, as Settings' install puts it there; each of its starts and tool calls is in the
 * fake log. Installing Cua itself downloads from GitHub, which these tests never do: test/computer.test.ts
 * covers it. Remove Cua's last step asks Docker to take Cua's images out (on Linux): the fake Docker CLI
 * (`e2e/fake-cli/fake-docker.cjs`) comes first on each server's PATH here, so the host's Docker is never
 * touched.
 */

/**
 * Cua installed in the server's own folder (`<data>/clis/cua`), as Settings' install puts it: the fake, linked there;
 * or in `folder` (`cua.previous`, the copy an update kept to roll back to).
 */
function installFakeCua(relay: RelayServer, fakeBinDir: string, folder = 'cua'): void {
  const dir = join(relay.dataDir, 'clis', folder);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, process.platform === 'win32' ? 'cua.exe' : 'cua');
  try {
    linkSync(fakeCuaIn(fakeBinDir), target);
  } catch {
    copyFileSync(fakeCuaIn(fakeBinDir), target);
  }
}

// Remove Cua must never reach the Docker of the computer the tests run on.
test.use({ fakeDocker: true });

/** What the fake Cua was asked: its command lines, and the tools its MCP server was called with. */
const cuaLog = (relay: RelayServer) =>
  relay.fakeLog().filter((e) => (e as { cli?: string }).cli === 'cua') as unknown as {
    args?: string[];
    tool?: string;
    arguments?: Record<string, unknown>;
    /** `image pull`: the image, and what cua was asked to log. */
    pull?: string;
    cuaLog?: string;
  }[];

/** The computer's panel, opened from the chat's header. */
async function openComputer(page: Page) {
  const actions = await openChatActions(page);
  await actions.getByRole('button', { name: 'Computer', exact: true }).click();
  return page.getByRole('region', { name: 'Computer', exact: true });
}

test.describe('the chat’s computer', () => {
  test('an agent looks at it, the user watches, takes control, clicks and types, hands it back; Settings deletes it, then removes Cua', async ({
    page,
    relay,
    fakeBinDir,
  }) => {
    installFakeCua(relay, fakeBinDir);
    // Settings: Cua as Harness Relay installed it, and who may use the computer.
    await page.goto(`${relay.base}/#/settings/apps`);
    const row = page.locator('.app-row').filter({ hasText: 'Computer (Cua)' });
    await expect(row).toContainText('Cua 0.34.10 (installed by Harness Relay)');
    await relay.api('/api/tools', { method: 'PUT', body: { relayTools: { computer: ['claude'] } } });

    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'full' }, 'Computer');
    await send(page, 'Look at the computer {} e2e:mcp=computer_screenshot');
    const reply = await finishedReply(page, 'Claude', 60_000);
    await expect(reply).toContainText('The computer_screenshot tool said: Saved the screenshot as');
    await expect(reply).toContainText('1200×750 pixels');
    // Made at its first use, with Cua's Linux desktop, waited for until it takes input.
    expect(cuaLog(relay).some((e) => e.args?.join(' ').includes('sb create linux --name relay-'))).toBe(true);

    const panel = await openComputer(page);
    await expect(panel.locator('.computer-status')).toHaveText('On');
    await expect(panel).toContainText('The members are at it; you watch');
    // One computer per working directory: the panel says whose it is.
    await expect(panel).toContainText(`Shared by the chats in ${relay.workDir}`);
    const screen = panel.locator('.computer-screen img');
    await expect(screen).toHaveAttribute('src', /^data:image\/png;base64,/);
    // Watching: a click on the screen goes nowhere.
    const clicks = () => cuaLog(relay).filter((e) => e.tool === 'computer_click').length;
    await screen.click({ force: true });
    expect(clicks()).toBe(0);

    await panel.getByRole('button', { name: 'Take control', exact: true }).click();
    await expect(panel).toContainText('You have control; the members wait for you');
    const box = (await panel.locator('.computer-screen').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(clicks, { timeout: 10_000 }).toBe(1);
    const click = cuaLog(relay).find((e) => e.tool === 'computer_click')!;
    expect(click.arguments).toEqual({ x: expect.any(Number), y: expect.any(Number) });
    expect(Math.abs((click.arguments!.x as number) - 600)).toBeLessThan(40);
    await page.keyboard.type('hi');
    await page.keyboard.press('Enter');
    await expect
      .poll(() =>
        cuaLog(relay)
          .filter((e) => e.tool === 'computer_type')
          .map((e) => e.arguments?.text)
          .join(''),
      )
      .toBe('hi');
    await expect.poll(() => cuaLog(relay).some((e) => e.tool === 'computer_key' && e.arguments?.key === 'enter')).toBe(true);

    // An agent's call waits for the user: refused, and told why.
    await send(page, 'Click {"x":1,"y":1} e2e:mcp=computer_click');
    const refused = await finishedReply(page, 'Claude', 60_000);
    await expect(refused).toContainText('The user has taken control of the computer');

    await panel.getByRole('button', { name: 'Hand back to the members', exact: true }).click();
    await expect(panel).toContainText('The members are at it; you watch');
    await panel.locator('.computer-recent summary').click();
    await expect(panel.locator('.computer-recent')).toContainText('You took control of the computer');

    // Deleting it is Settings' alone: its folder's row there, used by this chat.
    await expect(panel.getByRole('button', { name: 'Delete computer' })).toHaveCount(0);
    await page.goto(`${relay.base}/#/settings/apps`);
    const settings = page.locator('.app-row').filter({ hasText: 'Computer (Cua)' });
    await settings.locator('summary').first().click();
    const listed = settings.locator('.computer-list li');
    await expect(listed).toHaveCount(1);
    await expect(listed).toContainText(relay.workDir);
    await expect(listed).toContainText('used by 1 chat');
    acceptNextDialog(page);
    await listed.getByRole('button', { name: `Delete the computer of ${relay.workDir}` }).click();
    await expect(settings.locator('.computer-list')).toContainText('No conversation has used a computer yet.');
    await expect.poll(() => cuaLog(relay).some((e) => e.args?.slice(0, 2).join(' ') === 'sb rm')).toBe(true);

    // Removing Cua altogether: its downloads and Harness Relay's own copy (no runtime of Cua's own here: a container engine).
    acceptNextDialog(page);
    await settings.getByRole('button', { name: 'Remove Cua' }).click();
    await expect(settings).toContainText('Removed Cua.');
    expect(cuaLog(relay).map((e) => e.args?.slice(0, 3).join(' '))).toEqual(expect.arrayContaining(['--json cache prune']));
    expect(cuaLog(relay).some((e) => e.args?.includes('host'))).toBe(false);
    // With no Cua sandbox left, Cua's own runtime goes too: on Linux, its helper container and images in
    // Docker (the fake's), never an image that is not Cua's; macOS and Windows ask Docker nothing.
    const docker = relay
      .fakeLog()
      .filter((e) => (e as { cli?: string }).cli === 'docker')
      .map((e) => ((e as { args?: string[] }).args ?? []).join(' '));
    if (process.platform === 'linux') {
      expect(docker).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^ps -a --filter label=ai\.cua\.managed=true/),
          'rm --force cua-runsc-helper',
          expect.stringMatching(/^images --digests/),
          `rmi ghcr.io/trycua/linux@sha256:${'3c'.repeat(32)}`,
          'rmi cua-vmm/helper:1',
        ]),
      );
      expect(docker.filter((a) => a.startsWith('rmi'))).toHaveLength(2);
    } else expect(docker.filter((a) => /^(rm|rmi) /.test(a))).toEqual([]);
    await expect(settings.getByRole('button', { name: 'Install Cua' })).toBeVisible();
  });

  test('an agent asks the user to take over: the card opens the computer, the user hands it back with a note', async ({
    page,
    relay,
    fakeBinDir,
  }) => {
    installFakeCua(relay, fakeBinDir);
    await relay.api('/api/tools', { method: 'PUT', body: { relayTools: { computer: ['claude'] } } });
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'full' }, 'Take over');
    await send(page, 'Please sign in {"reason":"Sign in to the site, then hand it back"} e2e:mcp=computer_hand_over');
    const card = page.getByRole('region', { name: '@Claude asks you to take over the computer' });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText('Sign in to the site, then hand it back');
    await card.getByRole('button', { name: 'Take control of the computer' }).click();
    const panel = page.getByRole('region', { name: 'Computer', exact: true });
    await expect(panel).toContainText('You have control; the members wait for you');
    await expect(panel).toContainText('@Claude asks you to take over:');
    await panel.getByPlaceholder('A note for the member (optional)').fill('Signed in');
    await panel.getByRole('button', { name: 'Hand back to the members', exact: true }).click();
    const reply = await finishedReply(page, 'Claude', 60_000);
    await expect(reply).toContainText(
      'The computer_hand_over tool said: The user took control of the computer and handed it back, saying: "Signed in".',
    );
    await expect(reply.locator('.handover-done')).toContainText('Handed back (computer): Signed in');
  });

  test('Settings downloads the desktop image with its progress, again after it failed or was cancelled, and says it is downloaded', async ({
    page,
    relay,
    fakeBinDir,
  }) => {
    installFakeCua(relay, fakeBinDir);
    // The fake cua's pull fails while this file says so, as cua does without a container engine.
    const steer = join(relay.home, '.cua', 'fake-cua-pull.json');
    mkdirSync(join(relay.home, '.cua'), { recursive: true });
    writeFileSync(steer, JSON.stringify({ fail: 'a container engine is not available' }));
    await page.goto(`${relay.base}/#/settings/apps`);
    const row = page.locator('.app-row').filter({ hasText: 'Computer (Cua)' });
    await row.locator('summary').first().click();
    const image = row.locator('.computer-image');
    await expect(image).toContainText("Not downloaded yet: a computer's first start would download it");
    await image.getByRole('button', { name: 'Download the desktop image' }).click();
    await expect(image.getByRole('alert')).toContainText(
      'Could not download the desktop image: cua: provider not configured: a container engine is not available',
    );
    // Slowly, then cancelled on the user's word: back to where it was.
    writeFileSync(steer, JSON.stringify({ stepMs: 1000 }));
    await image.getByRole('button', { name: 'Download again' }).click();
    await expect(image.locator('progress')).toBeVisible();
    await image.getByRole('button', { name: 'Cancel' }).click();
    await expect(image).toContainText("Not downloaded yet: a computer's first start would download it");
    rmSync(steer);
    await image.getByRole('button', { name: 'Download the desktop image' }).click();
    // Docker's progress, as cua logs it: how much of the image, with a bar; then downloaded.
    await expect(image).toContainText('Downloading the desktop image…');
    await expect(image).toContainText(/Downloading: \d+ of 324 MB \(\d+%\)/);
    await expect(image.locator('progress')).toBeVisible();
    await expect(image).toContainText('The desktop image is downloaded: computers start in seconds, the first one too.', {
      timeout: 15_000,
    });
    const pulls = cuaLog(relay).filter((e) => e.pull);
    expect(pulls.map((e) => e.pull)).toEqual(Array(3).fill('ghcr.io/trycua/linux:24.04'));
    expect(pulls[2]!.cuaLog).toBe('info,bollard::read=debug');
    // Kept: a later visit says the same, with nothing to download.
    await page.reload();
    await row.locator('summary').first().click();
    await expect(image).toContainText('The desktop image is downloaded');
    await expect(image.getByRole('button')).toHaveCount(0);
  });

  test('Settings rolls Cua back to the copy its last update kept, the computer on turned off first, then offers the update again', async ({
    page,
    relay,
    fakeBinDir,
  }) => {
    installFakeCua(relay, fakeBinDir);
    // The copy an earlier update replaced, kept beside Harness Relay's own: the fake again, saying it is 0.31.2.
    installFakeCua(relay, fakeBinDir, 'cua.previous');
    writeFileSync(join(relay.dataDir, 'clis', 'cua.previous', 'fake-version'), '0.31.2');
    await relay.api('/api/tools', { method: 'PUT', body: { relayTools: { computer: ['claude'] } } });
    // A computer on, which the rollback turns off first.
    const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'full' }, 'Roll back');
    await relay.api(`/api/conversations/${id}/computer`, { body: { action: 'start' } });
    await expect.poll(async () => (await relay.api<{ status: string }>(`/api/conversations/${id}/computer`)).status).toBe('ready');
    await page.goto(`${relay.base}/#/settings/apps`);
    const row = page.locator('.app-row').filter({ hasText: 'Computer (Cua)' });
    await row.locator('summary').first().click();
    await expect(row).toContainText('Cua 0.34.10 (installed by Harness Relay)');
    const rollback = row.locator('.computer-rollback');
    await expect(rollback).toContainText(
      'Cua 0.31.2, the version before the update, is kept beside it: if this version gives trouble, you can go back to it.',
    );
    let asked = '';
    page.once('dialog', (d) => {
      asked = d.message();
      void d.accept();
    });
    await rollback.getByRole('button', { name: 'Roll back to Cua 0.31.2' }).click();
    await expect(rollback.getByRole('status')).toHaveText('Rolled back to Cua 0.31.2.');
    expect(asked).toContain('The computer that is on is turned off first');
    expect(asked).toContain('Cua 0.34.10 is deleted; Update installs it again when you want it.');
    expect(cuaLog(relay).some((e) => e.args?.[0] === 'sb' && e.args[1] === 'suspend')).toBe(true);
    // The copy kept is Harness Relay's own now, the newer one deleted: the update is offered again, no rollback.
    await expect(row).toContainText('Cua 0.31.2 (installed by Harness Relay)');
    await expect(row.getByRole('button', { name: 'Update Cua to 0.34.10' })).toBeVisible();
    await expect(row.getByRole('button', { name: /Roll back/ })).toHaveCount(0);
    expect(existsSync(join(relay.dataDir, 'clis', 'cua.previous'))).toBe(false);
  });

  test('Cua’s viewer opens through Harness Relay’s proxy, and takes input only while the user has control', async ({
    page,
    relay,
    fakeBinDir,
  }) => {
    installFakeCua(relay, fakeBinDir);
    await relay.api('/api/tools', { method: 'PUT', body: { relayTools: { computer: ['claude'] } } });
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'full' }, 'Viewer');
    await send(page, 'Look at the computer {} e2e:mcp=computer_screenshot');
    await finishedReply(page, 'Claude', 60_000);
    const panel = await openComputer(page);
    await expect(panel.locator('.computer-status')).toHaveText('On');

    // What reached the fake computer's viewer: each call with the kind of Cua ticket it came with, each key
    // with its stream's.
    const viewerLog = () =>
      relay.fakeLog().filter((e) => (e as { cli?: string }).cli === 'cua' && 'viewer' in e) as unknown as {
        viewer: 'page' | 'call' | 'input';
        call?: string;
        text?: string;
        ticket?: string;
        cookie?: boolean;
      }[];
    const keys = () =>
      viewerLog()
        .filter((e) => e.viewer === 'input')
        .map((e) => `${e.text} (${e.ticket})`);

    // Another app's cookie on 127.0.0.1 (cookies are per host, not per port): the browser sends it to the proxy.
    await page.context().addCookies([{ name: 'elsewhere', value: 'x', domain: '127.0.0.1', path: '/' }]);
    const opened = page.waitForEvent('popup');
    await panel.getByRole('button', { name: "Open in Cua's viewer", exact: true }).click();
    const viewer = await opened;
    // Harness Relay's proxy on a port of its own: the page holds its token, never one of Cua's tickets.
    expect(new URL(viewer.url()).hostname).toBe('127.0.0.1');
    expect(new URL(viewer.url()).port).not.toBe(new URL(relay.base).port);
    await expect(viewer.locator('#status')).toHaveText('streaming watch');
    expect(viewer.url()).not.toContain('e2e-');
    expect(JSON.stringify(await viewer.evaluate(() => ({ ...sessionStorage })))).not.toContain('e2e-');
    // Watching, the clipboard off; a key goes only on a stream whose ticket watches (Cua drops it).
    await expect(viewer).toHaveTitle('Cua viewer, clipboard 0');
    await viewer.keyboard.press('a');
    await expect.poll(keys).toEqual(['key:a (watch)']);

    // The user takes control in the panel: the viewer reloads by itself, with input and the clipboard. Its title
    // first: the page opened to watch may already stream again, under the new ticket, before it reloads, and a
    // key pressed then would reach the reloaded page before its stream is open (the page sends none then).
    await panel.getByRole('button', { name: 'Take control', exact: true }).click();
    await expect(viewer).toHaveTitle('Cua viewer, clipboard view', { timeout: 15_000 });
    await expect(viewer.locator('#status')).toHaveText('streaming input', { timeout: 15_000 });
    await viewer.keyboard.press('b');
    await expect.poll(keys).toEqual(['key:a (watch)', 'key:b (input)']);

    // Handed back: watching again; nothing goes on a stream with input any more. Reloaded by itself (its title
    // is set as it loads): the clipboard off again; then its own stream, as above.
    await panel.getByRole('button', { name: 'Hand back to the members', exact: true }).click();
    await expect(viewer).toHaveTitle('Cua viewer, clipboard 0', { timeout: 15_000 });
    await expect(viewer.locator('#status')).toHaveText('streaming watch', { timeout: 15_000 });
    await viewer.keyboard.press('c');
    await expect.poll(keys).toEqual(['key:a (watch)', 'key:b (input)', 'key:c (watch)']);

    // Every call came with one of Cua's tickets (the proxy's, never the page's token), and the browser's cookie
    // went no further than the proxy.
    const calls = viewerLog().filter((e) => e.viewer !== 'input');
    expect(calls.filter((e) => e.viewer === 'call').every((e) => e.ticket === 'watch' || e.ticket === 'input')).toBe(true);
    // The page loaded three times (opened, then reloaded twice), each without the cookie.
    await expect.poll(() => viewerLog().filter((e) => e.viewer === 'page').length).toBeGreaterThanOrEqual(3);
    expect(viewerLog().some((e) => e.cookie)).toBe(false);

    // Turned off: the viewer's address answers nothing more.
    const address = viewer.url();
    await panel.getByRole('button', { name: 'Turn off', exact: true }).click();
    await expect(panel.locator('.computer-status')).toHaveText('Off');
    await expect
      .poll(() =>
        fetch(address).then(
          () => 'answered',
          () => 'closed',
        ),
      )
      .toBe('closed');
  });

  test('without Cua, Settings offers to install it, and the panel says it is missing with a link to that row', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/settings/apps`);
    const row = page.locator('.app-row').filter({ hasText: 'Computer (Cua)' });
    await row.locator('summary').first().click();
    await expect(row).toContainText('Installs Cua 0.34.10 (the official release, its checksum checked)');
    await expect(row.getByRole('button', { name: 'Install Cua' })).toBeVisible();
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'No Cua');
    const panel = await openComputer(page);
    await expect(panel).toContainText('Cua is not installed here.');
    // The way there, as the guided tour's Install Cua: Settings' Computer (Cua) row, opened, its Install Cua in view.
    await panel.getByRole('link', { name: 'Install it in Settings' }).click();
    await expect(page).toHaveURL(/#\/settings\/apps\/computer$/);
    await expect(row.locator('.app-options')).toHaveAttribute('open', '');
    await expect(row.getByRole('button', { name: 'Install Cua' })).toBeInViewport();
  });
});

// The Docker setup's computer (compose.computer.yaml): a Cua desktop beside Harness Relay, its token in a file.
test.describe('the computer beside Harness Relay (RELAY_COMPUTER)', () => {
  const token = 'e2e-computer-token';
  // Named when the file loads, as test.use needs it; made only when these tests run (each worker its own).
  const tokenFile = join(tmpdir(), `relay-e2e-computer-${process.pid}`, 'token');
  test.use({ serverEnv: { RELAY_COMPUTER: 'direct:computer:3211', RELAY_COMPUTER_TOKEN_FILE: tokenFile } });
  test.beforeAll(() => {
    mkdirSync(join(tokenFile, '..'), { recursive: true });
    writeFileSync(tokenFile, token + '\n');
  });
  test.afterAll(() => rmSync(join(tokenFile, '..'), { recursive: true, force: true }));

  test('Settings checks the connection, an agent uses it, the panel connects and disconnects; never made, suspended or deleted', async ({
    page,
    relay,
    fakeBinDir,
  }) => {
    installFakeCua(relay, fakeBinDir);
    await relay.api('/api/tools', { method: 'PUT', body: { relayTools: { computer: ['claude'] } } });
    await page.goto(`${relay.base}/#/settings/apps`);
    const row = page.locator('.app-row').filter({ hasText: 'Computer (Cua)' });
    await row.locator('summary').first().click();
    await expect(row).toContainText('The computer beside Harness Relay');
    await expect(row).toContainText('Every chat shares the Cua desktop at computer:3211 (RELAY_COMPUTER).');
    // Nothing of a computer per folder: no desktop image to download, no list of this machine's computers.
    await expect(row.getByRole('button', { name: 'Download the desktop image' })).toHaveCount(0);
    await expect(row.getByRole('heading', { name: "Folders' computers" })).toHaveCount(0);
    await row.getByRole('button', { name: 'Check the connection' }).click();
    await expect(row).toContainText('Answers: computer:3211');
    // Harness Relay's own connection is said only once there is one: never "Not connected" beside "Answers".
    await expect(row).not.toContainText('Not connected');

    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'full' }, 'Beside');
    await send(page, 'Look at the computer {} e2e:mcp=computer_screenshot');
    const reply = await finishedReply(page, 'Claude', 60_000);
    await expect(reply).toContainText('The computer_screenshot tool said: Saved the screenshot as');

    const panel = await openComputer(page);
    await expect(panel.locator('.computer-status')).toHaveText('Connected');
    await expect(panel).toContainText('Every chat shares the computer beside Harness Relay (computer:3211)');
    await expect(panel.locator('.computer-screen img')).toHaveAttribute('src', /^data:image\/png;base64,/);
    await expect(panel.getByRole('button', { name: "Open in Cua's viewer" })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(panel.locator('.computer-status')).toHaveText('Not connected');
    await expect(panel).toContainText('Not connected. It connects the first time a member uses it, or connect now.');
    await panel.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(panel.locator('.computer-status')).toHaveText('Connected');
    await page.goto(`${relay.base}/#/settings/apps/computer`);
    await expect(row.locator('.app-options')).toHaveAttribute('open', '');
    await expect(row).toContainText('Connected');

    const log = cuaLog(relay) as { args?: string[]; directToken?: string | null }[];
    const lines = log.flatMap((e) => (e.args ? [e.args.join(' ')] : []));
    expect(lines.some((l) => l.startsWith('mcp --sandbox direct:computer:3211'))).toBe(true);
    // Only connected to: nothing made, suspended, resumed or deleted, no image pulled.
    expect(lines.filter((l) => /\bsb (create|suspend|resume|restart|rm)\b|\bimage pull\b/.test(l))).toEqual([]);
    // Its token reached cua in its environment, each time, and never on a command line.
    const tokens = log.filter((e) => 'directToken' in e).map((e) => e.directToken);
    expect(tokens.length).toBeGreaterThan(0);
    expect(new Set(tokens)).toEqual(new Set([token]));
    expect(lines.some((l) => l.includes(token))).toBe(false);
  });
});
