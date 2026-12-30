import type { Page } from '@playwright/test';
import type { ConnectorsView } from '../../src/shared/types';
import { expect, test } from '../fixtures';

async function openApp(page: Page, name: 'Mail' | 'Calendar' | 'Google Drive') {
  const row = page.locator('.common-apps').getByRole('listitem', { name, exact: true });
  const details = row.locator(':scope > details');
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await details.locator(':scope > summary').click();
  return row;
}

async function openSignInSettings(page: Page) {
  const panel = page.locator('details#oauth-client-settings');
  if (!(await panel.evaluate((el) => (el as HTMLDetailsElement).open))) await panel.locator(':scope > summary').click();
  return panel;
}

test('Gmail quick-connect saves an App Password mailbox without OAuth setup and shows hosted connectors first', async ({ page, relay }) => {
  await page.goto(`${relay.base}/#/settings/apps`);
  const mail = await openApp(page, 'Mail');
  await mail.getByRole('button', { name: 'Gmail', exact: true }).click();

  const appPwForm = mail.getByRole('form', {
    name: 'Quick direct connect: Gmail App Password (30 seconds, no 7-day expiry)',
  });
  await expect(appPwForm).toBeVisible();
  await expect(appPwForm.locator('a[href="https://myaccount.google.com/apppasswords"]')).toBeVisible();
  // Hosted quick-connect panel is rendered above Advanced direct OAuth.
  await expect(mail.locator('.hosted-connections')).toBeVisible();
  await expect(mail.getByRole('heading', { name: 'Advanced direct connect (OAuth 2.0)' })).toBeVisible();

  await appPwForm.getByLabel('Email address').fill('alex.demo@gmail.com');
  await appPwForm.getByLabel('Google App Password').fill('abcd efgh ijkl mnop');
  await appPwForm.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(mail.getByText('alex.demo@gmail.com', { exact: true })).toBeVisible();
  const saved = await relay.api<ConnectorsView>('/api/connectors');
  expect(saved.mail).toHaveLength(1);
  expect(saved.mail[0]).toMatchObject({
    address: 'alex.demo@gmail.com',
    imap: { host: 'imap.gmail.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' },
  });
  expect(saved.mail[0].password).toBeTruthy();
  expect(saved.mail[0].password).not.toContain('abcd');
});

test('Google Calendar saves a read-only private .ics feed with masked URL and badge without OAuth setup', async ({ page, relay }) => {
  await page.goto(`${relay.base}/#/settings/apps`);
  const calendar = await openApp(page, 'Calendar');
  await calendar.getByRole('button', { name: 'Google Calendar', exact: true }).click();

  await expect(calendar.locator('.hosted-connections')).toBeVisible();
  const icsForm = calendar.getByRole('form', {
    name: 'Read-only subscription link (iCal .ics, no OAuth setup)',
  });
  await expect(icsForm).toBeVisible();

  const rawSecretUrl =
    'https://calendar.google.com/calendar/ical/team%40example.com/private-deadbeef9876543210abcdef/basic.ics?key=supersecret';
  await icsForm.getByLabel('Calendar name').fill('Team Milestones');
  await icsForm.getByLabel('Private iCal (.ics) URL').fill(rawSecretUrl);
  await icsForm.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(calendar.getByText('Team Milestones')).toBeVisible();
  await expect(calendar.locator('.badge-readonly')).toHaveText('Read-only (.ics)');
  // Raw private token and query secret must never appear in the DOM or API view.
  await expect(calendar).not.toContainText('deadbeef9876543210abcdef');
  await expect(calendar).not.toContainText('supersecret');

  const saved = await relay.api<ConnectorsView>('/api/connectors');
  expect(saved.calendar).toHaveLength(1);
  expect(saved.calendar[0].kind).toBe('ics');
  expect(saved.calendar[0].url).toContain('https://calendar.google.com/');
  expect(saved.calendar[0].url).not.toContain('deadbeef9876543210abcdef');
  expect(saved.calendar[0].url).not.toContain('supersecret');

  // Editing and renaming a saved .ics calendar through the UI preserves its masked URL and kind cleanly.
  const maskedUrl = saved.calendar[0].url;
  await calendar.getByRole('button', { name: 'Edit', exact: true }).click();
  const editIcsForm = calendar.getByRole('form', {
    name: 'Read-only subscription link (iCal .ics, no OAuth setup)',
  });
  await editIcsForm.getByLabel('Calendar name').fill('Team Milestones Renamed');
  await editIcsForm.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(calendar.getByText('Team Milestones Renamed')).toBeVisible();
  const afterRename = await relay.api<ConnectorsView>('/api/connectors');
  expect(afterRename.calendar).toHaveLength(1);
  expect(afterRename.calendar[0].name).toBe('Team Milestones Renamed');
  expect(afterRename.calendar[0].kind).toBe('ics');
  expect(afterRename.calendar[0].url).toBe(maskedUrl);

  // Switching under Other (CalDAV) toggles cleanly to the .ics form as well.
  await calendar.getByRole('button', { name: 'Other (CalDAV)', exact: true }).click();
  await calendar.getByRole('button', { name: 'Use a read-only .ics subscription link instead' }).click();
  await expect(calendar.getByRole('form', { name: 'Read-only subscription link (iCal .ics, no OAuth setup)' })).toBeVisible();
});

