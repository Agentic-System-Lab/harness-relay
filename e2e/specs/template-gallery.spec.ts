import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Locator } from '@playwright/test';
import { test as base, expect } from '../fixtures';
import { openMoreSettings, openNewChat } from '../support/app';

/** A member in a template shown read-only, by its name (others' positions may @mention it). */
const member = (box: Locator, name: string) =>
  box.locator('.template-view-member').filter({ has: box.page().getByText(`@${name}`, { exact: true }) });

const ID = 'abcdefghijk2';

const TEMPLATE = {
  format: 'harness-relay/template',
  version: 1,
  name: 'Spec and build',
  description: 'Claude writes the spec, Codex builds it.',
  lang: 'en',
  settings: { mode: 'relay', rounds: 1, maxHops: 6 },
  agents: [
    { name: 'Spec', provider: 'claude', role: 'Write a short spec, then hand it to @Builder.' },
    { name: 'Builder', provider: 'codex', role: 'Build what @Spec wrote.' },
  ],
};

interface Sent {
  key: string;
  author: string;
  template: { name: string };
  state: { published: boolean; pending: boolean; rejected?: string };
}

interface Gallery {
  url: string;
  /** Templates sent to it, by id: what came, its key, and where it stands (the test changes that as a reviewer would). */
  sent: Map<string, Sent>;
}

/**
 * A template gallery of the test's own on 127.0.0.1, answering as the gallery's Worker does (the
 * gallery repository's src/api.mjs): one published template, and those sent to it. The server is
 * pointed at it.
 */
