import { devices } from '@playwright/test';
import { expect, test } from '../fixtures';
import {
  chooseChatAction,
  flowNext,
  openMoreSettings,
  openTeamChat,
  openTeamTemplates,
  proposedTeam,
  replies,
  settled,
  startChat,
  openNewAutomation,
} from '../support/app';
import { withClis } from '../support/clis';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

test.describe('limits the environment sets', () => {
  test.use({
    serverEnv: {
      RELAY_MAX_TEAM_AGENTS: '2',
      RELAY_MAX_ACCOUNTS: '2',
      RELAY_TURN_TIMEOUT_MIN: '90',
      RELAY_JOBS_PER_CHAT: '1',
      RELAY_JOBS_RUNNING: '3',
      RELAY_JOB_MAX_HOURS: '48',
      RELAY_JOB_WAKES_IN_A_ROW: '5',
      RELAY_TURN_RETRIES: '1',
      RELAY_PAUSE_REMINDER_HOURS: '8',
    },
  });

  test('the team editor stops adding members at RELAY_MAX_TEAM_AGENTS, and the server refuses more', async ({ page, relay }) => {
    expect(await relay.api('/api/limits')).toEqual({
      maxAccounts: 2,
      maxTeamAgents: 2,
      maxAutoTeamAgents: 5,
      turnTimeoutMinutes: 90,
      checkAutoFixes: 3,
      jobsPerChat: 1,
      jobsRunning: 3,
      jobMaxHours: 48,
      jobWakesInARow: 5,
      turnRetries: 1,
      modelSwitches: 2,
      restartResumes: 10,
      turnHeartbeatMinutes: 15,
      freshHistoryMaxChars: 200_000,
      eventRetries: 2,
      eventRetryMinutes: 2,
      pauseReminderHours: 8,
      autonomousBudgetUsd: 20,
      autonomousBudgetTokens: 20_000_000,
      projectPlanMaxThreads: 6,
      projectAdjustmentLimit: 8,
      projectTaskWakes: 3,
      projectMaxDependsOn: 10,
      projectMaxCards: 200,
      expectReplyReminderHours: 4,
      expectReplyTimeoutHours: 24,
      taskWakeBatchSeconds: 3,
      taskWakeWindowMinutes: 10,
      taskWakesPerWindow: 3,
      globalMaxConcurrentRuns: 0,
    });
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await chooseChatAction(page, 'Team settings');
    const drawer = page.getByRole('dialog', { name: 'Team settings' });
    const addCodex = drawer.getByRole('button', { name: '＋ OpenAI Codex' });
    await expect(addCodex).toBeEnabled();
    await addCodex.click();
    // Two members: no more.
    for (const label of ['Anthropic Claude Code', 'OpenAI Codex', 'xAI Grok'])
      await expect(drawer.getByRole('button', { name: `＋ ${label}` })).toBeDisabled();

    const three = ['A', 'B', 'C'].map((name) => ({ name, provider: 'claude', role: '' }));
    await expect(relay.api('/api/presets', { body: { name: 'Too big', agents: three } })).rejects.toThrow(
      '400 {"error":"At most 2 members"}',
    );
  });

  test('a template larger than the limit says why it cannot be used, and the lead agent does not pick one', async ({ page, relay }) => {
    // The built-in templates have three members.
    await openTeamTemplates(page);
    await page.locator('.preset-card', { hasText: 'Three-way debate' }).locator('.preset-main').click();
    await expect(page.getByRole('dialog')).toContainText('A team may have at most 2 members');
    await page.keyboard.press('Escape');

    const id = await startChat(page, 'Should we rewrite it? e2e:template=builtin-debate');
    const card = await proposedTeam(page);
    await expect(card).toContainText('Default team for this task · General-question panel');
    await expect(card).toContainText('the template "Three-way debate" has more members than a team may have (2)');
    await card.getByRole('button', { name: 'Confirm team' }).click();
    const conv = await settled(relay, id);
    expect(conv.agents.map((a) => a.name)).toEqual(['Analyst', 'Critic']);
    await expect(replies(page, 'Synthesizer')).toHaveCount(0);
  });

  test("a schedule's hint gives the turn timeout RELAY_TURN_TIMEOUT_MIN sets", async ({ page }) => {
    await openNewAutomation(page);
    await page.getByRole('textbox', { name: 'What should the team do?' }).fill('Check the build');
    await flowNext(page).click();
    await flowNext(page).click();
    // How it runs, under the summary's More settings.
    await openMoreSettings(page);
    await page.getByRole('radiogroup', { name: 'Actions outside the permission' }).getByRole('radio', { name: 'Ask me' }).click();
    await expect(page.getByText('while you are away the member waits (up to 90 minutes per turn)')).toBeVisible();
  });

  test("Settings stops adding accounts at RELAY_MAX_ACCOUNTS, and the tool library gives background jobs' limits", async ({
    page,
    relay,
  }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    const card = page.locator('#settings-grok');
    await card.locator('summary', { hasText: 'Add an account' }).click();
    const add = card.getByRole('button', { name: 'Add an account' });
    await add.click();
    await expect(card).toContainText('Up to 2 accounts (the default one included)');
    await expect(add).toBeDisabled();

    // RELAY_JOBS_PER_CHAT, RELAY_JOBS_RUNNING, RELAY_JOB_MAX_HOURS and RELAY_JOB_WAKES_IN_A_ROW, as the tool library's row says them.
    await page.goto(`${relay.base}/#/settings/tools/jobs`);
    const jobs = page.locator('#settings-tools-jobs');
    await expect(jobs).toContainText('at most 1 at once per chat and 3 on this computer; each runs 48 hours at most');
    await expect(jobs).toContainText('after 5 in a row without a message from you');
  });

  test('Settings → Advanced → Runtime limits overrides env limits live without restarting, validates conflicts, and resets', async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/settings/limits`);
    const card = page.locator('#settings-limits');
    await expect(card).toBeVisible();
    // Each group a folded row, as the tool library's are: all folded at first, opened with a click on its name.
    const group = (name: string) => card.locator('.runtime-limits-group', { has: page.locator(`summary[aria-label="${name}"]`) });
    const open = (name: string) => group(name).locator('summary').click();
    const groups = card.locator('.runtime-limits-group');
    await expect(groups).toHaveCount(5);
    for (const g of await groups.all()) await expect(g).toHaveJSProperty('open', false);
    await expect(group('Failures & restarts').locator('summary')).toContainText('Retries, model switches');
    await open('Teams & turns');
    await open('Background jobs');
    await open('Projects');
    await expect(card.locator('[data-limit-key="maxTeamAgents"]')).toContainText('From env');
    await expect(card.locator('[data-limit-key="checkAutoFixes"]')).toContainText('Default');
    await expect(card.locator('[data-limit-key="projectPlanMaxThreads"]')).toContainText('Default');
    await expect(card.locator('#runtime-limit-projectPlanMaxThreads')).toHaveValue('6');
    await expect(card.locator('#runtime-limit-projectMaxCards')).toHaveValue('200');
    // An automation's event retries and its reminder, in a group of their own.
    const automations = group('Automations');
    await open('Automations');
    await expect(automations.locator('[data-limit-key="eventRetries"]')).toContainText('Default');
    await expect(automations.locator('[data-limit-key="pauseReminderHours"]')).toContainText('From env');
    await expect(automations.locator('#runtime-limit-pauseReminderHours')).toHaveValue('8');
    await expect(automations.locator('[data-limit-key="autonomousBudgetUsd"]')).toContainText('Default');
    await expect(automations.locator('#runtime-limit-autonomousBudgetUsd')).toHaveValue('20');
    await expect(automations.locator('[data-limit-key="autonomousBudgetTokens"]')).toContainText('Default');
    await expect(automations.locator('#runtime-limit-autonomousBudgetTokens')).toHaveValue('20000000');
    // A value out of its range, folded away: its group's row says so; the edit stays.
    const maxTeam = card.locator('#runtime-limit-maxTeamAgents');
    await maxTeam.fill('99');
    await open('Teams & turns');
    await expect(group('Teams & turns').locator('summary')).toContainText('A value needs fixing');
    await open('Teams & turns');
    await expect(maxTeam).toHaveValue('99');
    await maxTeam.fill('2');
    await expect(group('Teams & turns').locator('summary')).not.toContainText('A value needs fixing');

    // No manual Save button: valid changes save immediately on change.
    await expect(card.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);

    // Cross-field validation blocks auto-saving jobsPerChat > jobsRunning.
    const jobsPerChat = card.locator('#runtime-limit-jobsPerChat');
    await jobsPerChat.fill('5');
    await expect(card).toContainText('Background jobs per chat (5) cannot exceed the server-wide limit (3).');
    expect((await relay.api<{ jobsPerChat: number }>('/api/limits')).jobsPerChat).toBe(1);
    await jobsPerChat.fill('1');

    // Cross-limit conflict on maxAutoTeamAgents > maxTeamAgents must show the error without the contradictory "capped" hint and never save.
    await card.locator('#runtime-limit-maxAutoTeamAgents').fill('6');
    await expect(card).toContainText('Max auto-designed team members (6) cannot exceed Max team members (2).');
    await expect(card.locator('[data-limit-key="maxAutoTeamAgents"]')).not.toContainText('Currently capped at the team member limit');
    expect((await relay.api<{ maxAutoTeamAgents: number }>('/api/limits')).maxAutoTeamAgents).toBe(5);

    // Raise team size, auto-team cap, turn timeout, check auto-fixes, job limits, and project plan cap live (auto-saved immediately).
    await card.locator('#runtime-limit-maxTeamAgents').fill('4');
    // Still blocked by 6 > 4 until maxAutoTeamAgents is lowered to 3.
    await expect(card).toContainText('Max auto-designed team members (6) cannot exceed Max team members (4).');
    await card.locator('#runtime-limit-maxAutoTeamAgents').fill('3');
    await expect(card).toContainText('Saved — takes effect immediately.');
    await card.locator('#runtime-limit-turnTimeoutMinutes').fill('120');
    await card.locator('#runtime-limit-checkAutoFixes').fill('5');
    await card.locator('#runtime-limit-jobsPerChat').fill('2');
    await card.locator('#runtime-limit-jobsRunning').fill('6');
    await card.locator('#runtime-limit-projectPlanMaxThreads').fill('10');
    await expect(card).toContainText('Saved — takes effect immediately.');
    await expect(card.locator('[data-limit-key="maxTeamAgents"]')).toContainText('Custom');
    await expect(card.locator('[data-limit-key="checkAutoFixes"]')).toContainText('Custom');
    await expect(card.locator('[data-limit-key="projectPlanMaxThreads"]')).toContainText('Custom');

    await expect
      .poll(() => relay.api('/api/limits'))
      .toEqual({
        maxAccounts: 2,
        maxTeamAgents: 4,
        maxAutoTeamAgents: 3,
        turnTimeoutMinutes: 120,
        checkAutoFixes: 5,
        jobsPerChat: 2,
        jobsRunning: 6,
        jobMaxHours: 48,
        jobWakesInARow: 5,
        turnRetries: 1,
        modelSwitches: 2,
        restartResumes: 10,
        turnHeartbeatMinutes: 15,
        freshHistoryMaxChars: 200_000,
        eventRetries: 2,
        eventRetryMinutes: 2,
        pauseReminderHours: 8,
        autonomousBudgetUsd: 20,
        autonomousBudgetTokens: 20_000_000,
        projectPlanMaxThreads: 10,
        projectAdjustmentLimit: 8,
        projectTaskWakes: 3,
        projectMaxDependsOn: 10,
        projectMaxCards: 200,
        expectReplyReminderHours: 4,
        expectReplyTimeoutHours: 24,
        taskWakeBatchSeconds: 3,
        taskWakeWindowMinutes: 10,
        taskWakesPerWindow: 3,
        globalMaxConcurrentRuns: 0,
      });

    // Live effect: a 3-member preset is now accepted immediately without restarting the server.
    const three = ['A', 'B', 'C'].map((name) => ({ name, provider: 'claude', role: '' }));
    await relay.api('/api/presets', { body: { name: 'Now allowed', agents: three } });

    // Live effect in Settings → Tool library: Background jobs & Team checks reflect updated limits right away via useLimits().
    await page.goto(`${relay.base}/#/settings/tools/jobs`);
    await expect(page.locator('#settings-tools-jobs')).toContainText('at most 2 at once per chat and 6 on this computer');
    await page.goto(`${relay.base}/#/settings/tools/checks`);
    const checksRow = page.locator('#settings-tools-checks');
    await checksRow.getByRole('button', { name: 'Next' }).click();
    await expect(checksRow).toContainText('5 times in a row');

    // Live effect in UI: New automation shows the updated 2 hours timeout right away.
    await openNewAutomation(page);
    await page.getByRole('textbox', { name: 'What should the team do?' }).fill('Check build');
    await flowNext(page).click();
    await flowNext(page).click();
    await openMoreSettings(page);
    await page.getByRole('radiogroup', { name: 'Actions outside the permission' }).getByRole('radio', { name: 'Ask me' }).click();
    await expect(page.getByText('while you are away the member waits (up to 2 hours per turn)')).toBeVisible();

    // Return, edit checkAutoFixes (auto-saved immediately) and reset maxAutoTeamAgents alone: checkAutoFixes stays 7.
    await page.goto(`${relay.base}/#/settings/limits`);
    await open('Teams & turns');
    await card.locator('#runtime-limit-checkAutoFixes').fill('7');
    await card.locator('[data-limit-key="maxAutoTeamAgents"] button', { hasText: 'Reset' }).click();
    await expect(card.locator('[data-limit-key="maxAutoTeamAgents"]')).toContainText('Default');
    await expect(card.locator('#runtime-limit-checkAutoFixes')).toHaveValue('7');
    await expect.poll(async () => (await relay.api<{ checkAutoFixes: number }>('/api/limits')).checkAutoFixes).toBe(7);

    // A transient save failure shows the error and Retry button, keeps the typed value, and Retry persists it.
    await page.route('**/api/settings/limits', (route) => route.fulfill({ status: 500, json: { error: 'Limits write failed' } }), {
      times: 1,
    });
    await card.locator('#runtime-limit-checkAutoFixes').fill('8');
    await expect(card.locator('.error-line')).toContainText('Limits write failed');
    await expect(card.locator('#runtime-limit-checkAutoFixes')).toHaveValue('8');
    await card.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(card).toContainText('Saved — takes effect immediately.');
    await expect.poll(async () => (await relay.api<{ checkAutoFixes: number }>('/api/limits')).checkAutoFixes).toBe(8);

    await card.getByRole('button', { name: 'Reset all' }).click();
    await expect(card).toContainText('Reset all limits to environment or default values');
    await expect(card.locator('#runtime-limit-maxTeamAgents')).toHaveValue('2');
    await expect(card.locator('[data-limit-key="maxTeamAgents"]')).toContainText('From env');
    expect(await relay.api('/api/limits')).toEqual({
      maxAccounts: 2,
      maxTeamAgents: 2,
      maxAutoTeamAgents: 5,
      turnTimeoutMinutes: 90,
      checkAutoFixes: 3,
      jobsPerChat: 1,
      jobsRunning: 3,
      jobMaxHours: 48,
      jobWakesInARow: 5,
      turnRetries: 1,
      modelSwitches: 2,
      restartResumes: 10,
      turnHeartbeatMinutes: 15,
      freshHistoryMaxChars: 200_000,
      eventRetries: 2,
      eventRetryMinutes: 2,
      pauseReminderHours: 8,
      autonomousBudgetUsd: 20,
      autonomousBudgetTokens: 20_000_000,
      projectPlanMaxThreads: 6,
      projectAdjustmentLimit: 8,
      projectTaskWakes: 3,
      projectMaxDependsOn: 10,
      projectMaxCards: 200,
      expectReplyReminderHours: 4,
      expectReplyTimeoutHours: 24,
      taskWakeBatchSeconds: 3,
      taskWakeWindowMinutes: 10,
      taskWakesPerWindow: 3,
      globalMaxConcurrentRuns: 0,
    });
  });

  test("on a 320-wide screen, every limit's row keeps its name, its variable, its field and Reset inside it, in either language", async ({
    page,
    relay,
  }) => {
    const card = page.locator('#settings-limits');
    const rows = card.locator('.runtime-limit-row');
    // How far each row's widest part passes its right edge, and how far the page scrolls sideways.
    const overflow = () =>
      rows.evaluateAll((els) =>
        els
          .map((row) => {
            const right = row.getBoundingClientRect().right;
            const worst = Math.max(...[...row.querySelectorAll('*')].map((el) => el.getBoundingClientRect().right - right));
            return { key: (row as HTMLElement).dataset.limitKey, worst: Math.round(worst) };
          })
          .filter((r) => r.worst > 1),
      );
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    // Reset beside the field (one line) or under it, at the right edge either way.
    const resetBeside = (key: string) =>
      card.locator(`[data-limit-key="${key}"] .runtime-limit-control`).evaluate((control) => {
        const field = control.querySelector('input')!.getBoundingClientRect();
        const reset = control.querySelector('button')!.getBoundingClientRect();
        return { sameLine: reset.top < field.bottom, atEnd: Math.abs(reset.right - control.getBoundingClientRect().right) <= 1 };
      });
    for (const lang of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto(`${relay.base}/#/settings/limits`);
      await page.reload();
      await expect(card.locator('.runtime-limits-group')).toHaveCount(5);
      for (const summary of await card.locator('.runtime-limits-group > summary').all()) await summary.click();
      await expect(rows).toHaveCount(30);
      expect(await overflow(), `${lang} at 320`).toEqual([]);
      expect(await sideways(), `${lang} at 320`).toBeLessThanOrEqual(0);
      // The longest variable, RELAY_FRESH_HISTORY_MAX_CHARS, wraps after a `_` rather than leave its row.
      expect(await card.locator('[data-limit-key="freshHistoryMaxChars"] .runtime-limit-env').innerText()).toBe(
        'RELAY_FRESH_HISTORY_MAX_CHARS',
      );
      expect(await resetBeside('eventRetries')).toMatchObject({ atEnd: true });
      // Where there is room, Reset stays on the field's line.
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await overflow(), `${lang} at 390`).toEqual([]);
      expect(await resetBeside('eventRetries'), `${lang} at 390`).toEqual({ sameLine: true, atEnd: true });
    }
  });

  test('serializes rapid edits single-flight, preserves mid-reset edits, and retries failed resets', async ({ page, relay }) => {
    const card = page.locator('#settings-limits');
    const open = (title: string) =>
      card
        .locator('.runtime-limits-group', { has: page.locator('summary', { hasText: title }) })
        .locator('summary')
        .click();

    await page.goto(`${relay.base}/#/settings/limits`);
    await open('Teams & turns');
    const autoFixes = card.locator('#runtime-limit-checkAutoFixes');

    // 1. Rapid edits while first PUT is held: single-flight (at most 1 concurrent PUT), input stays enabled, final value wins.
    let activePuts = 0;
    let maxConcurrentPuts = 0;
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((r) => (releaseFirst = r));
    let firstSeen!: () => void;
    const gotFirst = new Promise<void>((r) => (firstSeen = r));
    let seenCount = 0;

    await page.route('**/api/settings/limits', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      seenCount += 1;
      activePuts += 1;
      maxConcurrentPuts = Math.max(maxConcurrentPuts, activePuts);
      if (seenCount === 1) {
        firstSeen();
        await firstHeld;
      }
      try {
        await route.continue();
      } finally {
        activePuts -= 1;
      }
    });

    await autoFixes.fill('5');
    await gotFirst;
    await expect(autoFixes).toBeEnabled();
    // Second rapid edit while first PUT is still in-flight must NOT fire a concurrent PUT.
    await autoFixes.fill('7');
    await page.waitForTimeout(100);
    expect(maxConcurrentPuts).toBe(1);
    expect(seenCount).toBe(1);
    releaseFirst();
    await expect.poll(async () => (await relay.api<{ checkAutoFixes: number }>('/api/limits')).checkAutoFixes).toBe(7);
    expect(maxConcurrentPuts).toBe(1);
    await page.unroute('**/api/settings/limits');

    // 2. Failed resetOne shows Retry and clicking Retry actually resets the saved limit.
    await page.route(
      '**/api/settings/limits',
      (route) => {
        if (route.request().method() === 'PUT') return route.fulfill({ status: 500, json: { error: 'Reset failed once' } });
        return route.continue();
      },
      { times: 1 },
    );
    await card.locator('[data-limit-key="checkAutoFixes"] button', { hasText: 'Reset' }).click();
    await expect(card.locator('.autosave-error-row .error-line')).toContainText('Reset failed once');
    await card.locator('.autosave-error-row').getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(card.locator('[data-limit-key="checkAutoFixes"]')).toContainText('Default');
    await expect.poll(async () => (await relay.api<{ checkAutoFixes: number }>('/api/limits')).checkAutoFixes).toBe(3);

    // 3. Editing a field while Reset all is in-flight preserves and saves the mid-reset edit without clobbering it.
    await card.locator('#runtime-limit-maxTeamAgents').fill('4');
    await expect.poll(async () => (await relay.api<{ maxTeamAgents: number }>('/api/limits')).maxTeamAgents).toBe(4);
    await autoFixes.fill('6');
    await expect.poll(async () => (await relay.api<{ checkAutoFixes: number }>('/api/limits')).checkAutoFixes).toBe(6);

    let releaseReset!: () => void;
    const resetHeld = new Promise<void>((r) => (releaseReset = r));
    let resetSeen!: () => void;
    const gotReset = new Promise<void>((r) => (resetSeen = r));
    let heldOnce = false;
    await page.route('**/api/settings/limits', async (route) => {
      if (route.request().method() === 'PUT' && !heldOnce) {
        heldOnce = true;
        resetSeen();
        await resetHeld;
      }
      await route.continue();
    });

    await card.getByRole('button', { name: 'Reset all' }).click();
    await gotReset;
    await autoFixes.fill('9');
    releaseReset();

    await expect.poll(async () => (await relay.api<{ maxTeamAgents: number }>('/api/limits')).maxTeamAgents).toBe(2);
    await expect.poll(async () => (await relay.api<{ checkAutoFixes: number }>('/api/limits')).checkAutoFixes).toBe(9);
    await expect(autoFixes).toHaveValue('9');
    await page.unroute('**/api/settings/limits');
  });
});

test.describe('autosave retry touch targets on a phone', () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  test.use({ viewport: { ...viewport, width: 360 }, userAgent, deviceScaleFactor, isMobile, hasTouch });

  test('Retry button in .autosave-error-row is at least 44px tall with no sideways overflow', async ({ page, relay, browserName }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
    await page.goto(`${relay.base}/#/settings/limits`);
    const card = page.locator('#settings-limits');
    await card
      .locator('.runtime-limits-group', { has: page.locator('summary', { hasText: 'Teams & turns' }) })
      .locator('summary')
      .click();
    await page.route(
      '**/api/settings/limits',
      (route) => route.fulfill({ status: 500, json: { error: 'Temporary failure while saving limits' } }),
      { times: 1 },
    );
    await card.locator('#runtime-limit-checkAutoFixes').fill('5');
    const retryBtn = card.locator('.autosave-error-row').getByRole('button', { name: 'Retry', exact: true });
    await expect(retryBtn).toBeVisible();
    const box = (await retryBtn.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(sideways).toBeLessThanOrEqual(0);
  });
});
