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

  // 2. Inbound channels inside Settings → Advanced (#/settings/channels)
  await page.goto(`${relay.base}/#/settings/channels`);
  const channelsCard = page.locator('#settings-channels');
  await expect(channelsCard).toBeVisible();
  await channelsCard.getByPlaceholder('e.g. Customer support form').fill('Stripe Billing');
  await channelsCard.getByLabel('Source type').selectOption('payment');
  await channelsCard.getByRole('button', { name: 'Create channel' }).click();

  // One-time Bearer token reveal box
  const tokenBox = channelsCard.locator('.ops-token-box');
  await expect(tokenBox).toBeVisible();
  await expect(tokenBox).toContainText('hrc_');

  // Send test event and verify chat link appears
  await channelsCard.locator('.ops-list-item').first().getByRole('button', { name: 'Send test event' }).click();
  await expect(channelsCard.getByRole('link', { name: 'Open chat' })).toBeVisible();

  // 3. Responsive layout verification (zero horizontal overflow at 320px, 390px, 768px, 1280px)
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow at ${width}px on #/settings/channels`).toBeLessThanOrEqual(1);
  }
});
