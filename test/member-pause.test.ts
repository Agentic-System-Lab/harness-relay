import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  activeSpeakers,
  firstDisallowedPausedProvider,
  leadCanRun,
  memberCanBeAssigned,
  memberCanJoinNewTeam,
  memberCanSpeak,
  memberOverviewState,
  memberStaysInOverview,
} from '../src/shared/memberPause';
import { customAcpProvider, type AgentConfig, type CustomAcpProbeReport, type Provider, type ProviderStatus } from '../src/shared/types';
import { assistantReadiness } from '../src/web/clis';
import { readyCount } from '../src/web/sidebar';
import { blankAgents, fitTemplateAgents, readyProviders } from '../src/web/templates';
import { accountState } from '../src/web/util';
import { removeTree } from '../src/server/fsRemove';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-member-pause-')));
process.env.RELAY_DATA_DIR = join(root, 'data');
process.env.RELAY_KEYRING = 'off';

const { createApp } = await import('../src/server/app');
const { openDatabase } = await import('../src/server/db');
const { Hub } = await import('../src/server/hub');
const { Orchestrator } = await import('../src/server/orchestrator');
const { decideRevision, fitAgents, plannerContext } = await import('../src/server/planner');
const { askThroughCli } = await import('../src/server/cliSubModel');
const { ProviderService } = await import('../src/server/providers');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');
const { CustomAcpStore } = await import('../src/server/customAcpStore');
const { AgentRunError, runners } = await import('../src/server/agents');
const { draftAvailability } = await import('../src/server/connectors/draftAvailability');
const { validateCustomAcpUpdate, validateProviderUpdate } = await import('../src/server/validate');

afterAll(() => removeTree(root, { restore: true }));

function fakeStatus(provider: Provider, opts: Partial<ProviderStatus> = {}): ProviderStatus {
  const loggedIn = opts.auth?.loggedIn ?? true;
  return {
    provider,
    bin: provider,
    installed: true,
    auth: { loggedIn },
    usingStoredApiKey: false,
    accounts: [{ id: '', label: '', auth: { loggedIn }, usingStoredApiKey: false }],
    ...opts,
  };
}

function fakeProbe(): CustomAcpProbeReport {
  return {
    verdict: 'pass',
    checkedAt: Date.now(),
    capabilities: {
      sandboxOk: true,
      sessionResume: true,
      loadSession: true,
      modes: [],
      models: [],
      efforts: [],
      modelVia: 'none',
      mcpHttp: false,
      imagePrompt: false,
    },
    checks: [{ id: 'acp-initialize', category: 'protocol', title: 'ACP initialize', severity: 'blocker', status: 'pass' }],
  };
}

describe('member pause shared rules', () => {
  it('enforces dispatch, speaking, lead, assignment, and overview invariants', () => {
    expect(memberCanJoinNewTeam({ installed: true, tooOld: false, usable: true, paused: false })).toBe(true);
    expect(memberCanJoinNewTeam({ installed: true, tooOld: false, usable: true, paused: true })).toBe(false);
    expect(memberCanSpeak(false)).toBe(true);
    expect(memberCanSpeak(true)).toBe(false);
    expect(leadCanRun({ available: true, paused: false })).toBe(true);
    expect(leadCanRun({ available: true, paused: true })).toBe(false);
    expect(memberCanBeAssigned({ paused: true, alreadyOnSameProvider: false })).toBe(false);
    expect(memberCanBeAssigned({ paused: true, alreadyOnSameProvider: true })).toBe(true);
    expect(memberStaysInOverview({ ready: false, paused: true })).toBe(true);
    expect(memberOverviewState({ installed: true, tooOld: false, usable: true, paused: true })).toBe('paused');
    expect(memberOverviewState({ installed: true, tooOld: false, usable: true, paused: false })).toBe('ready');
    expect(memberOverviewState({ installed: false, tooOld: false, usable: false, paused: false })).toBe('not_ready');
  });

  it('finds disallowed paused providers on new vs existing teams and filters active speakers', () => {
    const existing: AgentConfig[] = [
      { id: 'a1', name: 'Alice', provider: 'claude', role: 'Dev' },
      { id: 'a2', name: 'Bob', provider: 'codex', role: 'Reviewer' },
    ];
    const isPaused = (p: Provider) => p === 'claude';

    // New conversation (no existing): claude is disallowed.
    expect(firstDisallowedPausedProvider(existing, isPaused)).toBe('claude');
    // Existing conversation keeping Alice on claude: allowed.
    expect(firstDisallowedPausedProvider(existing, isPaused, existing)).toBeUndefined();
    // Existing conversation switching Bob onto paused claude: disallowed.
    expect(firstDisallowedPausedProvider([existing[0]!, { ...existing[1]!, provider: 'claude' }], isPaused, existing)).toBe('claude');
    // Existing conversation adding a new member on paused claude: disallowed.
    expect(
      firstDisallowedPausedProvider([...existing, { id: 'a3', name: 'Carol', provider: 'claude', role: 'QA' }], isPaused, existing),
    ).toBe('claude');
    // Active speakers excludes paused members.
    expect(activeSpeakers(existing, isPaused).map((a) => a.name)).toEqual(['Bob']);
  });
});

