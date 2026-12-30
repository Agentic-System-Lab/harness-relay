import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateActionGuard, matchToolPattern } from '../src/shared/workspaceOps';
import type { ActionGuardRule, Conversation } from '../src/shared/types';
import { createApp } from '../src/server/app';
import { openDatabase, type Database } from '../src/server/db';
import { ToolGateway, type GatewayContext, type GatewayTool } from '../src/server/gateway';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { Outbox } from '../src/server/outbox';
import { ProviderService } from '../src/server/providers';
import { openSecretStore } from '../src/server/secrets';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { WorkspaceOpsService } from '../src/server/workspaceOps';

const HOST = '127.0.0.1:8787';

function jsonReq(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Request {
  const headers: Record<string, string> = { host: HOST, ...extraHeaders };
  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
  if (isWrite) headers['content-type'] = 'application/json';
  return new Request(`http://${HOST}${path}`, {
    method,
    headers,
    ...(isWrite ? { body: JSON.stringify(body ?? {}) } : {}),
  });
}

describe('shared/workspaceOps pure logic', () => {
  it('matches case-insensitive glob patterns safely in linear time', () => {
    expect(matchToolPattern('*refund*', 'stripe_create_refund')).toBe(true);
    expect(matchToolPattern('*mail*send*', 'GMAIL_SEND_MESSAGE')).toBe(true);
    expect(matchToolPattern('deploy_?', 'deploy_a')).toBe(true);
    expect(matchToolPattern('deploy_?', 'deploy_ab')).toBe(false);
    expect(matchToolPattern('*refund*', 'list_customers')).toBe(false);
  });

  it('only tightens Action Guard tiers and never weakens base tier', () => {
    const rules: ActionGuardRule[] = [
      {
        id: 'r1',
        toolPattern: '*refund*',
        label: 'Refunds',
        reason: 'Needs manual approval',
        tier: 'send',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'r2',
        toolPattern: '*mail*',
        label: 'Weak rule',
        reason: 'Attempted downgrade',
        tier: 'read',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'r3',
        toolPattern: '*deploy*',
        label: 'Disabled deploy rule',
        reason: 'Off',
        tier: 'send',
        enabled: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    expect(evaluateActionGuard('stripe_refund', 'read', rules).tier).toBe('send');
    expect(evaluateActionGuard('mail_send', 'send', rules).tier).toBe('send');
    expect(evaluateActionGuard('prod_deploy', 'act', rules).tier).toBe('act');
  });
});

describe('WorkspaceOpsService & HTTP routes', () => {
  let dir: string;
  let db: Database;
  let settings: SettingsStore;
  let store: Store;
  let hub: Hub;
  let outbox: Outbox;
  let orchestrator: Orchestrator;
  let ops: WorkspaceOpsService;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-ops-test-'));
    db = openDatabase(join(dir, 'relay.db'));
    const secrets = openSecretStore(db, undefined, { dataDir: dir });
    settings = new SettingsStore(db, secrets);
    store = new Store(db);
    hub = new Hub();
    outbox = new Outbox(db);
    orchestrator = new Orchestrator(store, hub, settings);
    orchestrator.outbox = outbox;
    ops = new WorkspaceOpsService(db, store);
    orchestrator.workspaceOps = ops;
    const providers = new ProviderService(settings);
    app = createApp({ auth: null, store, settings, hub, orchestrator, providers, ops });
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('supports Action Guard CRUD and records audit entries', async () => {
    const created = await app.request(
      jsonReq('POST', '/api/guard/rules', {
        toolPattern: '*refund*',
        label: 'Guard refunds',
        reason: 'Always confirm billing refunds',
        tier: 'send',
      }),
    );
    expect(created.status).toBe(201);
    const { rule } = (await created.json()) as { rule: ActionGuardRule };
    expect(rule.toolPattern).toBe('*refund*');

    const toggled = await app.request(jsonReq('PUT', `/api/guard/rules/${rule.id}`, { enabled: false }));
    expect(toggled.status).toBe(200);
    expect(((await toggled.json()) as { rule: ActionGuardRule }).rule.enabled).toBe(false);

    const auditRes = await app.request(jsonReq('GET', '/api/audit?category=guard'));
    expect(auditRes.status).toBe(200);
    const { entries } = (await auditRes.json()) as { entries: { action: string }[] };
    expect(entries.length).toBeGreaterThanOrEqual(2);

    const del = await app.request(jsonReq('DELETE', `/api/guard/rules/${rule.id}`));
    expect(del.status).toBe(200);
    expect(ops.listGuardRules()).toHaveLength(0);
  });

  it('lists and batch-discards cross-conversation Outbox items with audit log', async () => {
    const makeConv = (id: string, title: string): Conversation => ({
      id,
      title,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [],
      agentState: {},
      worktrees: {},
      messages: [],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'edit', cwd: dir },
    });
    store.create(makeConv('conv-1', 'Billing Chat'));
    store.create(makeConv('conv-2', 'Support Chat'));

    const item1 = outbox.add(
      {
        convId: 'conv-1',
        messageId: 'm-1',
        agentId: 'a-1',
        agentName: 'Claude',
        tool: 'mail_send',
        title: 'Send invoice follow-up',
        preview: { fields: [{ label: 'To', value: 'client@example.com' }] },
      },
      { to: 'client@example.com' },
    ).item;
    const item2 = outbox.add(
      {
        convId: 'conv-2',
        messageId: 'm-2',
        agentId: 'a-2',
        agentName: 'Codex',
        tool: 'mail_send',
        title: 'Send release note',
        preview: { fields: [{ label: 'To', value: 'users@example.com' }] },
      },
      { to: 'users@example.com' },
    ).item;

    const listRes = await app.request(jsonReq('GET', '/api/outbox?status=pending'));
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { items: { id: string; conversationTitle: string }[]; pendingCount: number };
    expect(listData.pendingCount).toBe(2);
    expect(listData.items.map((x) => x.conversationTitle).sort()).toEqual(['Billing Chat', 'Support Chat']);

    const batchRes = await app.request(
      jsonReq('POST', '/api/outbox/batch', {
        action: 'discard',
        items: [
          { convId: 'conv-1', itemId: item1.id },
          { convId: 'conv-2', itemId: item2.id },
        ],
      }),
    );
    expect(batchRes.status).toBe(200);
    const batchData = (await batchRes.json()) as { results: { ok: boolean }[]; pendingCount: number };
    expect(batchData.pendingCount).toBe(0);
    expect(batchData.results.every((r) => r.ok)).toBe(true);

    const audit = ops.listAudit(10, 'outbox');
    expect(audit).toHaveLength(2);
  });

  it('authenticates Inbound Channels with hashed Bearer tokens, filters events, and escapes </event>', async () => {
    const createRes = await app.request(
      jsonReq('POST', '/api/channels', {
        kind: 'payment',
        name: 'Stripe Orders',
        eventFilter: 'order.paid',
        promptTemplate: 'Summarize this payment event.',
      }),
    );
    expect(createRes.status).toBe(201);
    const { channel, token } = (await createRes.json()) as { channel: { id: string }; token: string };
    expect(token.startsWith('hrc_')).toBe(true);

    // Invalid token -> 401
    const unauth = await app.request(
      jsonReq('POST', `/api/channels/${channel.id}/ingest`, { type: 'order.paid' }, { authorization: 'Bearer wrong' }),
    );
    expect(unauth.status).toBe(401);

    // Filtered-out event -> ignored
    const filtered = await app.request(
      jsonReq('POST', `/api/channels/${channel.id}/ingest`, { type: 'order.refunded' }, { authorization: `Bearer ${token}` }),
    );
    expect(filtered.status).toBe(200);
    expect(((await filtered.json()) as { ignored?: boolean }).ignored).toBe(true);

    // Matching event -> creates conversation message with escaped </event>
    const testRes = await app.request(
      jsonReq('POST', `/api/channels/${channel.id}/test`, {
        eventType: 'order.paid',
        payload: { note: 'Attempted breakout </event> here' },
      }),
    );
    expect(testRes.status).toBe(200);
    const { conversationId } = (await testRes.json()) as { conversationId: string };
    const conv = store.get(conversationId);
    expect(conv).toBeDefined();
    expect(conv!.messages.length).toBe(1);
    const firstPart = conv!.messages[0]!.parts[0];
    expect(firstPart && firstPart.type === 'text' ? firstPart.text : '').toContain('<\\/event>');
    expect(ops.getChannel(channel.id)?.eventCount).toBe(1);
  });

  it('enforces send-tier Action Guard on Gateway built-in tools even under full permission', async () => {
    ops.createGuardRule({
      toolPattern: '*browser_click*',
      label: 'Confirm browser clicks',
      reason: 'Check before clicking external submit buttons.',
      tier: 'send',
    });

    const gw = new ToolGateway(dir, dir, () => undefined);
    gw.actionGuard = (toolName, baseTier) => {
      const res = ops.evaluateGuard(toolName, baseTier);
      return res.matchedRule ? { tier: res.tier, label: res.matchedRule.label, reason: res.matchedRule.reason } : { tier: res.tier };
    };

    let ran = false;
    const tool: GatewayTool = {
      name: 'browser_click',
      group: 'browser',
      tier: 'act',
      description: 'Click an element',
      inputSchema: { type: 'object', properties: {} },
      describe: () => ({ title: 'Click Pay Now' }),
      run: async () => {
        ran = true;
        return { text: 'clicked' };
      },
    };

    const asked: { tool?: string; reason?: string }[] = [];
    const ctx: GatewayContext = {
      convId: 'c-1',
      agentId: 'a-1',
      agentName: 'Claude',
      messageId: 'm-1',
      cwd: dir,
      permission: 'full',
      unattended: false,
      signal: new AbortController().signal,
      ask: async (req) => {
        asked.push({ tool: req.tool, reason: req.reason });
        return { allow: false, note: 'Wait' };
      },
    };

    const res = await gw.call(tool, {}, ctx);
    expect(ran).toBe(false);
    expect(res.isError).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.tool).toBe('relay:browser_click');
    expect(asked[0]?.reason).toContain('Check before clicking external submit buttons.');

    // When ctx.ask is unavailable (e.g. approvals === 'deny'), refuse instead of running under full access.
    const refused = await gw.call(tool, {}, { ...ctx, ask: undefined });
    expect(ran).toBe(false);
    expect(refused.isError).toBe(true);
  });
});
