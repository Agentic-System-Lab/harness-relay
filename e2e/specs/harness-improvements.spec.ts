import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { finishedReply, openLeadPart, saveLead, send, settled } from '../support/app';
import { chatWith, cli } from '../support/clis';

const SHOT_DIR = process.env.CAPTURE_UI_SHOTS_DIR;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`), fullPage: false });
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(4);
}

const VIEWPORTS = [
  { label: 'desktop-1280', width: 1280, height: 900 },
  { label: 'tablet-768', width: 768, height: 1024 },
  { label: 'phone-390', width: 390, height: 844 },
  { label: 'phone-320', width: 320, height: 640 },
] as const;

test.describe('harness-improvements-v2 Settings, Memory, Attention & Project Ledger UI', () => {
  test('Settings Memory tuning, Per-task routing, Notifications quietRuns, Runtime limits, Inbox Attention & Project Ledger work across all viewports', async ({
    page,
    relay,
  }) => {
    // 1. Seed memory notes (active with kind + duplicate for dry-run preview) and enable memory
    await relay.api('/api/memory/settings', {
      method: 'PUT',
      body: { enabled: true, archiveRetentionDays: 30, legacyRanking: false },
    });
    await relay.api('/api/memory/notes', {
      method: 'POST',
      body: { text: 'Always run npm test before opening a PR.', kind: 'preference', pinned: true },
    });
    await relay.api('/api/memory/notes', {
      method: 'POST',
      body: { text: 'Staging cluster runs on branch release-v2.', kind: 'temporary', expiresAt: Date.now() + 7 * 86_400_000 },
    });
    await relay.api('/api/memory/notes', {
      method: 'POST',
      body: { text: 'Production deploys use scripts/deploy.sh on Fridays.', kind: 'fact' },
    });

    // 2. Seed a project task group with Project Working State Ledger entries
    const group = await relay.api<{ id: string }>('/api/groups', {
      method: 'POST',
      body: { name: 'Harness Improvements Demo' },
    });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Ship memory governance, zero-model coordination, and attention digest.' },
    });
    await relay.api(`/api/groups/${group.id}/task/ledger`, {
      method: 'POST',
      body: { category: 'constraint', text: 'Keep local-first 127.0.0.1 binding and Bend formal proofs green.' },
    });
    await relay.api(`/api/groups/${group.id}/task/ledger`, {
      method: 'POST',
      body: { category: 'open_question', text: 'Should local vector recall default to nomic-embed-text?' },
    });
    await relay.api(`/api/groups/${group.id}/task/ledger`, {
      method: 'POST',
      body: { category: 'decision', text: 'Use FTS5 with automatic scan fallback on node:sqlite.' },
    });
    const taskConv = await relay.api<{ id: string }>('/api/conversations', {
      body: {
        title: 'Voice Composer Check',
        groupId: group.id,
        agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'You are Claude.' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
      },
    });

    // Helper: capture all target viewports for a given page state
    const captureViewports = async (prefix: string, afterResize?: () => Promise<void>) => {
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        if (afterResize) await afterResize();
        await page.waitForTimeout(150);
        await assertNoHorizontalOverflow(page);
        await shot(page, `${prefix}-${vp.label}`);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
    };

    // A. Settings -> Members -> Lead member -> Long-term memory (simplified default view + expanded advanced options) & Per-task model routing
    await page.goto(`${relay.base}/#/settings/lead`);
    const memRow = await openLeadPart(page, 'Long-term memory');
    const memAdv = memRow.locator('details.memory-advanced');
    await expect(memAdv).toBeVisible();
    await expect(memAdv).toContainText('30d retention');
    await expect(memAdv).toContainText('FTS5');
    // Default simplified view: notes & tidy right above the fold while advanced tuning stays neatly folded
    await expect(memRow).toContainText('Always run npm test before opening a PR.');
    await captureViewports('settings-memory', async () => {
      await memRow.scrollIntoViewIfNeeded();
    });
    // Dark mode screenshot on desktop (clean default view)
    await page.emulateMedia({ colorScheme: 'dark' });
    await memRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    await shot(page, 'settings-memory-desktop-1280-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    // Expand advanced retrieval & tidy options and verify all env-backed controls + dry-run preview
    await memAdv.locator(':scope > summary').click();
    await expect(memAdv).toContainText('Index: FTS5');
    await expect(memAdv.getByLabel('Archived note retention (days)')).toHaveValue('30');
    await expect(memAdv.getByLabel(/Use legacy keyword-only ranking/i)).not.toBeChecked();
    await expect(memAdv.getByLabel(/Enable local vector hybrid recall/i)).not.toBeChecked();
    await memAdv.getByRole('button', { name: /Preview tidy/i }).click();
    await expect(memAdv).toContainText('Tidy preview (zero DB writes)');
    await shot(page, 'settings-memory-advanced-desktop-1280');

    // Edit retention days & save via Lead card Save
    await memAdv.getByLabel('Archived note retention (days)').fill('45');
    await saveLead(page);
    const updatedMem = await relay.api<{ settings: { archiveRetentionDays: number } }>('/api/memory');
    expect(updatedMem.settings.archiveRetentionDays).toBe(45);

    // Open Per-task model routing row & verify site docs link + dynamic member model dropdown
    const routingRow = page.locator('#settings-lead-routing');
    await expect(routingRow).toBeVisible();
    if (!(await routingRow.evaluate((el) => (el as HTMLDetailsElement).open))) {
      await routingRow.locator(':scope > summary').click();
    }
    await expect(routingRow).toContainText('Memory tidying');
    await expect(routingRow.getByRole('link', { name: /What each task kind does/i })).toHaveAttribute(
      'href',
      /\/docs\/agents\/#lead-model-routing$/,
    );
    const designProvider = routingRow.getByLabel('Auto-team design member');
    const designModel = routingRow.getByLabel('Auto-team design Model');
    await expect(designModel).toBeDisabled();
    await designProvider.selectOption('claude');
    await expect(designModel).toBeEnabled();
    const claudeModelValues = await designModel
      .locator('option')
      .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value).filter((v) => v && v !== '__custom__'));
    expect(claudeModelValues.length).toBeGreaterThan(0);
    await designModel.selectOption(claudeModelValues[0]!);
    await expect(designModel).toHaveValue(claudeModelValues[0]!);
    await saveLead(page);
    const savedSettings = await relay.api<{ leadByKind?: Record<string, { provider: string; model?: string }> }>('/api/settings');
    expect(savedSettings.leadByKind?.design).toEqual({ provider: 'claude', model: claudeModelValues[0]! });
    await captureViewports('settings-lead-routing', async () => {
      await routingRow.scrollIntoViewIfNeeded();
    });

    // Open Suggestions to explore row & verify outside sessions toggle is checked by default
    const sugRow = page.locator('#settings-lead-suggestions');
    await expect(sugRow).toBeVisible();
    if (!(await sugRow.evaluate((el) => (el as HTMLDetailsElement).open))) {
      await sugRow.locator(':scope > summary').click();
    }
    const outsideChk = sugRow.getByRole('checkbox', { name: /Also read my own sessions with these programs outside Harness Relay/i });
    if (await outsideChk.count()) await expect(outsideChk).toBeChecked();
    await captureViewports('settings-suggestions', async () => {
      await sugRow.scrollIntoViewIfNeeded();
    });

    // B. Settings -> Notifications (quietRuns toggle)
    await page.goto(`${relay.base}/#/settings/notifications`);
    const quietCheckbox = page.getByLabel(/Keep quiet on empty background runs/i);
    await expect(quietCheckbox).toBeVisible();
    await expect(quietCheckbox).toBeChecked();
    await captureViewports('settings-notifications');

    // C. Settings -> Advanced -> Runtime limits (6 new env-backed limits)
    await page.goto(`${relay.base}/#/settings/limits`);
    await expect(page.locator('#settings-limits')).toBeVisible();
    // Expand Automations and Team groups to verify new limits
    for (const det of await page.locator('#settings-limits details').all()) {
      if (!(await det.evaluate((el) => (el as HTMLDetailsElement).open))) {
        await det.locator(':scope > summary').click();
      }
    }
    await expect(page.locator('#settings-limits')).toContainText('RELAY_EXPECT_REPLY_REMINDER_HOURS');
    await expect(page.locator('#settings-limits')).toContainText('RELAY_TASK_WAKE_BATCH_SECONDS');
    await expect(page.locator('#settings-limits')).toContainText('RELAY_MAX_CONCURRENT_RUNS');
    await captureViewports('settings-runtime-limits', async () => {
      await page.locator('#settings-limits').scrollIntoViewIfNeeded();
    });

    // D. Project TaskBoard -> Project Working State Ledger
    await page.goto(`${relay.base}/#/task/${group.id}`);
    const ledgerSection = page.locator('.project-ledger-section');
    await expect(ledgerSection).toBeVisible();
    await expect(ledgerSection).toContainText('Keep local-first 127.0.0.1 binding');
    await expect(ledgerSection).toContainText('nomic-embed-text');
    // Add a new ledger entry from UI
    await ledgerSection.locator('input[type="text"]').fill('Never auto-execute tools after restart.');
    await ledgerSection.getByRole('button', { name: 'Add entry' }).click();
    await expect(ledgerSection).toContainText('Never auto-execute tools after restart.');
    await captureViewports('project-ledger', async () => {
      await ledgerSection.scrollIntoViewIfNeeded();
    });

    // D2. Project Messages composer voice button works for Ask-the-Project, All tasks, and a specific task
    const taskComposer = page.locator('.task-composer');
    await taskComposer.scrollIntoViewIfNeeded();
    await expect(taskComposer.locator('.mic-button')).toBeVisible();
    await taskComposer.locator('.task-composer-to select').selectOption('');
    await expect(taskComposer.locator('.mic-button')).toBeVisible();
    await taskComposer.locator('.task-composer-to select').selectOption(taskConv.id);
    await expect(taskComposer.locator('.mic-button')).toBeVisible();
    await captureViewports('project-messages-voice', async () => {
      await taskComposer.scrollIntoViewIfNeeded();
    });

    // E. Notification Inbox -> Attention Digest (check dialog opens cleanly on desktop & mobile)
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${relay.base}/#/`);
    const inboxBtn = page.getByRole('button', { name: /Notifications|通知/i }).first();
    if (await inboxBtn.isVisible()) {
      await inboxBtn.click();
      await expect(page.locator('.inbox-dialog')).toBeVisible();
      await captureViewports('inbox-attention');
      await page.keyboard.press('Escape');
      await expect(page.locator('.inbox-dialog')).toBeHidden();
    }

    // F. Chat reply -> Collapsible recalled memories disclosure + MemoryCard below reply
    await page.setViewportSize({ width: 1280, height: 900 });
    const claude = cli('claude');
    const memChatId = await chatWith(page, relay, claude);
    await send(page, 'Deploy staging release-v2 with scripts/deploy.sh every Friday e2e:remember');
    const memReply = await finishedReply(page, claude.name);
    const recalledDetails = memReply.locator('details.memory-recalled');
    await expect(recalledDetails).toBeVisible();
    await expect(recalledDetails).toContainText('Recalled 3 memories');
    expect(await recalledDetails.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);

    const memCard = memReply.locator('section.memory-card');
    await expect(memCard).toBeVisible();
    await expect(memCard).toContainText('Waiting for you');
    await expect(memCard.getByRole('button', { name: 'Keep' })).toBeVisible();
    await expect(memCard.getByRole('button', { name: 'Discard' })).toBeVisible();
    await captureViewports('chat-memory-card', async () => {
      await memCard.scrollIntoViewIfNeeded();
    });

    // Expand recalled memories disclosure to inspect every injected note
    await recalledDetails.locator(':scope > summary').click();
    expect(await recalledDetails.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);
    await expect(recalledDetails).toContainText('Always run npm test before opening a PR.');
    await expect(recalledDetails).toContainText('Pinned');
    await expect(recalledDetails).toContainText('Recalled this turn');
    await captureViewports('chat-memory-recalled-and-card', async () => {
      await recalledDetails.scrollIntoViewIfNeeded();
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await memReply.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    await shot(page, 'chat-memory-recalled-and-card-desktop-1280-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    // Approve the saved memory directly from MemoryCard
    await memCard.getByRole('button', { name: 'Keep' }).click();
    await expect(memCard).toContainText('In use');
    await expect(memCard.getByRole('button', { name: 'Set aside' })).toBeVisible();
    await settled(relay, memChatId);
  });
});

