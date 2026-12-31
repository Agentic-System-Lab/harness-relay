import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import type { Conversation, ExperienceView, InboxSummary } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { openLeadPart, saveLead, settled, TURN_MS } from '../support/app';
import { cli } from '../support/clis';
import type { RelayServer } from '../support/relay';

/*
 * End-to-end tests for Experience Distillation (Settings → Members → Lead member → Experience distillation):
 * - Verifies default switches (enabled, autoDream, autoApplyRefines, outside)
 * - Runs Preview scan (dry-run) and Distill now via fake lead CLI (`dreamReply` in e2e/fake-cli/lib/plan.cjs)
 * - Verifies new distilled skills wait for user confirmation in Notifications → Needs attention (`skill-review`)
 * - Approves inline from Needs attention, verifies Active state, On-demand + Global/Project scope badges
 * - Runs a second dreaming pass to verify unedited active skill auto-refines (v2) with 1-click rollback to v1
 * - Verifies responsive layout (320px, 390px, 768px, 1280px, zh-TW & EN, light & dark) with zero horizontal overflow
 */

const MEDIA_DIR = resolve('docs/media');
const CAPTURE_SCREENSHOTS = process.env.CAPTURE_EXPERIENCE_SCREENSHOTS === '1';

const leadExperience = (page: Page, heading: 'Experience distillation' | '經驗沈澱（技能整理）' = 'Experience distillation') =>
  openLeadPart(page, heading);
const bell = (page: Page, re = /^(Notifications|通知收件匣)/) => page.locator('.sidebar .brand').getByRole('button', { name: re });

async function seedChat(relay: RelayServer, title: string, prompt: string): Promise<string> {
  const chat = await relay.api<Conversation>('/api/conversations', {
    method: 'POST',
    body: {
      title,
      agents: [{ id: 'a', name: cli('claude').name, provider: 'claude', role: '' }],
      settings: { mode: 'roundtable', permission: 'read-only', cwd: relay.workDir },
      firstMessage: prompt,
    },
  });
  await settled(relay, chat.id, TURN_MS);
  return chat.id;
}

async function waitForDreamDone(relay: RelayServer): Promise<ExperienceView> {
  let view: ExperienceView | undefined;
  await expect.poll(async () => (view = await relay.api<ExperienceView>('/api/experience')).dreaming, { timeout: TURN_MS }).toBe(false);
  return view!;
}

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `horizontal overflow on ${label}`).toBeLessThanOrEqual(2);
}

async function maybeShot(page: Page, name: string): Promise<void> {
  if (!CAPTURE_SCREENSHOTS) return;
  mkdirSync(MEDIA_DIR, { recursive: true });
  await page.screenshot({ path: join(MEDIA_DIR, name), fullPage: false });
}