const test = base.extend<{ gallery: Gallery }>({
  gallery: async ({}, use) => {
    const sent = new Map<string, Sent>();
    const server: Server = createServer((req, res) => {
      const send = (status: number, body?: unknown) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(body === undefined ? '' : JSON.stringify(body));
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const path = (req.url ?? '').replace(/^\/g\//, '');
        const body = raw ? JSON.parse(raw) : undefined;
        const key = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
        if (path === 'api/templates' && req.method === 'GET') {
          return send(200, {
            format: 'harness-relay/gallery',
            version: 1,
            templates: [
              {
                id: ID,
                name: TEMPLATE.name,
                description: TEMPLATE.description,
                author: 'Someone',
                lang: 'en',
                publishedAt: '2026-11-01T00:00:00Z',
                mode: 'relay',
                agents: TEMPLATE.agents.map(({ name, provider }) => ({ name, provider })),
              },
            ],
          });
        }
        if (path === `api/templates/${ID}` && req.method === 'GET')
          return send(200, { ...TEMPLATE, id: ID, author: 'Someone', publishedAt: '2026-11-01T00:00:00Z' });
        if (path === 'api/templates' && req.method === 'POST') {
          const id = `sent${sent.size + 1}`.padEnd(12, 'x');
          sent.set(id, {
            key: `key-of-${id}-${'k'.repeat(30)}`,
            author: body.author,
            template: body.template,
            state: { published: false, pending: true },
          });
          return send(201, { id, editKey: sent.get(id)!.key, state: { published: false, pending: true } });
        }
        const m = /^api\/templates\/([a-z0-9]+)(\/state)?$/.exec(path);
        const mine = m ? sent.get(m[1]!) : undefined;
        if (!mine) return send(404, { error: 'not-found' });
        if (key !== mine.key) return send(401, { error: 'unauthorized' });
        if (m![2]) return send(200, { id: m![1], state: mine.state });
        if (req.method === 'PUT') {
          Object.assign(mine, { author: body.author, template: body.template, state: { ...mine.state, pending: true } });
          return send(200, { id: m![1], state: mine.state });
        }
        if (req.method === 'DELETE') {
          sent.delete(m![1]!);
          return send(200, { ok: true });
        }
        send(404, { error: 'not-found' });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await use({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/g/`, sent });
    } finally {
      server.close();
    }
  },
  serverEnv: async ({ gallery }, use) => {
    await use({ RELAY_TEMPLATE_GALLERY_URL: gallery.url });
  },
});

/** Opens Load a template on the New chat page, picks the gallery's template, and adds it to the user's own. */
async function loadFromGallery(page: import('@playwright/test').Page): Promise<void> {
  await openNewChat(page);
  await openMoreSettings(page);
  await page.locator('.template-library > summary').click();
  await page.locator('.preset-card', { hasText: 'Load a template' }).locator('.preset-main').click();
  const dialog = page.getByRole('dialog', { name: 'Load a template' });
  await dialog.locator('.preset-card', { hasText: 'Spec and build' }).locator('.preset-main').click();
  await dialog.getByRole('button', { name: 'Add to my templates' }).click();
  await expect(dialog).toBeHidden();
}

test.describe('the template gallery', () => {
  test('a template from the gallery is read in full, then added as a copy of the user’s own', async ({ page, gallery }) => {
    await openNewChat(page);
    await openMoreSettings(page);
    await page.locator('.template-library > summary').click();
    await page.locator('.preset-card', { hasText: 'Load a template' }).locator('.preset-main').click();
    const dialog = page.getByRole('dialog', { name: 'Load a template' });
    await expect(dialog.getByRole('link', { name: /Open the template gallery/ })).toHaveAttribute('href', gallery.url);
    const card = dialog.locator('.preset-card', { hasText: 'Spec and build' });
    await expect(card).toContainText('Someone');

    // Searching: by a member's name, and something no template has.
    await dialog.getByRole('searchbox').fill('@builder');
    await expect(card).toBeVisible();
    await dialog.getByRole('searchbox').fill('grok');
    await expect(dialog).toContainText('No template matches.');
    await dialog.getByRole('searchbox').fill('');

    await card.locator('.preset-main').click();
    await expect(dialog.locator('.template-view h3')).toHaveText('Spec and build');
    await expect(member(dialog, 'Spec')).toContainText('Write a short spec, then hand it to @Builder.');
    await expect(dialog.locator('.template-warning')).toContainText('become instructions to the agents');
    await expect(dialog.getByRole('link', { name: 'See the original ↗' })).toHaveAttribute('href', `${gallery.url}t/?id=${ID}`);
    await dialog.getByRole('button', { name: 'Add to my templates' }).click();
    await expect(dialog).toBeHidden();

    const added = page.locator('.preset-card', { hasText: 'Spec and build' });
    await expect(added).toContainText('By Someone');
    await added.locator('.preset-main').click();
    const editor = page.getByRole('dialog', { name: 'Edit the template "Spec and build"' });
    await expect(editor).toContainText('Loaded from the template gallery, made by Someone.');
    await expect(editor).toContainText('@Builder');
  });

  test('a link from the gallery’s website opens its template to load', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/template/${ID}`);
    const dialog = page.getByRole('dialog', { name: 'Load a template' });
    await expect(dialog.locator('.template-view h3')).toHaveText('Spec and build');
    // Closing it leaves the page's address as a plain new chat.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/#\/new$/);
  });

  test('a template file is loaded, and a template of one’s own is shared as one', async ({ page }) => {
    await openNewChat(page);
    await openMoreSettings(page);
    await page.locator('.template-library > summary').click();
    await page.locator('.preset-card', { hasText: 'Load a template' }).locator('.preset-main').click();
    const dialog = page.getByRole('dialog', { name: 'Load a template' });
    await dialog.getByTestId('template-file').setInputFiles({
      name: 'team.relay-template.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...TEMPLATE, name: 'From a file' })),
    });
    await expect(dialog).toContainText('Template file team.relay-template.json');
    await dialog.getByRole('button', { name: 'Add to my templates' }).click();
    const added = page.locator('.preset-card', { hasText: 'From a file' });
    await expect(added).toContainText('Loaded');

    // Its file again, as Share… downloads it.
    await added.locator('.preset-main').click();
    await page.getByRole('button', { name: 'Share…' }).click();
    const share = page.getByRole('dialog', { name: 'Share the template "From a file"' });
    const [download] = await Promise.all([page.waitForEvent('download'), share.getByRole('button', { name: 'Download' }).click()]);
    expect(download.suggestedFilename()).toBe('From a file.relay-template.json');
    expect(JSON.parse(readFileSync(await download.path(), 'utf8'))).toEqual({ ...TEMPLATE, name: 'From a file' });

    // Closing the share dialog leaves the editor open.
    await share.getByRole('button', { name: 'Close' }).click();
    await expect(share).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Edit the template "From a file"' })).toBeVisible();
  });

  test('a template is published without an account, followed through review, updated and taken down', async ({ page, gallery }) => {
    await loadFromGallery(page);
    await page.locator('.preset-card', { hasText: 'Spec and build' }).locator('.preset-main').click();
    const editor = page.getByRole('dialog', { name: 'Edit the template "Spec and build"' });
    // Unsaved changes are saved before sharing.
    await editor.locator('input[value="Spec and build"]').fill('Spec and build, mine');
    await expect(editor.getByRole('button', { name: 'Share…' })).toBeDisabled();
    await editor.locator('input[value="Spec and build, mine"]').fill('Spec and build');
    await editor.getByRole('button', { name: 'Share…' }).click();

    const share = page.getByRole('dialog', { name: 'Share the template "Spec and build"' });
    await share.getByText('What is shared').click();
    await expect(member(share, 'Builder')).toContainText('Build what @Spec wrote.');
    const publish = share.getByRole('button', { name: 'Publish' });
    await expect(publish).toBeDisabled();
    await share.getByLabel('Author name (shown publicly)').fill('  Mei   Lin ');
    await publish.click();
    await expect(share.getByRole('status').first()).toHaveText('In review: it is published once accepted.');
    const [id, there] = [...gallery.sent.entries()][0]!;
    expect(there.author).toBe('Mei Lin');
    expect(there.template.name).toBe('Spec and build');

    // Accepted by a reviewer: opened again, it says so, with its page.
    there.state = { published: true, pending: false };
    await share.getByRole('button', { name: 'Close' }).click();
    await editor.getByRole('button', { name: 'Share…' }).click();
    await expect(share.getByRole('status').first()).toContainText('Published.');
    await expect(share.getByRole('link', { name: 'See it in the template gallery ↗' })).toHaveAttribute(
      'href',
      `${gallery.url}t/?id=${id}`,
    );
    // The name is remembered.
    await expect(share.getByLabel('Author name (shown publicly)')).toHaveValue('Mei Lin');

    await share.getByRole('button', { name: 'Send update' }).click();
    await expect(share.getByRole('status').first()).toContainText('Published; an update is in review.');

    page.once('dialog', (d) => void d.accept());
    await share.getByRole('button', { name: 'Take down' }).click();
    await expect(share).toContainText('Taken out of the template gallery.');
    expect(gallery.sent.size).toBe(0);
    await expect(share.getByRole('button', { name: 'Publish' })).toBeVisible();
  });

  test('deleting a published template takes it out of the gallery too', async ({ page, gallery }) => {
    await loadFromGallery(page);
    const card = page.locator('.preset-card', { hasText: 'Spec and build' });
    await card.locator('.preset-main').click();
    await page.getByRole('button', { name: 'Share…' }).click();
    const share = page.getByRole('dialog', { name: 'Share the template "Spec and build"' });
    await share.getByLabel('Author name (shown publicly)').fill('Mei');
    await share.getByRole('button', { name: 'Publish' }).click();
    await expect(share.getByRole('status').first()).toHaveText('In review: it is published once accepted.');
    await share.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('dialog', { name: 'Edit the template "Spec and build"' }).getByRole('button', { name: 'Close' }).click();

    const asked = new Promise<string>((resolve) => page.once('dialog', (d) => (resolve(d.message()), void d.accept())));
    await card.getByRole('button', { name: 'Delete template' }).click();
    expect(await asked).toBe('Delete the template "Spec and build"? It is also taken out of the template gallery.');
    await expect(card).toBeHidden();
    expect(gallery.sent.size).toBe(0);
  });
});
