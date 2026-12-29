import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '../fixtures';
import { acceptNextDialog } from '../support/app';
import { notInstalledBut } from '../support/fake-cli';
import type { RelayServer } from '../support/relay';
import { withClis } from '../support/clis';
import { CHECKED_VERSIONS } from '../../src/shared/cliVersions';

/** What Copilot installs as: the version Harness Relay was checked with. */
const COPILOT = `@github/copilot@${CHECKED_VERSIONS.copilot}`;

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

/**
 * Installing a CLI from its card in Settings (`src/server/cliInstall.ts`), with the fake npm
 * (`e2e/fake-cli/fake-npm.cjs`) first on the server's PATH: it installs the CLI's fake into the
 * folder Harness Relay gives it, as npm's global layout would. Its files in `fake-npm/` steer it:
 * `hold` keeps an install under way, `fail` fails it as npm does for a package it cannot find.
 */
function fakeNpm(relay: RelayServer) {
  const dir = join(relay.root, 'fake-npm');
  mkdirSync(dir, { recursive: true });
  return {
    set: (name: 'hold' | 'fail') => writeFileSync(join(dir, name), ''),
    clear: (name: 'hold' | 'fail') => rmSync(join(dir, name), { force: true }),
  };
}

test.describe('installing a CLI from Settings', () => {
  // Claude Code and Codex installed; Copilot and Cline not, as by default; Grok neither, here.
  test.use({ missingClis: notInstalledBut(['codex']) });

  test('installs a CLI that is not found into a folder of its own, and removes it again', async ({ page, relay }) => {
    const npm = fakeNpm(relay);
    const dir = join(relay.dataDir, 'clis', 'copilot');
    await page.goto(`${relay.base}/#/settings/copilot`);
    const card = page.locator('#settings-copilot');
    await expect(card.locator('.provider-head .pill')).toHaveText('Not installed');
    // The pill says it once: no "not found" line, nor a link to its website, beside Install.
    await expect(card).not.toContainText('copilot not found');
    await expect(card.getByRole('link', { name: /from its website/ })).toHaveCount(0);
    const install = card.getByRole('button', { name: 'Install GitHub Copilot' });
    await expect(install).toBeVisible();
    // Where it goes, but not the command it runs, which shows in its output once it starts.
    const offer = card.locator('.cli-install');
    await expect(offer).toContainText(`Into a folder of Harness Relay's own, ${dir}; you can remove it here later.`);
    await expect(offer).not.toContainText('npm install');

    // Under way: what npm printed so far, and Cancel.
    npm.set('hold');
    await install.click();
    const running = card.locator('.cli-install.running');
    await expect(running).toContainText('Installing GitHub Copilot…');
    await expect(running.locator('.cli-install-log')).toContainText(`$ npm install -g --prefix ${dir} ${COPILOT}`);
    await expect(running.locator('.cli-install-log')).toContainText('npm http fetch GET 200 https://registry.npmjs.org/@github/copilot');
    await expect(running.getByRole('button', { name: 'Cancel install' })).toBeVisible();

    // Settings closed while it installs: the sidebar's dot follows the install all the same.
    await page.goto(`${relay.base}/#/`);
    const dot = page.locator('.provider-health .health.off[href="#/settings/copilot"]');
    await expect(dot).toBeVisible();
    npm.clear('hold');
    await expect(dot).toHaveCount(0, { timeout: 15_000 });
    await page.goto(`${relay.base}/#/settings/copilot`);

    // Installed: the CLI runs from that folder, its card and the sidebar say so, and it can be removed.
    const ours = card.locator('.cli-install.ours');
    await expect(ours).toContainText(`Installed by Harness Relay in ${dir}`);
    await expect(card.locator('.provider-head')).toContainText('v1.0.999');
    await expect(card.locator('.provider-head .pill')).toHaveCount(0);
    await expect(card).not.toContainText('copilot not found');
    const program = process.platform === 'win32' ? join(dir, 'copilot.cmd') : join(dir, 'bin', 'copilot');
    await expect(card.locator('summary', { hasText: 'Executable' })).toContainText(program);
    await expect(page.locator('.provider-health .health.off[href="#/settings/copilot"]')).toHaveCount(0);
    const npmRuns = relay.fakeLog().filter((e) => e.cli === 'npm');
    const cache = join(dir, 'install-cache');
    expect(npmRuns.map((e) => e.args)).toEqual([
      [
        'install',
        '--global',
        '--prefix',
        dir,
        '--cache',
        join(cache, 'npm'),
        '--no-audit',
        '--no-fund',
        '--no-update-notifier',
        '--strict-allow-scripts=false',
        '--ignore-scripts',
        COPILOT,
      ],
    ]);
    // npm's cache was the install's own, and went with it.
    expect(existsSync(cache)).toBe(false);

    // Removed: the folder goes, and the executable path is what it was before (here, a path that is not there).
    acceptNextDialog(page);
    await ours.getByRole('button', { name: 'Remove' }).click();
    await expect(install).toBeVisible();
    await expect(card).toContainText('Removed GitHub Copilot');
    await expect(card.locator('.provider-head .pill')).toHaveText('Not installed');
    expect(existsSync(dir)).toBe(false);
  });

  test('offers the version checked for a copy an earlier Harness Relay installed, keeps that copy when the update fails, and rolls back to it after one, deleting the newer one', async ({
    page,
    relay,
  }) => {
    const npm = fakeNpm(relay);
    const dir = join(relay.dataDir, 'clis', 'cline');
    const checked = CHECKED_VERSIONS.cline;
    // The fake Cline says it is an older version, as one an earlier Harness Relay installed would.
    const said = join(relay.root, 'fake-version', 'cline');
    mkdirSync(dirname(said), { recursive: true });
    writeFileSync(said, '3.0.1');
    await page.goto(`${relay.base}/#/settings/cline`);
    const card = page.locator('#settings-cline');
    await card.getByRole('button', { name: 'Install Cline' }).click();
    const ours = card.locator('.cli-install.ours');
    await expect(ours).toContainText(`Installed by Harness Relay in ${dir}`);
    await expect(card.locator('.provider-head')).toContainText('v3.0.1');
    const update = ours.getByRole('button', { name: `Update to v${checked}` });
    await expect(update).toBeVisible();
    await expect(ours).toContainText(`Cline ${checked}, the version Harness Relay was checked with, is newer than this copy (3.0.1).`);
    // The member's row says so too, and leads to the card.
    await page.goto(`${relay.base}/#/settings/overview`);
    await expect(page.locator('#settings-overview .settings-member-row', { hasText: 'Cline' })).toContainText(
      `Update to v${checked} available`,
    );
    await page.goto(`${relay.base}/#/settings/cline`);

    // It fails: the copy it had stays, and runs as before.
    npm.set('fail');
    await update.click();
    const failed = ours.locator('.login-panel.failed');
    await expect(failed).toContainText('Update failed');
    await expect(failed).toContainText(`npm install -g --prefix ${dir} --allow-scripts=cline cline@${checked} failed (exit 1).`);
    await expect(failed).toContainText('The copy you had is still there, as it was.');
    await expect(card.locator('.provider-head')).toContainText('v3.0.1');
    expect(existsSync(join(dir, 'harness-relay-install.json'))).toBe(true);
    expect(existsSync(`${dir}.previous`)).toBe(false);

    // Updated: the new version in the same folder, and the copy it replaced kept beside it.
    npm.clear('fail');
    npm.set('hold');
    rmSync(said);
    await update.click();
    const running = card.locator('.cli-install.running');
    await expect(running).toContainText('Updating Cline…');
    await expect(running.getByRole('button', { name: 'Cancel update' })).toBeVisible();
    await expect(running.locator('.cli-install-log')).toContainText(`Moved ${dir} to ${dir}.moving until the new one runs`);
    npm.clear('hold');
    await expect(card.locator('.provider-head')).toContainText('v3.99.999', { timeout: 15_000 });
    await expect(ours).toContainText(`Installed by Harness Relay in ${dir}`);
    await expect(ours.getByRole('button', { name: /^Update/ })).toHaveCount(0);
    await expect(ours.locator('.login-panel.failed')).toHaveCount(0);
    expect(existsSync(`${dir}.moving`)).toBe(false);
    expect(existsSync(join(`${dir}.previous`, 'harness-relay-install.json'))).toBe(true);
    const npmRuns = () =>
      relay
        .fakeLog()
        .filter((e) => e.cli === 'npm')
        .map((e) => e.args?.at(-1));
    expect(npmRuns()).toEqual([`cline@${checked}`, `cline@${checked}`, `cline@${checked}`]);

    // The new one has a problem: rolled back to the copy it replaced, asked first, with no download.
    const back = ours.getByRole('button', { name: 'Roll back to v3.0.1' });
    await expect(back).toBeVisible();
    await expect(ours).toContainText(
      'The Cline you had before, v3.0.1, is kept beside this copy: if this copy gives trouble, Roll back puts it back without downloading anything and deletes this copy, which Update installs again when you want it.',
    );
    // Asked first: declined, nothing changes.
    page.once('dialog', (d) => void d.dismiss());
    await back.click();
    await expect(back).toBeEnabled();
    await expect(card).not.toContainText('Rolled Cline back');
    expect(existsSync(join(`${dir}.previous`, 'harness-relay-install.json'))).toBe(true);
    // The fake says what the copy rolled back to would.
    writeFileSync(said, '3.0.1');
    let asked = '';
    page.once('dialog', (d) => {
      asked = d.message();
      void d.accept();
    });
    await back.click();
    await expect(card).toContainText('Rolled Cline back to v3.0.1');
    expect(asked).toMatch(/^Roll Cline back to v3\.0\.1\? This copy \(v[\d.]+\) is deleted; Update installs it again when you want it\.$/);
    await expect(card.locator('.provider-head')).toContainText('v3.0.1', { timeout: 15_000 });
    // The newer copy is deleted, nothing kept: no rollback now, and Update installs it again.
    await expect(ours.getByRole('button', { name: /^Roll back/ })).toHaveCount(0);
    await expect(ours.getByRole('button', { name: `Update to v${checked}` })).toBeVisible();
    for (const left of ['.previous', '.moving', '.rolled-back']) expect(existsSync(dir + left), left).toBe(false);
    expect(npmRuns()).toHaveLength(3);
    await page.goto(`${relay.base}/#/settings/overview`);
    await expect(page.locator('#settings-overview .settings-member-row', { hasText: 'Cline' })).toContainText(
      `Update to v${checked} available`,
    );
  });

  test('updates a copy it installed that is too old to run, and keeps nothing too old to roll back to', async ({ page, relay }) => {
    const dir = join(relay.dataDir, 'clis', 'cline');
    const checked = CHECKED_VERSIONS.cline;
    // Older than the 3.0.0 Harness Relay needs: installed, but nothing runs on it.
    const said = join(relay.root, 'fake-version', 'cline');
    mkdirSync(dirname(said), { recursive: true });
    writeFileSync(said, '2.0.0');
    await page.goto(`${relay.base}/#/settings/cline`);
    const card = page.locator('#settings-cline');
    await card.getByRole('button', { name: 'Install Cline' }).click();
    const ours = card.locator('.cli-install.ours');
    await expect(card.locator('.provider-head .pill')).toHaveText('Too old', { timeout: 15_000 });
    const update = ours.getByRole('button', { name: `Update to v${checked}` });
    await expect(update).toBeVisible();
    await expect(ours).toContainText('Update puts a current one in the same folder');
    rmSync(said);
    await update.click();
    await expect(card.locator('.provider-head')).toContainText('v3.99.999', { timeout: 15_000 });
    // An open agent's pill says whether it can work: now it can.
    await expect(card.locator('.provider-head .pill')).toHaveText('Ready');
    await expect(ours.getByRole('button', { name: /^(Update|Roll back)/ })).toHaveCount(0);
    expect(existsSync(`${dir}.previous`)).toBe(false);
    expect(existsSync(`${dir}.moving`)).toBe(false);
  });

  test('says why an install failed, leaves nothing behind, and stops one under way', async ({ page, relay }) => {
    const npm = fakeNpm(relay);
    const dir = join(relay.dataDir, 'clis', 'cline');
    await page.goto(`${relay.base}/#/settings/cline`);
    const card = page.locator('#settings-cline');

    npm.set('fail');
    await card.getByRole('button', { name: 'Install Cline' }).click();
    const failed = card.locator('.login-panel.failed');
    await expect(failed).toContainText('Install failed');
    await expect(failed).toContainText(
      `npm install -g --prefix ${dir} --allow-scripts=cline cline@${CHECKED_VERSIONS.cline} failed (exit 1). Its output is below.`,
    );
    await expect(failed.locator('.login-output pre')).toContainText(`'cline@${CHECKED_VERSIONS.cline}' is not in this registry.`);
    await expect(card.locator('.provider-head .pill')).toHaveText('Not installed');
    expect(existsSync(dir)).toBe(false);

    npm.clear('fail');
    npm.set('hold');
    await card.getByRole('button', { name: 'Try again' }).click();
    const running = card.locator('.cli-install.running');
    await expect(running.locator('.cli-install-log')).toContainText('https://registry.npmjs.org/cline');
    await running.getByRole('button', { name: 'Cancel install' }).click();
    await expect(card).toContainText('Install cancelled; nothing was left behind.');
    await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(existsSync(dir)).toBe(false);
    npm.clear('hold');
  });

  test("offers a maker's own installer, its bash script on macOS and Linux and its PowerShell one on Windows, without showing its command", async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/settings/grok`);
    const card = page.locator('#settings-grok');
    await expect(card.locator('.provider-head .pill')).toHaveText('Not installed');
    // Not clicked: the script is the maker's, on the network.
    await expect(card.getByRole('button', { name: 'Install xAI Grok' })).toBeVisible();
    await expect(card.locator('.cli-install')).toContainText('The installer gets that folder as its home');
    // What it would run, the maker's script for this system, is not shown on the card.
    const command =
      process.platform === 'win32' ? 'irm https://x.ai/cli/install.ps1 | iex' : 'curl -fsSL https://x.ai/cli/install.sh | bash';
    await expect(card.locator('.cli-install')).not.toContainText(command);
    const views = await relay.api<{ provider: string; method: string; command: string }[]>('/api/clis');
    expect(views.find((v) => v.provider === 'grok')).toMatchObject({ method: 'script', command });
    await expect(card).not.toContainText('grok not found');
    await expect(card.getByRole('link', { name: /from its website/ })).toHaveCount(0);
  });
});