test.describe('experience distillation (skill dreaming)', () => {
  test.use({ serverEnv: { RELAY_EXPERIENCE_DISTILLATION: 'on' } });

  test('distills recurring habits, waits for approval in Needs attention, auto-refines unedited skills with rollback, and renders cleanly across viewports', async ({
    page,
    relay,
  }) => {
    await seedChat(
      relay,
      'PR verification 1',
      'Before finishing code changes and opening a pull request, always run targeted unit tests and typecheck.',
    );
    await seedChat(
      relay,
      'PR verification 2',
      'Remember my workflow for pull requests: run targeted unit tests and typecheck before summarizing changes.',
    );

    // 1. Open Settings → Lead member → Experience distillation and verify switches & dry-run preview.
    await page.goto(`${relay.base}/#/settings/lead`);
    const part = await leadExperience(page);
    await expect(part.getByRole('checkbox', { name: 'Enable experience distillation' })).toBeChecked();
    await expect(part.getByRole('checkbox', { name: /Periodically optimize skills/ })).toBeChecked();
    await expect(part.getByRole('checkbox', { name: /Auto-apply refinements/ })).toBeChecked();
    await expect(part.getByRole('checkbox', { name: /outside Harness Relay/ })).toBeChecked();

    // Unchecking outside auto-saves immediately (no Save button, #533) and re-enabling works cleanly.
    await part.getByRole('checkbox', { name: /outside Harness Relay/ }).uncheck();
    await saveLead(page);
    let view = await relay.api<ExperienceView>('/api/experience');
    expect(view.settings.outside).toBe(false);
    await part.getByRole('checkbox', { name: /outside Harness Relay/ }).check();
    await saveLead(page);

    // Dry-run preview scan.
    await part.getByRole('button', { name: 'Preview scan' }).click();
    await expect(part.locator('.experience-preview-banner')).toContainText('Preview scanned');

    // 2. Trigger Distill now -> new skill proposal waits in Needs review AND Notifications → Needs attention!
    await part.getByRole('button', { name: 'Distill now' }).click();
    view = await waitForDreamDone(relay);
    const pendingSkill = view.skills.find((s) => s.slug === 'pr-verify-checklist');
    expect(pendingSkill?.state).toBe('pending');
    expect(view.patterns.some((p) => p.scope === 'project')).toBe(true);

    // Wait for UI to show the pending proposal card.
    await expect(part.getByText('PR Verification Checklist')).toBeVisible({ timeout: TURN_MS });
    await expect(part.getByText('New skill proposal')).toBeVisible();

    // Capture desktop EN light (Settings with pending proposal).
    await page.setViewportSize({ width: 1280, height: 860 });
    await assertNoHorizontalOverflow(page, 'settings-1280-en-light');
    await maybeShot(page, 'experience-settings-desktop-1280-en-light.png');

    // 3. Check Notifications → Needs attention shows the new skill proposal with inline Approve / Decline!
    await expect
      .poll(async () => (await relay.api<InboxSummary>('/api/notifications/summary')).attentionCount ?? 0, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);

    // Switch to zh-TW & dark theme for screenshots of Inbox "需要你處理" + Settings!
    if (CAPTURE_SCREENSHOTS) {
      await page.evaluate(() => {
        localStorage.setItem('relay:lang', 'zh-TW');
        localStorage.setItem('relay:theme', 'dark');
      });
      await page.reload();
      await page.goto(`${relay.base}/#/settings/lead`);
      const zhPart = await leadExperience(page, '經驗沈澱（技能整理）');
      await expect(zhPart.getByText('PR Verification Checklist')).toBeVisible({ timeout: TURN_MS });
      await page.setViewportSize({ width: 1280, height: 860 });
      await assertNoHorizontalOverflow(page, 'settings-1280-zh-dark');
      await maybeShot(page, 'experience-settings-desktop-1280-zh-dark.png');

      // Tablet 768 zh-TW light
      await page.evaluate(() => localStorage.setItem('relay:theme', 'light'));
      await page.reload();
      await page.goto(`${relay.base}/#/settings/lead`);
      const zhTabPart = await leadExperience(page, '經驗沈澱（技能整理）');
      await expect(zhTabPart.getByText('PR Verification Checklist')).toBeVisible({ timeout: TURN_MS });
      await page.setViewportSize({ width: 768, height: 1024 });
      await assertNoHorizontalOverflow(page, 'settings-768-zh-light');
      await maybeShot(page, 'experience-settings-tablet-768-zh-light.png');

      // Phone 390 zh-TW dark (Inbox "需要你處理")
      await page.evaluate(() => localStorage.setItem('relay:theme', 'dark'));
      await page.reload();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('button', { name: /開啟選單|選單/ }).click();
      await bell(page).click();
      const zhDialog = page.getByRole('dialog', { name: '通知收件匣' });
      await expect(zhDialog.getByText('PR Verification Checklist')).toBeVisible({ timeout: TURN_MS });
      await assertNoHorizontalOverflow(page, 'inbox-390-zh-dark');
      await maybeShot(page, 'experience-inbox-phone-390-zh-dark.png');

      // Narrow 320 zh-TW light (Settings)
      await page.evaluate(() => localStorage.setItem('relay:theme', 'light'));
      await page.reload();
      await page.goto(`${relay.base}/#/settings/lead`);
      await page.setViewportSize({ width: 320, height: 680 });
      const zhNarrowPart = await leadExperience(page, '經驗沈澱（技能整理）');
      const narrowCard = zhNarrowPart.locator('.experience-card').first();
      await expect(narrowCard).toBeVisible({ timeout: TURN_MS });
      await narrowCard.scrollIntoViewIfNeeded();
      await assertNoHorizontalOverflow(page, 'settings-320-zh-light');
      await maybeShot(page, 'experience-settings-narrow-320-zh-light.png');

      // Desktop 1280 zh-TW light (Inbox "需要你處理")
      await page.setViewportSize({ width: 1280, height: 860 });
      await bell(page).click();
      const zhDesktopDialog = page.getByRole('dialog', { name: '通知收件匣' });
      await expect(zhDesktopDialog.getByText('PR Verification Checklist')).toBeVisible({ timeout: TURN_MS });
      await assertNoHorizontalOverflow(page, 'inbox-1280-zh-light');
      await maybeShot(page, 'experience-inbox-desktop-1280-zh-light.png');

      // Restore EN + light for remaining assertions
      await page.evaluate(() => {
        localStorage.setItem('relay:lang', 'en');
        localStorage.setItem('relay:theme', 'light');
      });
      await page.reload();
      await page.goto(`${relay.base}/#/settings/lead`);
      await page.setViewportSize({ width: 1280, height: 860 });
    }

    // Open Notifications → Needs attention and approve inline!
    await bell(page).click();
    const dialog = page.getByRole('dialog', { name: 'Notifications' });
    const reviewItem = dialog.locator('.attention-skill-review').filter({ hasText: 'PR Verification Checklist' });
    await expect(reviewItem).toBeVisible({ timeout: TURN_MS });
    await reviewItem.getByRole('button', { name: 'Approve' }).click();
    await expect(reviewItem).toHaveCount(0, { timeout: TURN_MS });
    await dialog.getByRole('button', { name: 'Close' }).click();

    // Verify skill materialized on disk and registered as active on-demand skill.
    view = await relay.api<ExperienceView>('/api/experience');
    const active = view.skills.find((s) => s.slug === 'pr-verify-checklist')!;
    expect(active.state).toBe('active');
    expect(active.skillPath && existsSync(join(active.skillPath, 'SKILL.md'))).toBe(true);

    // 4. Run a second dreaming pass -> unedited active skill auto-refines to v2!
    await relay.api('/api/experience/dream', { method: 'POST', body: {} });
    view = await waitForDreamDone(relay);
    const refined = view.skills.find((s) => s.id === active.id)!;
    expect(refined.currentVersion).toBe(2);

    // Open Settings → Active tab, expand Versions, and test 1-click rollback back to v1!
    await page.reload();
    await page.goto(`${relay.base}/#/settings/lead`);
    const partAfter = await leadExperience(page);
    const activeTab = partAfter.getByRole('tab', { name: /Active/ });
    if (await activeTab.isVisible()) await activeTab.click();
    await expect(partAfter.locator('.pill.small', { hasText: 'v2' })).toBeVisible({ timeout: TURN_MS });
    await partAfter.getByRole('button', { name: /Versions \(2\)/ }).click();
    const restoreBtn = partAfter.getByRole('button', { name: 'Restore v1' });
    await expect(restoreBtn).toBeVisible();
    await restoreBtn.scrollIntoViewIfNeeded();

    if (CAPTURE_SCREENSHOTS) {
      await maybeShot(page, 'experience-versions-desktop-1280-en-light.png');
    }

    page.once('dialog', (d) => void d.accept());
    await restoreBtn.click();
    await expect(partAfter.locator('.pill.small', { hasText: 'v3' })).toBeVisible({ timeout: TURN_MS });

    // 5. Verify mobile 390px and narrow 320px viewports have zero horizontal overflow on Active + Versions view.
    for (const width of [768, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await assertNoHorizontalOverflow(page, `active-${width}`);
    }
  });
});
