import { expect, test } from '../fixtures';
import { finishedReply, openTeamChat, replies, send } from '../support/app';
import { relaySandbox } from '../support/clis';

/*
 * Background jobs (Settings → Advanced → Tool library → Background jobs): a member starts one with Harness Relay's `job_start` tool,
 * its card in the reply follows it, and its end wakes the member with a message Harness Relay sends. With
 * full access it runs as the member does; below full access the user is asked first, and it runs in
 * Harness Relay's own sandbox, writing only in its results folder.
 */
const nativeWindows = process.platform === 'win32';
const NEEDS_SH = 'background jobs need /bin/sh and Harness Relay’s own sandbox: on Windows they run in WSL2 only';

test.describe('background jobs', () => {
  test('the tool library turns them on, a job’s card follows it, and its end wakes the member that started it', async ({ page, relay }) => {
    test.skip(nativeWindows, NEEDS_SH);
    // Off on the tests' servers (RELAY_BACKGROUND_JOBS=off) until turned on in the tool library, whose row says so.
    await page.goto(`${relay.base}/#/settings/tools/jobs`);
    const row = page.locator('#settings-tools .library-category').and(page.getByRole('group', { name: 'Background jobs', exact: true }));
    await expect(row).toHaveAttribute('open', '');
    await expect(row).toContainText('Off for now by the environment variable RELAY_BACKGROUND_JOBS');
    const save = row.getByRole('button', { name: 'Save', exact: true });
    await expect(save).toBeDisabled();
    await row.getByRole('checkbox', { name: 'Let members start background jobs' }).check();
    await save.click();
    await expect(row.getByRole('status')).toHaveText('Saved');
    await expect(row).not.toContainText('Off for now by the environment variable');
    expect(await relay.api('/api/jobs/settings')).toEqual({ on: true, source: 'saved' });

    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'full' }, 'Jobs');
    const command = 'echo counting; sleep 2; printf \'{"score": 0.9}\' > "$RELAY_JOB_OUT/metrics.json"; echo counted';
    await send(page, JSON.stringify({ name: 'count', command }) + ' e2e:mcp=job_start');
    const first = await finishedReply(page, 'Claude');
    await expect(first).toContainText('The job_start tool said:');
    // The chat's only job card: the reply it is in stops being the last one once the member is woken.
    const card = page.getByRole('region', { name: "Claude's background job" });
    await expect(first.getByRole('region', { name: "Claude's background job" })).toContainText('Background job: count');
    await expect(card).toContainText('full access: no sandbox');

    // It ends: its card says how, with its metrics; Harness Relay's message wakes the member.
    await expect(card.getByRole('status')).toContainText('Succeeded', { timeout: 30_000 });
    await expect(card.getByLabel('metrics.json')).toContainText('score');
    await expect(card.getByLabel('metrics.json')).toContainText('0.9');
    await expect(page.locator('.queued-tag', { hasText: 'Sent by Harness Relay' })).toBeVisible();
    await expect(replies(page, 'Claude')).toHaveCount(2, { timeout: 30_000 });
    const second = await finishedReply(page, 'Claude');
    await expect(second).toContainText('The background job "count" ended: succeeded.');
    await expect(card).toContainText('Woke Claude');
  });

  test('below full access the user is asked first, and the job runs in the sandbox, offline, writing only its results', async ({
    page,
    relay,
  }) => {
    test.skip(nativeWindows, NEEDS_SH);
    const sandbox = relaySandbox();
    test.skip(!sandbox.ok, `Harness Relay's own sandbox does not work here: ${sandbox.reason}`);
    await relay.api('/api/jobs/settings', { method: 'PUT', body: { on: true } });
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'edit' }, 'Sandboxed job');
    const command = 'echo result > "$RELAY_JOB_OUT/out.txt" && echo written; echo nope > in-workdir.txt';
    await send(page, JSON.stringify({ name: 'sandboxed', command, wake: false }) + ' e2e:mcp=job_start');
    const ask = page.getByRole('region', { name: '@Claude wants to use a tool' });
    await expect(ask).toContainText('Start the background job "sandboxed"');
    await ask.getByRole('button', { name: 'Allow', exact: true }).click();
    await finishedReply(page, 'Claude');
    const card = page.getByRole('region', { name: "Claude's background job" });
    await expect(card).toContainText("in Harness Relay's sandbox");
    // Its results folder was written; the working directory was not, so the command failed there.
    await expect(card.getByRole('status')).toContainText('Failed', { timeout: 30_000 });
    await expect(card).toContainText('written');
    await expect(card).toContainText('No member was woken');
    await expect(replies(page, 'Claude')).toHaveCount(1);
  });

  // A server whose environment leaves them as they come (the tests' servers have RELAY_BACKGROUND_JOBS=off).
  test.describe('on a new server', () => {
    test.use({ serverEnv: { RELAY_BACKGROUND_JOBS: '' } });

    test('they are on by default, and turned off in the tool library they stay off', async ({ page, relay }) => {
      // Labs, for what is still experimental, says nothing of them.
      await page.goto(`${relay.base}/#/settings/labs`);
      await expect(page.getByRole('region', { name: 'Labs' })).toContainText('Each stays off until you turn it on here.');
      await expect(page.getByRole('region', { name: 'Labs' })).not.toContainText('Background jobs');
      await page.goto(`${relay.base}/#/settings/tools/jobs`);
      const row = page.locator('#settings-tools .library-category').and(page.getByRole('group', { name: 'Background jobs', exact: true }));
      await expect(row).toContainText('On by default.');
      const box = row.getByRole('checkbox', { name: 'Let members start background jobs' });
      await expect(row).not.toContainText('environment variable');
      if (nativeWindows) {
        // On by default, but not here: the row says where they run, and its box is neither ticked nor to be ticked.
        await expect(row.locator('.warn-line')).toContainText('Not available on this computer:');
        await expect(row.locator('.warn-line')).toContainText('Run Harness Relay in WSL2');
        await expect(box).not.toBeChecked();
        await expect(box).toBeDisabled();
        await expect(row.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
        expect(await relay.api('/api/jobs/settings')).toMatchObject({
          on: true,
          source: 'default',
          unavailable: expect.stringContaining('WSL2'),
        });
        return;
      }
      await expect(row.locator('.warn-line')).toHaveCount(0);
      await expect(box).toBeChecked();
      expect(await relay.api('/api/jobs/settings')).toEqual({ on: true, source: 'default' });
      await box.uncheck();
      await row.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(row.getByRole('status')).toHaveText('Saved');
      expect(await relay.api('/api/jobs/settings')).toEqual({ on: false, source: 'saved' });
      await page.reload();
      await expect(box).not.toBeChecked();
    });
  });
});
