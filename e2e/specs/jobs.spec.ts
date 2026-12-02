import { expect, test } from '../fixtures';
import { finishedReply, openTeamChat, replies, send } from '../support/app';
import { relaySandbox } from '../support/clis';

/*
 * Background jobs (Settings → Advanced → Labs): a member starts one with Harness Relay's `job_start` tool,
 * its card in the reply follows it, and its end wakes the member with a message Harness Relay sends. With
 * full access it runs as the member does; below full access the user is asked first, and it runs in
 * Harness Relay's own sandbox, writing only in its results folder.
 */
test.describe('background jobs', () => {
  test.skip(process.platform === 'win32', 'background jobs need /bin/sh and Harness Relay’s own sandbox: on Windows they run in WSL2 only');

  test('Labs turns them on, a job’s card follows it, and its end wakes the member that started it', async ({ page, relay }) => {
    // Off on the tests' servers (RELAY_BACKGROUND_JOBS=off) until turned on in Labs.
    await page.goto(`${relay.base}/#/settings/labs`);
    const labs = page.getByRole('region', { name: 'Labs' });
    await labs.getByRole('group', { name: 'Background jobs' }).getByRole('checkbox', { name: 'Let members start background jobs' }).check();
    // The card's one Save, which sends the switch alone: the mode stays as it came.
    await labs.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(labs).toContainText("Saved. It applies from the member's next turn.");
    expect(await relay.api('/api/labs')).toMatchObject({ mode: 'off', jobs: true, source: 'default' });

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
    const sandbox = relaySandbox();
    test.skip(!sandbox.ok, `Harness Relay's own sandbox does not work here: ${sandbox.reason}`);
    await relay.api('/api/labs/jobs', { method: 'PUT', body: { on: true } });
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

    test('they are on by default, and turned off in Labs they stay off', async ({ page, relay }) => {
      await page.goto(`${relay.base}/#/settings/labs`);
      const labs = page.getByRole('region', { name: 'Labs' });
      await expect(labs).toContainText('background jobs are on until you turn them off');
      const box = labs.getByRole('group', { name: 'Background jobs' }).getByRole('checkbox', { name: 'Let members start background jobs' });
      await expect(box).toBeChecked();
      expect(await relay.api('/api/labs')).toMatchObject({ mode: 'off', jobs: true, source: 'default' });
      await box.uncheck();
      await labs.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(labs).toContainText("Saved. It applies from the member's next turn.");
      expect(await relay.api('/api/labs')).not.toHaveProperty('jobs');
      await page.reload();
      await expect(box).not.toBeChecked();
    });
  });
});
