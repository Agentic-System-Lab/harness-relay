import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/server/app';
import { readConfig } from '../src/server/config';
import { runners } from '../src/server/agents';
import { claudeBackgroundHoldMs, claudeFeatureEnv } from '../src/server/agents/claude';
import { codexConfig } from '../src/server/agents/codex';
import { turnTimeoutMs, type RunOptions } from '../src/server/agents/types';
import { pushTtlS } from '../src/server/alerts';
import { AuthStore, SESSION_COOKIE } from '../src/server/auth';
import { buildChecksPrompt } from '../src/server/checksDraft';
import { openDatabase } from '../src/server/db';
import { withLang } from '../src/server/i18n';
import { Hub } from '../src/server/hub';
import { JobManager, defaultJobDeps, jobTools } from '../src/server/jobs';
import { Orchestrator } from '../src/server/orchestrator';
import { decidePlan, type PlannerContext } from '../src/server/planner';
import { buildBriefing } from '../src/server/prompt';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import {
  DEFAULT_LIMITS,
  GATEWAY_SERVER_NAME,
  SERVER_LIMIT_KEYS,
  SERVER_LIMIT_SPECS,
  type Conversation,
  type LimitsSettingsView,
} from '../src/shared/types';
import { limitsStore } from '../src/web/limits';
import {
  LIMIT_GROUPS,
  evaluateLimitsDraft,
  hasSavedLimits,
  inheritedLimit,
  limitsDraftFrom,
  resetAllLimitsPatch,
} from '../src/web/runtimeLimits';

