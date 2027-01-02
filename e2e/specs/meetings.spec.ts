import { devices, type Locator, type Page, type Request } from '@playwright/test';
import type { RelayServer } from '../support/relay';
import { expect, test } from '../fixtures';
import { openChatActions, openTeamChat } from '../support/app';

const {
  viewport: phoneViewport,
  userAgent: phoneUA,
  deviceScaleFactor: phoneDpr,
  isMobile: phoneMobile,
  hasTouch: phoneTouch,
} = devices['Pixel 7'];

/** A team chat with a meeting whose transcript was imported, and End & summarize's dialog open on it. */
async function openSummarize(page: Page, relay: RelayServer, lang: 'en' | 'zh-TW'): Promise<Locator> {
  const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Weekly sync');
  await relay.api(`/api/conversations/${id}/meeting`, { body: {} });
  await relay.api(`/api/conversations/${id}/meeting/import`, {
    body: { text: '[00:05] Alice: We ship the beta on Friday.\n[00:20] Bob: I will write the release notes.' },
  });
  await page.reload();
  const actions = await openChatActions(page);
  await actions.locator('.head-button-tip > button').click();
  await page
    .getByRole('button', { name: lang === 'en' ? 'Summarize now' : '開始整理' })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: lang === 'en' ? 'End recording & summarize' : '結束並整理會議筆記' });
  await expect(dialog).toBeVisible();
  return dialog;
}

const summarized = (page: Page): Promise<Request> => page.waitForRequest((r) => r.url().endsWith('/meeting/summarize'));

