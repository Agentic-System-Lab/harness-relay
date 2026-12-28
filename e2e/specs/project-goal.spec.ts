import { devices } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FOLDER_MIME_TYPE, TASK_LIMITS, type VoiceStatus } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
import { zhTW } from '../../src/web/locales/zh-TW';
import { expect, test } from '../fixtures';
import { chooseToCreate, expectLinkAffordance, newProjectPage } from '../support/app';
import { availableDraftApps } from '../support/draft-apps';
import { syntheticMicrophone } from '../support/voice';

test('a project goal keeps selected apps and attachments and accepts dictation', async ({ page, relay }, info) => {
  await availableDraftApps(page, { drive: 'ready' });
  await syntheticMicrophone(page, await relay.api<VoiceStatus>('/api/voice'));
  await page.route('**/api/voice/transcribe', (route) => route.fulfill({ json: { text: 'Review the brief' } }));
  await chooseToCreate(page, 'New project');
  const dialog = newProjectPage(page);
  const goal = dialog.getByRole('textbox', { name: en.taskGroup.goalLabel });
  const guide = dialog.getByRole('link', { name: en.taskGroup.goalExamplesLink });
  await expect(guide).toHaveAttribute('href', /\/docs\/projects\/#goal-examples$/);
  await expect(guide).toHaveAttribute('target', '_blank');
  await expectLinkAffordance(guide, '.task-link-text');
  // File permission, soft budget limit, start mode and review live under More settings, below Project folder.
  const more = dialog.locator('details.chat-options.more-settings');
  await expect(more).not.toHaveAttribute('open', '');
  await more.locator('> summary').click();
  // Review start mode explains that users can edit and adjust planned tasks before starting.
  await expect(dialog.getByText(en.taskGroup.start.review.hint)).toBeVisible();
  // File permission sits inside More settings below Project folder and defaults to Approve for me.
  const permGroup = dialog.getByRole('group', { name: en.team.permission });
  await expect(permGroup.getByRole('button', { name: en.permissions.auto.label, exact: true })).toHaveAttribute('aria-pressed', 'true');
  const [folderBox, permBox] = await Promise.all([
    dialog.getByLabel(en.taskGroup.rootLabel, { exact: true }).boundingBox(),
    permGroup.boundingBox(),
  ]);
  expect(folderBox!.y + folderBox!.height).toBeLessThanOrEqual(permBox!.y + 1);
  const create = dialog.getByRole('button', { name: en.taskGroup.create });
  const attach = dialog.getByRole('button', { name: en.composer.attachFilesOrFolder });
  const apps = dialog.getByRole('button', { name: en.apps.title, exact: true });
  const mic = dialog.getByRole('button', { name: en.voice.start });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [label, help] of [
      [en.taskGroup.goalLabel, en.taskGroup.goalHelp],
      [en.taskGroup.rootLabel, en.taskGroup.rootHelp],
    ]) {
      const field = dialog.getByLabel(label, { exact: true });
      const description = dialog.getByText(help, { exact: true });
      await expect(field).toHaveAccessibleDescription(help);
      const [heading, hint, input] = await Promise.all([
        dialog.getByText(label, { exact: true }).boundingBox(),
        description.boundingBox(),
        field.boundingBox(),
      ]);
      expect(heading!.y + heading!.height).toBeLessThanOrEqual(hint!.y + 1);
      expect(hint!.y + hint!.height).toBeLessThanOrEqual(input!.y + 1);
    }
    await apps.scrollIntoViewIfNeeded();
    await expect(mic).toBeInViewport();
    const [a, b, c] = await Promise.all([apps, attach, mic].map((button) => button.boundingBox()));
    expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x);
    expect(b!.x + b!.width).toBeLessThanOrEqual(c!.x);
    expect(a!.y).toBeCloseTo(c!.y, 0);
  }

  await attach.click();
  await expect(dialog.getByRole('menuitem', { name: en.composer.attachFolder })).toBeVisible();
  const pickFile = page.waitForEvent('filechooser');
  await dialog.getByRole('menuitem', { name: en.composer.attachFiles }).click();
  await (await pickFile).setFiles({ name: 'brief.txt', mimeType: 'text/plain', buffer: Buffer.from('The brief') });
  const brief = dialog.getByRole('button', { name: en.composer.removeFile('brief.txt') });
  await expect(brief).toBeVisible();
  // A page as New chat is: what is on it stays while the user looks elsewhere, and is there on coming back.
  await page.evaluate(() => (location.hash = '#/'));
  await expect(dialog).toHaveCount(0);
  await chooseToCreate(page, 'New project');
  await expect(page).toHaveURL(/#\/new-project$/);
  await expect(brief).toBeVisible();

  const folder = info.outputPath('references');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'notes.txt'), 'The notes');
  await attach.click();
  const pickFolder = page.waitForEvent('filechooser');
  await dialog.getByRole('menuitem', { name: en.composer.attachFolder }).click();
  await (await pickFolder).setFiles(folder);

  await apps.click();
  await dialog.getByRole('checkbox', { name: 'Google Drive' }).check();
  await dialog.getByRole('checkbox', { name: 'Google Drive' }).press('Escape');
  await dialog.getByRole('textbox', { name: en.taskGroup.nameLabel }).fill('Planning');
  if (!(await more.evaluate((el) => el.hasAttribute('open')))) await more.locator('> summary').click();
  await dialog.getByRole('radio', { name: /start the tasks myself/ }).check();
  // Picking Read-only persists on the project and becomes the default for New task inside it.
  await permGroup.getByRole('button', { name: en.permissions['read-only'].label, exact: true }).click();
  await expect(permGroup.getByRole('button', { name: en.permissions['read-only'].label, exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(create).toBeDisabled();
  await goal.fill('x'.repeat(TASK_LIMITS.goalChars));
  await expect(dialog.getByRole('alert')).toHaveText(en.taskGroup.goalTooLong(TASK_LIMITS.goalChars));
  await expect(create).toBeDisabled();
  await goal.fill('');
  await mic.click();
  await expect(dialog.getByRole('timer')).toHaveText(/0:0[1-9]/);
  await dialog.getByRole('button', { name: en.voice.stop, exact: true }).click();
  await expect(goal).toHaveValue('Review the brief');

  // A failed save leaves the draft intact for a retry.
  await page.route('**/api/groups/*/task', (route) => route.fulfill({ status: 409, json: { error: 'Try saving again' } }), { times: 1 });
  await create.click();
  await expect(dialog.getByRole('alert')).toContainText('Try saving again');
  await expect(brief).toBeVisible();
  await expect(goal).toHaveValue('Review the brief');
  const request = page.waitForRequest((req) => req.method() === 'PUT' && /\/api\/groups\/[^/]+\/task$/.test(req.url()));
  await create.click();
  expect((await request).postDataJSON()).toMatchObject({
    goal: 'Review the brief\n\nPlease use Google Drive for this task.',
    permission: 'read-only',
    attachments: [
      { name: 'brief.txt', data: Buffer.from('The brief').toString('base64') },
      { name: 'references', mimeType: FOLDER_MIME_TYPE, files: [{ path: 'notes.txt', data: Buffer.from('The notes').toString('base64') }] },
    ],
  });
  await expect(page.locator('.task-goal')).toContainText('Please use Google Drive for this task.');
  // New task opened from the project board inherits the project's Read-only default permission.
  await page.getByRole('link', { name: en.taskGroup.newTaskIn('Planning') }).click();
  await expect(page.locator('.chat-options > summary')).toContainText(en.permissions['read-only'].label);
  await page.goBack();
  // Project settings on the project overview also links directly to the goal examples docs section.
  await page.getByRole('button', { name: en.taskGroup.settings.open }).click();
  const adjust = page.getByRole('dialog', { name: en.taskGroup.settings.open });
  const editGuide = adjust.getByRole('link', { name: en.taskGroup.goalExamplesLink });
  await expect(editGuide).toHaveAttribute('href', /\/docs\/projects\/#goal-examples$/);
  await expectLinkAffordance(editGuide, '.task-link-text');
  await adjust.getByRole('button', { name: en.common.cancel }).click();
  await expect(adjust).toHaveCount(0);
  await page.reload();
  const [fileDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: en.message.download('brief.txt'), exact: true }).click(),
  ]);
  expect(fileDownload.suggestedFilename()).toBe('brief.txt');
  expect(await readFile(await fileDownload.path(), 'utf8')).toBe('The brief');
  const [zipDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: en.message.downloadFolder('references'), exact: true }).click(),
  ]);
  expect(zipDownload.suggestedFilename()).toBe('references.zip');
  expect(await zipDownload.failure()).toBeNull();
});

