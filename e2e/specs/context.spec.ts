import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../fixtures';
import { finishedReply, openTeamChat, send } from '../support/app';
import { relaySandbox } from '../support/clis';

/*
 * Context workspace (Settings → Advanced → Tool library → Context workspace):
 * On by default in a new install (`RELAY_CONTEXT_WORKSPACE` unset); tests' servers start with it
 * off (`RELAY_CONTEXT_WORKSPACE=off`) unless a spec turns it on. Members can index local files and
 * search them, and, in a chat that may edit files, run read-only commands in Harness Relay's own
 * sandbox (`context_run`).
 */
const nativeWindows = process.platform === 'win32';

/** Required (CI: E2E_REQUIRE_RELAY_SANDBOX=1): a sandbox that does not work fails the test, as e2e/README.md says. */
function requireSandbox(sandbox: { ok: boolean; reason: string }): void {
  if (!nativeWindows && !sandbox.ok && process.env.E2E_REQUIRE_RELAY_SANDBOX === '1')
    throw new Error(`Harness Relay's own sandbox is required (E2E_REQUIRE_RELAY_SANDBOX=1), but it does not work here: ${sandbox.reason}`);
}

test.describe('context workspace', () => {
  test('the tool library turns it on and members can index and search local files via the gateway', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/settings/tools/context`);
    const row = page.locator('#settings-tools .library-category').and(page.getByRole('group', { name: 'Context workspace', exact: true }));
    await expect(row).toHaveAttribute('open', '');
    await expect(row).toContainText('Off for now by the environment variable RELAY_CONTEXT_WORKSPACE');
    const save = row.getByRole('button', { name: 'Save', exact: true });
    await expect(save).toBeDisabled();
    await row.getByRole('checkbox', { name: 'Let members set long output aside and search it' }).check();
    await save.click();
    await expect(row.getByRole('status')).toHaveText('Saved');
    await expect(row).not.toContainText('Off for now by the environment variable');
    expect(await relay.api('/api/context/settings')).toMatchObject({ on: true, source: 'saved' });

    const handbook =
      '# Architecture\nThe payment ledger reconciles every midnight.\n\n## 故障排除\n當連線逾時發生時，請檢查代理伺服器設定。\n';
    writeFileSync(join(relay.workDir, 'handbook.md'), handbook);
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'read-only' }, 'Context tools');

    await send(page, JSON.stringify({ path: 'handbook.md' }) + ' e2e:mcp=context_index');
    const first = await finishedReply(page, 'Claude');
    await expect(first).toContainText('The context_index tool said:');
    const sandbox = relaySandbox();
    requireSandbox(sandbox);
    if (nativeWindows || !sandbox.ok) {
      // Below full access a file is read only in Harness Relay's own sandbox; where it does not run, only text is indexed.
      await expect(first).toContainText("Reading a file below full access needs Harness Relay's own sandbox");
      await send(page, JSON.stringify({ content: handbook, title: 'handbook.md' }) + ' e2e:mcp=context_index');
      await expect(await finishedReply(page, 'Claude')).toContainText('Indexed source ctx_');
    } else {
      await expect(first).toContainText('Indexed source ctx_');
    }

    await send(page, JSON.stringify({ query: '代理伺服器' }) + ' e2e:mcp=context_search');
    const second = await finishedReply(page, 'Claude');
    await expect(second).toContainText('The context_search tool said:');
    await expect(second).toContainText('當連線逾時發生時，請檢查代理伺服器設定。');
  });

  test('context_run runs in Harness Relay’s sandbox in a chat that may edit files, and indexes a long output', async ({ page, relay }) => {
    test.skip(nativeWindows, 'context_run requires Harness Relay’s OS sandbox (WSL2 on Windows)');
    const sandbox = relaySandbox();
    requireSandbox(sandbox);
    test.skip(!sandbox.ok, `Harness Relay's own sandbox does not work here: ${sandbox.reason}`);

    await relay.api('/api/context/settings', { method: 'PUT', body: { on: true } });
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' }, 'Context run');
    const cmd = 'i=0; while [ $i -lt 320 ]; do echo "trace line $i normal payload"; i=$((i+1)); done; echo "NEEDLE_ALERT_777 found"';
    await send(page, JSON.stringify({ command: cmd, query: 'NEEDLE_ALERT_777' }) + ' e2e:mcp=context_run');
    const reply = await finishedReply(page, 'Claude');
    await expect(reply).toContainText('The context_run tool said:');
    await expect(reply).toContainText(/indexed as ctx_/);
    await expect(reply).toContainText('NEEDLE_ALERT_777 found');
  });

  test('context_run reads the working directory, but writes nothing there and reaches no network', async ({ page, relay }) => {
    test.skip(nativeWindows, 'context_run requires Harness Relay’s OS sandbox (WSL2 on Windows)');
    const sandbox = relaySandbox();
    requireSandbox(sandbox);
    test.skip(!sandbox.ok, `Harness Relay's own sandbox does not work here: ${sandbox.reason}`);

    await relay.api('/api/context/settings', { method: 'PUT', body: { on: true } });
    writeFileSync(join(relay.workDir, 'readable.txt'), 'READABLE_MARK\n');
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' }, 'Context run sandbox');
    // Harness Relay's own server, which the host reaches: only the sandbox keeps the command from it.
    const cmd = `cat readable.txt; echo x > written.txt; echo "WRITE=$?"; curl -s -m 5 -o /dev/null ${relay.base}/; echo "NET=$?"`;
    await send(page, JSON.stringify({ command: cmd }) + ' e2e:mcp=context_run');
    const reply = await finishedReply(page, 'Claude');
    await expect(reply).toContainText('READABLE_MARK');
    await expect(reply).toContainText(/WRITE=[1-9]/);
    await expect(reply).toContainText(/NET=[1-9]/);
    expect(existsSync(join(relay.workDir, 'written.txt'))).toBe(false);
  });

  test.describe('on a new server', () => {
    test.use({ serverEnv: { RELAY_CONTEXT_WORKSPACE: '' } });

    test('it is on by default, and turned off in the tool library it stays off', async ({ page, relay }) => {
      await page.goto(`${relay.base}/#/settings/tools/context`);
      const row = page
        .locator('#settings-tools .library-category')
        .and(page.getByRole('group', { name: 'Context workspace', exact: true }));
      await expect(row).toContainText('On by default.');
      const box = row.getByRole('checkbox', { name: 'Let members set long output aside and search it' });
      await expect(row).not.toContainText('environment variable');
      await expect(box).toBeChecked();
      expect(await relay.api('/api/context/settings')).toMatchObject({ on: true, source: 'default' });

      await box.uncheck();
      await row.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(row.getByRole('status')).toHaveText('Saved');
      expect(await relay.api('/api/context/settings')).toMatchObject({ on: false, source: 'saved' });
      await page.reload();
      await expect(box).not.toBeChecked();
    });
  });
});
