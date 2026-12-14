/*
 * Community-core zero-exposure guarantee for local-first & Option B:
 * In unpaid / community-core builds (no commercial module & license), users see ZERO local-first
 * or Option B UI affordances (New project, Settings, Chat actions) and every server API probe
 * (`/api/privacy`, `/api/privacy/sealed-link`, `/api/sealed/*`, `PUT /api/groups/:id/task { privacy: 'M1' }`)
 * fails closed.
 */
import type { ConversationGroup } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { chooseToCreate, newProjectPage } from '../support/app';
import { withClis } from '../support/clis';

withClis('opencode');

test.describe('local-first zero-exposure in community-core (unpaid / unlicensed)', () => {
  test('hides all local-first and Option B UI and refuses privacy API calls fail-closed', async ({ page, relay }) => {
    // Track any accidental /api/privacy requests from community-core UI.
    const privacyRequests: string[] = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.startsWith('/api/privacy')) privacyRequests.push(req.url());
    });

    // 1. New project form renders NO Private project checkbox or local-first wording, and makes ZERO /api/privacy requests.
    await chooseToCreate(page, 'New project');
    await expect(page).toHaveURL(/#\/new-project$/);
    const form = newProjectPage(page);
    await expect(form.getByRole('textbox', { name: 'Project name' })).toBeVisible();
    await expect(form.locator('.task-private-choice')).toHaveCount(0);
    await expect(form.getByRole('checkbox', { name: /Private project/i })).toHaveCount(0);
    expect(privacyRequests).toEqual([]);

    // 1b. Opening #/new?m2-bridge=... in community-core renders NO M2 banner and does NOT prefill the composer.
    await page.goto(`${relay.base}/#/new?m2-bridge=leaked-question`);
    await expect(page.locator('#first-question')).toBeVisible();
    await expect(page.locator('[data-testid="m2-bridge-banner"]')).toHaveCount(0);
    await expect(page.locator('#first-question')).toHaveValue('');

    // 2. Settings → Advanced renders NO Pro commercial slots (features, runtimeSettings, upgrade).
    await page.goto(`${relay.base}/#/settings/advanced`);
    await expect(page.locator('[data-slot="settings.features"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="sealed.runtimeSettings"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="app.upgrade"]')).toHaveCount(0);

    // 3. Direct HTTP API probes fail closed (404 on discovery/sealed, 403 on M1 creation).
    const probe = await page.evaluate(async () => {
      const key = window.localStorage.getItem('relay:key') ?? '';
      const headers: Record<string, string> = key ? { 'x-relay-key': key } : {};
      const privacyRes = await fetch('/api/privacy', { headers });
      const sealedRes = await fetch('/api/sealed/status', { headers });
      const linkRes = await fetch('/api/privacy/sealed-link', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{}',
      });
      return { privacyStatus: privacyRes.status, sealedStatus: sealedRes.status, linkStatus: linkRes.status };
    });
    expect(probe.privacyStatus).toBe(404);
    expect(probe.sealedStatus).toBe(404);
    expect(probe.linkStatus).toBe(404);

    // Creating a group and attempting to mark it privacy: 'M1' via API fails closed with 403.
    const group = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'AttemptPrivate' } });
    const m1Attempt = await page.evaluate(
      async ({ groupId, rootDir }) => {
        const key = window.localStorage.getItem('relay:key') ?? '';
        const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/task`, {
          method: 'PUT',
          headers: { ...(key ? { 'x-relay-key': key } : {}), 'content-type': 'application/json' },
          body: JSON.stringify({ task: true, goal: 'Bypass check', root: rootDir, privacy: 'M1' }),
        });
        return { status: res.status, body: await res.json() };
      },
      { groupId: group.id, rootDir: `${relay.workDir}-attempt-priv` },
    );
    expect(m1Attempt.status).toBe(403);
    expect((m1Attempt.body as { code?: string }).code).toBe('private-unavailable');
  });
});