test.describe('End & summarize', () => {
  test.describe('in Chinese', () => {
    test.use({ lang: 'zh-TW' });

    test('offers who summarizes, the format cards, and optional instructions below them, and sends defaults on a narrow phone', async ({
      page,
      relay,
    }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      const dialog = await openSummarize(page, relay, 'zh-TW');
      const runner = dialog.getByRole('group', { name: '由誰整理' });
      const format = dialog.getByRole('group', { name: '摘要格式' });
      const extra = dialog.getByRole('textbox', { name: '其他整理需求（選填）' });
      await expect(runner.getByRole('radio')).toHaveCount(2);
      await expect(runner.getByRole('radio', { name: /整個團隊協作整理/ })).toBeChecked();
      // Auto-detect first, chosen, with what it does on the card.
      const names = await format
        .getByRole('radio')
        .evaluateAll((inputs) => inputs.map((i) => i.closest('label')!.querySelector('strong')!.textContent));
      expect(names).toEqual(['自動偵測', '一頁摘要', '決策紀錄', '客戶跟進']);
      const auto = format.getByRole('radio', { name: /自動偵測/ });
      await expect(auto).toBeChecked();
      await expect(format.locator('.choice-card').first()).toContainText('由成員依目前已知的內容，判斷最適合的格式');
      await expect(extra).toBeVisible();
      await expect(extra).toHaveValue('');
      await expect(extra).toHaveAttribute('placeholder', /簡報/);

      // Optional instructions sit directly below Summary format and fit inside the dialog without sideways scroll.
      const panel = (await dialog.boundingBox())!;
      const formatBox = (await format.boundingBox())!;
      const extraBox = (await extra.boundingBox())!;
      expect(extraBox.y).toBeGreaterThanOrEqual(formatBox.y + formatBox.height - 1);
      expect(extraBox.x).toBeGreaterThanOrEqual(panel.x);
      expect(extraBox.x + extraBox.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      for (const card of await dialog.locator('.choice-card').all()) {
        const box = (await card.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(panel.x);
        expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

      const request = summarized(page);
      await dialog.getByRole('button', { name: '開始整理' }).click();
      expect((await request).postDataJSON()).toEqual({ runner: 'team', template: 'auto' });
      await expect(dialog).toBeHidden();
    });

    test('sends optional instructions when filled and guards unsaved input on close', async ({ page, relay }) => {
      const dialog = await openSummarize(page, relay, 'zh-TW');
      const extra = dialog.getByRole('textbox', { name: '其他整理需求（選填）' });
      await extra.fill('最後用簡報呈現');

      // Closing while text is entered asks before discarding; keeping it preserves the input.
      await dialog.getByRole('button', { name: '關閉' }).click();
      const confirm = page.getByRole('alertdialog', { name: '要放棄剛輸入的內容嗎？' });
      await expect(confirm).toBeVisible();
      await confirm.getByRole('button', { name: '繼續編輯' }).click();
      await expect(confirm).toBeHidden();
      await expect(extra).toHaveValue('最後用簡報呈現');

      // Confirming discard closes the dialog and resets the field when opened again.
      await dialog.getByRole('button', { name: '關閉' }).click();
      await expect(confirm).toBeVisible();
      await confirm.getByRole('button', { name: '放棄' }).click();
      await expect(dialog).toBeHidden();

      await page.getByRole('button', { name: '開始整理' }).first().click();
      await expect(dialog).toBeVisible();
      await expect(extra).toHaveValue('');

      // Whitespace-only input is not considered dirty on close, and is omitted on submit.
      await extra.fill('   ');
      await dialog.getByRole('button', { name: '關閉' }).click();
      await expect(dialog).toBeHidden();
      await expect(confirm).toBeHidden();

      await page.getByRole('button', { name: '開始整理' }).first().click();
      await expect(dialog).toBeVisible();
      await extra.fill('   ');
      const blankRequest = summarized(page);
      await dialog.getByRole('button', { name: '開始整理' }).click();
      expect((await blankRequest).postDataJSON()).toEqual({ runner: 'team', template: 'auto' });
      await expect(dialog).toBeHidden();

      // Reopen and submit with real instructions.
      await page.getByRole('button', { name: '開始整理' }).first().click();
      await expect(dialog).toBeVisible();
      await extra.fill('最後用簡報呈現');
      const request = summarized(page);
      await dialog.getByRole('button', { name: '開始整理' }).click();
      expect((await request).postDataJSON()).toEqual({ runner: 'team', template: 'auto', instructions: '最後用簡報呈現' });
      await expect(dialog).toBeHidden();
    });
  });

  test('sends the lead member alone, another format, and trimmed optional instructions when the user enters them', async ({
    page,
    relay,
  }) => {
    const dialog = await openSummarize(page, relay, 'en');
    // Picked by its card's title or by what it says below it.
    await dialog.getByText('Lead member (fast)').click();
    await dialog.getByText('Decisions, their reasons, risks and open questions').click();
    await expect(dialog.getByRole('group', { name: 'Summary format' }).getByRole('radio', { name: /Decision log/ })).toBeChecked();
    await expect(dialog.getByRole('group', { name: 'Summary format' }).getByRole('radio', { name: /Auto-detect/ })).not.toBeChecked();

    const extra = dialog.getByRole('textbox', { name: 'Additional instructions (optional)' });
    await expect(extra).toHaveAttribute('placeholder', /slides/i);
    await extra.fill('  Present as slides at the end  ');

    const request = summarized(page);
    await dialog.getByRole('button', { name: 'Summarize now' }).click();
    expect((await request).postDataJSON()).toEqual({
      runner: 'lead',
      template: 'decisions',
      instructions: 'Present as slides at the end',
    });
  });

  test.describe('touch target on mobile', () => {
    test.use({ viewport: phoneViewport, userAgent: phoneUA, deviceScaleFactor: phoneDpr, isMobile: phoneMobile, hasTouch: phoneTouch });

    test('gives the optional instructions input a 44px touch target and no overflow', async ({ page, relay }) => {
      const dialog = await openSummarize(page, relay, 'en');
      const extra = dialog.getByRole('textbox', { name: 'Additional instructions (optional)' });
      await expect(extra).toBeVisible();
      const box = (await extra.boundingBox())!;
      const panel = (await dialog.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(panel.x);
      expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  });
});

/** Opens a fresh meeting chat (prep state) and clicks Import transcript to open the upload/paste modal. */
async function openImportModal(page: Page, relay: RelayServer, lang: 'en' | 'zh-TW'): Promise<Locator> {
  const id = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], {}, 'Weekly sync');
  await relay.api(`/api/conversations/${id}/meeting`, { body: {} });
  await page.reload();
  const actions = await openChatActions(page);
  await actions.locator('.head-button-tip > button').click();
  await page.getByRole('button', { name: lang === 'en' ? 'Import transcript' : '匯入逐字稿' }).click();
  const dialog = page.getByRole('dialog', { name: lang === 'en' ? 'Import transcript or notes' : '匯入逐字稿或文字' });
  await expect(dialog).toBeVisible();
  return dialog;
}

const SAMPLE_VTT = [
  'WEBVTT',
  '',
  '00:00:02.000 --> 00:00:06.000',
  '<v Alice>We ship the upload flow on Friday.</v>',
  '',
  '00:00:08.000 --> 00:00:12.000',
  'Bob: I will prepare the release notes.',
].join('\n');

const SAMPLE_SRT = [
  '1',
  '00:00:05,000 --> 00:00:10,000',
  'Me: Let us review the launch checklist.',
  '',
  '2',
  '00:00:15,000 --> 00:00:22,000',
  'Carol: Tests and docs are ready.',
].join('\n');

test.describe('Import transcript file upload', () => {
  test.describe('in Chinese', () => {
    test.use({ lang: 'zh-TW' });

    test('uploads a VTT file, rejects unsupported files, fits at 320px, and imports parsed segments', async ({ page, relay }) => {
      await page.setViewportSize({ width: 320, height: 640 });
      const dialog = await openImportModal(page, relay, 'zh-TW');
      const fileInput = dialog.locator('input[type="file"]');
      const submit = dialog.getByRole('button', { name: '匯入逐字稿' });

      // Unsupported file shows an inline error inside the modal and leaves submit disabled.
      await fileInput.setInputFiles({
        name: 'slides.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 fake'),
      });
      await expect(dialog.getByRole('alert')).toContainText('.vtt、.srt、.txt 或 .md');
      await expect(submit).toBeDisabled();

      // Uploading a valid VTT file clears the error, shows filename + segment count, and fills the textarea.
      await fileInput.setInputFiles({
        name: 'weekly-product-sync-2026-12-30.vtt',
        mimeType: 'text/vtt',
        buffer: Buffer.from(SAMPLE_VTT, 'utf8'),
      });
      await expect(dialog.getByRole('alert')).toBeHidden();
      await expect(dialog).toContainText('weekly-product-sync-2026-12-30.vtt');
      await expect(dialog).toContainText('已讀取 2 段逐字稿');
      await expect(dialog.getByRole('textbox', { name: '逐字稿內容' })).toHaveValue(SAMPLE_VTT);
      await expect(submit).toBeEnabled();

      // Layout check at 320px: dropzone stays inside the dialog and page has zero horizontal scroll.
      const panel = (await dialog.boundingBox())!;
      const dropzone = (await dialog.locator('.meeting-import-dropzone').boundingBox())!;
      expect(dropzone.x).toBeGreaterThanOrEqual(panel.x);
      expect(dropzone.x + dropzone.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

      // Clear resets the loaded file and textarea; uploading again and submitting imports into the panel.
      await dialog.getByRole('button', { name: '清除' }).click();
      await expect(dialog.getByRole('textbox', { name: '逐字稿內容' })).toHaveValue('');
      await expect(submit).toBeDisabled();

      await fileInput.setInputFiles({
        name: 'sync.vtt',
        mimeType: 'text/vtt',
        buffer: Buffer.from(SAMPLE_VTT, 'utf8'),
      });
      await submit.click();
      await expect(dialog).toBeHidden();
      const meetingPanel = page.locator('.meeting-panel');
      await expect(meetingPanel).toContainText('We ship the upload flow on Friday.');
      await expect(meetingPanel).toContainText('I will prepare the release notes.');
    });
  });

  test('uploads an SRT file in English, guards unsaved upload on close, and imports segments', async ({ page, relay }) => {
    const dialog = await openImportModal(page, relay, 'en');
    const fileInput = dialog.locator('input[type="file"]');

    await fileInput.setInputFiles({
      name: 'launch.srt',
      mimeType: 'application/x-subrip',
      buffer: Buffer.from(SAMPLE_SRT, 'utf8'),
    });
    await expect(dialog).toContainText('launch.srt');
    await expect(dialog).toContainText('2 segments ready');
    await expect(dialog.getByRole('button', { name: 'Replace file' })).toBeVisible();

    // Closing with an uploaded transcript asks before discarding; confirming resets it on reopen.
    await dialog.getByRole('button', { name: 'Close' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Discard what you typed?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Discard' }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: 'Import transcript' }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Transcript text' })).toHaveValue('');

    // Upload again and import.
    await fileInput.setInputFiles({
      name: 'launch.srt',
      mimeType: 'application/x-subrip',
      buffer: Buffer.from(SAMPLE_SRT, 'utf8'),
    });
    await expect(dialog).toContainText('2 segments ready');
    // Editing the textarea after upload updates the live edited segment count instead of keeping stale metadata.
    const box = dialog.getByRole('textbox', { name: 'Transcript text' });
    await box.fill(`${SAMPLE_SRT}\n\n3\n00:00:25,000 --> 00:00:30,000\nDave: Shipped!`);
    await expect(dialog).toContainText('Edited · 3 segments ready');

    // Replace file resets to the new file's metadata; binary & oversized errors show inline alerts.
    await fileInput.setInputFiles({
      name: 'binary.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from([0x41, 0x00, 0x42]),
    });
    await expect(dialog.getByRole('alert')).toContainText('plain-text transcript');
    await fileInput.setInputFiles({
      name: 'oversized.txt',
      mimeType: 'text/plain',
      buffer: Buffer.alloc(512 * 1024 + 1, 0x61),
    });
    await expect(dialog.getByRole('alert')).toContainText('512 KB');

    await fileInput.setInputFiles({
      name: 'launch.srt',
      mimeType: 'application/x-subrip',
      buffer: Buffer.from(SAMPLE_SRT, 'utf8'),
    });
    await expect(dialog.getByRole('alert')).toBeHidden();
    await expect(dialog).toContainText('2 segments ready');
    await dialog.getByRole('button', { name: 'Import transcript' }).click();
    await expect(dialog).toBeHidden();
    const meetingPanel = page.locator('.meeting-panel');
    await expect(meetingPanel).toContainText('Let us review the launch checklist.');
    await expect(meetingPanel).toContainText('Tests and docs are ready.');

    // Opening Import transcript from the panel's ⋯ menu after import also supports drag-and-drop and multi-file rejection.
    await meetingPanel.getByRole('button', { name: 'More meeting actions' }).click();
    await page.getByRole('menuitem', { name: 'Import transcript' }).click();
    await expect(dialog).toBeVisible();

    const multi = await page.evaluateHandle(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['[00:01] A: one'], 'one.txt', { type: 'text/plain' }));
      dt.items.add(new File(['[00:02] B: two'], 'two.txt', { type: 'text/plain' }));
      return dt;
    });
    await dialog.dispatchEvent('drop', { dataTransfer: multi });
    await expect(dialog.getByRole('alert')).toContainText('one transcript file at a time');

    const single = await page.evaluateHandle(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['[00:30] Eve: Dropped via drag and drop.'], 'dropped.txt', { type: 'text/plain' }));
      return dt;
    });
    await dialog.dispatchEvent('dragenter', { dataTransfer: single });
    await expect(dialog.locator('.meeting-import-dropzone')).toHaveClass(/dragging/);
    await dialog.dispatchEvent('drop', { dataTransfer: single });
    await expect(dialog.locator('.meeting-import-dropzone')).not.toHaveClass(/dragging/);
    await expect(dialog).toContainText('dropped.txt');
    await expect(dialog).toContainText('1 segment ready');
    await dialog.getByRole('button', { name: 'Import transcript' }).click();
    await expect(dialog).toBeHidden();
    await expect(meetingPanel).toContainText('Dropped via drag and drop.');
  });

  test.describe('touch target on mobile', () => {
    test.use({ viewport: phoneViewport, userAgent: phoneUA, deviceScaleFactor: phoneDpr, isMobile: phoneMobile, hasTouch: phoneTouch });

    test('gives the transcript upload buttons a 44px touch target and no overflow', async ({ page, relay }) => {
      const dialog = await openImportModal(page, relay, 'en');
      const chooseBtn = dialog.getByRole('button', { name: 'Choose file' });
      await expect(chooseBtn).toBeVisible();
      const chooseBox = (await chooseBtn.boundingBox())!;
      const panel = (await dialog.boundingBox())!;
      expect(chooseBox.height).toBeGreaterThanOrEqual(43.9);
      expect(chooseBox.x).toBeGreaterThanOrEqual(panel.x);
      expect(chooseBox.x + chooseBox.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);

      await dialog.locator('input[type="file"]').setInputFiles({
        name: 'sync.vtt',
        mimeType: 'text/vtt',
        buffer: Buffer.from(SAMPLE_VTT, 'utf8'),
      });
      for (const name of ['Replace file', 'Clear']) {
        const btnBox = (await dialog.getByRole('button', { name }).boundingBox())!;
        expect(btnBox.height, name).toBeGreaterThanOrEqual(43.9);
        expect(btnBox.x + btnBox.width, name).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  });
});