const dirs: string[] = [];
function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'relay-runtime-limits-'));
  dirs.push(dir);
  const db = openDatabase(join(dir, 'relay.db'));
  return { dir, db };
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeApp(opts: { limits?: typeof DEFAULT_LIMITS; envLimits?: Partial<typeof DEFAULT_LIMITS> } = {}) {
  const { dir, db } = tempDb();
  const auth = new AuthStore(db);
  const settings = new SettingsStore(db);
  const store = new Store(db);
  const hub = new Hub();
  const providers = new ProviderService(settings);
  const orchestrator = new Orchestrator(store, hub, settings);
  const app = createApp({
    auth,
    store,
    settings,
    hub,
    orchestrator,
    providers,
    limits: opts.limits,
    envLimits: opts.envLimits,
  });
  const signIn = auth.redeem(auth.createCode(60_000).code, 'Runtime limits test')!;
  const cookie = `${SESSION_COOKIE}=${signIn.cookie}`;
  const req = (method: string, path: string, body?: unknown, lang: 'en' | 'zh-TW' = 'en') =>
    app.request(path, {
      method,
      headers: {
        Host: '127.0.0.1:8787',
        Origin: 'http://127.0.0.1:8787',
        Cookie: cookie,
        'x-relay-key': signIn.key,
        'X-Relay-Lang': lang,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  return { dir, db, settings, store, orchestrator, app, req };
}

describe('SettingsStore runtime limits', () => {
  it('follows precedence saved > env > default and tracks source per key', () => {
    const { db } = tempDb();
    const settings = new SettingsStore(db);
    const envConfig = { ...DEFAULT_LIMITS, maxTeamAgents: 12, turnTimeoutMinutes: 90 };
    const envSet = { maxTeamAgents: 12, turnTimeoutMinutes: 90 };

    const initial = settings.limitsView(envConfig, envSet);
    expect(initial.effective).toEqual(envConfig);
    expect(initial.saved).toEqual({});
    expect(initial.env).toEqual(envSet);
    expect(initial.sources.maxTeamAgents).toBe('env');
    expect(initial.sources.turnTimeoutMinutes).toBe('env');
    expect(initial.sources.checkAutoFixes).toBe('default');

    // Save overrides for both an env-set key and a default key.
    const saved = settings.setLimits({ maxTeamAgents: 16, checkAutoFixes: 6, maxAutoTeamAgents: 7 }, envConfig, envSet);
    expect('error' in saved).toBe(false);
    const view = saved as LimitsSettingsView;
    expect(view.effective.maxTeamAgents).toBe(16);
    expect(view.effective.maxAutoTeamAgents).toBe(7);
    expect(view.effective.checkAutoFixes).toBe(6);
    expect(view.effective.turnTimeoutMinutes).toBe(90);
    expect(view.sources.maxTeamAgents).toBe('saved');
    expect(view.sources.maxAutoTeamAgents).toBe('saved');
    expect(view.sources.checkAutoFixes).toBe('saved');
    expect(view.sources.turnTimeoutMinutes).toBe('env');

    // Persisted across a fresh SettingsStore instance on the same DB.
    const reopened = new SettingsStore(db);
    expect(reopened.limits(envConfig)).toEqual(view.effective);

    // Clearing one key falls back to its env value (maxTeamAgents → 12) or default (checkAutoFixes → 3).
    const cleared = reopened.setLimits({ maxTeamAgents: null, checkAutoFixes: null }, envConfig, envSet) as LimitsSettingsView;
    expect(cleared.effective.maxTeamAgents).toBe(12);
    expect(cleared.sources.maxTeamAgents).toBe('env');
    expect(cleared.effective.checkAutoFixes).toBe(3);
    expect(cleared.sources.checkAutoFixes).toBe('default');
    expect(cleared.effective.maxAutoTeamAgents).toBe(7);
    expect(cleared.sources.maxAutoTeamAgents).toBe('saved');
    db.close();
  });

  it('rejects unknown keys, out-of-range values, non-integers and cross-limit conflicts without saving', () => {
    const { db } = tempDb();
    const settings = new SettingsStore(db);

    withLang('en', () => {
      expect(settings.setLimits({ bogusKey: 5 })).toEqual({ error: expect.stringContaining('bogusKey') });
      expect(settings.setLimits({ maxTeamAgents: 0 })).toEqual({ error: expect.stringContaining('RELAY_MAX_TEAM_AGENTS') });
      expect(settings.setLimits({ maxTeamAgents: 33 })).toEqual({ error: expect.stringContaining('RELAY_MAX_TEAM_AGENTS') });
      expect(settings.setLimits({ checkAutoFixes: 21 })).toEqual({ error: expect.stringContaining('RELAY_CHECK_AUTO_FIXES') });
      expect(settings.setLimits({ turnTimeoutMinutes: 1.5 })).toEqual({ error: expect.stringContaining('RELAY_TURN_TIMEOUT_MIN') });
      expect(settings.setLimits({ maxAccounts: '12' })).toEqual({ error: expect.stringContaining('RELAY_MAX_ACCOUNTS') });
      expect(settings.setLimits({ jobsPerChat: 6 })).toEqual({ error: expect.stringContaining('Background jobs per chat (6)') });
      expect(settings.setLimits({ jobsPerChat: 3, jobsRunning: 2 })).toEqual({
        error: expect.stringContaining('Background jobs per chat (3)'),
      });
      expect(settings.setLimits({ maxAutoTeamAgents: 10 })).toEqual({ error: expect.stringContaining('Auto-team member limit (10)') });
      expect(settings.setLimits({ maxTeamAgents: 4, maxAutoTeamAgents: 5 })).toEqual({
        error: expect.stringContaining('Auto-team member limit (5)'),
      });
      expect(settings.setLimits({ turnRetries: 6 })).toEqual({ error: expect.stringContaining('RELAY_TURN_RETRIES') });
      expect(settings.setLimits({ modelSwitches: -1 })).toEqual({ error: expect.stringContaining('RELAY_MODEL_SWITCHES') });
      expect(settings.setLimits({ restartResumes: 0.5 })).toEqual({ error: expect.stringContaining('RELAY_RESTART_RESUMES') });
    });
    // Retries, model switches and restarts carried on may be turned off (0).
    const off = settings.setLimits({ turnRetries: 0, modelSwitches: 0, restartResumes: 0 }) as LimitsSettingsView;
    expect(off.effective).toMatchObject({ turnRetries: 0, modelSwitches: 0, restartResumes: 0 });
    expect(settings.limits()).toMatchObject({ turnRetries: 0, modelSwitches: 0, restartResumes: 0 });
    settings.setLimits({ turnRetries: null, modelSwitches: null, restartResumes: null });

    // Lowering maxTeamAgents alone below default maxAutoTeamAgents (5) is allowed when maxAutoTeamAgents is not saved.
    const lowered = settings.setLimits({ maxTeamAgents: 3 });
    expect('error' in lowered).toBe(false);
    expect((lowered as LimitsSettingsView).effective.maxTeamAgents).toBe(3);

    // Nothing invalid was written before that.
    expect(settings.limitsView().saved).toEqual({ maxTeamAgents: 3 });

    // Lowering maxTeamAgents below a saved maxAutoTeamAgents is rejected.
    expect('error' in settings.setLimits({ maxTeamAgents: 6, maxAutoTeamAgents: 4 })).toBe(false);
    withLang('en', () => {
      expect(settings.setLimits({ maxTeamAgents: 3 })).toEqual({ error: expect.stringContaining('Auto-team member limit (4)') });
    });

    // Clearing a saved key (null) that would create a cross-limit conflict against env/saved values is rejected without mutating DB.
    const envWithJobs = { ...DEFAULT_LIMITS, jobsPerChat: 4, jobsRunning: 6 };
    const envJobsSet = { jobsPerChat: 4, jobsRunning: 6 };
    expect('error' in settings.setLimits({ jobsPerChat: 1, jobsRunning: 2 }, envWithJobs, envJobsSet)).toBe(false);
    withLang('en', () => {
      expect(settings.setLimits({ jobsPerChat: null }, envWithJobs, envJobsSet)).toEqual({
        error: expect.stringContaining('Background jobs per chat (4)'),
      });
    });
    expect(settings.limitsView(envWithJobs, envJobsSet).saved.jobsPerChat).toBe(1);

    // Malformed or out-of-range JSON already persisted in app_settings ('limits') is gracefully ignored.
    db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('limits', ?)`).run('not-json');
    expect(settings.limitsView().saved).toEqual({});
    db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('limits', ?)`).run(
      JSON.stringify({ maxTeamAgents: 999, checkAutoFixes: 5, bogus: 2 }),
    );
    expect(settings.limitsView().saved).toEqual({ checkAutoFixes: 5 });
    db.close();
  });
});

describe('HTTP API /api/settings/limits and live enforcement', () => {
  it('reads, updates and resets limits dynamically, taking effect immediately on conversations, presets and accounts', async () => {
    const { dir, db, req } = makeApp({
      limits: { ...DEFAULT_LIMITS, maxTeamAgents: 2, maxAccounts: 2 },
      envLimits: { maxTeamAgents: 2, maxAccounts: 2 },
    });
    try {
      // Starts with env limits: 3 members refused.
      expect(await (await req('GET', '/api/limits')).json()).toEqual({ ...DEFAULT_LIMITS, maxTeamAgents: 2, maxAccounts: 2 });
      const three = ['A', 'B', 'C'].map((name) => ({ name, provider: 'claude', role: '' }));
      expect((await req('POST', '/api/presets', { name: 'Three', agents: three })).status).toBe(400);

      // Raise maxTeamAgents to 4 and maxAccounts to 3 live via PUT /api/settings/limits.
      const put = await req('PUT', '/api/settings/limits', {
        maxTeamAgents: 4,
        maxAutoTeamAgents: 4,
        maxAccounts: 3,
        checkAutoFixes: 5,
        turnTimeoutMinutes: 120,
      });
      expect(put.status).toBe(200);
      const view = (await put.json()) as LimitsSettingsView;
      expect(view.effective).toEqual({
        ...DEFAULT_LIMITS,
        maxTeamAgents: 4,
        maxAutoTeamAgents: 4,
        maxAccounts: 3,
        checkAutoFixes: 5,
        turnTimeoutMinutes: 120,
      });
      expect(view.sources.maxTeamAgents).toBe('saved');

      // GET /api/limits reflects the new values immediately.
      expect(await (await req('GET', '/api/limits')).json()).toEqual(view.effective);

      // Creating a 3-member preset and conversation now succeeds immediately without restart.
      expect((await req('POST', '/api/presets', { name: 'Three', agents: three })).ok).toBe(true);
      const convRes = await req('POST', '/api/conversations', {
        title: 'Live team',
        agents: three,
        settings: { cwd: dir, permission: 'read-only', mode: 'roundtable', rounds: 1, maxHops: 4 },
      });
      expect(convRes.ok).toBe(true);
      const createdConv = (await convRes.json()) as Conversation;

      // PATCH /api/conversations/:id also enforces live maxTeamAgents (4 allowed, 5 refused).
      const four = ['A', 'B', 'C', 'D'].map((name) => ({ name, provider: 'claude', role: '' }));
      const five = ['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, provider: 'claude', role: '' }));
      expect((await req('PATCH', `/api/conversations/${createdConv.id}`, { agents: four })).ok).toBe(true);
      expect((await req('PATCH', `/api/conversations/${createdConv.id}`, { agents: five })).status).toBe(400);

      // Adding a 2nd extra account (3 total including default) now succeeds; 4th is refused (409).
      expect((await req('POST', '/api/settings/providers/grok/accounts', { label: 'Work' })).ok).toBe(true);
      expect((await req('POST', '/api/settings/providers/grok/accounts', { label: 'Side' })).ok).toBe(true);
      expect((await req('POST', '/api/settings/providers/grok/accounts', { label: 'Fourth' })).status).toBe(409);

      // Invalid payload returns 400 (and respects X-Relay-Lang: zh-TW).
      expect((await req('PUT', '/api/settings/limits', { jobsPerChat: 10, jobsRunning: 2 })).status).toBe(400);
      expect((await req('PUT', '/api/settings/limits', ['bad'])).status).toBe(400);
      const zhErr = await req('PUT', '/api/settings/limits', { jobsPerChat: 10, jobsRunning: 2 }, 'zh-TW');
      expect(zhErr.status).toBe(400);
      expect(((await zhErr.json()) as { error: string }).error).toContain('每個對話同時執行的背景工作數（10）');

      // Reset maxTeamAgents back to env value (2) -> 3 members refused again immediately on presets and PATCH.
      const reset = await req('PUT', '/api/settings/limits', { maxTeamAgents: null, maxAutoTeamAgents: null });
      expect(reset.status).toBe(200);
      const afterReset = (await reset.json()) as LimitsSettingsView;
      expect(afterReset.effective.maxTeamAgents).toBe(2);
      expect(afterReset.sources.maxTeamAgents).toBe('env');
      expect((await req('POST', '/api/presets', { name: 'Too big again', agents: three })).status).toBe(400);
      expect((await req('PATCH', `/api/conversations/${createdConv.id}`, { agents: three })).status).toBe(400);
    } finally {
      db.close();
    }
  });
});

describe('dynamic runtime consumers', () => {
  it('shows every limit in Settings once, in its group, the recovery ones together', () => {
    const keys = LIMIT_GROUPS.flatMap((g) => g.keys);
    expect([...keys].sort()).toEqual([...SERVER_LIMIT_KEYS].sort());
    expect(new Set(keys).size).toBe(keys.length);
    expect(LIMIT_GROUPS.find((g) => g.id === 'projects')!.keys).toEqual([
      'projectPlanMaxThreads',
      'projectAdjustmentLimit',
      'projectTaskWakes',
      'projectMaxDependsOn',
      'projectMaxCards',
    ]);
    expect(LIMIT_GROUPS.find((g) => g.id === 'recovery')!.keys).toEqual([
      'turnRetries',
      'modelSwitches',
      'restartResumes',
      'turnHeartbeatMinutes',
      'freshHistoryMaxChars',
    ]);
    expect(LIMIT_GROUPS.find((g) => g.id === 'automations')!.keys).toEqual([
      'eventRetries',
      'eventRetryMinutes',
      'pauseReminderHours',
      'autonomousBudgetUsd',
      'autonomousBudgetTokens',
      'expectReplyReminderHours',
      'expectReplyTimeoutHours',
      'taskWakeBatchSeconds',
      'taskWakeWindowMinutes',
      'taskWakesPerWindow',
    ]);
  });

  it('caps auto-designed teams at min(maxAutoTeamAgents, maxTeamAgents)', () => {
    const baseCtx: PlannerContext = {
      available: ['claude'],
      accounts: { claude: [''] },
      catalog: [],
      presets: [],
    };
    const makeReply = (n: number) => ({
      choice: 'custom',
      name: 'Custom team',
      description: 'desc',
      mode: 'roundtable',
      rounds: 1,
      maxHops: 8,
      agents: Array.from({ length: n }, (_, i) => ({ name: `Agent${i + 1}`, provider: 'claude', role: 'Helper' })),
      reason: 'Fits the task',
    });

    // Raised maxAutoTeamAgents=7 with maxTeamAgents=10 lets custom auto-team have 7 members (above old hardcoded 5).
    const raised = decidePlan(makeReply(7), { ...baseCtx, maxTeamAgents: 10, maxAutoTeamAgents: 7 }, { provider: 'claude' });
    expect(raised.agents).toHaveLength(7);

    // Lowered maxAutoTeamAgents=2 caps custom auto-team at 2 even when maxTeamAgents=8.
    const lowered = decidePlan(makeReply(4), { ...baseCtx, maxTeamAgents: 8, maxAutoTeamAgents: 2 }, { provider: 'claude' });
    expect(lowered.agents).toHaveLength(2);

    // Lowered maxTeamAgents=3 caps custom auto-team at 3 even when maxAutoTeamAgents=5.
    const teamCapped = decidePlan(makeReply(5), { ...baseCtx, maxTeamAgents: 3, maxAutoTeamAgents: 5 }, { provider: 'claude' });
    expect(teamCapped.agents).toHaveLength(3);
  });

  it('reads live job limits in JobManager and jobTools inputSchema', () => {
    let current = { jobsPerChat: 2, jobsRunning: 4, jobMaxHours: 12, jobWakesInARow: 5 };
    const mgr = new JobManager({ ...defaultJobDeps(), limits: () => current });
    expect(mgr.limits.jobsPerChat).toBe(2);
    expect(mgr.limits.jobWakesInARow).toBe(5);

    const tools = jobTools(() => current.jobMaxHours);
    const startTool = tools.find((x) => x.name === 'job_start')!;
    const propsBefore = startTool.inputSchema.properties as Record<string, { maximum?: number }>;
    expect(propsBefore.timeout_minutes?.maximum).toBe(12 * 60);

    // Update limits dynamically: both manager and MCP tool schema reflect the new values immediately.
    current = { jobsPerChat: 4, jobsRunning: 8, jobMaxHours: 48, jobWakesInARow: 20 };
    expect(mgr.limits.jobsPerChat).toBe(4);
    expect(mgr.limits.jobWakesInARow).toBe(20);
    const propsAfter = startTool.inputSchema.properties as Record<string, { maximum?: number }>;
    expect(propsAfter.timeout_minutes?.maximum).toBe(48 * 60);
  });

  it('uses live checkAutoFixes in agent briefing and checks draft prompt, and live timeoutMs in runners', () => {
    const conv: Conversation = {
      id: 'c1',
      title: 'Test',
      createdAt: 1,
      updatedAt: 1,
      agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Engineer' }],
      settings: {
        mode: 'roundtable',
        rounds: 1,
        maxHops: 8,
        cwd: '/tmp/work',
        permission: 'edit',
        checks: { protectedPaths: ['.env'], autoFix: true },
      },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    const briefing = buildBriefing(conv, conv.agents[0]!, { kind: 'shared' }, { skills: [] }, [], {}, false, undefined, 7);
    expect(briefing).toContain('at most 7 times in a row');

    const draftPrompt = buildChecksPrompt('add tests', undefined, undefined, 'defaults', 'darwin', 9);
    expect(draftPrompt).toContain('at most 9 times in a row');

    expect(turnTimeoutMs({ timeoutMs: 300_000 })).toBe(300_000);
    const cfg = codexConfig(
      'edit',
      undefined,
      [{ name: GATEWAY_SERVER_NAME, transport: 'stdio', command: 'node', args: [], url: '', env: {}, headers: {} }],
      { off: [] },
      [],
      180_000,
    ) as { mcp_servers?: Record<string, { tool_timeout_sec?: number }> };
    expect(cfg.mcp_servers?.[GATEWAY_SERVER_NAME]?.tool_timeout_sec).toBe(180);

    // Claude workflows feature env & hold time and Web Push TTL honor dynamic turnTimeoutMs.
    expect(claudeFeatureEnv(['workflows'], 600_000).CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS).toBe('480000');
    expect(claudeBackgroundHoldMs(['workflows'], 600_000)).toBe(480_000);
    expect(pushTtlS(true, 48 * 3600 * 1000)).toBe(48 * 3600);
  });

  it('passes live turnTimeoutMinutes from SettingsStore into Orchestrator runner turns', async () => {
    const { dir, db } = tempDb();
    const seenTimeouts: Array<number | undefined> = [];
    const spy = vi.spyOn(runners.claude, 'run').mockImplementation(async (o: RunOptions) => {
      seenTimeouts.push(o.timeoutMs);
      o.onEvent({ type: 'text', text: 'Done' });
      return {};
    });
    try {
      const settings = new SettingsStore(db);
      const store = new Store(db);
      const hub = new Hub();
      const orchestrator = new Orchestrator(store, hub, settings);
      const conv: Conversation = {
        id: 'timeout-live-conv',
        title: 'Timeout live test',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Helper' }],
        settings: { cwd: dir, permission: 'read-only', mode: 'roundtable', rounds: 1, maxHops: 4 },
        messages: [],
        agentState: {},
        worktrees: {},
      };
      store.create(conv);

      const waitIdle = async () => {
        for (let i = 0; i < 100 && orchestrator.isRunning(conv.id); i++) {
          await new Promise((r) => setTimeout(r, 10));
        }
      };

      settings.setLimits({ turnTimeoutMinutes: 15 });
      await orchestrator.send(conv.id, 'First turn');
      await waitIdle();

      settings.setLimits({ turnTimeoutMinutes: 45 });
      await orchestrator.send(conv.id, 'Second turn');
      await waitIdle();

      expect(seenTimeouts).toEqual([15 * 60_000, 45 * 60_000]);
    } finally {
      spy.mockRestore();
      db.close();
    }
  });
});

describe('UI runtime limits helpers and store push', () => {
  const baseView: LimitsSettingsView = {
    effective: { ...DEFAULT_LIMITS, maxTeamAgents: 10 },
    saved: {},
    env: { maxTeamAgents: 10 },
    sources: Object.fromEntries(
      SERVER_LIMIT_KEYS.map((k) => [k, k === 'maxTeamAgents' ? 'env' : 'default']),
    ) as LimitsSettingsView['sources'],
  };

  it('validates ranges, cross-limit rules, minimal save patch and reset patches', () => {
    const draft = limitsDraftFrom(baseView);
    expect(inheritedLimit(baseView, 'maxTeamAgents')).toBe(10);
    expect(inheritedLimit(baseView, 'checkAutoFixes')).toBe(3);
    expect(hasSavedLimits(baseView)).toBe(false);

    const unchanged = evaluateLimitsDraft(baseView, draft);
    expect(unchanged.changed).toBe(false);
    expect(unchanged.valid).toBe(true);
    expect(unchanged.patch).toEqual({});

    const edited = evaluateLimitsDraft(baseView, { ...draft, maxTeamAgents: '16', checkAutoFixes: '6' });
    expect(edited.changed).toBe(true);
    expect(edited.valid).toBe(true);
    expect(edited.patch).toEqual({ maxTeamAgents: 16, checkAutoFixes: 6 });

    const outOfRange = evaluateLimitsDraft(baseView, { ...draft, checkAutoFixes: '99' });
    expect(outOfRange.valid).toBe(false);
    expect(outOfRange.fieldErrors.checkAutoFixes).toBe(true);
    expect(outOfRange.patch).toEqual({});

    const jobsConflict = evaluateLimitsDraft(baseView, { ...draft, jobsPerChat: '6', jobsRunning: '4' });
    expect(jobsConflict.valid).toBe(false);
    expect(jobsConflict.crossError).toEqual({ kind: 'jobsPerChatExceedsRunning', perChat: 6, running: 4 });

    const autoTeamConflict = evaluateLimitsDraft(baseView, { ...draft, maxTeamAgents: '4', maxAutoTeamAgents: '6' });
    expect(autoTeamConflict.valid).toBe(false);
    expect(autoTeamConflict.crossError).toEqual({ kind: 'autoTeamExceedsTeam', autoMax: 6, teamMax: 4 });

    // Lowering maxTeamAgents below default 5 without editing maxAutoTeamAgents is valid.
    const loweredTeamOnly = evaluateLimitsDraft(baseView, { ...draft, maxTeamAgents: '3' });
    expect(loweredTeamOnly.valid).toBe(true);
    expect(loweredTeamOnly.patch).toEqual({ maxTeamAgents: 3 });

    const withSaved: LimitsSettingsView = {
      ...baseView,
      effective: { ...baseView.effective, maxTeamAgents: 16, checkAutoFixes: 6 },
      saved: { maxTeamAgents: 16, checkAutoFixes: 6 },
      sources: { ...baseView.sources, maxTeamAgents: 'saved', checkAutoFixes: 'saved' },
    };
    expect(hasSavedLimits(withSaved)).toBe(true);
    expect(resetAllLimitsPatch(withSaved)).toEqual({ maxTeamAgents: null, checkAutoFixes: null });
    expect(SERVER_LIMIT_KEYS).toHaveLength(Object.keys(SERVER_LIMIT_SPECS).length);
  });

  it('pushes updated limits immediately to useLimits() subscribers and ignores stale in-flight refreshes', async () => {
    let resolveLoad: ((value: typeof DEFAULT_LIMITS) => void) | undefined;
    const store = limitsStore(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const heard = vi.fn();
    const off = store.subscribe(heard);
    // While the initial GET /api/limits is still in flight, user saves new limits via set().
    store.set({ ...DEFAULT_LIMITS, maxTeamAgents: 20, checkAutoFixes: 8 });
    expect(store.get().maxTeamAgents).toBe(20);
    expect(store.get().checkAutoFixes).toBe(8);
    expect(heard).toHaveBeenCalledTimes(1);
    // Setting identical limits does not fire listeners again.
    store.set({ ...DEFAULT_LIMITS, maxTeamAgents: 20, checkAutoFixes: 8 });
    expect(heard).toHaveBeenCalledTimes(1);
    // Stale in-flight refresh resolving later must NOT overwrite the freshly saved limits.
    resolveLoad!({ ...DEFAULT_LIMITS, maxTeamAgents: 8, checkAutoFixes: 3 });
    await Promise.resolve();
    expect(store.get().maxTeamAgents).toBe(20);
    expect(store.get().checkAutoFixes).toBe(8);
    expect(heard).toHaveBeenCalledTimes(1);
    off();
  });

  it('parses RELAY_PROJECT_* startup env vars and applies live Settings overrides without restart', async () => {
    const parsed = readConfig({
      RELAY_PROJECT_PLAN_MAX_THREADS: '12',
      RELAY_PROJECT_ADJUSTMENT_LIMIT: '14',
      RELAY_PROJECT_TASK_WAKES: '6',
      RELAY_PROJECT_MAX_DEPENDS_ON: '15',
      RELAY_PROJECT_MAX_CARDS: '350',
    });
    expect(parsed.problems).toEqual([]);
    expect(parsed.config.projectPlanMaxThreads).toBe(12);
    expect(parsed.config.projectAdjustmentLimit).toBe(14);
    expect(parsed.config.projectTaskWakes).toBe(6);
    expect(parsed.config.projectMaxDependsOn).toBe(15);
    expect(parsed.config.projectMaxCards).toBe(350);

    const invalid = readConfig({
      RELAY_PROJECT_PLAN_MAX_THREADS: '0',
      RELAY_PROJECT_MAX_CARDS: '5',
    });
    expect(invalid.problems.length).toBe(2);

    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const orchestrator = new Orchestrator(store, hub, settings);
      const app = createApp({ auth: null, store, settings, hub, orchestrator, providers: new ProviderService(settings) });
      const req = (method: string, path: string, body?: unknown) =>
        app.request(path, {
          method,
          headers: { host: '127.0.0.1:8789', origin: 'http://127.0.0.1:8789', 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });

      const savedRes = await req('PUT', '/api/settings/limits', {
        projectPlanMaxThreads: 10,
        projectAdjustmentLimit: 12,
        projectTaskWakes: 5,
        projectMaxDependsOn: 12,
        projectMaxCards: 10,
      });
      expect(savedRes.status).toBe(200);
      const view = (await savedRes.json()) as LimitsSettingsView;
      expect(view.effective.projectPlanMaxThreads).toBe(10);
      expect(view.effective.projectAdjustmentLimit).toBe(12);
      expect(view.effective.projectTaskWakes).toBe(5);
      expect(view.effective.projectMaxDependsOn).toBe(12);
      expect(view.effective.projectMaxCards).toBe(10);
      expect(view.sources.projectPlanMaxThreads).toBe('saved');

      // Live projectMaxCards override takes effect immediately on POST /api/groups/:id/task/cards.
      const gRes = await req('POST', '/api/groups', { name: 'Limits Project' });
      const group = (await gRes.json()) as { id: string };
      await req('PUT', `/api/groups/${group.id}/task`, { task: true, goal: 'Test limits' });
      for (let i = 0; i < 10; i++) {
        expect((await req('POST', `/api/groups/${group.id}/task/cards`, { title: `Card ${i}` })).status).toBe(200);
      }
      expect((await req('POST', `/api/groups/${group.id}/task/cards`, { title: 'Card 11' })).status).toBe(409);

      // Live projectMaxDependsOn override takes effect immediately on PUT /api/conversations/:id/task-depends.
      expect((await req('PUT', '/api/settings/limits', { projectMaxDependsOn: 1 })).status).toBe(200);
      const makeTask = async (title: string) => {
        const res = await req('POST', '/api/conversations', {
          title,
          groupId: group.id,
          agents: [{ id: 'a', name: 'Claude', provider: 'claude', role: '' }],
          settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: process.cwd() },
        });
        return ((await res.json()) as { id: string }).id;
      };
      const t1 = await makeTask('Task A');
      const t2 = await makeTask('Task B');
      const t3 = await makeTask('Task C');
      expect((await req('PUT', `/api/conversations/${t3}/task-depends`, { dependsOn: [t1] })).status).toBe(200);
      expect((await req('PUT', `/api/conversations/${t3}/task-depends`, { dependsOn: [t1, t2] })).status).toBe(400);

      // Live projectTaskWakes and projectMaxCards propagate to agent prompts (taskContext / undoneLine / undoneNote).
      const { taskContext, undoneLine, undoneNote } = await import('../src/server/prompt');
      const ctx = taskContext({
        name: 'Limits Project',
        goal: 'Test limits',
        self: { id: t1, title: 'Task A' },
        threads: [{ id: t1, title: 'Task A' }],
        cards: [],
        maxWakes: 7,
      });
      expect(ctx).toContain('7 times in a row at most before it waits for the user');
      const fullCard = {
        kind: 'card' as const,
        op: 'created' as const,
        title: 'Overflow',
        status: 'todo' as const,
        skipped: 'full' as const,
      };
      expect(undoneLine(fullCard, 'Your', 25)).toContain('the board holds its most cards (25)');
      expect(undoneNote([fullCard], { maxCards: 25 })).toContain('the board holds its most cards (25)');
    } finally {
      db.close();
    }
  });
});
