import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RELAY_CAPABILITIES_TOOL,
  RELAY_REQUEST_TOOL,
  capabilitySettingsHref,
  isSafeSettingsHref,
  matchesCapabilityQuery,
  toolRequestAllowed,
  toolRequestApplyAction,
} from '../src/shared/capabilities';
import type { AgentConfig, Conversation, Permission, Provider } from '../src/shared/types';
import { capabilityTools, listCapabilities, type CapabilityDeps } from '../src/server/capabilities';
import { openDatabase } from '../src/server/db';
import { ToolGateway, type GatewayContext } from '../src/server/gateway';
import { withLang } from '../src/server/i18n';
import { Outbox } from '../src/server/outbox';
import { buildBriefing } from '../src/server/prompt';
import { openSecretStore } from '../src/server/secrets';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function makeHarness(
  o: {
    provider?: Provider;
    permission?: Permission;
    agentTools?: Record<string, boolean>;
    desktopAvailable?: boolean;
    npxAvailable?: boolean;
    chromeAvailable?: boolean;
    githubReady?: boolean;
    teamsReady?: boolean;
    gwsReady?: boolean;
    outlookPsReady?: boolean;
    computerReady?: boolean;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-cap-'));
  const db = openDatabase(join(dir, 'relay.db'));
  const store = new Store(db);
  const settings = new SettingsStore(db, openSecretStore(db, undefined, { dataDir: dir }));
  const outbox = new Outbox(db);

  settings.tools.browserStatus = () => ({ using: '/usr/bin/chromium' });
  settings.tools.localChromeProbe = () => ({
    desktopAvailable: o.desktopAvailable ?? true,
    npxAvailable: o.npxAvailable ?? true,
    chromeAvailable: o.chromeAvailable ?? true,
  });
  settings.tools.localChromeNpx = () => ((o.npxAvailable ?? true) ? '/usr/bin/npx' : undefined);
  settings.tools.localChromeRelayPorts = () => [8787];

  const agentA: AgentConfig = {
    id: 'agent-1',
    name: 'Claude',
    provider: o.provider ?? 'claude',
    role: 'Developer',
    ...(o.agentTools ? { tools: { ...o.agentTools } } : {}),
  };
  const agentB: AgentConfig = {
    id: 'agent-2',
    name: 'Codex',
    provider: 'codex',
    role: 'Reviewer',
  };
  const conv: Conversation = {
    id: 'conv-1',
    title: 'Capability test',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    agents: [agentA, agentB],
    settings: {
      mode: 'roundtable',
      rounds: 2,
      maxHops: 8,
      cwd: dir,
      permission: o.permission ?? 'edit',
    },
    messages: [],
    agentState: {},
    worktrees: {},
  };
  store.create(conv);

  const emitted: Conversation[] = [];
  const deps: CapabilityDeps = {
    store,
    settings,
    outbox,
    emitConversation: (c) => emitted.push(c),
    probe: {
      github: async () => Boolean(o.githubReady),
      teams: async () => Boolean(o.teamsReady),
      gws: () => Boolean(o.gwsReady),
      outlookPs: () => Boolean(o.outlookPsReady),
      computer: () => Boolean(o.computerReady),
    },
  };

  cleanups.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const tools = capabilityTools(deps);
  const listTool = tools.find((t) => t.name === RELAY_CAPABILITIES_TOOL)!;
  const reqTool = tools.find((t) => t.name === RELAY_REQUEST_TOOL)!;

  const makeCtx = (overrides: Partial<GatewayContext> = {}): GatewayContext => ({
    convId: conv.id,
    agentId: agentA.id,
    agentName: agentA.name,
    provider: agentA.provider,
    messageId: 'msg-1',
    cwd: dir,
    permission: o.permission ?? 'edit',
    lang: 'en',
    unattended: false,
    signal: new AbortController().signal,
    ...overrides,
  });

  return { dir, db, store, settings, outbox, conv, agentA, agentB, deps, emitted, listTool, reqTool, makeCtx };
}

describe('shared capabilities policy and helpers', () => {
  it('validates safe in-app Settings hash links and rejects external or script URLs', () => {
    expect(capabilitySettingsHref('local_browser')).toBe('#/settings/apps/browser');
    expect(capabilitySettingsHref('app', 'notion')).toBe('#/settings/apps/notion');
    expect(capabilitySettingsHref('app', 'unknown-app')).toBe('#/settings/apps');
    expect(capabilitySettingsHref('mcp', 'abc')).toBe('#/settings/tools/mcp');
    expect(capabilitySettingsHref('skill', '/tmp/s')).toBe('#/settings/tools/skills');
    expect(capabilitySettingsHref('recommended', 'mcp:context7')).toBe('#/settings/apps');

    expect(isSafeSettingsHref('#/settings/apps/browser')).toBe(true);
    expect(isSafeSettingsHref('#/settings/tools/mcp')).toBe(true);
    expect(isSafeSettingsHref('#/settings/apps')).toBe(true);
    expect(isSafeSettingsHref('javascript:alert(1)')).toBe(false);
    expect(isSafeSettingsHref('https://evil.example.com/#/settings/apps')).toBe(false);
    expect(isSafeSettingsHref('#/c/123')).toBe(false);
    expect(isSafeSettingsHref('#/settings/apps/../../etc')).toBe(false);
    expect(isSafeSettingsHref(undefined)).toBe(false);
  });

  it('matches natural-language English and Traditional Chinese capability queries', () => {
    const lb = {
      id: 'local_browser',
      name: 'Local Browser (Personal Chromium)',
      summary: 'Connect your running personal Chromium browser',
      keywords: ['chrome', 'edge', 'brave', '本機瀏覽器'],
    };
    expect(matchesCapabilityQuery(lb, '')).toBe(true);
    expect(matchesCapabilityQuery(lb, 'Edge')).toBe(true);
    expect(matchesCapabilityQuery(lb, '用我自己的本機瀏覽器')).toBe(true);
    expect(matchesCapabilityQuery(lb, 'obsidian')).toBe(false);
  });

  it('enforces toolRequestAllowed and toolRequestApplyAction invariants across all live statuses', () => {
    expect(
      toolRequestAllowed({
        isUnattended: false,
        isAttached: false,
        isUnavailable: false,
        isNeedsFullAccess: false,
        alreadyPending: false,
      }),
    ).toBe(true);
    expect(
      toolRequestAllowed({
        isUnattended: true,
        isAttached: false,
        isUnavailable: false,
        isNeedsFullAccess: false,
        alreadyPending: false,
      }),
    ).toBe(false);
    expect(
      toolRequestAllowed({
        isUnattended: false,
        isAttached: false,
        isUnavailable: false,
        isNeedsFullAccess: true,
        alreadyPending: false,
      }),
    ).toBe(false);
    expect(
      toolRequestApplyAction({
        isUnattended: false,
        isConfirmedByUser: true,
        status: 'needs-setup',
        isLocalBrowser: false,
        isDesktopReady: true,
      }),
    ).toBe('open-settings');
    expect(
      toolRequestApplyAction({
        isUnattended: false,
        isConfirmedByUser: true,
        status: 'attached',
        isLocalBrowser: false,
        isDesktopReady: true,
      }),
    ).toBe('already-attached');
    expect(
      toolRequestApplyAction({
        isUnattended: false,
        isConfirmedByUser: true,
        status: 'unavailable',
        isLocalBrowser: true,
        isDesktopReady: false,
      }),
    ).toBe('refuse');
    expect(
      toolRequestApplyAction({
        isUnattended: false,
        isConfirmedByUser: true,
        status: 'missing',
        isLocalBrowser: false,
        isDesktopReady: true,
      }),
    ).toBe('refuse');
    expect(
      toolRequestApplyAction({
        isUnattended: false,
        isConfirmedByUser: true,
        status: 'can-enable',
        isLocalBrowser: true,
        isDesktopReady: false,
      }),
    ).toBe('refuse');
    expect(
      toolRequestApplyAction({
        isUnattended: false,
        isConfirmedByUser: true,
        status: 'can-enable',
        isLocalBrowser: true,
        isDesktopReady: true,
      }),
    ).toBe('enable');
  });
});

describe('relay_capabilities & relay_request_tool', () => {
  it('probes local_browser across can-enable, attached, CDP mode, Relay-port CDP collision, MCP name collision, needs-full-access, and unavailable', async () => {
    // 1. Default interactive desktop Claude turn -> local_browser is can-enable
    const h = makeHarness({ provider: 'claude', permission: 'edit' });
    const caps = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: false,
    });
    const lb = caps.find((c) => c.id === 'local_browser')!;
    expect(lb.status).toBe('can-enable');
    expect(lb.settingsHref).toBe('#/settings/apps/browser');
    expect(lb.warning).toBeTruthy();

    // 2. Valid loopback CDP mode -> can-enable with CDP hint
    h.settings.tools.update({ localChromeMode: 'cdp', localChromeCdpUrl: 'http://127.0.0.1:9222' });
    const capsCdp = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: false,
    });
    const lbCdp = capsCdp.find((c) => c.id === 'local_browser')!;
    expect(lbCdp.status).toBe('can-enable');
    expect(lbCdp.setupHint).toContain('http://127.0.0.1:9222');

    // 3. CDP URL colliding with Harness Relay's own port (8787) -> needs-setup
    h.settings.tools.localChromeRelayPorts = () => [9222];
    const capsBadCdp = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: false,
    });
    expect(capsBadCdp.find((c) => c.id === 'local_browser')!.status).toBe('needs-setup');
    h.settings.tools.localChromeRelayPorts = () => [8787];

    // 4. Once enabled -> local_browser is attached
    h.settings.tools.update({ localChrome: true });
    const capsAttached = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: false,
    });
    expect(capsAttached.find((c) => c.id === 'local_browser')!.status).toBe('attached');

    // 5. User-defined MCP server named `local_chrome` collides -> unavailable (not can-enable)
    h.settings.tools.update({ localChrome: false });
    h.settings.tools.saveServer('local_chrome', {
      transport: 'http',
      url: 'https://example.com/mcp',
      providers: ['claude'],
    });
    const capsCollision = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: false,
    });
    expect(capsCollision.find((c) => c.id === 'local_browser')!.status).toBe('unavailable');
    expect(capsCollision.find((c) => c.id === 'local_browser')!.detail).toContain('collides');
    h.settings.tools.deleteServer('local_chrome');

    // 6. Unattended -> unavailable
    const capsUnattended = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: true,
    });
    expect(capsUnattended.find((c) => c.id === 'local_browser')!.status).toBe('unavailable');

    // 7. Sandboxed CLI (opencode) below Full access -> needs-full-access
    const capsSandboxed = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'opencode',
      permission: 'edit',
      unattended: false,
    });
    expect(capsSandboxed.find((c) => c.id === 'local_browser')!.status).toBe('needs-full-access');

    // 8. Copilot (no stdio MCP) -> unavailable
    const capsCopilot = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'copilot',
      permission: 'full',
      unattended: false,
    });
    expect(capsCopilot.find((c) => c.id === 'local_browser')!.status).toBe('unavailable');

    // 9. Headless server -> unavailable
    const headless = makeHarness({ desktopAvailable: false });
    const capsHeadless = await listCapabilities(headless.deps, {
      convId: headless.conv.id,
      agentId: headless.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: false,
    });
    expect(capsHeadless.find((c) => c.id === 'local_browser')!.status).toBe('unavailable');
  });

  it('recognizes Outlook Graph device sign-in for mail & calendar, and classifies custom OAuth reauth & stdio MCP constraints accurately', async () => {
    const h = makeHarness({ outlookPsReady: true });

    // Outlook Graph device sign-in makes both mail and calendar can-enable
    const caps = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: false,
    });
    expect(caps.find((c) => c.id === 'app:mail')!.status).toBe('can-enable');
    expect(caps.find((c) => c.id === 'app:calendar')!.status).toBe('can-enable');

    // Custom stdio MCP server: can-enable on Claude, unavailable on Copilot, needs-full-access on sandboxed CLI below full
    h.settings.tools.saveServer('local-tool', {
      transport: 'stdio',
      command: 'echo',
      args: ['hi'],
      providers: [],
      onDemand: true,
    });
    const stdioId = `mcp:${h.settings.tools.view().mcpServers.find((s) => s.name === 'local-tool')!.id}`;

    const capsClaude = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: false,
    });
    expect(capsClaude.find((c) => c.id === stdioId)!.status).toBe('can-enable');

    const capsCopilot = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'copilot',
      permission: 'full',
      unattended: false,
    });
    expect(capsCopilot.find((c) => c.id === stdioId)!.status).toBe('unavailable');

    const capsOpenCode = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'opencode',
      permission: 'edit',
      unattended: false,
    });
    expect(capsOpenCode.find((c) => c.id === stdioId)!.status).toBe('needs-full-access');

    // Custom HTTP MCP server with expired OAuth (status: 'reauth') -> needs-setup (not can-enable)
    h.settings.tools.saveServer('custom-oauth', {
      transport: 'http',
      url: 'https://oauth-mcp.example.com/mcp',
      providers: [],
      onDemand: true,
    });
    const oauthServer = h.settings.tools.view().mcpServers.find((s) => s.name === 'custom-oauth')!;
    h.settings.tools.mcpSignedIn(
      oauthServer.id,
      {
        issuer: 'https://oauth-mcp.example.com',
        authorize: 'https://oauth-mcp.example.com/authorize',
        token: 'https://oauth-mcp.example.com/token',
        registration: 'https://oauth-mcp.example.com/register',
        resource: 'https://oauth-mcp.example.com/mcp',
        scopes: [],
        clientId: 'cid',
        redirectUris: ['http://127.0.0.1:8787/oauth/callback'],
        host: 'oauth-mcp.example.com',
        status: 'signed-in',
        signedInAt: Date.now() - 1000,
      },
      { refresh: 'r1' },
    );
    h.settings.tools.mcpNeedsSignIn(oauthServer.id, 'expired');
    const capsReauth = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: false,
    });
    expect(capsReauth.find((c) => c.id === `mcp:${oauthServer.id}`)!.status).toBe('needs-setup');
  });

  it('never leaks MCP secrets or headers in relay_capabilities output', async () => {
    const h = makeHarness();
    const secretVal = 'SUPER_SECRET_TOKEN_XYZ_999';
    h.settings.tools.saveServer('private-api', {
      transport: 'http',
      url: 'https://api.example.com/mcp',
      headers: [{ name: 'Authorization', value: `Bearer ${secretVal}` }],
      providers: [],
      onDemand: true,
    });

    const res = await h.listTool.run!({ query: 'private-api' }, h.makeCtx());
    expect(res.isError).toBeFalsy();
    expect(res.text).toContain('private-api');
    expect(res.text).toContain('can-enable');
    expect(res.text).not.toContain(secretVal);
    expect(res.text).not.toContain('Authorization');
  });

  it('enables local_browser on user confirmation and restores browser access on requesting member if previously off', async () => {
    const h = makeHarness({ agentTools: { 'relay:browser': false } });
    expect(h.settings.tools.localChromeEnabled()).toBe(false);

    const proposal = await withLang('en', () =>
      h.reqTool.prepare!({ id: 'local_browser', reason: 'Inspect your logged-in staging dashboard' }, h.makeCtx()),
    );
    expect(proposal.preview.toolRequest).toMatchObject({
      capabilityId: 'local_browser',
      kind: 'local_browser',
      status: 'can-enable',
      settingsHref: '#/settings/apps/browser',
    });
    expect(proposal.preview.toolRequest?.warning).toContain('chrome-devtools-mcp');

    const { item } = h.outbox.add(
      {
        convId: h.conv.id,
        messageId: 'msg-1',
        agentId: h.agentA.id,
        agentName: h.agentA.name,
        tool: RELAY_REQUEST_TOOL,
        title: proposal.title,
        preview: proposal.preview,
      },
      proposal.args,
    );

    // Duplicate pending request for same capability is refused
    await expect(h.reqTool.prepare!({ id: 'local_browser', reason: 'Second attempt' }, h.makeCtx())).rejects.toThrow(/already waiting/i);

    // User clicks Enable
    const answered = await withLang('en', () =>
      h.outbox.answer(h.conv.id, item.id, 'send', (name) => (name === RELAY_REQUEST_TOOL ? h.reqTool : undefined)),
    );
    expect(answered.status).toBe('sent');
    expect(answered.result).toContain('Local Browser');
    expect(h.settings.tools.localChromeEnabled()).toBe(true);

    const updatedConv = h.store.get(h.conv.id)!;
    expect(updatedConv.agents.find((a) => a.id === h.agentA.id)!.tools?.['relay:browser']).toBe(true);
    expect(h.emitted.length).toBeGreaterThan(0);
  });

  it('grants ready Common Apps, zero-auth Recommended MCPs, and Recommended Skills scoped strictly to the requesting member and deduplicates customized skill names', async () => {
    const h = makeHarness({ githubReady: true });

    // 1. Connected Common App (app:github)
    const ghProposal = await withLang('en', () =>
      h.reqTool.prepare!({ id: 'app:github', reason: 'Read PR checks and issues' }, h.makeCtx()),
    );
    expect(ghProposal.preview.toolRequest?.status).toBe('can-enable');
    const { item: ghItem } = h.outbox.add(
      {
        convId: h.conv.id,
        messageId: 'msg-1',
        agentId: h.agentA.id,
        agentName: h.agentA.name,
        tool: RELAY_REQUEST_TOOL,
        title: ghProposal.title,
        preview: ghProposal.preview,
      },
      ghProposal.args,
    );
    const ghRes = await withLang('en', () => h.outbox.answer(h.conv.id, ghItem.id, 'send', () => h.reqTool));
    expect(ghRes.status).toBe('sent');

    const convAfterGh = h.store.get(h.conv.id)!;
    expect(convAfterGh.agents.find((a) => a.id === h.agentA.id)!.tools?.['relay:github']).toBe(true);
    expect(convAfterGh.agents.find((a) => a.id === h.agentB.id)!.tools?.['relay:github']).toBeUndefined();
    expect(h.settings.tools.view().relayTools.find((r) => r.group === 'github')!.providers).toEqual([]);

    // 2. Zero-auth curated Recommended MCP (rec:mcp:context7)
    const recProposal = await withLang('en', () =>
      h.reqTool.prepare!({ id: 'rec:mcp:context7', reason: 'Look up up-to-date React 19 docs' }, h.makeCtx()),
    );
    expect(recProposal.preview.toolRequest?.status).toBe('can-enable');
    const { item: recItem } = h.outbox.add(
      {
        convId: h.conv.id,
        messageId: 'msg-1',
        agentId: h.agentA.id,
        agentName: h.agentA.name,
        tool: RELAY_REQUEST_TOOL,
        title: recProposal.title,
        preview: recProposal.preview,
      },
      recProposal.args,
    );
    const recRes = await withLang('en', () => h.outbox.answer(h.conv.id, recItem.id, 'send', () => h.reqTool));
    expect(recRes.status).toBe('sent');

    const libAfter = h.settings.tools.view();
    const ctx7 = libAfter.mcpServers.find((s) => s.name === 'context7')!;
    expect(ctx7).toBeDefined();
    expect(ctx7.onDemand).toBe(true);
    expect(ctx7.providers).toEqual([]);
    const convAfterRec = h.store.get(h.conv.id)!;
    expect(convAfterRec.agents.find((a) => a.id === h.agentA.id)!.tools?.[`mcp:${ctx7.id}`]).toBe(true);
    expect(convAfterRec.agents.find((a) => a.id === h.agentB.id)!.tools?.[`mcp:${ctx7.id}`]).toBeUndefined();

    // 3. Customized skill folder whose frontmatter name differs from slug is deduplicated (not re-offered as rec:skill:*)
    const customSkillDir = join(h.dir, 'root-cause-debug');
    mkdirSync(customSkillDir, { recursive: true });
    writeFileSync(join(customSkillDir, 'SKILL.md'), '---\nname: my-custom-debugger\ndescription: Custom debug flow\n---\nSteps.\n');
    h.settings.tools.update({ skills: [{ path: customSkillDir, providers: [] }] });
    const capsAfterSkill = await listCapabilities(h.deps, {
      convId: h.conv.id,
      agentId: h.agentA.id,
      provider: 'claude',
      permission: 'edit',
      unattended: false,
    });
    expect(capsAfterSkill.find((c) => c.id === 'rec:skill:root-cause-debug')).toBeUndefined();
    expect(capsAfterSkill.find((c) => c.id === `skill:${customSkillDir}`)!.status).toBe('can-enable');
  });

  it('creates needs-setup cards for unconfigured apps, refuses send auto-enablement, and allows dismiss', async () => {
    const h = makeHarness();
    const proposal = await withLang('en', () =>
      h.reqTool.prepare!({ id: 'app:notion', reason: 'Read the product spec in Notion' }, h.makeCtx()),
    );
    expect(proposal.preview.toolRequest).toMatchObject({
      capabilityId: 'app:notion',
      status: 'needs-setup',
      settingsHref: '#/settings/apps/notion',
    });

    const { item } = h.outbox.add(
      {
        convId: h.conv.id,
        messageId: 'msg-1',
        agentId: h.agentA.id,
        agentName: h.agentA.name,
        tool: RELAY_REQUEST_TOOL,
        title: proposal.title,
        preview: proposal.preview,
      },
      proposal.args,
    );

    // Direct API send must fail cleanly with setup message and never auto-enable a needs-setup app
    const refused = await withLang('en', () => h.outbox.answer(h.conv.id, item.id, 'send', () => h.reqTool));
    expect(refused.status).toBe('failed');
    expect(refused.result).toMatch(/setup/i);

    const { item: item2 } = h.outbox.add(
      {
        convId: h.conv.id,
        messageId: 'msg-1',
        agentId: h.agentA.id,
        agentName: h.agentA.name,
        tool: RELAY_REQUEST_TOOL,
        title: proposal.title,
        preview: proposal.preview,
      },
      proposal.args,
    );
    const dismissed = await withLang('en', () => h.outbox.answer(h.conv.id, item2.id, 'discard', () => h.reqTool));
    expect(dismissed.status).toBe('discarded');
  });

  it('refuses unattended proposals, permission escalation, stale desktop loss, deleted capability, and removed member without global mutation; settles already-attached idempotently', async () => {
    const h = makeHarness({ provider: 'opencode', permission: 'edit' });

    // Unattended run -> refused
    await expect(h.reqTool.prepare!({ id: 'app:notion', reason: 'Check Notion' }, h.makeCtx({ unattended: true }))).rejects.toThrow(
      /unattended/i,
    );

    // Sandboxed CLI below Full access requesting local_browser -> refused (no permission escalation)
    await expect(h.reqTool.prepare!({ id: 'local_browser', reason: 'Use Chrome' }, h.makeCtx())).rejects.toThrow(/Full access/i);

    // Stale desktop readiness -> refuses with unavailableNow (NOT needsSetupFirst)
    let desktopUp = true;
    const h2 = makeHarness({ provider: 'claude', permission: 'edit' });
    h2.settings.tools.localChromeProbe = () => ({ desktopAvailable: desktopUp, npxAvailable: true, chromeAvailable: true });
    const prop = await withLang('en', () => h2.reqTool.prepare!({ id: 'local_browser', reason: 'Check staging tab' }, h2.makeCtx()));
    const { item } = h2.outbox.add(
      {
        convId: h2.conv.id,
        messageId: 'msg-1',
        agentId: h2.agentA.id,
        agentName: h2.agentA.name,
        tool: RELAY_REQUEST_TOOL,
        title: prop.title,
        preview: prop.preview,
      },
      prop.args,
    );
    desktopUp = false;
    const stale = await withLang('en', () => h2.outbox.answer(h2.conv.id, item.id, 'send', () => h2.reqTool));
    expect(stale.status).toBe('failed');
    expect(stale.result).toMatch(/cannot be enabled/i);
    expect(stale.result).not.toMatch(/still needs account or environment setup/i);
    expect(h2.settings.tools.localChromeEnabled()).toBe(false);

    // Already attached before user clicks Enable -> settles idempotently as sent ("already enabled")
    desktopUp = true;
    const propAlready = await withLang('en', () => h2.reqTool.prepare!({ id: 'local_browser', reason: 'Check tab' }, h2.makeCtx()));
    const { item: itemAlready } = h2.outbox.add(
      {
        convId: h2.conv.id,
        messageId: 'msg-1',
        agentId: h2.agentA.id,
        agentName: h2.agentA.name,
        tool: RELAY_REQUEST_TOOL,
        title: propAlready.title,
        preview: propAlready.preview,
      },
      propAlready.args,
    );
    h2.settings.tools.update({ localChrome: true });
    const alreadyRes = await withLang('en', () => h2.outbox.answer(h2.conv.id, itemAlready.id, 'send', () => h2.reqTool));
    expect(alreadyRes.status).toBe('sent');
    expect(alreadyRes.result).toMatch(/already enabled/i);

    // Deleted MCP server between prepare and send -> refuses with unavailableNow (NOT needsSetupFirst)
    h2.settings.tools.saveServer('ephemeral', {
      transport: 'http',
      url: 'https://ephemeral.example.com/mcp',
      providers: [],
      onDemand: true,
    });
    const ephId = h2.settings.tools.view().mcpServers.find((s) => s.name === 'ephemeral')!.id;
    const propDel = await withLang('en', () => h2.reqTool.prepare!({ id: `mcp:${ephId}`, reason: 'Use ephemeral' }, h2.makeCtx()));
    const { item: itemDel } = h2.outbox.add(
      {
        convId: h2.conv.id,
        messageId: 'msg-1',
        agentId: h2.agentA.id,
        agentName: h2.agentA.name,
        tool: RELAY_REQUEST_TOOL,
        title: propDel.title,
        preview: propDel.preview,
      },
      propDel.args,
    );
    h2.settings.tools.deleteServer('ephemeral');
    const delRes = await withLang('en', () => h2.outbox.answer(h2.conv.id, itemDel.id, 'send', () => h2.reqTool));
    expect(delRes.status).toBe('failed');
    expect(delRes.result).toMatch(/cannot be enabled/i);

    // Removed member before confirming rec:mcp:context7 -> refuses WITHOUT mutating Tool Library
    const propRec = await withLang('en', () => h2.reqTool.prepare!({ id: 'rec:mcp:context7', reason: 'Docs' }, h2.makeCtx()));
    const { item: itemRec } = h2.outbox.add(
      {
        convId: h2.conv.id,
        messageId: 'msg-1',
        agentId: h2.agentA.id,
        agentName: h2.agentA.name,
        tool: RELAY_REQUEST_TOOL,
        title: propRec.title,
        preview: propRec.preview,
      },
      propRec.args,
    );
    const liveConv = h2.store.get(h2.conv.id)!;
    liveConv.agents = [h2.agentB];
    h2.store.saveMeta(liveConv);
    const removedRes = await withLang('en', () => h2.outbox.answer(h2.conv.id, itemRec.id, 'send', () => h2.reqTool));
    expect(removedRes.status).toBe('failed');
    expect(h2.settings.tools.view().mcpServers.find((s) => s.name === 'context7')).toBeUndefined();
  });

  it('excludes relay_request_tool from scoped run_code tool scopes (direct: true)', async () => {
    const h = makeHarness();
    const gw = new ToolGateway(h.dir, h.dir, () => process.execPath);
    const seenScopedTools: string[] = [];
    gw.register([
      ...capabilityTools(h.deps),
      {
        name: 'probe_scope',
        tier: 'read',
        scoped: true,
        description: 'Inspect scoped tools',
        inputSchema: { type: 'object', properties: {} },
        describe: () => ({ title: 'probe' }),
        run: async (_args, _ctx, scope) => {
          seenScopedTools.push(...(scope?.tools.map((t) => t.name) ?? []));
          const attempt = await scope!.call(RELAY_REQUEST_TOOL, { id: 'local_browser', reason: 'Bypass' });
          return { text: attempt.isError ? `blocked:${attempt.text}` : 'allowed' };
        },
      },
    ]);
    await gw.start();
    cleanups.push(() => {
      void gw.stop();
    });
    const grant = gw.grant(h.makeCtx(), ['browser'], { http: true });
    expect(grant).toBeDefined();
    const res = await gw.call(gw.tool('probe_scope')!, {}, h.makeCtx(), undefined, {
      scope: (gw as unknown as { scopeOf: (g: unknown) => Parameters<NonNullable<typeof h.listTool.run>>[2] }).scopeOf(
        [...(gw as unknown as { grants: Map<string, unknown> }).grants.values()][0],
      ),
    });
    expect(seenScopedTools).toContain(RELAY_CAPABILITIES_TOOL);
    expect(seenScopedTools).not.toContain(RELAY_REQUEST_TOOL);
    expect(res.text).toMatch(/^blocked:No such tool/);
  });

  it('includes the concise capability discovery hint in system briefing only when gateway capabilities are attached', () => {
    const h = makeHarness();
    const withCap = buildBriefing(h.conv, h.agentA, { kind: 'shared' }, { skills: [], capabilities: true, grantedGroups: ['browser'] });
    expect(withCap).toContain('relay_capabilities');
    expect(withCap).toContain('relay_request_tool');

    const withoutCap = buildBriefing(h.conv, h.agentA, { kind: 'shared' }, { skills: [] });
    expect(withoutCap).not.toContain('relay_capabilities');
  });
});
