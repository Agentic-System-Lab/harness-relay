import { expect, test } from '../fixtures';

test('Action guard CRUD, activity log, and Inbound channels flow work end-to-end without overflow across viewports', async ({
  page,
  relay,
}) => {
  // 1. Action guard inside Settings → Tools → Tool library (#/settings/tools/guard)
  await page.goto(`${relay.base}/#/settings/tools/guard`);
  const guardDetails = page.locator('#settings-tools-guard');
  await expect(guardDetails).toBeVisible();
  await expect(guardDetails).toHaveAttribute('open', '');

  // Quick-add preset button
  await guardDetails.getByRole('button', { name: '+ *refund*' }).click();
  await expect(guardDetails.locator('.ops-list-item')).toHaveCount(1);
  await expect(guardDetails.getByRole('button', { name: '*refund* ✓' })).toBeDisabled();

  // Add custom rule
  await guardDetails.getByPlaceholder('e.g. *refund*, *deploy*, *mail*send*').fill('*browser_click*');
  await guardDetails.getByPlaceholder('e.g. Require approval before refunds').fill('Confirm clicks');
  await guardDetails.getByRole('button', { name: 'Add guard rule' }).click();
  await expect(guardDetails.locator('.ops-list-item')).toHaveCount(2);

  // Toggle and inspect Recent activity log
  await guardDetails.locator('.ops-list-item').first().getByRole('button', { name: 'Disable' }).click();
  await expect(guardDetails.locator('.ops-list-item').first().getByRole('button', { name: 'Enable' })).toBeVisible();
  await guardDetails.locator('.ops-audit-details summary').click();
  await expect(guardDetails.locator('.ops-audit-item').first()).toBeVisible();

  // Check zero horizontal overflow on Action Guard across widths
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow at ${width}px on #/settings/tools/guard`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // 2. Inbound channels inside Settings → Advanced (#/settings/channels)
  await page.goto(`${relay.base}/#/settings/channels`);
  const channelsCard = page.locator('#settings-channels');
  await expect(channelsCard).toBeVisible();
  await expect(channelsCard.locator('.ops-tunnel-box')).toBeVisible();

  await channelsCard.getByPlaceholder('e.g. Customer support form').fill('Stripe Billing');
  await channelsCard.getByLabel('Source type').selectOption('payment');
  await channelsCard.getByPlaceholder('Stored in OS credential store; verifies HMAC signatures').fill('whsec_e2e_test_secret');
  await channelsCard.getByRole('button', { name: 'Create channel' }).click();

  // One-time Bearer token reveal box + HMAC badge
  const tokenBox = channelsCard.locator('.ops-token-box');
  await expect(tokenBox).toBeVisible();
  await expect(tokenBox).toContainText('hrc_');
  await expect(channelsCard.locator('.ops-list-item').first()).toContainText('HMAC');

  // Send test event and verify chat link appears
  await channelsCard.locator('.ops-list-item').first().getByRole('button', { name: 'Send test event' }).click();
  await expect(channelsCard.getByRole('link', { name: 'Open chat' })).toBeVisible();

  // 3. Responsive layout verification (zero horizontal overflow at 320px, 390px, 768px, 1280px)
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow at ${width}px on #/settings/channels`).toBeLessThanOrEqual(1);
  }

  // 4. Bell Inbox opens cleanly
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${relay.base}/#/`);
  await page.locator('button.inbox-button').first().click();
  await expect(page.locator('.inbox-dialog')).toBeVisible();
});
