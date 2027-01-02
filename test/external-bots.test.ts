import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_EXTERNAL_BOTS_SETTINGS,
  EXTERNAL_BOT_FORBIDDEN_TOOLS,
  EXTERNAL_BOT_READ_TOOLS,
  EXTERNAL_BOT_WRITE_TOOLS,
  clampExternalBotPermission,
  clampExternalBotProjectPermission,
  externalBotNeedsUserEmitAllowed,
  externalBotRunEndWebhookAllowed,
  externalBotSendPermissionAllowed,
  inferExternalBotPreset,
  normalizeExternalBotPublicOrigin,
  normalizeExternalBotWebhookUrl,
  normalizeExternalBotsSettings,
  validExternalBotRedirectUri,
} from '../src/shared/externalBots';
import { isAutonomousBudgetRun, isUnattendedRun, type Conversation, type ExternalBotsView } from '../src/shared/types';
import type { SecretStore } from '../src/server/secrets';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-ext-bots-')));
const workDir = join(root, 'workspace');
mkdirSync(workDir, { recursive: true });
process.env.RELAY_DATA_DIR = join(root, 'data');

const { createApp } = await import('../src/server/app');
const { openDatabase } = await import('../src/server/db');
const { ExternalBotsStore } = await import('../src/server/externalBotsStore');
const { ExternalBotWebhooks, signWebhookPayload } = await import('../src/server/externalBotWebhooks');
const { Hub } = await import('../src/server/hub');
const { Orchestrator } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');

function fakeSecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    storage: 'encrypted',
    get: (k) => map.get(k) ?? null,
    set: (k, v) => void map.set(k, v),
    delete: (k) => void map.delete(k),
  };
}

const pkceS256 = (v: string) => createHash('sha256').update(v).digest('base64url');

