import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FOLDER_MIME_TYPE, TASK_LIMITS, type VoiceStatus } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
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