describe('client readiness & template helpers with paused members', () => {
  it('marks paused members distinctly and excludes them from new teams and ready counts', () => {
    const statuses: ProviderStatus[] = [fakeStatus('claude', { paused: true }), fakeStatus('codex')];
    expect(assistantReadiness(statuses[0], undefined)).toEqual({ kind: 'paused' });
    expect(assistantReadiness(statuses[1], undefined)?.kind).toBe('ready');
    expect(accountState(statuses[0], undefined)).toBe('warn');
    expect(accountState(statuses[1], undefined)).toBe('ok');
    expect(readyProviders(statuses)).toEqual(['codex']);
    expect(readyCount(['paused', 'ok', 'off'])).toEqual({ ready: 1, total: 3 });

    const fitted = fitTemplateAgents(
      [
        { id: 'a1', name: 'Builder', provider: 'claude', role: 'Build' },
        { id: 'a2', name: 'Reviewer', provider: 'codex', role: 'Review' },
      ],
      statuses,
    );
    expect(fitted.agents.map((a) => a.provider)).toEqual(['codex', 'codex']);
    expect(fitted.moved).toEqual(['Builder']);
    const blank = blankAgents(statuses);
    expect(blank.every((a) => a.provider === 'codex')).toBe(true);
  });
});

describe('persistence, settings, planner, and validation', () => {
  let n = 0;

  it('persists pause state for built-in, open-source, and custom ACP members while keeping credentials intact', () => {
    const dbPath = join(root, `persist-${++n}.db`);
    let db = openDatabase(dbPath);
    const s = new SettingsStore(db);
    s.update('claude', { apiKey: 'sk-ant-test-secret-1234', bin: '/custom/claude', paused: true });
    s.update('opencode', { paused: true });
    const acp = new CustomAcpStore(db);
    const now = Date.now();
    const created = acp.save({
      id: 'my-acp',
      name: 'MyACP',
      bin: '/usr/bin/my-acp',
      args: ['--acp'],
      authMode: 'own',
      probe: fakeProbe(),
      warningsAcknowledged: false,
      paused: true,
      createdAt: now,
      updatedAt: now,
    });
    db.close();

    // Reopen DB: pause flags AND credentials/settings/custom ACP registration are all preserved.
    db = openDatabase(dbPath);
    try {
      const s2 = new SettingsStore(db);
      expect(s2.isProviderPaused('claude')).toBe(true);
      expect(s2.isProviderPaused('opencode')).toBe(true);
      expect(s2.isProviderPaused('codex')).toBe(false);
      expect(s2.isProviderPaused(customAcpProvider(created.id))).toBe(true);
      expect(s2.hasStoredApiKey('claude')).toBe(true);
      expect(s2.bin('claude')).toBe('/custom/claude');
      expect(s2.view().providers.find((p) => p.provider === 'claude')?.paused).toBe(true);
      expect(s2.view().providers.find((p) => p.provider === 'claude')?.accounts[0]?.apiKeyMasked).toContain('1234');
      expect(s2.view().providers.find((p) => p.provider === 'codex')?.paused).toBeUndefined();

      // Resume restores without touching credentials.
      s2.update('claude', { paused: false });
      expect(s2.isProviderPaused('claude')).toBe(false);
      expect(s2.hasStoredApiKey('claude')).toBe(true);
      expect(s2.bin('claude')).toBe('/custom/claude');

      const acp2 = new CustomAcpStore(db);
      expect(acp2.get(created.id)?.paused).toBe(true);
      acp2.save({ ...created, paused: false, updatedAt: Date.now() });
      expect(acp2.get(created.id)?.paused).toBeUndefined();
      expect(s2.isProviderPaused(customAcpProvider(created.id))).toBe(false);
    } finally {
      db.close();
    }
  }, 15_000);

  it('validates paused field in provider and custom ACP updates', () => {
    expect(validateProviderUpdate({ paused: true })).toEqual({ paused: true });
    expect(validateProviderUpdate({ paused: false })).toEqual({ paused: false });
    expect(() => validateProviderUpdate({ paused: 'yes' })).toThrow();
    expect(validateCustomAcpUpdate({ paused: true })).toEqual({ paused: true });
    expect(() => validateCustomAcpUpdate({ paused: 1 })).toThrow();
  });

  it('excludes paused members from plannerContext, fitAgents, adoptFirstLead, and draftAvailability', async () => {
    const db = openDatabase(join(root, `planner-${++n}.db`));
    try {
      const s = new SettingsStore(db);
      s.update('claude', { paused: true });

      const statuses = [fakeStatus('claude', { paused: true }), fakeStatus('codex')];
      s.adoptFirstLead(statuses);
      expect(s.lead.provider).toBe('codex');

      const ctx = await plannerContext({
        statuses: async () => statuses,
        catalog: async () => [],
        presets: () => [],
        library: () => ({ mcpServers: [], skills: [], memory: {} as Record<import('../src/shared/types').MemoryScope, string> }),
        native: async () => ({ agents: [], builtinTools: [], mcpServers: [], plugins: [], skills: [] }),
      });
      expect(ctx.available).toEqual(['codex']);
      expect(ctx.paused).toEqual(['claude']);

      // fitAgents replaces paused claude with available codex, and never falls back to a paused lead.
      const fitted = fitAgents([{ id: 'a1', name: 'Dev', provider: 'claude', role: 'Code' }], ctx, { provider: 'claude' });
      expect(fitted.map((a) => a.provider)).toEqual(['codex']);

      // If every provider is paused, fitAgents throws PlanUnavailableError instead of falling back to paused lead.
      const allPausedCtx = await plannerContext({
        statuses: async () => [fakeStatus('claude', { paused: true })],
        catalog: async () => [],
        presets: () => [],
        library: () => ({ mcpServers: [], skills: [], memory: {} as Record<import('../src/shared/types').MemoryScope, string> }),
        native: async () => ({ agents: [], builtinTools: [], mcpServers: [], plugins: [], skills: [] }),
      });
      expect(() =>
        fitAgents([{ id: 'a1', name: 'Dev', provider: 'claude', role: 'Code' }], allPausedCtx, { provider: 'claude' }),
      ).toThrow();

      // draftAvailability treats paused providers as unable to run (returns 'needs-assistant' instead of 'ready').
      const providersSvc = {
        status: async (p: Provider) => statuses.find((x) => x.provider === p) ?? fakeStatus(p),
      };
      const fakeOauth = { store: { accounts: () => [] } } as unknown as import('../src/server/oauth/service').OAuthService;
      const sWithTools = Object.create(s, {
        tools: {
          value: {
            gatewayStatus: () => ({ available: true }),
            relayProviders: () => ['claude', 'codex'] as Provider[],
          },
        },
      }) as InstanceType<typeof SettingsStore>;
      const avail = draftAvailability(
        sWithTools,
        fakeOauth,
        providersSvc,
        { status: async () => ({ status: 'connected' }) } as unknown as import('../src/server/connectors/teams').TeamsGraph,
        { check: async () => 'not-found' },
        async () => ({ status: 'signed-out' }),
      );
      // Only claude is installed/signed in, and it is paused -> teams returns 'needs-assistant'.
      const allPausedAvail = draftAvailability(
        sWithTools,
        fakeOauth,
        {
          status: async (p: Provider) => fakeStatus(p, p === 'claude' ? { paused: true } : { installed: false, auth: { loggedIn: false } }),
        },
        { status: async () => ({ status: 'connected' }) } as unknown as import('../src/server/connectors/teams').TeamsGraph,
        { check: async () => 'not-found' },
        async () => ({ status: 'signed-out' }),
      );
      expect((await allPausedAvail('full', 'teams')).teams).toBe('needs-assistant');
      expect((await avail('full', 'teams')).teams).toBe('ready');
    } finally {
      db.close();
    }
  });
});