test('Outlook and Google Drive surface zero-OAuth quick-connect options above direct OAuth', async ({ page, relay }) => {
  await page.goto(`${relay.base}/#/settings/apps`);

  const mail = await openApp(page, 'Mail');
  await mail.getByRole('button', { name: 'Outlook', exact: true }).click();
  await expect(mail.locator('.hosted-connections')).toBeVisible();
  await expect(mail.locator('.outlook-ps-setup')).toBeVisible();
  await expect(mail.getByRole('heading', { name: 'Advanced direct connect (OAuth 2.0)' })).toBeVisible();

  const calendar = await openApp(page, 'Calendar');
  await calendar.getByRole('button', { name: 'Outlook', exact: true }).click();
  await expect(calendar.locator('.hosted-connections')).toBeVisible();
  await expect(calendar.locator('.outlook-ps-setup')).toBeVisible();

  const drive = await openApp(page, 'Google Drive');
  await expect(drive.locator('.hosted-connections')).toBeVisible();
  await expect(drive.getByRole('heading', { name: 'Advanced direct connect (OAuth 2.0)' })).toBeVisible();
});

test('Google Sign-in settings provides Personal Mode shortcut and local client_secret.json import validation', async ({ page, relay }) => {
  await page.goto(`${relay.base}/#/settings/apps`);
  const settingsPanel = await openSignInSettings(page);
  await settingsPanel.getByRole('button', { name: 'Google sign-in settings', exact: true }).click();

  const form = settingsPanel.getByRole('form', { name: 'Google sign-in settings' });
  await expect(form).toBeVisible();
  const personalLink = form.locator('a[href*="console.cloud.google.com/auth/overview/personal"]');
  await expect(personalLink).toBeVisible();

  const fileInput = form.locator('input[type="file"]');

  // 1. Web-type JSON is rejected with a clear alert and leaves inputs untouched.
  await fileInput.setInputFiles({
    name: 'web_client.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        web: { client_id: 'web-id.apps.googleusercontent.com', client_secret: 'GOCSPX-web-secret' },
      }),
    ),
  });
  await expect(form.getByRole('alert')).toContainText('Desktop');
  await expect(form.getByLabel('Client ID')).toHaveValue('');

  // 2. Valid Desktop (installed) JSON auto-fills Client ID and Client secret locally and saves cleanly.
  await fileInput.setInputFiles({
    name: 'client_secret_desktop.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        installed: {
          client_id: '987654321-demo.apps.googleusercontent.com',
          client_secret: 'GOCSPX-desktop-demo-secret',
          redirect_uris: ['http://localhost'],
        },
      }),
    ),
  });
  await expect(form.getByRole('status')).toContainText('Filled Client ID and Client secret');
  await expect(form.getByLabel('Client ID')).toHaveValue('987654321-demo.apps.googleusercontent.com');
  await expect(form.getByLabel('Client secret')).toHaveValue('GOCSPX-desktop-demo-secret');

  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settingsPanel.getByRole('group', { name: 'Google', exact: true })).toContainText('Configured');
});

test('simplified auth UI stays overflow-free across desktop, tablet, mobile, and narrow mobile in light and dark themes', async ({
  page,
  relay,
}) => {
  await page.goto(`${relay.base}/#/settings/apps`);
  const mail = await openApp(page, 'Mail');
  await mail.getByRole('button', { name: 'Gmail', exact: true }).click();
  const settingsPanel = await openSignInSettings(page);
  await settingsPanel.getByRole('button', { name: 'Google sign-in settings', exact: true }).click();

  const viewports = [
    { width: 1280, height: 800 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
    { width: 320, height: 568 },
  ];

  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    for (const vp of viewports) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${theme} @ ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
    }
  }
});
