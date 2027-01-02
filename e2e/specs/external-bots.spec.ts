import { createHash } from 'node:crypto';
import { expect, test } from '../fixtures';

const pkceS256 = (v: string) => createHash('sha256').update(v).digest('base64url');

test.describe('External bots (Remote MCP + OAuth 2.1)', () => {
  test('is off by default, configures settings, creates and revokes a token, and renders OAuth consent cleanly', async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/settings/external-bots`);
    const card = page.locator('#settings-external-bots');
    await expect(card).toBeVisible();

    const toggle = card.getByRole('checkbox', { name: /Enable external bot connections/i });
    await expect(toggle).not.toBeChecked();
    await expect(card).toContainText('404');

    // Turn on External bots
    await toggle.check();
    await expect(card.getByText('Connection endpoints')).toBeVisible();
    await expect(card.locator('.ext-bots-code').first()).toContainText('/mcp/external');

    // Step-by-step site docs links for both Public HTTPS origin and Outbound HTTPS webhook
    await expect(card.getByRole('link', { name: /Set up a public HTTPS address step by step/i })).toHaveAttribute(
      'href',
      'https://harnessrelay.app/docs/external-bots/#external-bots-https',
    );
    await expect(card.getByRole('link', { name: /Set up an outbound HTTPS webhook step by step/i })).toHaveAttribute(
      'href',
      'https://harnessrelay.app/docs/external-bots/#external-bots-webhook',
    );

    // Direct site docs links for each of the four supported personal bot platforms
    for (const [label, anchor] of [
      ['Claude Duet', 'platform-claude-duet'],
      ['Grok Bot', 'platform-grok-bot'],
      ['OpenAI Dot', 'platform-openai-dot'],
      ['Meta Muse', 'platform-meta-muse'],
    ] as const) {
      await expect(card.getByRole('link', { name: new RegExp(label, 'i') })).toHaveAttribute(
        'href',
        `https://harnessrelay.app/docs/external-bots/#${anchor}`,
      );
    }

    // Default permission ceiling is Approve for me ('auto')
    const permSelect = card.getByLabel('Maximum permission for bot tasks');
    await expect(permSelect).toHaveValue('auto');

    // Update settings (maxPermission -> edit, reveals Actions beyond the permission -> deny, save)
    await permSelect.selectOption('edit');
    await card.getByLabel('Actions beyond the permission').selectOption('deny');
    await card.getByRole('button', { name: 'Save settings' }).click();
    await expect(card.locator('.ext-bots-save-row .ext-bots-save-ok')).toContainText('External bot settings saved.');

    // Selecting Full access displays a warning and requires explicit confirmation before saving
    await permSelect.selectOption('full');
    await expect(card.locator('.danger-text')).toContainText(/Full access disables OS sandboxes/i);
    page.once('dialog', (d) => void d.dismiss());
    await card.getByRole('button', { name: 'Save settings' }).click();
    // Dismissing confirmation keeps the server setting unchanged; switching back to auto saves cleanly
    await permSelect.selectOption('auto');
    await card.getByRole('button', { name: 'Save settings' }).click();
    await expect(card.locator('.ext-bots-save-row .ext-bots-save-ok')).toContainText('External bot settings saved.');

    // Create personal token and verify one-time reveal + connected client row
    await card.getByLabel('Bot name').fill('My Claude Duet');
    await card.getByLabel('Scope').selectOption('write');
    await card.getByRole('button', { name: 'Create token' }).click();
    await expect(card.locator('.ext-bots-secret-box')).toBeVisible();
    await expect(card.locator('.ext-bots-secret-box .ext-bots-code').first()).toContainText('hrb_');
    await expect(card.locator('.ext-bots-client-row')).toContainText('My Claude Duet');

    // Exercise OAuth 2.1 consent page in the signed-in browser
    const regRes = await fetch(`${relay.base}/mcp/external/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Grok Bot',
        redirect_uris: ['https://grok.com/oauth/callback'],
        scope: 'read write',
      }),
    });
    expect(regRes.status).toBe(201);
    const { client_id } = (await regRes.json()) as { client_id: string };
    const challenge = pkceS256('e2e-verifier-00000000000000000000000000000000000000');
    const authRes = await fetch(
      `${relay.base}/mcp/external/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}` +
        `&redirect_uri=${encodeURIComponent('https://grok.com/oauth/callback')}&code_challenge=${encodeURIComponent(challenge)}` +
        `&code_challenge_method=S256&scope=write&state=e2e`,
      { redirect: 'manual' },
    );
    expect(authRes.status).toBe(302);
    const consentHash = authRes.headers.get('location')!;
    await page.goto(`${relay.base}${consentHash}`);
    await expect(page.getByRole('heading', { name: /Authorize external bot/i })).toBeVisible();
    await expect(page.locator('.ext-bots-consent-card')).toContainText('Grok Bot');
    await expect(page.locator('.ext-bots-consent-card')).toContainText('https://grok.com');
    await expect(page.locator('.ext-bots-boundaries li')).toHaveCount(4);

    // Return to Settings and revoke the personal token client
    await page.goto(`${relay.base}/#/settings/external-bots`);
    page.once('dialog', (d) => void d.accept());
    const row = card.locator('.ext-bots-client-row', { hasText: 'My Claude Duet' });
    await row.getByRole('button', { name: 'Revoke' }).click();
    await expect(row).toHaveCount(0);
  });

  test('stays free of horizontal overflow across 320px, 390px, 768px, and 1280px viewports', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/settings/external-bots`);
    const card = page.locator('#settings-external-bots');
    await card.getByRole('checkbox', { name: /Enable external bot connections/i }).check();
    await card.getByLabel('Bot name').fill('OpenAI Dot');
    await card.getByRole('button', { name: 'Create token' }).click();
    await expect(card.locator('.ext-bots-secret-box')).toBeVisible();

    for (const vp of [
      { width: 320, height: 568 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
    }
  });

  test('starts a bot task via Remote MCP and isolates it under the External Bots sidebar group with a source tag', async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/settings/external-bots`);
    const card = page.locator('#settings-external-bots');
    await card.getByRole('checkbox', { name: /Enable external bot connections/i }).check();
    await card.getByLabel('Bot name').fill('Claude Duet');
    await card.getByLabel('Scope').selectOption('write');
    await card.getByRole('button', { name: 'Create token' }).click();
    const token = (await card.locator('.ext-bots-secret-box .ext-bots-code').first().textContent())?.trim() ?? '';
    expect(token.startsWith('hrb_')).toBe(true);

    // Invoke relay_start_task over Streamable HTTP MCP
    const mcpRes = await fetch(`${relay.base}/mcp/external`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'relay_start_task',
          arguments: {
            title: 'Summarize repo layout',
            prompt: 'List the main files in this workspace.',
            permission: 'full',
          },
        },
      }),
    });
    expect(mcpRes.status).toBe(200);
    const mcpBody = (await mcpRes.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    expect(mcpBody.result?.isError).not.toBe(true);
    const started = JSON.parse(mcpBody.result?.content?.[0]?.text ?? '{}') as {
      conversationId?: string;
      permission?: string;
    };
    expect(started.conversationId).toBeTruthy();
    expect(started.permission).toBe('auto');

    // Return to the workspace UI and confirm the conversation lives in External Bots with its source pill
    await page.goto(`${relay.base}/`);
    await expect(page.locator('.sidebar').getByText('External Bots')).toBeVisible();
    await expect(page.locator('.sidebar').getByText('Summarize repo layout')).toBeVisible();
    await expect(page.locator('.conv-bot-tag')).toContainText('Claude Duet');

    // Create a bot-owned Project, add a board card, and verify the project header + board render cleanly
    const projRes = await fetch(`${relay.base}/mcp/external`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'relay_create_project',
          arguments: {
            name: 'Bot Audit Sprint',
            goal: 'Audit docs and error handling across the workspace.',
          },
        },
      }),
    });
    expect(projRes.status).toBe(200);
    const projBody = (await projRes.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    expect(projBody.result?.isError).not.toBe(true);
    const createdProj = JSON.parse(projBody.result?.content?.[0]?.text ?? '{}') as { groupId?: string; permission?: string };
    expect(createdProj.groupId).toBeTruthy();
    expect(createdProj.permission).toBe('auto');

    await fetch(`${relay.base}/mcp/external`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'relay_add_project_card',
          arguments: {
            groupId: createdProj.groupId,
            title: 'Verify error states',
            status: 'todo',
          },
        },
      }),
    });

    await page.goto(`${relay.base}/#/task/${encodeURIComponent(createdProj.groupId!)}`);
    await expect(page.locator('.sidebar').getByText('Bot Audit Sprint')).toBeVisible();
    await expect(page.locator('.sidebar .conv-group.is-project .conv-bot-tag')).toContainText('Claude Duet');
    await expect(page.getByText('Verify error states')).toBeVisible();

    // Verify SEP-1865 MCP Apps resources/list, resources/read, and live iframe hydration across desktop + 320px phone
    const resList = await fetch(`${relay.base}/mcp/external`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'resources/list', params: {} }),
    });
    expect(resList.status).toBe(200);
    const listBody = (await resList.json()) as { result?: { resources?: Array<{ uri: string; mimeType: string }> } };
    const uris = (listBody.result?.resources ?? []).map((r) => r.uri);
    expect(uris).toEqual(['ui://harness-relay/attention.html', 'ui://harness-relay/project.html', 'ui://harness-relay/task.html']);

    const resRead = await fetch(`${relay.base}/mcp/external`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'resources/read',
        params: { uri: 'ui://harness-relay/project.html' },
      }),
    });
    expect(resRead.status).toBe(200);
    const readBody = (await resRead.json()) as {
      result?: { contents?: Array<{ mimeType: string; text: string; _meta?: { ui?: { csp?: Record<string, unknown> } } }> };
    };
    const appContent = readBody.result?.contents?.[0];
    expect(appContent?.mimeType).toBe('text/html;profile=mcp-app');
    expect(appContent?._meta?.ui?.csp).toEqual({});

    const projDetailRes = await fetch(`${relay.base}/mcp/external`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'relay_get_project', arguments: { groupId: createdProj.groupId } },
      }),
    });
    const projDetailBody = (await projDetailRes.json()) as { result?: { structuredContent?: Record<string, unknown> } };
    expect(projDetailBody.result?.structuredContent).toBeTruthy();

    const safeHtml = JSON.stringify(appContent!.text).replace(/<\/script/gi, '<\\/script');
    const safePayload = JSON.stringify(projDetailBody.result!.structuredContent).replace(/<\/script/gi, '<\\/script');
    await page.goto('about:blank');
    await page.setContent(`<!doctype html><html><body style="margin:0"><iframe id="app" sandbox="allow-scripts" style="width:100%;height:700px;border:0"></iframe><script>
      const f = document.getElementById('app');
      const payload = ${safePayload};
      window.addEventListener('message', (ev) => {
        const m = ev.data;
        if (!m || typeof m !== 'object') return;
        if (m.method === 'ui/initialize' && m.id) {
          f.contentWindow.postMessage({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2026-01-26', hostContext: { theme: 'light' } } }, '*');
          f.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: payload } }, '*');
        }
      });
      f.srcdoc = ${safeHtml};
    </script></body></html>`);

    const frame = page.frameLocator('#app');
    await expect(frame.getByText('Bot Audit Sprint')).toBeVisible();
    await frame.getByRole('tab', { name: /Cards/i }).click();
    await expect(frame.getByText('Verify error states')).toBeVisible();

    for (const vp of [
      { width: 1280, height: 800 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(vp);
      const iframeOverflow = await frame.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(iframeOverflow, `MCP App iframe overflow at ${vp.width}px`).toBeLessThanOrEqual(1);
    }
  });
});