test.describe('harness-improvements-v2 UI (zh-TW 繁體中文)', () => {
  test.use({ lang: 'zh-TW' });

  test('繁體中文介面在所有尺寸下皆無水平溢位且所有新設定與看板元件運作正常', async ({ page, relay }) => {
    await relay.api('/api/memory/settings', {
      method: 'PUT',
      body: { enabled: true, archiveRetentionDays: 30, legacyRanking: false },
    });
    await relay.api('/api/memory/notes', {
      method: 'POST',
      body: { text: '開 PR 前務必執行 npm test 與 Bend 形式驗證。', kind: 'preference', pinned: true },
    });
    await relay.api('/api/memory/notes', {
      method: 'POST',
      body: { text: '預發環境目前部署在 release-v2 分支。', kind: 'temporary', expiresAt: Date.now() + 7 * 86_400_000 },
    });
    await relay.api('/api/memory/notes', {
      method: 'POST',
      body: { text: '正式環境每週五使用 scripts/deploy.sh 進行部署。', kind: 'fact' },
    });

    const group = await relay.api<{ id: string }>('/api/groups', {
      method: 'POST',
      body: { name: '系統改進示範專案' },
    });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: '交付長期記憶治理、零模型協調與需要你注意摘要。' },
    });
    await relay.api(`/api/groups/${group.id}/task/ledger`, {
      method: 'POST',
      body: { category: 'constraint', text: '維持本機優先 127.0.0.1 綁定與 Bend 形式證明全綠。' },
    });
    await relay.api(`/api/groups/${group.id}/task/ledger`, {
      method: 'POST',
      body: { category: 'open_question', text: '本機向量召回是否建議預設使用 nomic-embed-text？' },
    });
    await relay.api(`/api/groups/${group.id}/task/ledger`, {
      method: 'POST',
      body: { category: 'decision', text: '使用 FTS5 索引並在 node:sqlite 不支援時自動回退掃描。' },
    });
    const taskConv = await relay.api<{ id: string }>('/api/conversations', {
      body: {
        title: '語音訊息測試任務',
        groupId: group.id,
        agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'You are Claude.' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: relay.workDir },
      },
    });

    const captureViewports = async (prefix: string, afterResize?: () => Promise<void>) => {
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        if (afterResize) await afterResize();
        await page.waitForTimeout(150);
        await assertNoHorizontalOverflow(page);
        await shot(page, `${prefix}-${vp.label}`);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
    };

    // A. 設定 -> 成員 -> 首席成員 -> 長期記憶（精簡主畫面 + 展開進階選項）& 依任務種類分派模型
    await page.goto(`${relay.base}/#/settings/lead`);
    const memRow = page.locator('#settings-lead-memory');
    await expect(memRow).toBeVisible();
    if (!(await memRow.evaluate((el) => (el as HTMLDetailsElement).open))) {
      await memRow.locator(':scope > summary').click();
    }
    const memAdv = memRow.locator('details.memory-advanced');
    await expect(memAdv).toBeVisible();
    await expect(memAdv).toContainText('保留 30 天');
    await expect(memAdv).toContainText('FTS5');
    await expect(memRow).toContainText('開 PR 前務必執行 npm test 與 Bend 形式驗證。');
    await captureViewports('zh-TW-settings-memory', async () => {
      await memRow.scrollIntoViewIfNeeded();
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await memRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    await shot(page, 'zh-TW-settings-memory-desktop-1280-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    await memAdv.locator(':scope > summary').click();
    await expect(memAdv).toContainText('索引：FTS5');
    await expect(memAdv.getByLabel('擱置記憶保留天數')).toHaveValue('30');
    await memAdv.getByRole('button', { name: /預覽整理/ }).click();
    await expect(memAdv).toContainText('整理預覽（零資料庫寫入）');
    await shot(page, 'zh-TW-settings-memory-advanced-desktop-1280');

    const routingRow = page.locator('#settings-lead-routing');
    await expect(routingRow).toBeVisible();
    if (!(await routingRow.evaluate((el) => (el as HTMLDetailsElement).open))) {
      await routingRow.locator(':scope > summary').click();
    }
    await expect(routingRow).toContainText('整理長期記憶');
    await expect(routingRow.getByRole('link', { name: /查看每個任務種類的說明/ })).toHaveAttribute(
      'href',
      /\/zh-TW\/docs\/agents\/#lead-model-routing$/,
    );
    const designProvider = routingRow.getByLabel('設計自動團隊 成員');
    const designModel = routingRow.getByLabel('設計自動團隊 模型');
    await expect(designModel).toBeDisabled();
    await designProvider.selectOption('claude');
    await expect(designModel).toBeEnabled();
    const claudeModelValues = await designModel
      .locator('option')
      .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value).filter((v) => v && v !== '__custom__'));
    expect(claudeModelValues.length).toBeGreaterThan(0);
    await designModel.selectOption(claudeModelValues[0]!);
    await expect(designModel).toHaveValue(claudeModelValues[0]!);
    await captureViewports('zh-TW-settings-lead-routing', async () => {
      await routingRow.scrollIntoViewIfNeeded();
    });

    const sugRow = page.locator('#settings-lead-suggestions');
    await expect(sugRow).toBeVisible();
    if (!(await sugRow.evaluate((el) => (el as HTMLDetailsElement).open))) {
      await sugRow.locator(':scope > summary').click();
    }
    const outsideChk = sugRow.getByRole('checkbox', { name: /也讀取我在 Harness Relay 以外/ });
    if (await outsideChk.count()) await expect(outsideChk).toBeChecked();
    await captureViewports('zh-TW-settings-suggestions', async () => {
      await sugRow.scrollIntoViewIfNeeded();
    });

    // B. 設定 -> 通知（安靜背景執行）
    await page.goto(`${relay.base}/#/settings/notifications`);
    await expect(page.locator('#settings-notifications')).toBeVisible();
    await captureViewports('zh-TW-settings-notifications');

    // C. 設定 -> 進階 -> 執行限制
    await page.goto(`${relay.base}/#/settings/limits`);
    await expect(page.locator('#settings-limits')).toBeVisible();
    for (const det of await page.locator('#settings-limits details').all()) {
      if (!(await det.evaluate((el) => (el as HTMLDetailsElement).open))) {
        await det.locator(':scope > summary').click();
      }
    }
    await expect(page.locator('#settings-limits')).toContainText('RELAY_MAX_CONCURRENT_RUNS');
    await captureViewports('zh-TW-settings-runtime-limits', async () => {
      await page.locator('#settings-limits').scrollIntoViewIfNeeded();
    });

    // D. 專案看板 -> 專案工作狀態帳本
    await page.goto(`${relay.base}/#/task/${group.id}`);
    const ledgerSection = page.locator('.project-ledger-section');
    await expect(ledgerSection).toBeVisible();
    await expect(ledgerSection).toContainText('維持本機優先 127.0.0.1 綁定');
    await ledgerSection.locator('input[type="text"]').fill('重啟後一律不自動執行待核准工具。');
    await ledgerSection.getByRole('button', { name: '新增條目' }).click();
    await expect(ledgerSection).toContainText('重啟後一律不自動執行待核准工具。');
    await captureViewports('zh-TW-project-ledger', async () => {
      await ledgerSection.scrollIntoViewIfNeeded();
    });

    // D2. 專案訊息區語音輸入（詢問整個專案、所有任務、指定任務皆可用）
    const taskComposer = page.locator('.task-composer');
    await taskComposer.scrollIntoViewIfNeeded();
    await expect(taskComposer.locator('.mic-button')).toBeVisible();
    await taskComposer.locator('.task-composer-to select').selectOption('');
    await expect(taskComposer.locator('.mic-button')).toBeVisible();
    await taskComposer.locator('.task-composer-to select').selectOption(taskConv.id);
    await expect(taskComposer.locator('.mic-button')).toBeVisible();
    await captureViewports('zh-TW-project-messages-voice', async () => {
      await taskComposer.scrollIntoViewIfNeeded();
    });

    // E. 通知收件匣 -> 需要你處理的重點摘要
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${relay.base}/#/`);
    const inboxBtn = page.getByRole('button', { name: /通知|Notifications/i }).first();
    if (await inboxBtn.isVisible()) {
      await inboxBtn.click();
      await expect(page.locator('.inbox-dialog')).toBeVisible();
      await captureViewports('zh-TW-inbox-attention');
      await page.keyboard.press('Escape');
      await expect(page.locator('.inbox-dialog')).toBeHidden();
    }

    // F. 對話回覆 -> 可折疊「參考了 N 則記憶」提示 + 回覆下方長期記憶卡片（MemoryCard）
    await page.setViewportSize({ width: 1280, height: 900 });
    const claude = cli('claude');
    const memChatId = await chatWith(page, relay, claude);
    await send(page, '請依預發環境 release-v2 與 scripts/deploy.sh 說明週五部署流程 e2e:remember');
    const memReply = await finishedReply(page, claude.name);
    const recalledDetails = memReply.locator('details.memory-recalled');
    await expect(recalledDetails).toBeVisible();
    await expect(recalledDetails).toContainText('參考了 3 則記憶');
    expect(await recalledDetails.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);

    const memCard = memReply.locator('section.memory-card');
    await expect(memCard).toBeVisible();
    await expect(memCard).toContainText('待你保留');
    await expect(memCard.getByRole('button', { name: '保留' })).toBeVisible();
    await expect(memCard.getByRole('button', { name: '捨棄' })).toBeVisible();
    await captureViewports('zh-TW-chat-memory-card', async () => {
      await memCard.scrollIntoViewIfNeeded();
    });

    await recalledDetails.locator(':scope > summary').click();
    expect(await recalledDetails.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);
    await expect(recalledDetails).toContainText('開 PR 前務必執行 npm test 與 Bend 形式驗證。');
    await expect(recalledDetails).toContainText('已釘選');
    await expect(recalledDetails).toContainText('本回合召回');
    await captureViewports('zh-TW-chat-memory-recalled-and-card', async () => {
      await recalledDetails.scrollIntoViewIfNeeded();
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await memReply.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    await shot(page, 'zh-TW-chat-memory-recalled-and-card-desktop-1280-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    await memCard.getByRole('button', { name: '保留' }).click();
    await expect(memCard).toContainText('使用中');
    await expect(memCard.getByRole('button', { name: '擱置' })).toBeVisible();
    await settled(relay, memChatId);
  });
});
