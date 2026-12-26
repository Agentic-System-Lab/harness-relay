import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { openLeadPart, saveLead } from '../support/app';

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
      body: { text: 'Always run npm test before opening a PR.', kind: 'preference' },
    });
    await relay.api('/api/memory/notes', {
      method: 'POST',
      body: { text: 'Staging cluster runs on branch release-v2.', kind: 'temporary', expiresAt: Date.now() + 7 * 86_400_000 },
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

    // A. Settings -> Members -> Lead member -> Long-term memory & Per-task model routing
    await page.goto(`${relay.base}/#/settings/lead`);
    const memRow = await openLeadPart(page, 'Long-term memory');
    await expect(memRow).toContainText('Index: FTS5');
    await expect(memRow.getByLabel('Archived note retention (days)')).toHaveValue('30');
    await expect(memRow.getByLabel(/Use legacy keyword-only ranking/i)).not.toBeChecked();
    await expect(memRow.getByLabel(/Enable local vector hybrid recall/i)).not.toBeChecked();

    // Test dry-run preview button
    await memRow.getByRole('button', { name: /Preview tidy/i }).click();
    await expect(memRow).toContainText('Tidy preview (zero DB writes)');
    await captureViewports('settings-memory', async () => {
      await memRow.scrollIntoViewIfNeeded();
    });

    // Dark mode screenshot on desktop
    await page.emulateMedia({ colorScheme: 'dark' });
    await memRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    await shot(page, 'settings-memory-desktop-1280-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    // Edit retention days & save via Lead card Save
    await memRow.getByLabel('Archived note retention (days)').fill('45');
    await saveLead(page);
    const updatedMem = await relay.api<{ settings: { archiveRetentionDays: number } }>('/api/memory');
    expect(updatedMem.settings.archiveRetentionDays).toBe(45);

    // Open Per-task model routing row
    const routingRow = page.locator('#settings-lead-routing');
    await expect(routingRow).toBeVisible();
    if (!(await routingRow.evaluate((el) => (el as HTMLDetailsElement).open))) {
      await routingRow.locator(':scope > summary').click();
    }
    await expect(routingRow).toContainText('Memory tidying');
    await captureViewports('settings-lead-routing', async () => {
      await routingRow.scrollIntoViewIfNeeded();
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

    // E. Notification Inbox -> Attention Digest (check dialog opens cleanly on desktop & mobile)
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${relay.base}/#/`);
    const inboxBtn = page.getByRole('button', { name: /Notifications|通知/i }).first();
    if (await inboxBtn.isVisible()) {
      await inboxBtn.click();
      await expect(page.locator('.inbox-dialog')).toBeVisible();
      await captureViewports('inbox-attention');
    }
  });
});
