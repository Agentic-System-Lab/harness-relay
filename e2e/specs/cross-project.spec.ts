import type { ConversationGroup, ProjectLedgerEntry } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { TURN_MS } from '../support/app';

test.describe('Cross-project links, shared ledger, Lead-to-Lead relays, and global map', () => {
  test('links two projects, shares a ledger entry externally, exchanges notices/questions, and stays overflow-free across desktop, tablet, and narrow mobile viewports', async ({
    page,
    relay,
  }) => {
    const apiProject = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Auth API' } });
    await relay.api(`/api/groups/${apiProject.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Deliver v2 OAuth token service' },
    });
    const webProject = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Web App' } });
    await relay.api(`/api/groups/${webProject.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Integrate v2 OAuth token service in frontend' },
    });

    // Add a ledger entry on Auth API and mark it shared externally.
    const { entry } = await relay.api<{ entry: ProjectLedgerEntry }>(`/api/groups/${apiProject.id}/task/ledger`, {
      body: { category: 'decision', text: 'Access tokens expire in 15 minutes and include kid header', shared: true },
    });
    expect(entry.shared).toBe(true);

    // Open Web App project board and link it to Auth API via the UI.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${relay.base}/#/task/${webProject.id}`);

    const xpSection = page.locator('.xp-section');
    await expect(xpSection).toBeVisible();

    await xpSection.getByRole('button', { name: 'Link project' }).click();
    await xpSection.locator('.xp-link-form select').first().selectOption(apiProject.id);
    await xpSection.locator('.xp-link-form input[type="text"]').fill('Consumes /v2/token');
    await xpSection.locator('.xp-link-form button[type="submit"]').click();

    // Linked project card shows Auth API and its externally shared ledger entry.
    const linkCard = xpSection.locator('.xp-link-card').filter({ hasText: 'Auth API' });
    await expect(linkCard).toBeVisible();
    await expect(linkCard).toContainText('Consumes /v2/token');
    await expect(linkCard).toContainText('Access tokens expire in 15 minutes');

    // Send a one-way notice from Web App Lead to Auth API Lead.
    const relayForm = xpSection.locator('.xp-relay-composer');
    await relayForm.locator('select').nth(1).selectOption('notice');
    await relayForm.locator('textarea').fill('Web App switched to /v2/token endpoint.');
    await relayForm.locator('button[type="submit"]').click();

    await expect(xpSection.locator('.xp-relay-item').filter({ hasText: 'Web App switched to /v2/token endpoint.' })).toBeVisible({
      timeout: TURN_MS,
    });

    // Open the global Cross-project map via the sidebar / section link.
    await xpSection.getByRole('link', { name: 'Cross-project map' }).click();
    await expect(page).toHaveURL(/#\/projects\/map$/);
    await expect(page.locator('.xp-map-node').filter({ hasText: 'Auth API' })).toBeVisible();
    await expect(page.locator('.xp-map-node').filter({ hasText: 'Web App' })).toBeVisible();
    await expect(page.locator('.xp-relay-item').filter({ hasText: 'Web App switched to /v2/token endpoint.' })).toBeVisible();

    // Send a manual notice directly from the Global Cross-Project Map composer.
    const mapComposer = page.locator('.xp-map-page .xp-relay-composer');
    await expect(mapComposer).toBeVisible();
    await mapComposer.locator('select').nth(2).selectOption('notice');
    await mapComposer.locator('textarea').fill('Coordinated release window confirmed from global map.');
    await mapComposer.locator('button[type="submit"]').click();
    await expect(page.locator('.xp-relay-item').filter({ hasText: 'Coordinated release window confirmed from global map.' })).toBeVisible({
      timeout: TURN_MS,
    });

    // Toggle Linked filter on the map and verify both linked projects stay visible.
    await page.locator('.xp-map-header .segmented button').nth(1).click();
    await expect(page.locator('.xp-map-node')).toHaveCount(2);

    // Check responsive zero horizontal overflow across desktop, tablet (820px), mobile (390px), and mini-mobile (320px).
    for (const vp of [
      { width: 1280, height: 900 },
      { width: 820, height: 1024 },
      { width: 390, height: 844 },
      { width: 320, height: 680 },
    ]) {
      await page.setViewportSize(vp);
      const mapOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(mapOverflow, `map horizontal overflow at ${vp.width}px`).toBeLessThanOrEqual(0);
    }

    // At 820px tablet width, the map heading must clear the floating sidebar menu button.
    await page.setViewportSize({ width: 820, height: 1024 });
    const headerClearsMenu = await page.evaluate(() => {
      const h1 = document.querySelector('.xp-map-header h1');
      const btn = document.querySelector('.mobile-menu-btn');
      if (!h1 || !btn) return true;
      const hb = h1.getBoundingClientRect();
      const bb = btn.getBoundingClientRect();
      if (bb.width === 0 || bb.height === 0) return true;
      return hb.top >= bb.bottom - 1 || hb.left >= bb.right - 1;
    });
    expect(headerClearsMenu).toBe(true);

    // Also verify Project Board zero horizontal overflow at 390px and 320px.
    await page.goto(`${relay.base}/#/task/${webProject.id}`);
    await expect(page.locator('.xp-section')).toBeVisible();
    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 680 },
    ]) {
      await page.setViewportSize(vp);
      const boardOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(boardOverflow, `board horizontal overflow at ${vp.width}px`).toBeLessThanOrEqual(0);
    }
  });
});