test('a project goal longer than 5 lines folds behind Show full goal and expands on click across viewports and languages', async ({
  page,
  relay,
}) => {
  const shortGoal = ['Line 1: Ship the redesigned dashboard.', 'Line 2: Keep latency under 50ms.', 'Line 3: Verify mobile layout.'].join(
    '\n',
  );
  const longGoal = [
    'Line 1: Redesign the quarterly analytics workspace for product and operations teams.',
    'Line 2: Consolidate KPI scorecards, funnel drop-off charts, and regional revenue comparisons.',
    'Line 3: Ensure every chart exports clean CSV snapshots and prints without clipping.',
    'Line 4: Preserve keyboard navigation, screen-reader landmarks, and 44px touch targets.',
    'Line 5: Support both Traditional Chinese and English copy with zero horizontal overflow.',
    'Line 6: Add end-to-end tests covering narrow mobile (320px), tablet (768px), and desktop (1280px).',
    'Line 7: Coordinate API schema updates with backend owners before deploying to staging.',
    'Line 8: Final milestone marker — hidden until the user clicks Show full goal.',
  ].join('\n');

  const shortGroup = await relay.api<{ id: string }>('/api/groups', { method: 'POST', body: { name: 'Short Goal Project' } });
  await relay.api(`/api/groups/${shortGroup.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: shortGoal, start: 'manual' },
  });
  const longGroup = await relay.api<{ id: string }>('/api/groups', { method: 'POST', body: { name: 'Long Goal Project' } });
  await relay.api(`/api/groups/${longGroup.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: longGoal, start: 'manual' },
  });

  // Short goal (<= 5 lines): never folds and shows no toggle button.
  await page.goto(`${relay.base}/#/task/${shortGroup.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Short Goal Project' })).toBeVisible();
  await expect(page.locator('.task-goal-text')).not.toHaveClass(/task-goal-folded/);
  await expect(page.locator('.task-goal-toggle')).toHaveCount(0);

  // Long goal (> 5 lines): starts folded to ~5 lines and toggles cleanly across languages and device widths.
  for (const lang of ['en', 'zh-TW'] as const) {
    const t = lang === 'en' ? en : zhTW;
    await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
    await page.goto(`${relay.base}/#/task/${longGroup.id}`);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Long Goal Project' })).toBeVisible();

    for (const width of [1280, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const goalEl = page.locator('.task-goal-text');
      const toggle = page.getByRole('button', { name: t.taskGroup.showFullGoal, exact: true });
      await expect(goalEl).toHaveClass(/task-goal-folded/);
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');

      const foldedMetrics = await goalEl.evaluate((el) => {
        const style = getComputedStyle(el);
        const lh = parseFloat(style.lineHeight);
        const toggleEl = el.parentElement!.querySelector<HTMLElement>('.task-goal-toggle')!;
        return {
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
          fiveLines: Math.ceil(lh * 5),
          goalLeft: el.getBoundingClientRect().left,
          toggleLeft: toggleEl.getBoundingClientRect().left,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(foldedMetrics.clientHeight, `${lang} ${width}px folded height`).toBeLessThanOrEqual(foldedMetrics.fiveLines + 2);
      expect(foldedMetrics.scrollHeight, `${lang} ${width}px overflows 5 lines`).toBeGreaterThan(foldedMetrics.clientHeight);
      expect(Math.abs(foldedMetrics.toggleLeft - foldedMetrics.goalLeft), `${lang} ${width}px toggle aligns left`).toBeLessThanOrEqual(2);
      expect(foldedMetrics.overflow, `${lang} ${width}px folded page overflow`).toBeLessThanOrEqual(1);

      // Click to expand full goal.
      await toggle.click();
      await expect(goalEl).not.toHaveClass(/task-goal-folded/);
      const collapse = page.getByRole('button', { name: t.taskGroup.collapseGoal, exact: true });
      await expect(collapse).toBeVisible();
      await expect(collapse).toHaveAttribute('aria-expanded', 'true');
      const expandedMetrics = await goalEl.evaluate((el) => ({
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      expect(expandedMetrics.clientHeight, `${lang} ${width}px expanded height`).toBeGreaterThan(foldedMetrics.clientHeight + 20);
      expect(expandedMetrics.scrollHeight - expandedMetrics.clientHeight).toBeLessThanOrEqual(2);
      expect(expandedMetrics.overflow, `${lang} ${width}px expanded page overflow`).toBeLessThanOrEqual(1);

      // Click again to fold back before checking the next width.
      await collapse.click();
      await expect(goalEl).toHaveClass(/task-goal-folded/);
    }
  }

  // Borderline goal that wraps past 5 lines at 320px folds there, and unfolds automatically (hiding the toggle) when widened to 1280px.
  const borderlineGoal =
    'Coordinate the Q4 mobile redesign across design, frontend, backend, and QA teams so every dashboard card, filter bar, CSV export, keyboard shortcut, and accessibility landmark ships on time without regressions.';
  const borderlineGroup = await relay.api<{ id: string }>('/api/groups', { method: 'POST', body: { name: 'Borderline Goal Project' } });
  await relay.api(`/api/groups/${borderlineGroup.id}/task`, {
    method: 'PUT',
    body: { task: true, goal: borderlineGoal, start: 'manual' },
  });
  await page.evaluate(() => localStorage.setItem('relay:lang', 'en'));
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`${relay.base}/#/task/${borderlineGroup.id}`);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Borderline Goal Project' })).toBeVisible();
  await expect(page.locator('.task-goal-text')).toHaveClass(/task-goal-folded/);
  await expect(page.getByRole('button', { name: en.taskGroup.showFullGoal, exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('.task-goal-text')).not.toHaveClass(/task-goal-folded/);
  await expect(page.locator('.task-goal-toggle')).toHaveCount(0);
});

test.describe('project goal fold on touch screen', () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, lang: 'zh-TW' });

  test('Show full goal meets the 44px touch target and toggles cleanly on tap without overflow', async ({ page, relay }) => {
    const longGoal = Array.from({ length: 8 }, (_, i) => `第 ${i + 1} 行：建立完整的季度營運儀表板並驗證行動裝置排版與觸控目標。`).join(
      '\n',
    );
    const group = await relay.api<{ id: string }>('/api/groups', { method: 'POST', body: { name: '觸控長目標專案' } });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: longGoal, start: 'manual' },
    });

    await page.goto(`${relay.base}/#/task/${group.id}`);
    await expect(page.getByRole('heading', { level: 1, name: '觸控長目標專案' })).toBeVisible();

    const goalEl = page.locator('.task-goal-text');
    const toggle = page.getByRole('button', { name: zhTW.taskGroup.showFullGoal, exact: true });
    await expect(goalEl).toHaveClass(/task-goal-folded/);
    await expect(toggle).toBeVisible();

    const box = (await toggle.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    await toggle.tap();
    await expect(goalEl).not.toHaveClass(/task-goal-folded/);
    const collapse = page.getByRole('button', { name: zhTW.taskGroup.collapseGoal, exact: true });
    await expect(collapse).toBeVisible();
    expect((await collapse.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await collapse.tap();
    await expect(goalEl).toHaveClass(/task-goal-folded/);
  });
});