describe('HTTP API and Orchestrator enforcement', () => {
  let db: ReturnType<typeof openDatabase>;
  let store: InstanceType<typeof Store>;
  let settings: InstanceType<typeof SettingsStore>;
  let hub: InstanceType<typeof Hub>;
  let orchestrator: InstanceType<typeof Orchestrator>;
  let app: ReturnType<typeof createApp>;
  let projectDir: string;
  let seq = 0;

  let spawned: Array<{ provider: Provider; prompt: string }> = [];
  let claudeGate: { promise: Promise<void>; release: () => void } | null = null;
  let codexReply = 'Codex reply.';
  let claudeReply = 'Claude reply.';

  const origClaude = runners.claude;
  const origCodex = runners.codex;

  afterAll(() => {
    runners.claude = origClaude;
    runners.codex = origCodex;
  });

  beforeEach(() => {
    seq++;
    spawned = [];
    claudeGate = null;
    codexReply = 'Codex reply.';
    claudeReply = 'Claude reply.';

    projectDir = join(root, `proj-${seq}`);
    mkdirSync(projectDir, { recursive: true });
    db = openDatabase(join(root, `api-${seq}.db`));
    store = new Store(db);
    settings = new SettingsStore(db);
    hub = new Hub();

    runners.claude = {
      provider: 'claude',
      async run(o) {
        spawned.push({ provider: 'claude', prompt: o.prompt });
        if (claudeGate) {
          await Promise.race([
            claudeGate.promise,
            new Promise<void>((r) => {
              if (o.signal?.aborted) r();
              else o.signal?.addEventListener('abort', () => r(), { once: true });
            }),
          ]);
          if (o.signal?.aborted) throw new AgentRunError('paused', true);
        }
        o.onEvent({ type: 'text', text: claudeReply });
        return { sessionId: 'sess-claude', usage: undefined };
      },
    };
    runners.codex = {
      provider: 'codex',
      async run(o) {
        spawned.push({ provider: 'codex', prompt: o.prompt });
        o.onEvent({ type: 'text', text: codexReply });
        return { sessionId: 'sess-codex', usage: undefined };
      },
    };

    const providersSvc = {
      statusAll: async () => [
        fakeStatus('claude', settings.isProviderPaused('claude') ? { paused: true } : {}),
        fakeStatus('codex', settings.isProviderPaused('codex') ? { paused: true } : {}),
      ],
      status: async (p: Provider) => fakeStatus(p, settings.isProviderPaused(p) ? { paused: true } : {}),
      modelsAll: async () => [],
      models: async () => ({ provider: 'claude', models: [] }),
      refresh: async () => {},
      invalidate: () => {},
    } as unknown as InstanceType<typeof ProviderService>;

    orchestrator = new Orchestrator(store, hub, settings, {
      context: async () =>
        plannerContext({
          statuses: () => providersSvc.statusAll(),
          catalog: async () => [],
          presets: () => store.listPresets(),
          library: () => ({ mcpServers: [], skills: [], memory: {} as Record<import('../src/shared/types').MemoryScope, string> }),
          native: async () => ({ agents: [], builtinTools: [], mcpServers: [], plugins: [], skills: [] }),
        }),
    });

    app = createApp({
      store,
      orchestrator,
      hub,
      providers: providersSvc,
      settings,
      auth: null,
    });
  });

  async function req(method: string, path: string, body?: unknown) {
    const res = await app.request(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json', Host: '127.0.0.1:8787' } : { Host: '127.0.0.1:8787' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  async function finish(id: string) {
    const until = Date.now() + 5000;
    while (orchestrator.isRunning(id) && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 15));
    }
    await orchestrator.settled(5000);
  }

  function makeConv(mode: 'roundtable' | 'parallel' | 'relay' = 'roundtable', extra: { autoTeam?: boolean; agents?: AgentConfig[] } = {}) {
    const now = Date.now();
    const conv = {
      id: `conv-${++seq}`,
      title: 'Team chat',
      createdAt: now,
      updatedAt: now,
      agents: extra.agents ?? [
        { id: 'a1', name: 'Alice', provider: 'claude' as const, role: 'Architect' },
        { id: 'a2', name: 'Bob', provider: 'codex' as const, role: 'Engineer' },
      ],
      settings: {
        mode,
        rounds: 1,
        maxHops: 4,
        cwd: projectDir,
        permission: 'read-only' as const,
        ...(extra.autoTeam ? { autoTeam: true } : {}),
      },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    store.create(conv);
    return conv;
  }

  it('rejects assigning a paused member to a new conversation or adding/switching onto one, while allowing edits to existing paused conversations', async () => {
    const p1 = await req('PUT', '/api/settings/providers/claude', { paused: true });
    expect(p1.status).toBe(200);
    expect(settings.isProviderPaused('claude')).toBe(true);

    // New conversation with paused claude is rejected with 409.
    const createBad = await req('POST', '/api/conversations', {
      title: 'Blocked',
      agents: [{ id: 'a1', name: 'Alice', provider: 'claude', role: 'Dev' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, cwd: projectDir, permission: 'read-only' },
    });
    expect(createBad.status).toBe(409);

    // New conversation with active codex succeeds.
    const createOk = await req('POST', '/api/conversations', {
      title: 'Allowed',
      agents: [{ id: 'a2', name: 'Bob', provider: 'codex', role: 'Dev' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, cwd: projectDir, permission: 'read-only' },
    });
    expect(createOk.status).toBe(200);
    const createdId = createOk.json.id as string;

    // PATCH switching Bob onto paused claude is rejected with 409.
    const switchBad = await req('PATCH', `/api/conversations/${createdId}`, {
      agents: [{ id: 'a2', name: 'Bob', provider: 'claude', role: 'Dev' }],
    });
    expect(switchBad.status).toBe(409);

    // Existing conversation that already had Alice on claude can still edit role/rounds while claude is paused.
    const existing = makeConv('roundtable');
    const editExisting = await req('PATCH', `/api/conversations/${existing.id}`, {
      agents: [
        { id: 'a1', name: 'Alice', provider: 'claude', role: 'Updated role' },
        { id: 'a2', name: 'Bob', provider: 'codex', role: 'Engineer' },
      ],
      settings: { rounds: 2 },
    });
    expect(editExisting.status).toBe(200);

    // Resume claude -> creating a conversation with claude now succeeds.
    const resume = await req('PUT', '/api/settings/providers/claude', { paused: false });
    expect(resume.status).toBe(200);
    const createAfterResume = await req('POST', '/api/conversations', {
      title: 'Resumed',
      agents: [{ id: 'a1', name: 'Alice', provider: 'claude', role: 'Dev' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, cwd: projectDir, permission: 'read-only' },
    });
    expect(createAfterResume.status).toBe(200);
  });

  it('skips paused member in roundtable, parallel, and relay handoffs, and restores it on resume', async () => {
    const conv = makeConv('roundtable');
    settings.update('claude', { paused: true });

    await orchestrator.send(conv.id, 'Discuss architecture');
    await finish(conv.id);
    expect(spawned.map((s) => s.provider)).toEqual(['codex']);

    // Relay handoff targeting paused @Alice must NOT spawn claude.
    spawned = [];
    const relayConv = makeConv('relay');
    codexReply = 'Done, handing off to @Alice for review.';
    await orchestrator.send(relayConv.id, 'Start relay');
    await finish(relayConv.id);
    expect(spawned.map((s) => s.provider)).toEqual(['codex']);

    // Parallel mode runs only active codex.
    spawned = [];
    const parConv = makeConv('parallel');
    await orchestrator.send(parConv.id, 'Run parallel');
    await finish(parConv.id);
    expect(spawned.map((s) => s.provider)).toEqual(['codex']);

    // Resume claude -> both members speak again.
    spawned = [];
    settings.update('claude', { paused: false });
    await orchestrator.send(conv.id, 'Now both discuss');
    await finish(conv.id);
    expect(spawned.map((s) => s.provider)).toEqual(['claude', 'codex']);
  });

  it('refuses sending when explicitly @mentioning only a paused member or when all team members are paused', async () => {
    const conv = makeConv('roundtable');
    settings.update('claude', { paused: true });

    await expect(orchestrator.send(conv.id, '@Alice please check this')).rejects.toThrow();
    expect(spawned).toEqual([]);

    // All members paused -> refused with 409 and nobody spawned.
    settings.update('codex', { paused: true });
    await expect(orchestrator.send(conv.id, 'Anyone there?')).rejects.toThrow();
    expect(spawned).toEqual([]);
  });

  it('aborts only the paused provider mid-turn while letting its parallel teammate finish', async () => {
    const conv = makeConv('parallel');
    let release!: () => void;
    claudeGate = { promise: new Promise<void>((r) => (release = r)), release };

    await orchestrator.send(conv.id, 'Work in parallel');
    // Wait until claude turn has started.
    const startWait = Date.now() + 2000;
    while (!spawned.some((s) => s.provider === 'claude') && Date.now() < startWait) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(spawned.some((s) => s.provider === 'claude')).toBe(true);

    // Pause claude via API while running -> aborts claude, lets codex finish cleanly.
    const res = await req('PUT', '/api/settings/providers/claude', { paused: true });
    expect(res.status).toBe(200);
    await finish(conv.id);
    release();

    const latest = store.get(conv.id)!;
    const claudeMsg = latest.messages.find((m) => m.author.kind === 'agent' && m.author.agentId === 'a1');
    const codexMsg = latest.messages.find((m) => m.author.kind === 'agent' && m.author.agentId === 'a2');
    expect(claudeMsg?.status).toBe('error');
    expect(latest.messages.every((m) => m.status !== 'streaming')).toBe(true);
    expect(codexMsg?.status).toBe('done');
    expect(codexMsg?.parts.some((p) => p.type === 'text' && p.text.includes('Codex reply'))).toBe(true);
  });

  it('refuses retry, resend, sideFollowUp, fixChecks, and lead operations when the target or lead provider is paused', async () => {
    const conv = makeConv('roundtable');
    // Run once while active so Alice has a message to retry/sideFollowUp and there is a user message to resend.
    await orchestrator.send(conv.id, 'Initial turn');
    await finish(conv.id);
    const userMsg = store.get(conv.id)!.messages.find((m) => m.author.kind === 'user')!;
    const aliceMsg = store.get(conv.id)!.messages.find((m) => m.author.kind === 'agent' && m.author.agentId === 'a1')!;
    expect(userMsg).toBeDefined();
    expect(aliceMsg).toBeDefined();

    // Pause claude (also default lead).
    settings.update('claude', { paused: true });

    await expect(orchestrator.retry(conv.id, aliceMsg.id)).rejects.toThrow();
    await expect(orchestrator.resend(conv.id, userMsg.id, '@Alice please revisit')).rejects.toThrow();
    await expect(orchestrator.sendSideFollowUp(conv.id, { messageId: aliceMsg.id, text: 'Quick question' })).rejects.toThrow();

    // fixChecks on a failed checks card targeting a paused agent returns 409 without mutating fixBy.
    const checksMsg = {
      id: 'chk-1',
      author: { kind: 'system' as const },
      parts: [{ type: 'text' as const, text: 'Checks failed' }],
      createdAt: Date.now(),
      status: 'done' as const,
      checks: {
        status: 'failed' as const,
        when: 'run' as const,
        checkedAt: Date.now(),
        outcomes: [{ rule: 'command' as const, status: 'failed' as const, command: 'npm test', exitCode: 1 }],
      },
    };
    const convNow = store.get(conv.id)!;
    convNow.messages.push(checksMsg);
    store.saveMessage(conv.id, checksMsg, false);
    await expect(orchestrator.fixChecks(conv.id, checksMsg.id, 'a1')).rejects.toThrow();
    expect(store.get(conv.id)!.messages.find((m) => m.id === 'chk-1')?.checks?.fixBy).toBeUndefined();

    // Paused claude (both lead and Alice) is excluded from skillMenu groups.
    const menu = await orchestrator.skillMenu(conv.id);
    expect(menu.groups.some((g) => g.provider === 'claude')).toBe(false);

    // Auto-team conversation does not spawn paused lead claude; falls back to available codex.
    spawned = [];
    const autoConv = makeConv('roundtable', { autoTeam: true, agents: [] });
    await orchestrator.send(autoConv.id, 'Build a tiny helper');
    await finish(autoConv.id);
    expect(spawned.every((s) => s.provider !== 'claude')).toBe(true);
  }, 15_000);

  it('guards confirmed auto-team @mentions, presets, lead switching, custom ACP pause, confirmPlan, scheduled skips, decideRevision, and RLM CLI sub-models', async () => {
    // 1. Confirmed auto-team chat explicitly @mentioning a paused member refuses with 409 instead of silently dropping.
    const autoTeamConv = makeConv('roundtable', { autoTeam: true });
    settings.update('claude', { paused: true });
    await expect(orchestrator.send(autoTeamConv.id, '@Alice check this')).rejects.toThrow();
    expect(spawned).toEqual([]);

    // 2. POST /api/presets refuses assigning a paused provider to a new template, while allowing updates that keep an existing paused member.
    const newPresetRes = await req('POST', '/api/presets', {
      name: 'Paused Preset',
      agents: [{ name: 'Alice', provider: 'claude', role: 'Dev' }],
      settings: { mode: 'roundtable', rounds: 1, permission: 'read-only' },
    });
    expect(newPresetRes.status).toBe(409);

    settings.update('claude', { paused: false });
    const createdPresetRes = await req('POST', '/api/presets', {
      name: 'Existing Preset',
      agents: [
        { id: 'p1', name: 'Alice', provider: 'claude', role: 'Dev' },
        { id: 'p2', name: 'Bob', provider: 'codex', role: 'Reviewer' },
      ],
      settings: { mode: 'roundtable', rounds: 1, permission: 'read-only' },
    });
    expect(createdPresetRes.status).toBe(200);
    const createdPreset = createdPresetRes.json as unknown as { id: string; agents: AgentConfig[] };

    settings.update('claude', { paused: true });
    const keepPresetRes = await req('POST', '/api/presets', {
      id: createdPreset.id,
      name: 'Renamed Existing Preset',
      agents: createdPreset.agents,
      settings: { mode: 'roundtable', rounds: 1, permission: 'read-only' },
    });
    expect(keepPresetRes.status).toBe(200);

    const switchPresetRes = await req('POST', '/api/presets', {
      id: createdPreset.id,
      name: 'Switch Bob to Paused',
      agents: [createdPreset.agents[0]!, { ...createdPreset.agents[1]!, provider: 'claude' }],
      settings: { mode: 'roundtable', rounds: 1, permission: 'read-only' },
    });
    expect(switchPresetRes.status).toBe(409);

    // 3. PUT /api/settings rejects switching lead onto a paused provider, while allowing saving an unchanged paused lead.
    settings.setLead({ provider: 'codex' });
    const badLeadRes = await req('PUT', '/api/settings', { lead: { provider: 'claude' } });
    expect(badLeadRes.status).toBe(409);
    expect(settings.lead.provider).toBe('codex');

    // 4. Custom ACP harness pause via HTTP PUT /api/custom-acp/:id blocks new team assignment and restores on resume.
    const now = Date.now();
    settings.customAcp.save({
      id: 'acme-acp',
      name: 'Acme ACP',
      bin: '/usr/bin/acme-acp',
      args: ['--acp'],
      authMode: 'own',
      probe: fakeProbe(),
      warningsAcknowledged: false,
      createdAt: now,
      updatedAt: now,
    });
    const acpPauseRes = await req('PUT', '/api/custom-acp/acme-acp', { paused: true });
    expect(acpPauseRes.status).toBe(200);
    expect(settings.isProviderPaused(customAcpProvider('acme-acp'))).toBe(true);

    const acpConvDenied = await req('POST', '/api/conversations', {
      agents: [{ name: 'Acme', provider: customAcpProvider('acme-acp'), role: 'Helper' }],
      settings: { cwd: projectDir, mode: 'roundtable', rounds: 1, permission: 'read-only' },
    });
    expect(acpConvDenied.status).toBe(409);

    const acpResumeRes = await req('PUT', '/api/custom-acp/acme-acp', { paused: false });
    expect(acpResumeRes.status).toBe(200);
    expect(settings.isProviderPaused(customAcpProvider('acme-acp'))).toBe(false);

    // 5. confirmPlan rejects confirming a pending plan whose proposed provider was paused after the plan was created.
    const planConv = makeConv('roundtable', { autoTeam: true, agents: [] });
    const planMsg = {
      id: 'plan-1',
      author: { kind: 'system' as const },
      parts: [{ type: 'text' as const, text: 'Proposed team' }],
      createdAt: Date.now(),
      status: 'done' as const,
      plan: {
        status: 'ready' as const,
        awaitingConfirmation: true,
        lead: { provider: 'codex' as const },
        reason: 'Test',
        agents: [{ id: 'pa1', name: 'Alice', provider: 'claude' as const, role: 'Dev' }],
        mode: 'roundtable' as const,
        rounds: 1,
        maxHops: 6,
      },
    };
    const loadedPlanConv = store.get(planConv.id)!;
    loadedPlanConv.messages.push(planMsg);
    store.saveMessage(planConv.id, planMsg, false);
    expect(() => orchestrator.confirmPlan(planConv.id, planMsg.id)).toThrow();

    // 6. Scheduled automation skips when all team members are paused without creating an empty newChat conversation.
    const schedConv = makeConv('roundtable');
    settings.update('codex', { paused: true });
    const loadedSched = store.get(schedConv.id)!;
    loadedSched.schedule = {
      id: 'sch-1',
      enabled: true,
      repeat: { kind: 'daily', time: '09:00' },
      timeZone: 'UTC',
      lang: 'en',
      text: 'Daily check',
      approvals: 'deny',
      missed: 'skip',
      newChat: true,
      updatedAt: Date.now(),
    };
    store.saveSchedule(loadedSched);
    const convCountBefore = store.list(() => false).length;
    const schedResult = await orchestrator.sendScheduled(schedConv.id, Date.now());
    expect(schedResult.result).toBe('skipped');
    expect(store.list(() => false).length).toBe(convCountBefore);

    // 7. decideRevision keeps an existing paused member when its model changes instead of throwing PlanUnavailableError.
    settings.update('codex', { paused: false });
    const ctx = await plannerContext({
      statuses: async () => [fakeStatus('claude', { paused: true }), fakeStatus('codex')],
      catalog: async () => [],
      presets: () => [],
      library: () => ({
        mcpServers: [],
        skills: [],
        memory: Object.fromEntries(
          ['all', 'claude', 'codex', 'grok', 'antigravity', 'copilot', 'muse', 'opencode', 'goose', 'cline', 'openhands', 'pi'].map((k) => [
            k,
            '',
          ]),
        ) as Record<import('../src/shared/types').MemoryScope, string>,
      }),
      native: async () => ({ agents: [], builtinTools: [], mcpServers: [], plugins: [], skills: [] }),
    });
    const draft = {
      agents: [
        { id: 'a1', name: 'Alice', provider: 'claude' as const, role: 'Dev', model: 'old-model' },
        { id: 'a2', name: 'Bob', provider: 'codex' as const, role: 'Reviewer' },
      ],
      settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 6, permission: 'read-only' as const },
    };
    const revised = decideRevision(
      {
        reason: 'Updated Alice model',
        agents: [
          { id: 'a1', name: 'Alice', provider: 'claude', role: 'Dev', model: 'new-model' },
          { id: 'a2', name: 'Bob', provider: 'codex', role: 'Reviewer' },
        ],
      },
      draft,
      ctx,
      { provider: 'codex' },
      'read-only',
    );
    expect(revised.agents[0]?.provider).toBe('claude');

    // 8. RLM mode CLI sub-model refuses to spawn a paused CLI.
    await expect(
      askThroughCli(
        {
          settings,
          runners: { claude: runners.claude, copilot: runners.copilot, muse: runners.muse },
        },
        { provider: 'claude', account: '' },
        { prompt: 'Summarize', maxTokens: 100 },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/paused/i);
  }, 15_000);
});
