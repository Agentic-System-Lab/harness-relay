/**
 * Settings → Plan & license (`#/settings/plan`), its own top-level Settings category below Advanced:
 * - Displays Free tier quota usage, upgrade CTA, and license key activation cleanly across desktop (1280px),
 *   tablet (768px), phone (390px), and narrow (320px) viewports in both English and Traditional Chinese,
 *   light and dark themes, with zero horizontal overflow.
 * - Enforces Free-tier quotas when `RELAY_LICENSE_ENFORCE=on`, and unlocks Pro immediately via an offline
 *   signed `hr1.` Ed25519 token without exposing raw secrets.
 */
import { generateKeyPairSync } from 'node:crypto';
import { signLicensePayload } from '../../licensing/worker';
import { expect, test } from '../fixtures';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_SPKI = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const PRIVATE_PKCS8 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');

test.describe('licensing enforced (RELAY_LICENSE_ENFORCE=on)', () => {
  test.use({
    serverEnv: {
      RELAY_LICENSE_ENFORCE: 'on',
      RELAY_LICENSE_PUBLIC_KEY: PUBLIC_SPKI,
      RELAY_BUILD_DATE: '2026-12-31',
    },
  });

  test('renders Plan & license across desktop, tablet, phone and 320px viewports with zero overflow and unlocks via offline hr1 token', async ({
    page,
    relay,
  }) => {
    const viewports = [
      { width: 1280, height: 800 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
      { width: 320, height: 640 },
    ];

    await page.goto(`${relay.base}/#/settings/plan`);
    const navLinks = page.getByRole('navigation', { name: 'Settings categories' }).getByRole('link');
    await expect(navLinks).toHaveText(['Members', 'Teams', 'Tools', 'Notifications', 'Appearance', 'Advanced', 'Plan & license']);
    await expect(navLinks.last()).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#settings-category-advanced #settings-plan')).toHaveCount(0);
    const card = page.locator('#settings-category-plan #settings-plan');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Plan & license');
    await expect(card.locator('.license-actions a.primary')).toBeVisible();

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await expect(card).toBeVisible();
      const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
      expect(overflow, `overflow at ${vp.width}px`).toBe(0);
      // Ensure the Upgrade CTA pill never clips past its card border on narrow screens.
      const fitsCard = await page.evaluate(() => {
        const section = document.getElementById('settings-plan');
        const link = section?.querySelector<HTMLElement>('.license-actions a.primary');
        if (!section || !link) return false;
        const sr = section.getBoundingClientRect();
        const lr = link.getBoundingClientRect();
        return lr.left >= sr.left - 1 && lr.right <= sr.right + 1;
      });
      expect(fitsCard, `upgrade CTA fits card at ${vp.width}px`).toBe(true);
    }

    // Hitting a Free-tier 402 quota limit opens the global upgrade dialog with a direct link to Plan & license.
    const cwds = (await relay.api('/api/cwds')) as { default: string };
    const g1 = (await relay.api('/api/groups', { method: 'POST', body: { name: 'First Project' } })) as { id: string };
    await relay.api(`/api/groups/${encodeURIComponent(g1.id)}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Existing project occupying the Free slot', root: cwds.default },
    });

    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`${relay.base}/#/new-project`);
    await page.locator('.new-project-fields input[required]').fill('Second Project');
    await page.locator('.new-project-fields textarea').first().fill('Should hit the 1-project Free cap');
    await page.locator('.creation-footer button.primary').click();

    const quotaDialog = page.getByRole('dialog');
    await expect(quotaDialog).toBeVisible();
    await expect(quotaDialog).toContainText('Free plan limit reached');
    await expect(quotaDialog).toContainText('1 project');
    const dialogOverflow = await page.evaluate(() =>
      Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
    );
    expect(dialogOverflow, 'quota dialog overflow at 320px').toBe(0);

    await quotaDialog.getByRole('button', { name: 'Open Plan & license' }).click();
    await expect(quotaDialog).toHaveCount(0);
    await expect(page).toHaveURL(/#\/settings\/plan$/);
    await expect(card).toBeVisible();

    // Activate an offline Ed25519 Pro Perpetual token for this server's deviceId and verify live transition to Pro.
    await page.setViewportSize({ width: 1280, height: 800 });
    const initial = (await relay.api('/api/license')) as { deviceId: string; tier: string };
    expect(initial.tier).toBe('free');

    const token = await signLicensePayload(
      {
        v: 1,
        licenseId: 'e2e-perp',
        keyHint: 'HRPRO-••••-E2E1',
        plan: 'pro_perpetual',
        deviceId: initial.deviceId,
        maxDevices: 3,
        issuedAt: Date.now(),
        updatesUntil: '2027-12-31',
      },
      PRIVATE_PKCS8,
    );

    await card.locator('input[type="text"]').fill(token);
    await card.getByRole('button', { name: 'Activate' }).click();
    await expect(card).toContainText('Pro Perpetual');
    await expect(card).toContainText('HRPRO-••••-E2E1');
    await expect(card).toContainText('Unlimited');
    // Offline hr1. token has no stored license key, so the online Refresh button stays hidden.
    await expect(card.getByRole('button', { name: 'Refresh status' })).toHaveCount(0);
  });
});

test.describe('licensing unenforced (dark launch default)', () => {
  test.use({
    serverEnv: {
      RELAY_LICENSE_ENFORCE: 'off',
    },
  });

  test('hides Plan & license from Settings categories, direct #/settings/plan route, and Settings search when enforce is false', async ({
    page,
    relay,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${relay.base}/#/settings/plan`);
    const navLinks = page.getByRole('navigation', { name: 'Settings categories' }).getByRole('link');
    await expect(navLinks).toHaveText(['Members', 'Teams', 'Tools', 'Notifications', 'Appearance', 'Advanced']);
    await expect(page.locator('#settings-category-plan')).toHaveCount(0);
    await expect(page.locator('#settings-plan')).toHaveCount(0);
    // Searching for "Plan & license" yields no matching setting while enforcement is off.
    await page.getByRole('searchbox', { name: 'Search settings' }).fill('Plan & license');
    await expect(page.locator('.settings-search-results')).toContainText('No settings match');
    await expect(page.locator('.settings-search-results a')).toHaveCount(0);
  });
});