describe('External Bots shared validation & normalization', () => {
  it('validates public origins strictly (HTTPS origin only, no credentials/paths/query)', () => {
    expect(normalizeExternalBotPublicOrigin('')).toEqual({ value: undefined });
    expect(normalizeExternalBotPublicOrigin('https://relay.example.com/')).toEqual({ value: 'https://relay.example.com' });
    expect(normalizeExternalBotPublicOrigin('https://my-mac.tail1234.ts.net:8443')).toEqual({
      value: 'https://my-mac.tail1234.ts.net:8443',
    });
    expect(normalizeExternalBotPublicOrigin('http://relay.example.com').error).toBe('https_required');
    expect(normalizeExternalBotPublicOrigin('https://user:pass@relay.example.com').error).toBe('no_credentials');
    expect(normalizeExternalBotPublicOrigin('https://relay.example.com/sub').error).toBe('origin_only');
    expect(normalizeExternalBotPublicOrigin('https://relay.example.com?a=1').error).toBe('origin_only');
  });

  it('validates webhook URLs strictly (HTTPS, no credentials, no fragment)', () => {
    expect(normalizeExternalBotWebhookUrl('https://hooks.grok.com/trigger/123').value).toBe('https://hooks.grok.com/trigger/123');
    expect(normalizeExternalBotWebhookUrl('http://hooks.grok.com/trigger/123').error).toBe('https_required');
    expect(normalizeExternalBotWebhookUrl('https://u:p@hooks.grok.com/t').error).toBe('no_credentials');
    expect(normalizeExternalBotWebhookUrl('https://hooks.grok.com/t#frag').error).toBe('no_fragment');
  });

  it('validates OAuth 2.1 redirect URIs (HTTPS or loopback HTTP only)', () => {
    expect(validExternalBotRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(validExternalBotRedirectUri('http://127.0.0.1:4321/cb')).toBe(true);
    expect(validExternalBotRedirectUri('http://localhost:8080/callback')).toBe(true);
    expect(validExternalBotRedirectUri('http://evil.example.com/cb')).toBe(false);
    expect(validExternalBotRedirectUri('javascript:alert(1)')).toBe(false);
    expect(validExternalBotRedirectUri('https://user:pass@claude.ai/cb')).toBe(false);
    expect(validExternalBotRedirectUri('https://claude.ai/cb#hash')).toBe(false);
  });

  it('infers known bot presets, defaults to Approve for me (auto), and clamps permissions to configured ceilings', () => {
    expect(inferExternalBotPreset('Claude Duet')).toBe('claude-duet');
    expect(inferExternalBotPreset('Grok Bot', ['https://grok.com/cb'])).toBe('grok-bot');
    expect(inferExternalBotPreset('OpenAI Dot')).toBe('openai-dot');
    expect(inferExternalBotPreset('Meta Muse')).toBe('meta-muse');
    expect(inferExternalBotPreset('Custom Bridge')).toBe('custom');

    // Default ceiling is Approve for me ('auto') with ask approvals.
    expect(DEFAULT_EXTERNAL_BOTS_SETTINGS.maxPermission).toBe('auto');
    expect(DEFAULT_EXTERNAL_BOTS_SETTINGS.approvals).toBe('ask');
    expect(normalizeExternalBotsSettings(undefined).maxPermission).toBe('auto');
    expect(normalizeExternalBotsSettings(undefined).approvals).toBe('ask');

    expect(clampExternalBotPermission(undefined, 'auto')).toBe('auto');
    expect(clampExternalBotPermission('full', 'read-only')).toBe('read-only');
    expect(clampExternalBotPermission('full', 'edit')).toBe('edit');
    expect(clampExternalBotPermission('full', 'auto')).toBe('auto');
    expect(clampExternalBotPermission('full', 'full')).toBe('full');
    expect(clampExternalBotPermission('auto', 'edit')).toBe('edit');
    expect(clampExternalBotPermission('edit', 'auto')).toBe('edit');
    expect(clampExternalBotPermission('edit', 'read-only')).toBe('read-only');
    expect(clampExternalBotPermission('read-only', 'full')).toBe('read-only');

    expect(clampExternalBotProjectPermission('full', 'full', 'auto')).toBe('auto');
    expect(clampExternalBotProjectPermission('auto', 'auto', 'edit')).toBe('edit');
    expect(clampExternalBotProjectPermission('edit', 'full', 'read-only')).toBe('read-only');

    expect(externalBotSendPermissionAllowed('auto', 'auto')).toBe(true);
    expect(externalBotSendPermissionAllowed('auto', 'edit')).toBe(false);
    expect(externalBotSendPermissionAllowed('full', 'auto')).toBe(false);
    expect(externalBotSendPermissionAllowed('full', 'full')).toBe(true);

    // Unknown/malformed maxPermission fails closed to read-only.
    const norm = normalizeExternalBotsSettings({
      enabled: true,
      maxPermission: 'full-access' as never,
      approvals: 'deny',
      maxConcurrentRuns: 99,
      defaultBudgetUsd: 9999,
      groupName: '  ',
    });
    expect(norm.maxPermission).toBe('read-only');
    expect(norm.approvals).toBe('deny');
    expect(norm.maxConcurrentRuns).toBe(5);
    expect(norm.defaultBudgetUsd).toBe(500);
    expect(norm.groupName).toBe('External Bots');

    // External-bot runs remain budget-autonomous while preserving Approve-for-me and allowRules (unless scheduled/refuseApprovals).
    expect(isAutonomousBudgetRun({ externalBot: true })).toBe(true);
    expect(isUnattendedRun({ autonomous: true, externalBot: true })).toBe(false);
    expect(isUnattendedRun({ autonomous: true, externalBot: true, unattended: 'sched-1' })).toBe(true);
    expect(isUnattendedRun({ autonomous: true, externalBot: true, refuseApprovals: true })).toBe(true);

    // Webhook coalescing & planner handoff suppression gates.
    expect(externalBotNeedsUserEmitAllowed(false)).toBe(true);
    expect(externalBotNeedsUserEmitAllowed(true)).toBe(false);
    expect(
      externalBotRunEndWebhookAllowed({ hasContinuation: true, aborted: false, waitingApproval: false, alreadyNotifiedInWait: false }),
    ).toBe(false);
    expect(
      externalBotRunEndWebhookAllowed({ hasContinuation: false, aborted: false, waitingApproval: true, alreadyNotifiedInWait: true }),
    ).toBe(false);
    expect(
      externalBotRunEndWebhookAllowed({ hasContinuation: false, aborted: false, waitingApproval: false, alreadyNotifiedInWait: false }),
    ).toBe(true);
  });
});

describe('External Bots HTTP API, OAuth 2.1, Remote MCP, and Outbound Webhooks', () => {
  let db: ReturnType<typeof openDatabase>;
  let store: InstanceType<typeof Store>;
  let settings: InstanceType<typeof SettingsStore>;
  let orchestrator: InstanceType<typeof Orchestrator>;
  let externalBots: InstanceType<typeof ExternalBotsStore>;
  let webhooks: InstanceType<typeof ExternalBotWebhooks>;
  let app: ReturnType<typeof createApp>;
  let delivered: { url: string; headers: Record<string, string>; body: string }[];
  let browserInFront = false;
  let fakeIps: string[] = ['93.184.216.34'];

  const jsonHeaders = { 'content-type': 'application/json', host: '127.0.0.1:8787' };

  const apiReq = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: jsonHeaders,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  const mcpCall = (token: string | undefined, payload: unknown, host = '127.0.0.1:8787') =>
    app.request('/mcp/external', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
    });

  beforeAll(() => {
    db = openDatabase(':memory:');
    settings = new SettingsStore(db, fakeSecrets());
    settings.setDefaultCwd(workDir);
    store = new Store(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    orchestrator = new Orchestrator(store, hub, settings);
    // Stub orchestrator.send so MCP write tools do not spawn real CLIs in offline unit tests.
    orchestrator.send = async (convId, text) => {
      const conv = store.get(convId);
      if (conv) {
        conv.messages.push({
          id: `m-${Date.now()}-${Math.random()}`,
          author: { kind: 'user' },
          parts: [{ type: 'text', text }],
          createdAt: Date.now(),
          status: 'done',
        });
        store.flush(convId);
      }
      return { queued: false };
    };
    externalBots = new ExternalBotsStore(db, settings.secretStore());
    delivered = [];
    webhooks = new ExternalBotWebhooks({
      store: externalBots,
      settings: () => settings.externalBotsSettings(),
      browserInFront: () => browserInFront,
      net: {
        lookup: async () => fakeIps,
        send: async (url, req) => {
          delivered.push({ url: url.toString(), headers: req.headers ?? {}, body: req.body ?? '' });
          return new Response('ok', { status: 200 });
        },
      },
    });
    app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers,
      externalBots,
      externalBotWebhooks: webhooks,
    });
  });

  beforeEach(() => {
    delivered.length = 0;
    browserInFront = false;
    fakeIps = ['93.184.216.34'];
    settings.setExternalBotsSettings({
      enabled: false,
      publicOrigin: undefined,
      maxPermission: 'auto',
      approvals: 'ask',
      maxConcurrentRuns: 1,
      defaultBudgetUsd: 2,
      groupName: 'External Bots',
      quietWhenBrowserActive: true,
    });
  });

  afterAll(async () => {
    orchestrator.stopAll();
    await orchestrator.settled(2000);
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('fails closed (404) on all External MCP and OAuth endpoints when disabled by default', async () => {
    const viewRes = await apiReq('GET', '/api/external-bots');
    expect(viewRes.status).toBe(200);
    const view = (await viewRes.json()) as ExternalBotsView;
    expect(view.settings.enabled).toBe(false);

    for (const [method, path] of [
      ['GET', '/.well-known/oauth-protected-resource'],
      ['GET', '/.well-known/oauth-protected-resource/mcp/external'],
      ['GET', '/.well-known/oauth-authorization-server'],
      ['POST', '/mcp/external/oauth/register'],
      ['GET', '/mcp/external/oauth/authorize'],
      ['POST', '/mcp/external/oauth/token'],
      ['POST', '/mcp/external'],
    ] as const) {
      const r = await app.request(path, { method, headers: jsonHeaders });
      expect(r.status, `${method} ${path}`).toBe(404);
    }
  });

  it('blocks DNS rebinding via unknown Host header and rejects invalid settings', async () => {
    await apiReq('PUT', '/api/external-bots', { enabled: true, publicOrigin: 'https://relay.example.com' });

    const evilHost = await app.request('/.well-known/oauth-protected-resource', {
      headers: { host: 'evil.attacker.test' },
    });
    expect(evilHost.status).toBe(403);

    const allowedPublic = await app.request('/.well-known/oauth-protected-resource', {
      headers: { host: 'relay.example.com' },
    });
    expect(allowedPublic.status).toBe(200);
    const meta = (await allowedPublic.json()) as { resource: string; authorization_servers: string[] };
    expect(meta.resource).toBe('https://relay.example.com/mcp/external');
    expect(meta.authorization_servers).toEqual(['https://relay.example.com']);

    // Rejects unknown permission, unconfirmed 'full', and invalid publicOrigin.
    const badPerm = await apiReq('PUT', '/api/external-bots', { maxPermission: 'full-access' });
    expect(badPerm.status).toBe(400);
    const unconfirmedFull = await apiReq('PUT', '/api/external-bots', { maxPermission: 'full' });
    expect(unconfirmedFull.status).toBe(400);
    const confirmedFull = await apiReq('PUT', '/api/external-bots', { maxPermission: 'full', confirmFullAccess: true });
    expect(confirmedFull.status).toBe(200);
    expect(((await confirmedFull.json()) as ExternalBotsView).settings.maxPermission).toBe('full');
    const badApprovals = await apiReq('PUT', '/api/external-bots', { approvals: 'yolo' });
    expect(badApprovals.status).toBe(400);
    const badOrigin = await apiReq('PUT', '/api/external-bots', { publicOrigin: 'http://insecure.example.com' });
    expect(badOrigin.status).toBe(400);
  });

  it('supports full OAuth 2.1 DCR + browser consent + PKCE S256 token exchange and single-use code enforcement', async () => {
    await apiReq('PUT', '/api/external-bots', { enabled: true, maxPermission: 'edit' });

    // 1. OAuth authorization server metadata
    const asRes = await app.request('/.well-known/oauth-authorization-server', { headers: { host: '127.0.0.1:8787' } });
    expect(asRes.status).toBe(200);
    const asDoc = (await asRes.json()) as {
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      code_challenge_methods_supported: string[];
    };
    expect(asDoc.code_challenge_methods_supported).toEqual(['S256']);

    // 2. Dynamic Client Registration (Claude Duet)
    const regRes = await app.request('/mcp/external/oauth/register', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        client_name: 'Claude Duet',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        scope: 'read write',
      }),
    });
    expect(regRes.status).toBe(201);
    const reg = (await regRes.json()) as { client_id: string };
    expect(reg.client_id).toMatch(/^oauth_/);

    // 3. Authorization redirect to signed-in consent screen
    const verifier = 'v'.repeat(48);
    const challenge = pkceS256(verifier);
    const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
    const authUrl =
      `/mcp/external/oauth/authorize?response_type=code&client_id=${encodeURIComponent(reg.client_id)}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(challenge)}` +
      `&code_challenge_method=S256&scope=write&state=st123`;
    const authRes = await app.request(authUrl, { headers: { host: '127.0.0.1:8787' } });
    expect(authRes.status).toBe(302);
    const loc = authRes.headers.get('location') ?? '';
    expect(loc).toMatch(/^\/#\/external-bot-consent\//);
    const requestId = decodeURIComponent(loc.split('/').pop()!);

    // 4. Signed-in browser loads pending consent and approves with scope='write'
    const pendingRes = await apiReq('GET', `/api/external-bots/oauth/pending/${encodeURIComponent(requestId)}`);
    expect(pendingRes.status).toBe(200);
    const pending = (await pendingRes.json()) as { clientName: string; redirectOrigin: string; maxPermission: string };
    expect(pending.clientName).toBe('Claude Duet');
    expect(pending.redirectOrigin).toBe('https://claude.ai');
    expect(pending.maxPermission).toBe('edit');

    const decideRes = await apiReq('POST', `/api/external-bots/oauth/pending/${encodeURIComponent(requestId)}/decision`, {
      approve: true,
      scope: 'write',
    });
    expect(decideRes.status).toBe(200);
    const { redirectUrl } = (await decideRes.json()) as { redirectUrl: string };
    const cb = new URL(redirectUrl);
    expect(cb.origin).toBe('https://claude.ai');
    expect(cb.searchParams.get('state')).toBe('st123');
    const code = cb.searchParams.get('code')!;
    expect(code).toMatch(/^hrc_/);

    // 5. Wrong PKCE verifier is rejected
    const badPkce = await app.request('/mcp/external/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', host: '127.0.0.1:8787' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: reg.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: 'wrong-verifier-000000000000000000000000000000000000',
      }).toString(),
    });
    expect(badPkce.status).toBe(400);

    // 6. Valid PKCE verifier succeeds once
    const goodTok = await app.request('/mcp/external/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', host: '127.0.0.1:8787' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: reg.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }).toString(),
    });
    expect(goodTok.status).toBe(200);
    const tokJson = (await goodTok.json()) as { access_token: string; token_type: string; scope: string };
    expect(tokJson.token_type).toBe('Bearer');
    expect(tokJson.scope).toBe('write');
    expect(tokJson.access_token).toMatch(/^hrb_/);

    // 7. Replaying the same authorization code fails
    const replay = await app.request('/mcp/external/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', host: '127.0.0.1:8787' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: reg.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }).toString(),
    });
    expect(replay.status).toBe(400);

    // 8. Use the minted Bearer token on /mcp/external
    const initRes = await mcpCall(tokJson.access_token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(initRes.status).toBe(200);
    const initBody = (await initRes.json()) as { result: { serverInfo: { name: string } } };
    expect(initBody.result.serverInfo.name).toBe('harness-relay-external-bots');
  });

  it('enforces scope allowlist, forbidden tools deny, permission clamping, ownership isolation, secret redaction, and instant revocation', async () => {
    await apiReq('PUT', '/api/external-bots', {
      enabled: true,
      maxPermission: 'edit',
      defaultBudgetUsd: 3.5,
      groupName: 'External Bots',
    });

    // Unauthorized request returns 401 with RFC 9728 WWW-Authenticate header
    const unauth = await mcpCall(undefined, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('www-authenticate')).toContain('resource_metadata=');

    // Create a read-only bot token (OpenAI Dot) and a write bot token (Grok Bot)
    const readRes = await apiReq('POST', '/api/external-bots/tokens', { name: 'My Dot', preset: 'openai-dot', scope: 'read' });
    expect(readRes.status).toBe(201);
    const readBot = (await readRes.json()) as { token: string; client: { id: string } };

    const writeRes = await apiReq('POST', '/api/external-bots/tokens', { name: 'My Grok Bot', preset: 'grok-bot', scope: 'write' });
    expect(writeRes.status).toBe(201);
    const writeBot = (await writeRes.json()) as { token: string; client: { id: string } };

    // Read token sees ONLY the 5 read tools
    const readList = (await (await mcpCall(readBot.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(readList.result.tools.map((t) => t.name).sort()).toEqual([...EXTERNAL_BOT_READ_TOOLS].sort());

    // Write token sees ONLY the 8 safe tools (never any forbidden tools)
    const writeList = (await (await mcpCall(writeBot.token, { jsonrpc: '2.0', id: 3, method: 'tools/list' })).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(writeList.result.tools.map((t) => t.name).sort()).toEqual([...EXTERNAL_BOT_READ_TOOLS, ...EXTERNAL_BOT_WRITE_TOOLS].sort());

    // Read token cannot call write tools, and write token cannot call forbidden tools
    const deniedWrite = (
      await (
        await mcpCall(readBot.token, {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'relay_start_task', arguments: { prompt: 'hello' } },
        })
      ).json()
    ).result;
    expect(deniedWrite.isError).toBe(true);

    for (const forbidden of EXTERNAL_BOT_FORBIDDEN_TOOLS) {
      const res = (
        await (
          await mcpCall(writeBot.token, {
            jsonrpc: '2.0',
            id: 5,
            method: 'tools/call',
            params: { name: forbidden, arguments: {} },
          })
        ).json()
      ).result;
      expect(res.isError, forbidden).toBe(true);
    }

    // Create a human-owned conversation containing a secret-looking key to verify redaction + write protection
    const humanConv: Conversation = {
      id: 'human-conv-1',
      title: 'Human chat with key sk-ant-secret1234567890abcdef',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [],
      settings: { mode: 'roundtable', rounds: 2, maxHops: 4, permission: 'read-only', cwd: workDir },
      messages: [
        {
          id: 'hm1',
          author: { kind: 'agent', agentId: 'a1' },
          parts: [{ type: 'text', text: 'Done! Token was ghp_1234567890abcdefghij1234567890' }],
          createdAt: Date.now(),
          status: 'done',
        },
      ],
      agentState: {},
      worktrees: {},
    };
    store.create(humanConv);

    // Reading human chat status redacts secrets cleanly
    const statusBody = (
      await (
        await mcpCall(readBot.token, {
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'relay_get_task_status', arguments: { conversationId: 'human-conv-1' } },
        })
      ).json()
    ).result;
    expect(statusBody.isError).toBeUndefined();
    const statusText = statusBody.content[0].text as string;
    expect(statusText).not.toContain('sk-ant-secret1234567890abcdef');
    expect(statusText).not.toContain('ghp_1234567890abcdefghij1234567890');
    expect(statusText).toContain('[redacted]');

    // Write bot CANNOT send messages to or stop human-owned conversation
    const hijackSend = (
      await (
        await mcpCall(writeBot.token, {
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name: 'relay_send_message', arguments: { conversationId: 'human-conv-1', text: 'hijack' } },
        })
      ).json()
    ).result;
    expect(hijackSend.isError).toBe(true);

    const hijackStop = (
      await (
        await mcpCall(writeBot.token, {
          jsonrpc: '2.0',
          id: 8,
          method: 'tools/call',
          params: { name: 'relay_stop_task', arguments: { conversationId: 'human-conv-1' } },
        })
      ).json()
    ).result;
    expect(hijackStop.isError).toBe(true);

    // Write bot starts a task asking for 'full-access' -> strictly clamped to 'edit', placed in External Bots group with budget
    const startRes = (
      await (
        await mcpCall(writeBot.token, {
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: {
            name: 'relay_start_task',
            arguments: { prompt: 'Summarize recent commits', permission: 'full-access', cwd: workDir },
          },
        })
      ).json()
    ).result;
    expect(startRes.isError).toBeUndefined();
    const started = JSON.parse(startRes.content[0].text) as {
      conversationId: string;
      permission: string;
      group: string;
      budgetUsd: number;
    };
    expect(started.permission).toBe('edit');
    expect(started.group).toBe('External Bots');
    expect(started.budgetUsd).toBe(3.5);
    const savedConv = store.get(started.conversationId);
    expect(savedConv?.botSource?.clientId).toBe(writeBot.client.id);
    expect(savedConv?.settings.permission).toBe('edit');

    // Same write bot can send a follow-up and stop its OWN conversation
    const followRes = (
      await (
        await mcpCall(writeBot.token, {
          jsonrpc: '2.0',
          id: 10,
          method: 'tools/call',
          params: { name: 'relay_send_message', arguments: { conversationId: started.conversationId, text: 'Focus on tests' } },
        })
      ).json()
    ).result;
    expect(followRes.isError).toBeUndefined();

    const stopOwn = (
      await (
        await mcpCall(writeBot.token, {
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name: 'relay_stop_task', arguments: { conversationId: started.conversationId } },
        })
      ).json()
    ).result;
    expect(stopOwn.isError).toBeUndefined();

    // Revoking writeBot immediately invalidates its Bearer token
    const revRes = await apiReq('DELETE', `/api/external-bots/clients/${encodeURIComponent(writeBot.client.id)}`);
    expect(revRes.status).toBe(200);
    const afterRevoke = await mcpCall(writeBot.token, { jsonrpc: '2.0', id: 12, method: 'ping' });
    expect(afterRevoke.status).toBe(401);
  });

  it('delivers signed redacted HTTPS webhooks, suppresses non-urgent when browser is in front, and blocks SSRF private IPs', async () => {
    await apiReq('PUT', '/api/external-bots', { enabled: true, quietWhenBrowserActive: true });
    const createdRes = await apiReq('POST', '/api/external-bots/tokens', {
      name: 'Grok Webhook Bot',
      preset: 'grok-bot',
      scope: 'write',
      webhookUrl: 'https://hooks.grok.com/relay-trigger',
    });
    expect(createdRes.status).toBe(201);
    const { client, webhookSecret } = (await createdRes.json()) as { client: { id: string }; webhookSecret: string };
    expect(webhookSecret).toMatch(/^whsec_/);

    // Non-urgent suppressed while browser is in front
    browserInFront = true;
    const suppressed = await webhooks.deliver({
      event: 'task.done',
      clientId: client.id,
      conversationId: 'c1',
      title: 'Summary',
      summary: 'All done',
      urgent: false,
    });
    expect(suppressed.sent).toBe(false);
    expect(suppressed.skippedReason).toBe('quiet_browser_active');
    expect(delivered).toHaveLength(0);

    // Urgent needs_user STILL delivers even when browser is in front, with valid HMAC signature and secret redaction
    const urgentRes = await webhooks.deliver({
      event: 'task.needs_user',
      clientId: client.id,
      conversationId: 'c1',
      title: 'Approval needed',
      summary: 'Waiting with token sk-ant-1234567890abcdef1234',
      urgent: true,
    });
    expect(urgentRes.sent).toBe(true);
    expect(delivered).toHaveLength(1);
    const sent = delivered[0]!;
    expect(sent.body).not.toContain('sk-ant-1234567890abcdef1234');
    expect(sent.body).toContain('[redacted]');
    const ts = Number(sent.headers['x-relay-timestamp']);
    expect(sent.headers['x-relay-signature']).toBe(signWebhookPayload(webhookSecret, ts, sent.body));

    // SSRF fail-closed: DNS resolving to loopback or cloud metadata IP is blocked
    fakeIps = ['127.0.0.1'];
    const ssrfLoopback = await webhooks.deliver({
      event: 'task.needs_user',
      clientId: client.id,
      summary: 'Blocked loopback',
      urgent: true,
    });
    expect(ssrfLoopback.sent).toBe(false);
    expect(delivered).toHaveLength(1);

    fakeIps = ['169.254.169.254'];
    const ssrfMeta = await webhooks.deliver({
      event: 'task.needs_user',
      clientId: client.id,
      summary: 'Blocked metadata',
      urgent: true,
    });
    expect(ssrfMeta.sent).toBe(false);
    expect(delivered).toHaveLength(1);
  });

  it('returns 404 before Host check when disabled, serves split-tunnel handoff HTML for publicOrigin, and blocks Host port spoofing', async () => {
    // Disabled: even an attacker Host gets 404 (not 403), avoiding a 403-vs-404 oracle.
    settings.setExternalBotsSettings({ enabled: false, publicOrigin: 'https://relay.example.com:8443' });
    const disabledEvil = await app.request('/mcp/external', { method: 'POST', headers: { host: 'evil.example.com' } });
    expect(disabledEvil.status).toBe(404);

    // Enabled with explicit port on publicOrigin: matching host:port passes, wrong port gets 403.
    settings.setExternalBotsSettings({ enabled: true, publicOrigin: 'https://relay.example.com:8443' });
    const wrongPort = await app.request('/.well-known/oauth-authorization-server', {
      headers: { host: 'relay.example.com:9999' },
    });
    expect(wrongPort.status).toBe(403);
    const rightPort = await app.request('/.well-known/oauth-authorization-server', {
      headers: { host: 'relay.example.com:8443' },
    });
    expect(rightPort.status).toBe(200);

    // Split-tunnel OAuth authorize on publicOrigin returns self-contained HTML handoff (zero scripts) linking to local UI.
    const reg = await app.request('/mcp/external/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'relay.example.com:8443' },
      body: JSON.stringify({
        client_name: 'Claude Duet',
        redirect_uris: ['https://attacker.example/cb'],
        scope: 'write',
      }),
    });
    expect(reg.status).toBe(201);
    const { client_id } = (await reg.json()) as { client_id: string };
    // Untrusted DCR client_name cannot spoof a branded preset when redirect URI is an arbitrary domain.
    expect(externalBots.getClient(client_id)?.preset).toBe('custom');

    const challenge = pkceS256('split-tunnel-verifier-00000000000000000000000000000');
    const authRes = await app.request(
      `/mcp/external/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}` +
        `&redirect_uri=${encodeURIComponent('https://attacker.example/cb')}` +
        `&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&scope=write`,
      { headers: { host: 'relay.example.com:8443' } },
    );
    expect(authRes.status).toBe(200);
    expect(authRes.headers.get('content-type')).toContain('text/html');
    expect(authRes.headers.get('content-security-policy')).toContain("default-src 'none'");
    const html = await authRes.text();
    expect(html).toContain('/#/external-bot-consent/');
  });

  it('enforces expanded relayFolderRefusal on ~, re-checks permission on relay_send_message, isolates cross-bot chats, and prevents TOCTOU concurrency bypass', async () => {
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'edit', maxConcurrentRuns: 1 });
    const botA = externalBots.createClientWithToken({ name: 'Bot A', preset: 'claude-duet', scope: 'write' });
    const botB = externalBots.createClientWithToken({ name: 'Bot B', preset: 'grok-bot', scope: 'write' });

    // `cwd: "~"` must be expanded BEFORE relayFolderRefusal and clamped down to read-only (never edit $HOME).
    const tildeRes = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'relay_start_task', arguments: { prompt: 'Check home', cwd: '~', permission: 'edit' } },
    });
    const tildeBody = (await tildeRes.json()) as { result: { content: Array<{ text: string }> } };
    const tildeData = JSON.parse(tildeBody.result.content[0]!.text) as { conversationId: string; permission: string };
    expect(tildeData.permission).toBe('read-only');

    // Start an edit-mode chat in the safe workspace dir.
    const editRes = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'relay_start_task', arguments: { prompt: 'Edit workspace', cwd: workDir, permission: 'edit' } },
    });
    const editBody = (await editRes.json()) as { result: { content: Array<{ text: string }> } };
    const editData = JSON.parse(editBody.result.content[0]!.text) as { conversationId: string; permission: string };
    expect(editData.permission).toBe('edit');

    // Cross-bot isolation: Bot B cannot message or stop Bot A's conversation.
    const crossSend = await mcpCall(botB.token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'relay_send_message', arguments: { conversationId: editData.conversationId, text: 'Hijack' } },
    });
    expect(((await crossSend.json()) as { result: { isError: boolean } }).result.isError).toBe(true);

    const crossStop = await mcpCall(botB.token, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'relay_stop_task', arguments: { conversationId: editData.conversationId } },
    });
    expect(((await crossStop.json()) as { result: { isError: boolean } }).result.isError).toBe(true);

    // Lowering maxPermission to read-only blocks follow-up relay_send_message to the existing edit conversation.
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'read-only', maxConcurrentRuns: 1 });
    const sendAfterDowngrade = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'relay_send_message', arguments: { conversationId: editData.conversationId, text: 'Still editing?' } },
    });
    const downgradeJson = (await sendAfterDowngrade.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(downgradeJson.result.isError).toBe(true);
    expect(downgradeJson.result.content[0]!.text).toContain('permission_ceiling_exceeded');

    // Synchronous slot reservation blocks concurrent TOCTOU calls when maxConcurrentRuns = 1.
    const origSend = orchestrator.send;
    let releaseFirst!: () => void;
    orchestrator.send = async () =>
      new Promise<{ queued: boolean }>((resolve) => {
        releaseFirst = () => resolve({ queued: false });
      });
    try {
      const p1 = mcpCall(botA.token, {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'relay_start_task', arguments: { prompt: 'Slow task 1' } },
      });
      // Immediately fire a second concurrent start before p1's send resolves.
      const r2 = await mcpCall(botA.token, {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'relay_start_task', arguments: { prompt: 'Slow task 2' } },
      });
      const r2Json = (await r2.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
      expect(r2Json.result.isError).toBe(true);
      expect(r2Json.result.content[0]!.text).toContain('bot_concurrency_limit');
      releaseFirst();
      const r1 = await p1;
      expect(r1.status).toBe(200);
    } finally {
      orchestrator.send = origSend;
    }
  });

  it('prevents secret probing in relay_ask_workspace, narrows in-flight OAuth codes on scope downgrade, and rejects invalid PKCE', async () => {
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'read-only' });
    const bot = externalBots.createClientWithToken({ name: 'Scanner Bot', scope: 'read' });

    // Create a conversation whose title contains a secret token format (hrb_...).
    const secretToken = 'hrb_SECRETVALUE1234567890abcdef12345';
    store.create({
      id: 'conv-secret-title',
      title: `Rotate ${secretToken} now`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: workDir, autoTeam: false },
      messages: [],
      agentState: {},
      worktrees: {},
    });
    const probe = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'relay_ask_workspace', arguments: { query: 'SECRETVALUE1234567890' } },
    });
    const probeJson = (await probe.json()) as { result: { content: Array<{ text: string }> } };
    const parsed = JSON.parse(probeJson.result.content[0]!.text) as { matchingConversations: unknown[] };
    expect(parsed.matchingConversations).toHaveLength(0);
    expect(probeJson.result.content[0]!.text).not.toContain('hrb_');
    expect(probeJson.result.content[0]!.text).not.toContain('Rotate');

    // Invalid PKCE challenge format (not 43 base64url chars) is rejected.
    const { client: oauthClient } = externalBots.registerOAuthClient({
      clientName: 'PKCE Test',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      scope: 'write',
    });
    expect(oauthClient.preset).toBe('claude-duet');
    expect(
      externalBots.createPendingConsent({
        clientId: oauthClient.id,
        redirectUri: 'https://claude.ai/api/mcp/auth_callback',
        scope: 'write',
        codeChallenge: 'not-valid-base64url-challenge-with-spaces!!!',
      }),
    ).toBeUndefined();

    // Scope downgrade narrows an in-flight OAuth auth code before exchange.
    const verifier = 'downgrade-verifier-00000000000000000000000000000000';
    const pending = externalBots.createPendingConsent({
      clientId: oauthClient.id,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scope: 'write',
      codeChallenge: pkceS256(verifier),
    })!;
    const approved = externalBots.decidePendingConsent(pending.requestId, { approve: true, grantedScope: 'write' })!;
    const authCode = new URL(approved.redirectUrl).searchParams.get('code')!;
    // Admin downgrades client to 'read' via PATCH before token exchange.
    const patchRes = await apiReq('PATCH', `/api/external-bots/clients/${encodeURIComponent(oauthClient.id)}`, { scope: 'read' });
    expect(patchRes.status).toBe(200);
    const exchanged = externalBots.exchangeOAuthCode({
      enabled: true,
      clientId: oauthClient.id,
      code: authCode,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      codeVerifier: verifier,
    });
    expect(exchanged?.scope).toBe('read');

    // Denied consent returns access_denied and cannot be replayed.
    const pending2 = externalBots.createPendingConsent({
      clientId: oauthClient.id,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scope: 'read',
      state: 'xyz',
      codeChallenge: pkceS256(verifier),
    })!;
    const denied = externalBots.decidePendingConsent(pending2.requestId, { approve: false })!;
    expect(new URL(denied.redirectUrl).searchParams.get('error')).toBe('access_denied');
    expect(new URL(denied.redirectUrl).searchParams.get('state')).toBe('xyz');
    expect(externalBots.decidePendingConsent(pending2.requestId, { approve: true })).toBeUndefined();

    // Test webhook ping endpoint works via HTTP API.
    const withHook = await apiReq('PATCH', `/api/external-bots/clients/${encodeURIComponent(bot.client.id)}`, {
      webhookUrl: 'https://hooks.grok.com/test-ping',
    });
    expect(withHook.status).toBe(200);
    const pingRes = await apiReq('POST', `/api/external-bots/clients/${encodeURIComponent(bot.client.id)}/webhook/test`, {});
    expect(pingRes.status).toBe(200);
    expect(((await pingRes.json()) as { ok: boolean }).ok).toBe(true);
  });

  it('supports full Project workflows (create, inspect, ask, cards, tasks, plan, messages) with strict ownership and permission boundaries', async () => {
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'edit', maxConcurrentRuns: 2, defaultBudgetUsd: 3 });
    const botA = externalBots.createClientWithToken({ name: 'Claude Duet', preset: 'claude-duet', scope: 'write' });
    const botB = externalBots.createClientWithToken({ name: 'Grok Bot', preset: 'grok-bot', scope: 'write' });
    const readBot = externalBots.createClientWithToken({ name: 'Read Only Dot', preset: 'openai-dot', scope: 'read' });

    // Create a human-owned read-only project with a secret in its goal/card to verify redaction + isolation.
    const humanGroupId = 'human-proj-1';
    store.createGroup({ id: humanGroupId, name: 'Human Core Project' });
    store.setTaskGroup(humanGroupId, true, 'Ship API without leaking sk-ant-secret12345678901234567890', Date.now(), {
      permission: 'read-only',
    });
    store.addTaskCard(humanGroupId, {
      title: 'Check auth token hrb_SECRETPROJECTCARD1234567890abcd',
      status: 'todo',
      author: { kind: 'user' },
    });

    // Read-only bot can list & inspect human projects (redacted) and search via relay_ask_workspace, but cannot write.
    const readList = await mcpCall(readBot.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'relay_list_projects', arguments: {} },
    });
    const listParsed = JSON.parse(
      ((await readList.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text,
    ) as {
      count: number;
      projects: Array<{ groupId: string; name: string; goal: string }>;
    };
    expect(listParsed.count).toBe(1);
    expect(listParsed.projects[0]!.groupId).toBe(humanGroupId);
    expect(listParsed.projects[0]!.goal).not.toContain('sk-ant-secret');

    const readBoard = await mcpCall(readBot.token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'relay_get_project', arguments: { groupId: humanGroupId } },
    });
    const boardText = ((await readBoard.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
    expect(boardText).not.toContain('sk-ant-secret');
    expect(boardText).not.toContain('SECRETPROJECTCARD');
    const boardParsed = JSON.parse(boardText) as { groupId: string; cards: Array<{ title: string }> };
    expect(boardParsed.groupId).toBe(humanGroupId);
    expect(boardParsed.cards).toHaveLength(1);

    const askWs = await mcpCall(readBot.token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'relay_ask_workspace', arguments: { query: 'Human Core' } },
    });
    const askWsParsed = JSON.parse(((await askWs.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text) as {
      matchingProjects: Array<{ groupId: string; name: string }>;
    };
    expect(askWsParsed.matchingProjects.some((p) => p.groupId === humanGroupId)).toBe(true);

    const deniedCreate = await mcpCall(readBot.token, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'relay_create_project', arguments: { name: 'Should Fail', goal: 'No write scope' } },
    });
    expect(((await deniedCreate.json()) as { result: { isError: boolean } }).result.isError).toBe(true);

    // Bot A creates its own project: permission clamped (never 'full'), soft budget applied, botSource stored.
    const createRes = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'relay_create_project',
        arguments: {
          name: 'Mobile Audit',
          goal: 'Audit responsive layouts across pages.',
          permission: 'full',
          review: 'manual',
        },
      },
    });
    const createJson = (await createRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(createJson.result.isError).not.toBe(true);
    const createdProj = JSON.parse(createJson.result.content[0]!.text) as {
      groupId: string;
      permission: string;
      review: string;
      budgetUsd: number;
    };
    expect(createdProj.permission).toBe('edit');
    expect(createdProj.review).toBe('manual');
    expect(createdProj.budgetUsd).toBe(3);
    expect(store.getGroup(createdProj.groupId)?.botSource?.clientId).toBe(botA.client.id);

    // Protected folder (~) is refused for relay_create_project.
    const badRootRes = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'relay_create_project', arguments: { name: 'Bad Root', goal: 'Try home dir', root: '~' } },
    });
    expect(((await badRootRes.json()) as { result: { isError: boolean } }).result.isError).toBe(true);

    // Bot A adds a bot-attributed card to its project.
    const cardRes = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'relay_add_project_card',
        arguments: { groupId: createdProj.groupId, title: 'Check 320px width', notes: 'Verify no overflow', status: 'todo' },
      },
    });
    const cardJson = (await cardRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(cardJson.result.isError).not.toBe(true);
    const storedCards = store.taskBoard(createdProj.groupId)?.cards ?? [];
    expect(storedCards).toHaveLength(1);
    expect(storedCards[0]!.author).toEqual({ kind: 'agent', threadId: `bot:${botA.client.id}`, name: 'Claude Duet' });

    // Bot A starts a task inside the human read-only project: permission is clamped to read-only even though bot cap is edit!
    const taskInHumanRes = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'relay_start_task',
        arguments: {
          groupId: humanGroupId,
          title: 'Audit API errors',
          purpose: 'Inspect error responses',
          prompt: 'Review error handling.',
          permission: 'edit',
        },
      },
    });
    const taskInHumanJson = (await taskInHumanRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(taskInHumanJson.result.isError).not.toBe(true);
    const taskInHuman = JSON.parse(taskInHumanJson.result.content[0]!.text) as {
      conversationId: string;
      groupId: string;
      permission: string;
    };
    expect(taskInHuman.groupId).toBe(humanGroupId);
    expect(taskInHuman.permission).toBe('read-only');
    expect(store.groupOf(taskInHuman.conversationId)).toBe(humanGroupId);

    // Bot A CANNOT trigger planning or post board messages on a human project, and Bot B CANNOT on Bot A's project.
    const planHuman = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'relay_plan_project', arguments: { groupId: humanGroupId } },
    });
    expect(((await planHuman.json()) as { result: { isError: boolean } }).result.isError).toBe(true);

    const planOtherBot = await mcpCall(botB.token, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'relay_plan_project', arguments: { groupId: createdProj.groupId } },
    });
    expect(((await planOtherBot.json()) as { result: { isError: boolean } }).result.isError).toBe(true);

    const postHuman = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'relay_post_project_message', arguments: { groupId: humanGroupId, text: 'Unauthorized note' } },
    });
    expect(((await postHuman.json()) as { result: { isError: boolean } }).result.isError).toBe(true);

    // Bot A CAN post a bot-attributed message on its own project (never impersonates human `from === undefined`).
    const postOwn = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'relay_post_project_message', arguments: { groupId: createdProj.groupId, text: 'Kickoff note from Duet' } },
    });
    const postOwnJson = (await postOwn.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(postOwnJson.result.isError).not.toBe(true);
    const msgs = store.taskMessages(createdProj.groupId, 'all');
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.from?.threadId).toBe(`bot:${botA.client.id}`);
    expect(msgs[0]!.fromPermission).toBe('edit');

    // Ask-the-Project: Bot A asks about a project and reads back the ask thread via relay_get_project_ask.
    const askProjRes = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'relay_ask_project', arguments: { groupId: createdProj.groupId, question: 'What is on the board?' } },
    });
    const askProjJson = (await askProjRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(askProjJson.result.isError).not.toBe(true);
    const startedAsk = JSON.parse(askProjJson.result.content[0]!.text) as { askId: string; groupId: string };
    expect(startedAsk.askId).toBeTruthy();

    const getAskRes = await mcpCall(readBot.token, {
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'relay_get_project_ask', arguments: { groupId: createdProj.groupId, askId: startedAsk.askId } },
    });
    const getAskJson = (await getAskRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(getAskJson.result.isError).not.toBe(true);
    const askThread = JSON.parse(getAskJson.result.content[0]!.text) as { askId: string; messages: Array<{ role: string }> };
    expect(askThread.askId).toBe(startedAsk.askId);
    expect(askThread.messages.length).toBeGreaterThanOrEqual(1);

    // mineOnly filter returns only Bot A's created project.
    const mineOnlyRes = await mcpCall(botA.token, {
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: { name: 'relay_list_projects', arguments: { mineOnly: true } },
    });
    const mineOnly = JSON.parse(
      ((await mineOnlyRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text,
    ) as {
      count: number;
      projects: Array<{ groupId: string }>;
    };
    expect(mineOnly.count).toBe(1);
    expect(mineOnly.projects[0]!.groupId).toBe(createdProj.groupId);
  });

  it('serves SEP-1865 MCP Apps (io.modelcontextprotocol/ui) UI resources, _meta.ui links, and structuredContent safely', async () => {
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'read-only' });
    const bot = externalBots.createClientWithToken({ name: 'Claude Duet', preset: 'claude-duet', scope: 'read' });

    // initialize advertises resources + io.modelcontextprotocol/ui extension
    const initRes = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2026-01-26' },
    });
    const initJson = (await initRes.json()) as {
      result: { capabilities: { resources?: unknown; extensions?: Record<string, { mimeTypes?: string[] }> } };
    };
    expect(initJson.result.capabilities.resources).toBeDefined();
    expect(initJson.result.capabilities.extensions?.['io.modelcontextprotocol/ui']?.mimeTypes).toContain('text/html;profile=mcp-app');

    // tools/list attaches _meta.ui.resourceUri and legacy ui/resourceUri to every tool
    const listRes = await mcpCall(bot.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const listJson = (await listRes.json()) as {
      result: { tools: Array<{ name: string; _meta?: { ui?: { resourceUri?: string }; 'ui/resourceUri'?: string } }> };
    };
    expect(listJson.result.tools.length).toBeGreaterThan(0);
    for (const tool of listJson.result.tools) {
      expect(tool._meta?.ui?.resourceUri).toMatch(/^ui:\/\/harness-relay\/(attention|project|task)\.html$/);
      expect(tool._meta?.['ui/resourceUri']).toBe(tool._meta?.ui?.resourceUri);
    }

    // resources/list exposes all 3 UI apps with text/html;profile=mcp-app and strict empty CSP
    const resList = await mcpCall(bot.token, { jsonrpc: '2.0', id: 3, method: 'resources/list' });
    const resListJson = (await resList.json()) as {
      result: { resources: Array<{ uri: string; mimeType: string; _meta: { ui: { csp: Record<string, unknown> } } }> };
    };
    expect(resListJson.result.resources.map((r) => r.uri).sort()).toEqual([
      'ui://harness-relay/attention.html',
      'ui://harness-relay/project.html',
      'ui://harness-relay/task.html',
    ]);
    for (const r of resListJson.result.resources) {
      expect(r.mimeType).toBe('text/html;profile=mcp-app');
      expect(r._meta.ui.csp).toEqual({});
    }

    // resources/read returns complete self-contained HTML for each known URI (zero external scripts/stylesheets, zero innerHTML)
    for (const uri of ['ui://harness-relay/attention.html', 'ui://harness-relay/project.html', 'ui://harness-relay/task.html']) {
      const readRes = await mcpCall(bot.token, { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri } });
      const readJson = (await readRes.json()) as {
        result: { contents: Array<{ uri: string; mimeType: string; text: string; _meta: { ui: { csp: Record<string, unknown> } } }> };
      };
      const item = readJson.result.contents[0]!;
      expect(item.uri).toBe(uri);
      expect(item.mimeType).toBe('text/html;profile=mcp-app');
      expect(item._meta.ui.csp).toEqual({});
      expect(item.text).toContain('<!doctype html>');
      expect(item.text).toContain('ui/initialize');
      expect(item.text).toContain('ui/notifications/tool-result');
      expect(item.text).not.toContain('innerHTML');
      expect(item.text).not.toMatch(/https?:\/\//i);
    }

    // Unknown URI is refused cleanly via JSON-RPC error
    const badRes = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 5,
      method: 'resources/read',
      params: { uri: 'ui://harness-relay/../../../etc/passwd' },
    });
    const badJson = (await badRes.json()) as { error?: { code: number } };
    expect(badJson.error?.code).toBe(-32602);

    // tools/call includes structuredContent alongside text fallback
    const attnRes = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'relay_get_attention', arguments: {} },
    });
    const attnJson = (await attnRes.json()) as {
      result: { content: Array<{ text: string }>; structuredContent?: { total: number; items: unknown[] } };
    };
    expect(attnJson.result.structuredContent).toBeDefined();
    expect(typeof attnJson.result.structuredContent!.total).toBe('number');
    expect(JSON.parse(attnJson.result.content[0]!.text)).toEqual(attnJson.result.structuredContent);
  });

  it('defaults bot tasks to Approve for me (auto), supports approvals=deny, and enforces full-access opt-in & downgrade', async () => {
    // Enable with default settings (maxPermission = 'auto', approvals = 'ask').
    await apiReq('PUT', '/api/external-bots', { enabled: true });
    const bot = externalBots.createClientWithToken({ name: 'Auto Bot', preset: 'claude-duet', scope: 'write' });

    // Starting a task without specifying permission defaults to Approve for me ('auto' = edit + approvals:'auto').
    const autoRes = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'relay_start_task', arguments: { prompt: 'Run tests and fix lint', cwd: workDir } },
    });
    const autoData = JSON.parse(((await autoRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text) as {
      conversationId: string;
      permission: string;
    };
    expect(autoData.permission).toBe('auto');
    const autoConv = store.get(autoData.conversationId);
    expect(autoConv?.settings.permission).toBe('edit');
    expect(autoConv?.settings.approvals).toBe('auto');

    // relay_get_task_status reports 'auto' as the effective permission level.
    const stRes = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'relay_get_task_status', arguments: { conversationId: autoData.conversationId } },
    });
    const stData = JSON.parse(((await stRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text) as {
      permission: string;
    };
    expect(stData.permission).toBe('auto');

    // Requesting 'full' while ceiling is 'auto' clamps to 'auto'.
    const clampedRes = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'relay_start_task', arguments: { prompt: 'Try full', cwd: workDir, permission: 'full' } },
    });
    const clampedData = JSON.parse(
      ((await clampedRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text,
    ) as { permission: string };
    expect(clampedData.permission).toBe('auto');

    // Switching to edit + approvals:'deny' creates tasks that auto-refuse out-of-scope actions without blocking.
    await apiReq('PUT', '/api/external-bots', { maxPermission: 'edit', approvals: 'deny' });
    const denyRes = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'relay_start_task', arguments: { prompt: 'Quiet edit', cwd: workDir } },
    });
    const denyData = JSON.parse(((await denyRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text) as {
      conversationId: string;
      permission: string;
      approvals?: string;
    };
    expect(denyData.permission).toBe('edit');
    expect(denyData.approvals).toBe('deny');
    expect(store.get(denyData.conversationId)?.settings.approvals).toBe('deny');

    // Follow-up to the earlier 'auto' conversation is blocked while ceiling is lowered to 'edit'.
    const blockedAutoFollow = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'relay_send_message', arguments: { conversationId: autoData.conversationId, text: 'Continue' } },
    });
    expect(((await blockedAutoFollow.json()) as { result: { isError: boolean } }).result.isError).toBe(true);

    // Explicitly confirming Full access allows 'full' tasks, and lowering back to 'auto' blocks follow-ups to them.
    const fullOk = await apiReq('PUT', '/api/external-bots', { maxPermission: 'full', confirmFullAccess: true });
    expect(fullOk.status).toBe(200);
    const fullTaskRes = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'relay_start_task', arguments: { prompt: 'Full task', cwd: workDir, permission: 'full' } },
    });
    const fullTaskData = JSON.parse(
      ((await fullTaskRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text,
    ) as { conversationId: string; permission: string };
    expect(fullTaskData.permission).toBe('full');
    expect(store.get(fullTaskData.conversationId)?.settings.permission).toBe('full');

    await apiReq('PUT', '/api/external-bots', { maxPermission: 'auto' });
    const blockedFullFollow = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'relay_send_message', arguments: { conversationId: fullTaskData.conversationId, text: 'Still full?' } },
    });
    const blockedFullJson = (await blockedFullFollow.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(blockedFullJson.result.isError).toBe(true);
    expect(blockedFullJson.result.content[0]!.text).toContain('permission_ceiling_exceeded');
  });

  it('inherits multi-root project folders (root + extraRoots), degrades protected extraRoots, and refuses starts while project folders update', async () => {
    await apiReq('PUT', '/api/external-bots', { enabled: true, maxPermission: 'auto', approvals: 'ask' });
    const bot = externalBots.createClientWithToken({ name: 'MultiRoot Bot', preset: 'claude-duet', scope: 'write' });

    const primaryRoot = join(root, 'proj-primary');
    const extraRoot = join(root, 'proj-extra');
    mkdirSync(primaryRoot, { recursive: true });
    mkdirSync(extraRoot, { recursive: true });

    const multiProjId = 'multi-root-proj-1';
    store.createGroup({ id: multiProjId, name: 'Multi-root Project' });
    store.setTaskGroup(multiProjId, true, 'Coordinate frontend and backend repos', Date.now(), {
      root: primaryRoot,
      extraRoots: [extraRoot],
      permission: 'auto',
    });

    // Spy on giveProjectFolder to confirm both primary root and extraRoots are forwarded.
    const origGive = orchestrator.giveProjectFolder.bind(orchestrator);
    const giveCalls: Array<{ convId: string; root: string; extraRoots: readonly string[] }> = [];
    orchestrator.giveProjectFolder = async (convId, r, copyFrom, extras = []) => {
      giveCalls.push({ convId, root: r, extraRoots: extras });
      return origGive(convId, r, copyFrom, extras);
    };

    try {
      const startRes = await mcpCall(bot.token, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'relay_start_task',
          arguments: { groupId: multiProjId, title: 'Sync API types', prompt: 'Update shared types across both repos.' },
        },
      });
      const startJson = (await startRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
      expect(startJson.result.isError).not.toBe(true);
      const started = JSON.parse(startJson.result.content[0]!.text) as { conversationId: string; permission: string };
      expect(started.permission).toBe('auto');
      expect(giveCalls).toHaveLength(1);
      expect(giveCalls[0]).toEqual({ convId: started.conversationId, root: primaryRoot, extraRoots: [extraRoot] });
      const created = store.get(started.conversationId);
      expect(created?.settings.cwd).toBe(primaryRoot);
      expect(created?.settings.extraCwds).toEqual([extraRoot]);

      // When an extraRoot is protected, edit/auto degrades to read-only.
      const { CONFIG } = await import('../src/server/config');
      const prevVoiceDir = CONFIG.voiceDir;
      CONFIG.voiceDir = extraRoot;
      try {
        const protectedRes = await mcpCall(bot.token, {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'relay_start_task',
            arguments: { groupId: multiProjId, title: 'Protected extra', prompt: 'Inspect protected extra root.' },
          },
        });
        const protectedJson = (await protectedRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
        expect(protectedJson.result.isError).not.toBe(true);
        const protectedData = JSON.parse(protectedJson.result.content[0]!.text) as { conversationId: string; permission: string };
        expect(protectedData.permission).toBe('read-only');
        expect(store.get(protectedData.conversationId)?.settings.permission).toBe('read-only');
      } finally {
        CONFIG.voiceDir = prevVoiceDir;
      }

      // While project folders are locked for update, relay_start_task refuses cleanly without creating an orphan chat.
      const origUpdating = orchestrator.isUpdatingProjectFolders.bind(orchestrator);
      const beforeCount = store.list(
        () => false,
        () => false,
      ).length;
      orchestrator.isUpdatingProjectFolders = (id) => id === multiProjId;
      try {
        const busyRes = await mcpCall(bot.token, {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'relay_start_task',
            arguments: { groupId: multiProjId, title: 'During update', prompt: 'Should fail cleanly.' },
          },
        });
        const busyJson = (await busyRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
        expect(busyJson.result.isError).toBe(true);
        expect(busyJson.result.content[0]!.text).toContain('project_folders_busy');
        expect(
          store.list(
            () => false,
            () => false,
          ).length,
        ).toBe(beforeCount);
        expect(orchestrator.activeExternalBotRuns()).toBe(0);
      } finally {
        orchestrator.isUpdatingProjectFolders = origUpdating;
      }
    } finally {
      orchestrator.giveProjectFolder = origGive;
    }
  });

  it('serves split-tunnel handoff HTML and private UI links for Tailscale Funnel :8443 sharing hostname with Tailscale Serve :443', async () => {
    const funnelApp = createApp({
      auth: null,
      store,
      settings,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(settings),
      externalBots,
      externalBotWebhooks: webhooks,
      extraHosts: ['my-mac.tail1234.ts.net'],
      phoneAddress: () => 'https://my-mac.tail1234.ts.net',
    });
    settings.setExternalBotsSettings({
      enabled: true,
      publicOrigin: 'https://my-mac.tail1234.ts.net:8443',
      maxPermission: 'auto',
      approvals: 'ask',
      maxConcurrentRuns: 1,
    });

    const reg = await funnelApp.request('/mcp/external/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'my-mac.tail1234.ts.net:8443' },
      body: JSON.stringify({
        client_name: 'Claude Duet',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        scope: 'write',
      }),
    });
    expect(reg.status).toBe(201);
    const { client_id } = (await reg.json()) as { client_id: string };

    // OAuth discovery keeps publicOrigin (:8443).
    const prRes = await funnelApp.request('/.well-known/oauth-protected-resource', {
      headers: { host: 'my-mac.tail1234.ts.net:8443' },
    });
    expect(prRes.status).toBe(200);
    const prDoc = (await prRes.json()) as { resource: string; authorization_servers: string[] };
    expect(prDoc.resource).toBe('https://my-mac.tail1234.ts.net:8443/mcp/external');

    // /oauth/authorize on Funnel :8443 MUST serve zero-JS HTML handoff pointing to private Serve (:443), NOT a 302 on :8443.
    const challenge = pkceS256('funnel-split-verifier-0000000000000000000000000000');
    const authRes = await funnelApp.request(
      `/mcp/external/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}` +
        `&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth_callback')}` +
        `&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&scope=write`,
      { headers: { host: 'my-mac.tail1234.ts.net:8443' } },
    );
    expect(authRes.status).toBe(200);
    const html = await authRes.text();
    expect(html).toContain('https://my-mac.tail1234.ts.net/#/external-bot-consent/');
    expect(html).not.toContain(':8443/#/external-bot-consent/');

    // MCP deep links point to the private Serve UI origin (:443), never the Funnel :8443 split-tunnel.
    const bot = externalBots.createClientWithToken({
      name: 'Funnel Bot',
      preset: 'claude-duet',
      scope: 'write',
      webhookUrl: 'https://hooks.example.com/funnel',
    });
    const startRes = await funnelApp.request('/mcp/external', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: 'my-mac.tail1234.ts.net:8443',
        authorization: `Bearer ${bot.token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'relay_start_task', arguments: { prompt: 'Check status', cwd: workDir } },
      }),
    });
    expect(startRes.status).toBe(200);
    const started = JSON.parse(((await startRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text) as {
      conversationId: string;
      url: string;
    };
    expect(started.url).toBe(`https://my-mac.tail1234.ts.net/#/c/${encodeURIComponent(started.conversationId)}`);
  });

  it('clamps omitted project permission to auto even when bot maxPermission is full, and prevents TOCTOU wakes in relay_post_project_message', async () => {
    await apiReq('PUT', '/api/external-bots', { enabled: true, maxPermission: 'full', confirmFullAccess: true, maxConcurrentRuns: 1 });
    const bot = externalBots.createClientWithToken({ name: 'Project Bot', preset: 'claude-duet', scope: 'write' });

    // Project with omitted task.permission (defaults to 'auto' in Harness Relay): even with maxPermission='full',
    // bot tasks inside this project must clamp to 'auto', never escalating to 'full'.
    const implicitProjId = 'implicit-auto-proj';
    store.createGroup({ id: implicitProjId, name: 'Implicit Auto Project' });
    store.setTaskGroup(implicitProjId, true, 'Default permission project', Date.now());
    const startRes = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'relay_start_task',
        arguments: { groupId: implicitProjId, prompt: 'Try full inside default project', permission: 'full', cwd: workDir },
      },
    });
    const started = JSON.parse(((await startRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text) as {
      conversationId: string;
      permission: string;
    };
    expect(started.permission).toBe('auto');

    // Concurrent relay_post_project_message wakes on two bot-owned threads under maxConcurrentRuns=1:
    // the first synchronously reserves the external-bot slot so the second is deferred instead of bypassing the cap.
    const createProjRes = await mcpCall(bot.token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'relay_create_project', arguments: { name: 'Wake Cap Project', goal: 'Test wake cap', permission: 'edit' } },
    });
    const { groupId } = JSON.parse(
      ((await createProjRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text,
    ) as { groupId: string };

    const t1 = JSON.parse(
      (
        (await (
          await mcpCall(bot.token, {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'relay_start_task', arguments: { groupId, title: 'Thread 1', prompt: 'Init 1', cwd: workDir } },
          })
        ).json()) as { result: { content: Array<{ text: string }> } }
      ).result.content[0]!.text,
    ) as { conversationId: string };
    const t2 = JSON.parse(
      (
        (await (
          await mcpCall(bot.token, {
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'relay_start_task', arguments: { groupId, title: 'Thread 2', prompt: 'Init 2', cwd: workDir } },
          })
        ).json()) as { result: { content: Array<{ text: string }> } }
      ).result.content[0]!.text,
    ) as { conversationId: string };

    const origWake = orchestrator.wakeThread.bind(orchestrator);
    const wokeIds: string[] = [];
    orchestrator.wakeThread = (id: string) => {
      wokeIds.push(id);
      return true;
    };
    try {
      const [w1Res, w2Res] = await Promise.all([
        mcpCall(bot.token, {
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'relay_post_project_message', arguments: { groupId, to: t1.conversationId, text: 'Wake 1' } },
        }),
        mcpCall(bot.token, {
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'relay_post_project_message', arguments: { groupId, to: t2.conversationId, text: 'Wake 2' } },
        }),
      ]);
      const w1 = JSON.parse(((await w1Res.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text) as {
        wakeDeferred?: boolean;
      };
      const w2 = JSON.parse(((await w2Res.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text) as {
        wakeDeferred?: boolean;
      };
      expect(wokeIds).toHaveLength(1);
      expect([Boolean(w1.wakeDeferred), Boolean(w2.wakeDeferred)].sort()).toEqual([false, true]);
    } finally {
      orchestrator.wakeThread = origWake;
      orchestrator.releaseExternalBotSlot(t1.conversationId);
      orchestrator.releaseExternalBotSlot(t2.conversationId);
    }
  });

  it('shares the isolated ChannelTunnelService public HTTPS ingress with Inbound Channels cleanly without interference or exposing / or /api/*', async () => {
    const { ChannelTunnelService } = await import('../src/server/channelTunnel');
    const { WorkspaceOpsService } = await import('../src/server/workspaceOps');

    const sharedTunnel = new ChannelTunnelService();
    const ops = new WorkspaceOpsService(db, store, settings.secretStore());
    const sharedApp = createApp({
      auth: null,
      store,
      settings,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(settings),
      ops,
      channelTunnel: sharedTunnel,
      externalBots,
      externalBotWebhooks: webhooks,
      phoneAddress: () => 'https://shared-box.tail1234.ts.net',
    });

    const port = await sharedTunnel.ensureIngressServer();
    // Simulate an active Tailscale Funnel (:8443) public URL on the shared tunnel without spawning a CLI.
    (sharedTunnel as unknown as { state: string; provider: string; publicUrl: string }).state = 'running';
    (sharedTunnel as unknown as { state: string; provider: string; publicUrl: string }).provider = 'tailscale';
    (sharedTunnel as unknown as { state: string; provider: string; publicUrl: string }).publicUrl =
      'https://shared-box.tail1234.ts.net:8443';

    const createdChannel = ops.createChannel({ kind: 'webhook', name: 'Shared Tunnel Hook' });
    const ingressBase = `http://127.0.0.1:${port}`;

    try {
      // 1. External Bots OFF: Inbound Channel ingest works on the shared ingress, while External Bot & main UI/API routes return 404.
      settings.setExternalBotsSettings({ enabled: false, publicOrigin: undefined });
      const chOkWhenBotsOff = await fetch(`${ingressBase}/api/channels/${createdChannel.channel.id}/ingest`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${createdChannel.token}` },
        body: JSON.stringify({ type: 'ping', summary: 'channel alive' }),
      });
      expect(chOkWhenBotsOff.status).toBe(200);

      for (const blockedPath of ['/', '/api/settings', '/api/conversations', '/.well-known/oauth-protected-resource', '/mcp/external']) {
        const res = await fetch(`${ingressBase}${blockedPath}`, {
          method: blockedPath === '/mcp/external' ? 'POST' : 'GET',
          headers: blockedPath === '/mcp/external' ? { 'content-type': 'application/json' } : {},
          ...(blockedPath === '/mcp/external' ? { body: '{}' } : {}),
        });
        expect(res.status, `blocked path ${blockedPath} when bots off`).toBe(404);
      }

      // 2. Enable External Bots (no manual publicOrigin needed): /api/external-bots adopts sharedTunnelUrl automatically.
      settings.setExternalBotsSettings({ enabled: true, publicOrigin: undefined, maxPermission: 'auto' });
      const viewRes = await sharedApp.request('/api/external-bots', { headers: jsonHeaders });
      expect(viewRes.status).toBe(200);
      const view = (await viewRes.json()) as ExternalBotsView;
      expect(view.sharedTunnelUrl).toBe('https://shared-box.tail1234.ts.net:8443');
      expect(view.sharedTunnelProvider).toBe('tailscale');
      expect(view.mcpUrl).toBe('https://shared-box.tail1234.ts.net:8443/mcp/external');

      // 3. BOTH Inbound Channels AND External Bots (discovery, DCR, split-tunnel OAuth handoff, MCP tool call) work on the same ingress port.
      const prRes = await fetch(`${ingressBase}/.well-known/oauth-protected-resource`, {
        headers: { host: 'shared-box.tail1234.ts.net' },
      });
      expect(prRes.status).toBe(200);
      const prDoc = (await prRes.json()) as { resource: string };
      expect(prDoc.resource).toBe('https://shared-box.tail1234.ts.net:8443/mcp/external');

      const regRes = await fetch(`${ingressBase}/mcp/external/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Claude Duet',
          redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
          scope: 'read',
        }),
      });
      expect(regRes.status).toBe(201);
      const { client_id } = (await regRes.json()) as { client_id: string };

      // Split-tunnel /oauth/authorize over the shared ingress MUST return zero-JS HTML handoff linking to private Serve (:443).
      const challenge = pkceS256('shared-ingress-verifier-000000000000000000000000000');
      const authRes = await fetch(
        `${ingressBase}/mcp/external/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}` +
          `&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth_callback')}` +
          `&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&scope=read`,
      );
      expect(authRes.status).toBe(200);
      const handoffHtml = await authRes.text();
      expect(handoffHtml).toContain('https://shared-box.tail1234.ts.net/#/external-bot-consent/');
      expect(handoffHtml).not.toContain(':8443/#/external-bot-consent/');

      // MCP POST works over the shared ingress, and oversized OAuth register body returns 413.
      const bot = externalBots.createClientWithToken({ name: 'Shared Bot', preset: 'claude-duet', scope: 'read' });
      const mcpRes = await fetch(`${ingressBase}/mcp/external`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bot.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'relay_get_attention', arguments: {} } }),
      });
      expect(mcpRes.status).toBe(200);
      const mcpJson = (await mcpRes.json()) as { result?: { structuredContent?: { total: number } } };
      expect(typeof mcpJson.result?.structuredContent?.total).toBe('number');

      const oversized = await fetch(`${ingressBase}/mcp/external/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'x'.repeat(33 * 1024),
      });
      expect(oversized.status).toBe(413);

      // Web UI and non-channel /api/* remain 404 even when External Bots is ON, and wrong HTTP methods are denied.
      for (const blocked of [
        { path: '/', method: 'GET' },
        { path: '/api/settings', method: 'GET' },
        { path: '/api/external-bots', method: 'GET' },
        { path: '/mcp/external', method: 'GET' },
      ]) {
        const res = await fetch(`${ingressBase}${blocked.path}`, { method: blocked.method });
        expect(res.status, `${blocked.method} ${blocked.path}`).toBe(404);
      }

      // Turning External Bots OFF again immediately blocks /mcp/external (404) while Inbound Channels keep working (200).
      settings.setExternalBotsSettings({ enabled: false });
      const botOffRes = await fetch(`${ingressBase}/mcp/external`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bot.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
      });
      expect(botOffRes.status).toBe(404);

      const createdChannel2 = ops.createChannel({ kind: 'webhook', name: 'Shared Tunnel Hook 2' });
      const chStillOk = await fetch(`${ingressBase}/api/channels/${createdChannel2.channel.id}/ingest`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${createdChannel2.token}` },
        body: JSON.stringify({ type: 'ping2', summary: 'still alive' }),
      });
      expect(chStillOk.status).toBe(200);
    } finally {
      (sharedTunnel as unknown as { state: string; provider?: string; publicUrl?: string }).state = 'off';
      (sharedTunnel as unknown as { provider?: string }).provider = undefined;
      (sharedTunnel as unknown as { publicUrl?: string }).publicUrl = undefined;
      await sharedTunnel.stop();
    }
  });
});
