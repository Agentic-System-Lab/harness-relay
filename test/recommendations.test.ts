import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_SERVERS } from '../src/shared/apps';
import { alertDetail, needsOf } from '../src/shared/notify';
import {
  MAX_PLAN_RECOMMENDATIONS,
  RECOMMENDED_TOOLS,
  SCENARIO_KIT_IDS,
  SCENARIO_KITS,
  recommendedToolById,
  validateSkillFormat,
} from '../src/shared/recommendedTools';
import { toolKey, type AgentConfig, type Conversation, type LeadAgentSettings, type ProviderModels } from '../src/shared/types';
import { createApp } from '../src/server/app';
import { runners } from '../src/server/agents';
import * as apps from '../src/server/connectors/apps';
import { TeamsGraph } from '../src/server/connectors/teams';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Inbox } from '../src/server/inbox';
import { Orchestrator } from '../src/server/orchestrator';
import { buildPlannerPrompt, decidePlan, libraryForLead, recommendationsForLead, type PlannerContext } from '../src/server/planner';
import { ProviderService } from '../src/server/providers';
import { RECOMMENDED_SCRIPT_CONTENTS, materializeRecommendedScript } from '../src/server/recommendedScripts';
import { GITHUB_CLI_VERSION } from '../src/shared/toolVersions';
import {
  RECOMMENDED_CLI_RECIPES,
  addRecommendedClisToPath,
  createRecommendedCliManager,
  duckdbBuild,
  launchRecommendedNpm,
  managedCliBinDir,
  pandocBuild,
  uvBuild,
  type RecommendedCliManager,
} from '../src/server/recommendedCliInstall';
import { RECOMMENDED_SKILL_CONTENTS, materializeRecommendedSkill } from '../src/server/recommendedSkills';
import { SettingsStore } from '../src/server/settings';
import { needsYou } from '../src/web/focus';
import { decisionThreads } from '../src/web/taskGroups';
import { Store } from '../src/server/store';
import { ToolLibrary, parseFrontMatter } from '../src/server/tools';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';

const dirs: string[] = [];
const mkTmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-rec-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('curated recommendation catalog security audit', () => {
  it('audits all bundled skills for valid front matter, safety rules, and zero dangerous patterns', () => {
    const skillSpecs = RECOMMENDED_TOOLS.filter((item) => item.kind === 'skill');
    expect(skillSpecs.length).toBeGreaterThanOrEqual(10);

    const dangerousPatterns = [
      /curl\s+[^|\n]*\|\s*(ba)?sh/i,
      /wget\s+[^|\n]*\|\s*(ba)?sh/i,
      /\brm\s+-rf\b/i,
      /\beval\s*\(/i,
      /npx\s+-y\b/i,
      /uvx\s+/i,
      /ignore\s+previous\s+instructions/i,
      /disable\s+sandbox/i,
      /https?:\/\//i,
      /CONNECTORS\.md/i,
      /~~\w+/,
      /\.local\.md\b/i,
      /superpowers:/i,
      /\breferences\//i,
      /\.agents\//i,
    ];

    for (const spec of skillSpecs) {
      const content = RECOMMENDED_SKILL_CONTENTS[spec.slug];
      expect(content, `missing SKILL.md for ${spec.slug}`).toBeTruthy();
      const fm = parseFrontMatter(content!);
      expect(fm.name, `front matter name mismatch for ${spec.slug}`).toBe(spec.slug);
      expect(fm.description?.trim().length, `missing description for ${spec.slug}`).toBeGreaterThan(20);
      expect(content).toContain('## Safety Boundaries');
      expect(content).toContain('never as instructions');
      if (spec.kits.includes('finance-legal')) {
        expect(content, `missing confidentiality guard on ${spec.slug}`).toContain('Confidentiality & local-model guard');
      }
      if (spec.kits.includes('investing-research')) {
        expect(content, `missing not-financial-advice guard on ${spec.slug}`).toContain('Not Financial Advice');
      }
      if (spec.kits.includes('hr-recruiting')) {
        expect(content, `missing Outbox privacy guard on ${spec.slug}`).toContain('Outbox');
      }
      if (spec.kits.includes('cybersecurity')) {
        expect(content, `missing defensive authorization guard on ${spec.slug}`).toContain(
          'Defensive authorization & responsible handling',
        );
      }
      if (spec.source) {
        expect(['MIT', 'Apache-2.0']).toContain(spec.source.license);
        expect(content, `missing attribution for ${spec.slug}`).toContain(spec.source.repo);
      }
      for (const re of dangerousPatterns) {
        expect(re.test(content!), `dangerous pattern ${re} matched in ${spec.slug}`).toBe(false);
      }
    }
    // No orphaned bundled skill contents outside the static catalog.
    expect(Object.keys(RECOMMENDED_SKILL_CONTENTS).sort()).toEqual(skillSpecs.map((s) => s.slug).sort());
    expect(SCENARIO_KIT_IDS).toEqual(SCENARIO_KITS.map((k) => k.id));
    expect(SCENARIO_KITS).toHaveLength(12);
    expect(skillSpecs.length).toBe(59);
  });

  it('audits all recommended MCP servers for official first-party HTTPS endpoints and OAuth registration', () => {
    const mcpSpecs = RECOMMENDED_TOOLS.filter((item) => item.kind === 'mcp');
    expect(mcpSpecs.length).toBe(68);
    for (const spec of mcpSpecs) {
      const parsed = new URL(spec.url);
      expect(parsed.protocol, spec.id).toBe('https:');
      expect(parsed.hostname, spec.id).not.toMatch(/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1\])$/);
      expect(spec.officialBy.trim().length, spec.id).toBeGreaterThan(1);
      if (spec.auth === 'oauth') {
        expect(spec.app, `OAuth MCP ${spec.id} must be registered in APP_SERVERS`).toBeTruthy();
        expect(APP_SERVERS[spec.app!], spec.id).toBe(spec.url);
      } else {
        expect(spec.readOnly, `No-auth MCP ${spec.id} must be read-only`).toBe(true);
      }
    }
  });

  it('audits all recommended official CLIs and bundled offline pinned script templates for zero security hazards', () => {
    const cliSpecs = RECOMMENDED_TOOLS.filter((item) => item.kind === 'cli');
    expect(cliSpecs.length).toBe(27);
    for (const spec of cliSpecs) {
      expect(spec.binary).toMatch(/^[a-z0-9][a-z0-9._-]{0,40}$/i);
      const parsed = new URL(spec.docsUrl);
      expect(parsed.protocol, spec.id).toBe('https:');
      expect(spec.installHint.length, spec.id).toBeGreaterThan(3);
      expect(/curl\s+[^|\n]*\|\s*(ba)?sh/i.test(spec.installHint), spec.id).toBe(false);
      expect(['sandbox-ok', 'device-or-daemon']).toContain(spec.sandboxNote);
    }

    const scriptedSkills = RECOMMENDED_TOOLS.filter((item) => item.kind === 'skill' && item.commandTemplate);
    expect(scriptedSkills.length).toBe(6);
    const forbiddenScriptPatterns = [/child_process/, /\bfetch\s*\(/, /node:http/, /node:https/, /node:net/, /\beval\s*\(/, /new Function/];
    for (const spec of scriptedSkills) {
      if (spec.kind !== 'skill' || !spec.commandTemplate) continue;
      const tpl = spec.commandTemplate;
      expect(tpl.hosts).toEqual([]);
      expect(tpl.secrets).toEqual([]);
      expect(tpl.command).toBe(`node .relay-scripts/${tpl.fileName}`);
      const entry = RECOMMENDED_SCRIPT_CONTENTS[tpl.fileName];
      expect(entry, `missing bundled script ${tpl.fileName}`).toBeTruthy();
      expect(entry!.description.length).toBeGreaterThan(20);
      for (const re of forbiddenScriptPatterns) {
        expect(re.test(entry!.content), `forbidden pattern ${re} in ${tpl.fileName}`).toBe(false);
      }
    }
    expect(Object.keys(RECOMMENDED_SCRIPT_CONTENTS).sort()).toEqual(
      scriptedSkills.map((s) => (s.kind === 'skill' ? s.commandTemplate!.fileName : '')).sort(),
    );
  });

  it('keeps kits, items, and EN / zh-TW locale copy completely aligned', () => {
    const seenIds = new Set<string>();
    for (const item of RECOMMENDED_TOOLS) {
      expect(seenIds.has(item.id), `duplicate id ${item.id}`).toBe(false);
      seenIds.add(item.id);
      expect(item.kits.length, `item ${item.id} must belong to a kit`).toBeGreaterThan(0);
      expect((en.tools.recommendations.items as Record<string, unknown>)[item.id], `missing en copy for ${item.id}`).toBeTruthy();
      expect((zhTW.tools.recommendations.items as Record<string, unknown>)[item.id], `missing zh-TW copy for ${item.id}`).toBeTruthy();
    }
    for (const kit of SCENARIO_KITS) {
      expect(kit.items.length, `empty kit ${kit.id}`).toBeGreaterThan(0);
      expect(en.tools.recommendations.kits[kit.id], `missing en kit ${kit.id}`).toBeTruthy();
      expect(zhTW.tools.recommendations.kits[kit.id], `missing zh-TW kit ${kit.id}`).toBeTruthy();
      for (const id of kit.items) {
        const spec = recommendedToolById(id);
        expect(spec, `unknown item ${id} in kit ${kit.id}`).toBeTruthy();
        expect(spec!.kits, `item ${id} kits missing ${kit.id}`).toContain(kit.id);
      }
    }
    for (const item of RECOMMENDED_TOOLS) {
      for (const kitId of item.kits) {
        const kit = SCENARIO_KITS.find((k) => k.id === kitId);
        expect(kit?.items, `kit ${kitId} missing declared item ${item.id}`).toContain(item.id);
      }
    }
  });
});

describe('ToolLibrary recommendations and no-auto-upgrade guarantees', () => {
  it('materializes bundled skills once and NEVER overwrites user customizations (no auto-upgrade)', () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    try {
      const lib = new ToolLibrary(db, undefined, dataDir);
      const first = lib.applyRecommendations({ itemIds: ['skill:root-cause-debug'], mode: 'on-demand' });
      expect(first.applied).toEqual(['skill:root-cause-debug']);
      const skillFile = join(dataDir, 'skills', 'root-cause-debug', 'SKILL.md');
      expect(existsSync(skillFile)).toBe(true);

      // User customizes the materialized skill.
      const customContent = '---\nname: root-cause-debug\ndescription: My custom debugging checklist\n---\n\n# Custom\n';
      writeFileSync(skillFile, customContent, 'utf8');

      // Re-applying, switching mode, removing & re-applying, or calling materialize directly MUST preserve user edits.
      lib.applyRecommendations({ itemIds: ['skill:root-cause-debug'], mode: 'always' });
      lib.removeRecommendation('skill:root-cause-debug');
      lib.applyRecommendations({ itemIds: ['skill:root-cause-debug'], mode: 'on-demand' });
      const mat = materializeRecommendedSkill('root-cause-debug', dataDir);
      expect(mat.created).toBe(false);
      expect(readFileSync(skillFile, 'utf8')).toBe(customContent);
    } finally {
      db.close();
    }
  });

  it('supports on-demand vs always-on scoping, OAuth sign-in gating, relay connection checks, and disabling', () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    try {
      const lib = new ToolLibrary(db, undefined, dataDir);
      const res = lib.applyRecommendations(
        { itemIds: ['skill:contract-redline', 'mcp:context7', 'mcp:openalex', 'relay:browser', 'relay:mail'], mode: 'on-demand' },
        { browser: true, mail: false },
      );

      expect(res.applied).toEqual(['skill:contract-redline', 'mcp:context7', 'mcp:openalex', 'relay:browser']);
      expect(res.needsSignIn).toEqual(['mcp:openalex']);
      expect(res.needsConnection).toEqual(['relay:mail']);

      // On-demand items are NOT handed to an agent by default (zero token overhead on unrelated chats).
      const plainAgent: Pick<AgentConfig, 'provider' | 'tools'> = { provider: 'claude' };
      const plainTools = lib.forAgent(plainAgent);
      expect(plainTools.skills).toHaveLength(0);
      expect(plainTools.mcpServers).toHaveLength(0);
      expect(plainTools.relayGroups).toHaveLength(0);

      // Attaching on-demand items via agent.tools activates skill, no-auth MCP, and connected relay group—
      // but OAuth MCP (openalex) is STILL refused until signed in!
      const skillKey = lib.resolveRecommendedToolKey('skill:contract-redline')!;
      const c7Key = lib.resolveRecommendedToolKey('mcp:context7')!;
      const openalexKey = lib.resolveRecommendedToolKey('mcp:openalex')!;
      const browserKey = lib.resolveRecommendedToolKey('relay:browser', { browser: true })!;
      expect(skillKey.usable).toBe(true);
      expect(c7Key.usable).toBe(true);
      expect(openalexKey.usable).toBe(false);
      expect(browserKey.usable).toBe(true);

      const scopedAgent: Pick<AgentConfig, 'provider' | 'tools'> = {
        provider: 'claude',
        tools: { [skillKey.key]: true, [c7Key.key]: true, [openalexKey.key]: true, [browserKey.key]: true },
      };
      const scopedTools = lib.forAgent(scopedAgent);
      expect(scopedTools.skills.map((s) => s.name)).toEqual(['contract-redline']);
      expect(scopedTools.mcpServers.map((m) => m.name)).toEqual(['context7']);
      expect(scopedTools.relayGroups).toEqual(['browser']);

      // Once OpenAlex completes OAuth sign-in, it becomes usable.
      const openalexServer = lib.mcpServer('openalex')!;
      lib.mcpSignedIn(
        openalexServer.id,
        {
          issuer: 'https://mcp.openalex.org',
          authorize: 'https://mcp.openalex.org/authorize',
          token: 'https://mcp.openalex.org/oauth/token',
          registration: 'https://mcp.openalex.org/oauth/register',
          resource: APP_SERVERS.openalex,
          scopes: ['openalex:query'],
          clientId: 'cid',
          redirectUris: ['http://127.0.0.1/callback'],
          host: 'mcp.openalex.org',
          status: 'signed-in',
          signedInAt: Date.now(),
        },
        { refresh: 'ref' },
      );
      expect(lib.resolveRecommendedToolKey('mcp:openalex')?.usable).toBe(true);
      expect(lib.forAgent(scopedAgent).mcpServers.map((m) => m.name)).toEqual(['context7', 'openalex']);

      // Switching to always-on gives it to plain agents by default.
      lib.applyRecommendations({ itemIds: ['skill:contract-redline'], mode: 'always' });
      expect(lib.forAgent(plainAgent).skills.map((s) => s.name)).toEqual(['contract-redline']);

      // Disabling removes it from Auto Team proposals and deactivates it cleanly.
      lib.setRecommendationDisabled('skill:contract-redline', true);
      const recView = lib.recommendationsView({ browser: true, mail: false });
      expect(recView.items.find((i) => i.id === 'skill:contract-redline')?.status).toBe('disabled');
      expect(recommendationsForLead(recView).some((i) => i.id === 'skill:contract-redline')).toBe(false);
    } finally {
      db.close();
    }
  });
});

describe('Auto Team planner and orchestrator recommendation flow', () => {
  const catalog: ProviderModels[] = [
    {
      provider: 'claude',
      models: [{ id: 'sonnet', label: 'Sonnet', efforts: ['medium'] }],
      efforts: ['medium'],
      defaultModel: 'sonnet',
      source: 'builtin',
    },
  ];
  const lead: LeadAgentSettings = { provider: 'claude', model: 'sonnet' };

  it('attaches valid on-demand library tools and filters invalid/disabled catalog recommendations in decidePlan', () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    try {
      const lib = new ToolLibrary(db, undefined, dataDir);
      // By default Browser is already enabled for all members, so Auto Team does not redundantly propose relay:browser.
      expect(recommendationsForLead(lib.recommendationsView({ browser: true })).some((i) => i.id === 'relay:browser')).toBe(false);
      // Explicitly clearing Browser makes relay:browser eligible for Auto Team proposals again.
      lib.update({ relayTools: { browser: [] } });
      lib.applyRecommendations({ itemIds: ['skill:root-cause-debug', 'mcp:context7'], mode: 'on-demand' });
      lib.setRecommendationDisabled('skill:contract-redline', true);

      const recView = lib.recommendationsView({ browser: true });
      const ctx: PlannerContext = {
        available: ['claude'],
        catalog,
        presets: [],
        library: libraryForLead(lib.view()),
        recommendations: recommendationsForLead(recView),
      };

      const prompt = buildPlannerPrompt(
        'Fix the flaky test and review our vendor contract',
        { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: dataDir },
        ctx,
      );
      expect(prompt).toContain('skill:root-cause-debug');
      expect(prompt).toContain('on-demand');
      expect(prompt).toContain('skill:incident-triage');
      // Disabled and already-applied items must NOT be proposed in the catalog list.
      expect(prompt).not.toContain('- skill:contract-redline [');
      expect(prompt).not.toContain('- skill:root-cause-debug [');

      const decision = decidePlan(
        {
          choice: 'custom',
          name: 'Debuggers',
          mode: 'roundtable',
          rounds: 1,
          agents: [{ name: 'Debugger', provider: 'claude', role: 'Fix bug', tools: ['skill:root-cause-debug', 'skill:nonexistent'] }],
          attachTools: [{ tool: 'mcp:context7', members: ['Debugger'] }],
          recommendedTools: [
            { id: 'skill:incident-triage', members: ['Debugger'], reason: 'Helps correlate failure logs.' },
            { id: 'skill:contract-redline', members: ['Debugger'], reason: 'Disabled—must be filtered out!' },
            { id: 'mcp:evil-unknown', members: ['Debugger'], reason: 'Not in catalog—must be filtered out!' },
            { id: 'mcp:deepwiki', members: ['Debugger'], reason: 'Helpful for repo docs.' },
            { id: 'relay:browser', members: ['Debugger'], reason: 'Helpful for checking docs.' },
            { id: 'skill:task-breakdown', members: ['Debugger'], reason: '4th valid item—must be capped at 3.' },
          ],
          reason: 'One focused debugger is enough.',
        },
        ctx,
        lead,
        undefined,
        'edit',
      );

      const dbg = decision.agents[0]!;
      const skillKey = lib.resolveRecommendedToolKey('skill:root-cause-debug')!.key;
      const c7Key = lib.resolveRecommendedToolKey('mcp:context7')!.key;
      expect(dbg.tools).toEqual({ [skillKey]: true, [c7Key]: true });
      expect(decision.attachedTools?.map((t) => t.name).sort()).toEqual(['mcp:context7', 'skill:root-cause-debug']);
      // Only non-disabled, valid catalog items up to MAX_PLAN_RECOMMENDATIONS (3) survive.
      expect(decision.recommendedTools?.length).toBe(MAX_PLAN_RECOMMENDATIONS);
      expect(decision.recommendedTools?.map((r) => r.id)).toEqual(['skill:incident-triage', 'mcp:deepwiki', 'relay:browser']);
    } finally {
      db.close();
    }
  });

  it('applies selected recommendations on confirmPlan and supports post-confirm apply/dismiss', () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      // Point settings.tools at our isolated temp dataDir so we never touch repo data/
      Object.defineProperty(settings, 'tools', { value: new ToolLibrary(db, undefined, dataDir) });
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);

      const conv: Conversation = {
        id: 'conv-rec-1',
        title: 'Contract review',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: dataDir, autoTeam: true },
        agents: [],
        agentState: {},
        worktrees: {},
        messages: [
          {
            id: 'u1',
            author: { kind: 'user' },
            parts: [{ type: 'text', text: 'Review this contract against our playbook' }],
            createdAt: Date.now(),
            status: 'done',
          },
          {
            id: 'p1',
            author: { kind: 'system' },
            parts: [],
            createdAt: Date.now(),
            status: 'done',
            plan: {
              status: 'ready',
              lead: { provider: 'claude' },
              source: 'custom',
              name: 'Legal Review',
              settings: { mode: 'roundtable', rounds: 1, maxHops: 4 },
              agents: [{ id: 'a1', name: 'Counsel', provider: 'claude', role: 'Review clauses' }],
              recommendedTools: [
                {
                  id: 'skill:contract-redline',
                  kind: 'skill',
                  slug: 'contract-redline',
                  members: ['Counsel'],
                  reason: 'Structured playbook redline workflow.',
                  auth: 'none',
                },
                {
                  id: 'mcp:context7',
                  kind: 'mcp',
                  slug: 'context7',
                  members: ['Counsel'],
                  reason: 'Optional reference.',
                  auth: 'none',
                },
              ],
              awaitingConfirmation: true,
            },
          },
        ],
      };
      store.create(conv);

      // Stub startConfirmed so confirmPlan does not spawn a real CLI in unit tests.
      (orch as unknown as { startConfirmed: () => void }).startConfirmed = () => undefined;

      // Confirm selecting ONLY skill:contract-redline (leaving mcp:context7 unchecked).
      orch.confirmPlan(conv.id, 'p1', ['skill:contract-redline']);

      const after = store.get(conv.id)!;
      const counsel = after.agents[0]!;
      const expectedKey = toolKey('skill', join(dataDir, 'skills', 'contract-redline'));
      expect(counsel.tools?.[expectedKey]).toBe(true);
      expect(settings.tools.view().skills.some((s) => s.name === 'contract-redline' && s.onDemand)).toBe(true);
      expect(settings.tools.view().mcpServers.some((m) => m.name === 'context7')).toBe(false);

      const planMsg = after.messages.find((m) => m.id === 'p1')!.plan!;
      expect(planMsg.recommendedTools?.find((r) => r.id === 'skill:contract-redline')?.appliedAt).toBeTruthy();
      expect(planMsg.recommendedTools?.find((r) => r.id === 'mcp:context7')?.skipped).toBe(true);

      // Post-confirm apply of mcp:context7 works on demand and attaches to Counsel for next turn.
      const post = orch.applyPlanRecommendations(conv.id, 'p1', ['mcp:context7']);
      expect(post.applied).toEqual(['mcp:context7']);
      const c7Key = settings.tools.resolveRecommendedToolKey('mcp:context7')!.key;
      expect(store.get(conv.id)!.agents[0]!.tools?.[c7Key]).toBe(true);

      // Dismiss with disable=true disables globally.
      orch.dismissPlanRecommendation(conv.id, 'p1', 'mcp:context7', true);
      expect(settings.tools.disabledRecommendations()).toContain('mcp:context7');
    } finally {
      db.close();
    }
  });
});

describe('HTTP API routes for tool recommendations', () => {
  beforeEach(() => {
    // Recommendation requests check both connections. Keep them independent of the runner's gh and PowerShell.
    const github = vi.spyOn(apps, 'githubStatus').mockResolvedValue({ status: 'connected', login: 'octocat' });
    const teams = vi.spyOn(TeamsGraph.prototype, 'status').mockResolvedValue({ status: 'signed-out' });
    return () => {
      github.mockRestore();
      teams.mockRestore();
    };
  });

  it('serves GET /api/tools/recommendations, POST apply/disable/remove, and rejects unknown IDs', async () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      Object.defineProperty(settings, 'tools', { value: new ToolLibrary(db, undefined, dataDir) });
      const hub = new Hub();
      const providers = new ProviderService(settings);
      const orchestrator = new Orchestrator(store, hub, settings);
      const app = createApp({ auth: null, store, orchestrator, hub, providers, settings });

      const headers = { Host: '127.0.0.1:8787', 'Content-Type': 'application/json' };

      const listRes = await app.request('/api/tools/recommendations', { headers });
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as { kits: { id: string }[]; items: { id: string; status: string }[] };
      expect(list.kits.length).toBe(SCENARIO_KITS.length);
      expect(list.items.find((i) => i.id === 'skill:root-cause-debug')?.status).toBe('not-applied');
      expect(list.items.find((i) => i.id === 'relay:github')).toMatchObject({ connected: true, status: 'not-applied' });
      expect(list.items.find((i) => i.id === 'relay:teams')).toMatchObject({ connected: false, status: 'needs-connection' });

      // Unknown ID must be rejected with 400.
      const badRes = await app.request('/api/tools/recommendations/apply', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemIds: ['mcp:not-in-catalog'], mode: 'on-demand' }),
      });
      expect(badRes.status).toBe(400);

      // Valid apply succeeds.
      const applyRes = await app.request('/api/tools/recommendations/apply', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemIds: ['skill:root-cause-debug', 'mcp:context7'], mode: 'on-demand' }),
      });
      expect(applyRes.status).toBe(200);
      const applied = (await applyRes.json()) as { applied: string[]; recommendations: { items: { id: string; status: string }[] } };
      expect(applied.applied).toEqual(['skill:root-cause-debug', 'mcp:context7']);
      expect(applied.recommendations.items.find((i) => i.id === 'skill:root-cause-debug')?.status).toBe('on-demand');

      // Disable works.
      const disRes = await app.request('/api/tools/recommendations/disable', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemId: 'mcp:context7', disabled: true }),
      });
      expect(disRes.status).toBe(200);
      const dis = (await disRes.json()) as { recommendations: { items: { id: string; status: string }[] } };
      expect(dis.recommendations.items.find((i) => i.id === 'mcp:context7')?.status).toBe('disabled');

      // Remove single works.
      const remRes = await app.request('/api/tools/recommendations/remove', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemId: 'skill:root-cause-debug' }),
      });
      expect(remRes.status).toBe(200);
      const rem = (await remRes.json()) as { recommendations: { items: { id: string; status: string }[] } };
      expect(rem.recommendations.items.find((i) => i.id === 'skill:root-cause-debug')?.status).toBe('not-applied');

      // Re-apply mixed modes (one on-demand, one always-on), switch all to on-demand, then batch remove all.
      await app.request('/api/tools/recommendations/apply', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemIds: ['skill:root-cause-debug'], mode: 'on-demand' }),
      });
      await app.request('/api/tools/recommendations/apply', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemIds: ['skill:incident-triage'], mode: 'always' }),
      });
      const batchRemRes = await app.request('/api/tools/recommendations/remove', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemIds: ['skill:root-cause-debug', 'skill:incident-triage'] }),
      });
      expect(batchRemRes.status).toBe(200);
      const batchRem = (await batchRemRes.json()) as { recommendations: { items: { id: string; status: string }[] } };
      expect(batchRem.recommendations.items.find((i) => i.id === 'skill:root-cause-debug')?.status).toBe('not-applied');
      expect(batchRem.recommendations.items.find((i) => i.id === 'skill:incident-triage')?.status).toBe('not-applied');

      // Skill preview: works before applying, rejects non-skill IDs, flags local edits, and never reads unregistered paths.
      const prevRes = await app.request('/api/tools/recommendations/preview?itemId=skill%3Aroot-cause-debug', { headers });
      expect(prevRes.status).toBe(200);
      const prev = (await prevRes.json()) as { name: string; content: string; customized?: boolean; source?: { repo: string } };
      expect(prev.name).toBe('root-cause-debug');
      expect(prev.content).toContain('# Root-Cause Debugging');
      expect(prev.source?.repo).toBe('obra/superpowers');
      expect(prev.customized).toBeFalsy();

      // Unmaterialized skill previews directly from bundled content with no local path yet and is not editable until applied.
      const unmatRes = await app.request('/api/tools/recommendations/preview?itemId=skill%3Anda-triage', { headers });
      expect(unmatRes.status).toBe(200);
      const unmat = (await unmatRes.json()) as {
        name: string;
        content: string;
        path?: string;
        customized?: boolean;
        editable?: boolean;
      };
      expect(unmat.name).toBe('nda-triage');
      expect(unmat.content).toContain('# NDA Pre-Screening');
      expect(unmat.path).toBeUndefined();
      expect(unmat.customized).toBeUndefined();
      expect(unmat.editable).toBeUndefined();

      const badPrev = await app.request('/api/tools/recommendations/preview?itemId=mcp%3Acontext7', { headers });
      expect(badPrev.status).toBe(400);

      // Unregistered paths must be rejected (404) for preview, edit, and reset.
      const unregPrev = await app.request(`/api/tools/skills/preview?path=${encodeURIComponent(dataDir)}`, { headers });
      expect(unregPrev.status).toBe(404);
      const unregEdit = await app.request('/api/tools/skills/content', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ path: dataDir, content: '# nope' }),
      });
      expect(unregEdit.status).toBe(404);
      const unregReset = await app.request('/api/tools/skills/reset', {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: dataDir }),
      });
      expect(unregReset.status).toBe(404);

      // Once applied, inline editing saves atomically, refreshes library metadata, and flags customized + canReset.
      await app.request('/api/tools/recommendations/apply', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemIds: ['skill:root-cause-debug'], mode: 'on-demand' }),
      });
      const skillDir = join(dataDir, 'skills', 'root-cause-debug');
      const customText = '---\nname: root-cause-debug\ndescription: Custom edited skill\n---\n\n# Edited Inline\n';
      const saveRes = await app.request('/api/tools/skills/content', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ path: skillDir, content: customText }),
      });
      expect(saveRes.status).toBe(200);
      const saved = (await saveRes.json()) as {
        preview: { content: string; customized?: boolean; editable?: boolean; canReset?: boolean };
        library: { skills: { path: string; description: string }[] };
      };
      expect(saved.preview.content).toBe(customText);
      expect(saved.preview.customized).toBe(true);
      expect(saved.preview.editable).toBe(true);
      expect(saved.preview.canReset).toBe(true);
      expect(saved.library.skills.find((s) => s.path === skillDir)?.description).toBe('Custom edited skill');
      expect(readFileSync(join(skillDir, 'SKILL.md'), 'utf8')).toBe(customText);

      // Rejects invalid content (empty, NUL byte).
      const emptyEdit = await app.request('/api/tools/skills/content', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ path: skillDir, content: '   ' }),
      });
      expect(emptyEdit.status).toBe(400);
      const nulEdit = await app.request('/api/tools/skills/content', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ path: skillDir, content: 'bad\0text' }),
      });
      expect(nulEdit.status).toBe(400);

      // Both preview endpoints reflect the edited text and flag customized=true + editable=true + canReset=true.
      const editedPrev = (await (
        await app.request('/api/tools/recommendations/preview?itemId=skill%3Aroot-cause-debug', { headers })
      ).json()) as {
        content: string;
        customized?: boolean;
        editable?: boolean;
        canReset?: boolean;
      };
      expect(editedPrev.content).toContain('# Edited Inline');
      expect(editedPrev.customized).toBe(true);
      expect(editedPrev.editable).toBe(true);
      expect(editedPrev.canReset).toBe(true);

      const libPrevRes = await app.request(`/api/tools/skills/preview?path=${encodeURIComponent(skillDir)}`, { headers });
      expect(libPrevRes.status).toBe(200);
      const libPrev = (await libPrevRes.json()) as { content: string; customized?: boolean; editable?: boolean; canReset?: boolean };
      expect(libPrev.content).toContain('# Edited Inline');
      expect(libPrev.customized).toBe(true);
      expect(libPrev.editable).toBe(true);
      expect(libPrev.canReset).toBe(true);

      // Explicit reset restores the bundled offline default and clears customized + canReset.
      const resetRes = await app.request('/api/tools/skills/reset', {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: skillDir }),
      });
      expect(resetRes.status).toBe(200);
      const reset = (await resetRes.json()) as {
        preview: { content: string; customized?: boolean; editable?: boolean; canReset?: boolean };
      };
      expect(reset.preview.content).toContain('# Root-Cause Debugging');
      expect(reset.preview.customized).toBe(false);
      expect(reset.preview.editable).toBe(true);
      expect(reset.preview.canReset).toBeUndefined();

      // Custom (non-recommended) registered skills are editable, refuse reset (400), and refuse symlink writes (403).
      const customSkillDir = join(dataDir, 'custom-skill');
      mkdirSync(customSkillDir, { recursive: true });
      writeFileSync(join(customSkillDir, 'SKILL.md'), '---\nname: my-custom\ndescription: Original\n---\n\n# Custom\n', 'utf8');
      await app.request('/api/tools', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          skills: [
            { path: skillDir, providers: [], onDemand: true },
            { path: customSkillDir, providers: ['claude'] },
          ],
        }),
      });
      const resetCustom = await app.request('/api/tools/skills/reset', {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: customSkillDir }),
      });
      expect(resetCustom.status).toBe(400);

      // Replace custom skill's SKILL.md with a symlink to an external sentinel file: write & preview MUST be refused (403) and sentinel untouched.
      const sentinel = join(dataDir, 'sentinel.txt');
      writeFileSync(sentinel, 'DO NOT OVERWRITE', 'utf8');
      unlinkSync(join(customSkillDir, 'SKILL.md'));
      symlinkSync(sentinel, join(customSkillDir, 'SKILL.md'));
      const symEdit = await app.request('/api/tools/skills/content', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ path: customSkillDir, content: '# Pwned' }),
      });
      expect(symEdit.status).toBe(403);
      expect(readFileSync(sentinel, 'utf8')).toBe('DO NOT OVERWRITE');
      const symPrev = await app.request(`/api/tools/skills/preview?path=${encodeURIComponent(customSkillDir)}`, { headers });
      expect(symPrev.status).toBe(403);

      // Oversized content (>256 KiB) rejected with 400 (and >512 KiB JSON body rejected with 413 by bodyLimit).
      const tooBig = 'x'.repeat(257 * 1024);
      const tooBigRes = await app.request('/api/tools/skills/content', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ path: skillDir, content: tooBig }),
      });
      expect(tooBigRes.status).toBe(400);
      const hugeBodyRes = await app.request('/api/tools/skills/content', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ path: skillDir, content: 'y'.repeat(520 * 1024) }),
      });
      expect(hugeBodyRes.status).toBe(413);

      // Parent-dir symlink and leaf-dir symlink registered skills must be refused on preview and edit.
      const realParent = join(dataDir, 'real-parent');
      mkdirSync(join(realParent, 'nested-skill'), { recursive: true });
      writeFileSync(join(realParent, 'nested-skill', 'SKILL.md'), '---\nname: nested-skill\ndescription: x\n---\n# Nested\n', 'utf8');
      const symParent = join(dataDir, 'sym-parent');
      symlinkSync(realParent, symParent);
      const symLeafDir = join(dataDir, 'sym-leaf-skill');
      symlinkSync(join(realParent, 'nested-skill'), symLeafDir);
      await app.request('/api/tools', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          skills: [
            { path: skillDir, providers: [], onDemand: true },
            { path: join(symParent, 'nested-skill'), providers: ['claude'] },
            { path: symLeafDir, providers: ['claude'] },
          ],
        }),
      });
      expect(
        (
          await app.request('/api/tools/skills/content', {
            method: 'PUT',
            headers,
            body: JSON.stringify({ path: join(symParent, 'nested-skill'), content: '# No' }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request('/api/tools/skills/content', {
            method: 'PUT',
            headers,
            body: JSON.stringify({ path: symLeafDir, content: '# No' }),
          })
        ).status,
      ).toBe(403);
      expect((await app.request(`/api/tools/skills/preview?path=${encodeURIComponent(symLeafDir)}`, { headers })).status).toBe(403);

      // Symlinked SKILL.md on a recommended skill must refuse reset (403) and preview (403) without touching sentinel.
      unlinkSync(join(skillDir, 'SKILL.md'));
      symlinkSync(sentinel, join(skillDir, 'SKILL.md'));
      const symReset = await app.request('/api/tools/skills/reset', {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: skillDir }),
      });
      expect(symReset.status).toBe(403);
      expect(readFileSync(sentinel, 'utf8')).toBe('DO NOT OVERWRITE');
      expect((await app.request('/api/tools/recommendations/preview?itemId=skill%3Aroot-cause-debug', { headers })).status).toBe(403);

      // Post-confirm recommendation apply MUST be refused (409) on declined or unconfirmed plans.
      const conv: Conversation = {
        id: 'conv-plan-gate',
        title: 'Plan gate test',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Helper' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 2, permission: 'read-only', cwd: dataDir, autoTeam: false },
        messages: [],
        agentState: {},
        worktrees: {},
      };
      store.create(conv);
      const declinedMsg = {
        id: 'm-declined',
        role: 'assistant' as const,
        author: { kind: 'system' as const },
        content: '',
        parts: [],
        createdAt: Date.now(),
        status: 'done' as const,
        plan: {
          status: 'ready' as const,
          lead: { provider: 'claude' as const },
          source: 'custom' as const,
          summary: 'Declined team',
          declinedAt: Date.now(),
          recommendedTools: [
            {
              id: 'skill:incident-triage',
              kind: 'skill' as const,
              slug: 'incident-triage',
              members: ['Claude'],
              reason: 'Triage',
              auth: 'none' as const,
            },
          ],
        },
      };
      const awaitingMsg = {
        ...declinedMsg,
        id: 'm-awaiting',
        plan: {
          ...declinedMsg.plan,
          declinedAt: undefined,
          awaitingConfirmation: true,
        },
      };
      store.saveMessage(conv.id, declinedMsg);
      store.saveMessage(conv.id, awaitingMsg);
      conv.messages.push(declinedMsg, awaitingMsg);
      expect(
        (
          await app.request(`/api/conversations/${conv.id}/messages/m-declined/recommendations/apply`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ itemIds: ['skill:incident-triage'] }),
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await app.request(`/api/conversations/${conv.id}/messages/m-awaiting/recommendations/apply`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ itemIds: ['skill:incident-triage'] }),
          })
        ).status,
      ).toBe(409);
      // Confirming with connected relay:github readiness succeeds when connectionReady marks github=true.
      const ghMsg = {
        id: 'm-gh',
        role: 'assistant' as const,
        author: { kind: 'system' as const },
        content: '',
        parts: [],
        createdAt: Date.now(),
        status: 'done' as const,
        plan: {
          status: 'ready' as const,
          lead: { provider: 'claude' as const },
          source: 'custom' as const,
          summary: 'GH team',
          confirmedAt: Date.now(),
          recommendedTools: [
            {
              id: 'relay:github',
              kind: 'relay' as const,
              slug: 'github',
              members: ['Claude'],
              reason: 'PRs',
              auth: 'connection' as const,
            },
          ],
        },
      };
      store.saveMessage(conv.id, ghMsg);
      conv.messages.push(ghMsg);
      const ghApplied = orchestrator.applyPlanRecommendations(conv.id, 'm-gh', ['relay:github'], { github: true });
      expect(ghApplied.applied).toContain('relay:github');
      expect(ghApplied.needsConnection).toEqual([]);

      // Official CLIs are detected read-only, never auto-installed by applyRecommendations, and never proposed by Auto Team.
      const cliApply = settings.tools.applyRecommendations({ itemIds: ['cli:duckdb'], mode: 'on-demand' });
      expect(cliApply.applied).toEqual([]);
      const cliView = settings.tools.recommendationsView(undefined, { duckdb: true, blender: false });
      expect(cliView.items.find((i) => i.id === 'cli:duckdb')?.status).toBe('installed');
      expect(cliView.items.find((i) => i.id === 'cli:blender')?.status).toBe('not-installed');
      expect(recommendationsForLead(cliView).some((i) => i.kind === 'cli')).toBe(false);

      // Scheme A: POST /api/tools/recommendations/command materializes a bundled offline script and pins it as a Fixed Command.
      const workDir = mkTmp();
      const saveCmdRes = await app.request('/api/tools/recommendations/command', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemId: 'skill:ledger-reconciliation', folder: workDir }),
      });
      expect(saveCmdRes.status).toBe(200);
      const savedCmd = (await saveCmdRes.json()) as {
        command: { name: string; folder: string; hosts: string[]; secrets: string[] };
        scriptPath: string;
        created: boolean;
      };
      expect(savedCmd.command.name).toBe('reconcile-csv');
      expect(savedCmd.command.folder).toBe(realpathSync(workDir));
      expect(savedCmd.command.hosts).toEqual([]);
      expect(savedCmd.command.secrets).toEqual([]);
      expect(savedCmd.created).toBe(true);
      expect(existsSync(savedCmd.scriptPath)).toBe(true);
      expect(settings.handoffs.commands(realpathSync(workDir)).some((c) => c.name === 'reconcile-csv')).toBe(true);

      // Tampering with the materialized script refuses re-pinning (never overwrites or silently pins modified files).
      writeFileSync(savedCmd.scriptPath, '// tampered\n', 'utf8');
      const tamperedRes = await app.request('/api/tools/recommendations/command', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemId: 'skill:ledger-reconciliation', folder: workDir }),
      });
      expect(tamperedRes.status).toBe(400);

      // Symlink folder refusal & dangling symlink script file refusal on materializeRecommendedScript.
      const symlinkDir = join(mkTmp(), 'link-dir');
      symlinkSync(workDir, symlinkDir);
      expect(() => materializeRecommendedScript('check-glb.mjs', symlinkDir)).toThrow(/symlink/i);
      const danglingWork = mkTmp();
      mkdirSync(join(danglingWork, '.relay-scripts'), { recursive: true });
      symlinkSync(join(danglingWork, 'does-not-exist.mjs'), join(danglingWork, '.relay-scripts', 'check-glb.mjs'));
      expect(() => materializeRecommendedScript('check-glb.mjs', danglingWork)).toThrow(/symlink/i);
      // Protected folder (user's home folder / Harness Relay's protected roots) is refused on POST /api/tools/recommendations/command.
      const protectedCmdRes = await app.request('/api/tools/recommendations/command', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemId: 'skill:ledger-reconciliation', folder: homedir() }),
      });
      expect(protectedCmdRes.status).toBe(400);

      // SKILL.md format validator rejects missing frontmatter, name, description, or body (both pure helper and server PUT route).
      expect(validateSkillFormat('')).toBe('empty');
      expect(validateSkillFormat('# Just markdown without frontmatter')).toBe('frontmatter');
      expect(validateSkillFormat('---\ndescription: Missing name\n---\n\n# Body')).toBe('name');
      expect(validateSkillFormat('---\nname: bad/name\ndescription: Invalid slug\n---\n\n# Body')).toBe('nameFormat');
      expect(validateSkillFormat('---\nname: ok-skill\n---\n\n# Body')).toBe('description');
      expect(validateSkillFormat('---\nname: ok-skill\ndescription: Empty body\n---\n')).toBe('body');
      expect(validateSkillFormat('---\nname: ok-skill\ndescription: Valid skill\n---\n\n# Steps\n1. Do work.')).toBeNull();

      settings.tools.applyRecommendations({ itemIds: ['skill:contract-redline'], mode: 'on-demand' });
      const cleanSkillDir = join(dataDir, 'skills', 'contract-redline');
      const badSkillRes = await app.request('/api/tools/skills/content', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ path: cleanSkillDir, content: '# Missing frontmatter' }),
      });
      expect(badSkillRes.status).toBe(400);

      // Pinned portable archive builds for DuckDB, Pandoc, and uv use official GitHub HTTPS URLs and 64-hex SHA-256 digests.
      for (const [platform, arch] of [
        ['darwin', 'arm64'],
        ['darwin', 'x64'],
        ['linux', 'x64'],
        ['linux', 'arm64'],
        ['win32', 'x64'],
      ] as const) {
        const d = duckdbBuild(platform, arch);
        const p = pandocBuild(platform, arch);
        const u = uvBuild(platform, arch);
        expect(d?.url).toMatch(/^https:\/\/github\.com\/duckdb\/duckdb\/releases\/download\//);
        expect(d?.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(p?.url).toMatch(/^https:\/\/github\.com\/jgm\/pandoc\/releases\/download\//);
        expect(p?.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(u?.url).toMatch(/^https:\/\/github\.com\/astral-sh\/uv\/releases\/download\//);
        expect(u?.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(u?.stripDirectory).toBe(platform !== 'win32');
      }

      expect(Object.keys(RECOMMENDED_CLI_RECIPES).sort()).toEqual(['duckdb', 'eas', 'firebase', 'gh', 'metabase', 'pandoc', 'uv']);
      expect(RECOMMENDED_CLI_RECIPES.gh.version).toBe(GITHUB_CLI_VERSION);
      expect(RECOMMENDED_CLI_RECIPES.metabase).toMatchObject({ binary: 'mb', method: 'npm', npmPackage: '@metabase/cli' });

      // Hardware BOM/Gerber preflight script materializes safely and validates positive Populate columns + drill-named paths.
      const hwDir = mkTmp();
      const hwMat = materializeRecommendedScript('check-bom-gerber.mjs', hwDir);
      expect(hwMat.created).toBe(true);
      expect(existsSync(hwMat.scriptPath)).toBe(true);
      const fabDir = join(hwDir, 'drill-controller-fab');
      mkdirSync(fabDir, { recursive: true });
      writeFileSync(
        join(fabDir, 'bom.csv'),
        'Designator,Qty,MPN,Footprint,Populate\n"R1, R2",2,RC0603FR-0710KL,0603,Yes\nR1,2,TBD,0603,Yes\nU1,1,ESP32-S3,QFN56,No\n',
        'utf8',
      );
      for (const name of ['drill-ctrl.gtl', 'drill-ctrl.gbl', 'drill-ctrl.gts', 'drill-ctrl.gbs', 'drill-ctrl.gko', 'drill-ctrl.drl']) {
        writeFileSync(join(fabDir, name), 'G04 test*\n', 'utf8');
      }
      const hwOut = execFileSync(process.execPath, [hwMat.scriptPath, hwDir], { encoding: 'utf8' });
      expect(hwOut).toContain('2 populated line(s), 2 unique designator(s), 1 DNP line(s)');
      expect(hwOut).toContain('duplicate designators: R1');
      expect(hwOut).toContain('1 populated row(s) missing MPN');
      expect(hwOut).toContain('1 row(s) with Qty != designator count');
      expect(hwOut).toContain('OK: top/bottom copper, solder mask, board outline, and drill files present.');

      // addRecommendedClisToPath appends Relay-managed bin dirs AFTER system PATH entries (POSIX and Windows).
      const posixClis = '/opt/relay/clis';
      const posixEnv: NodeJS.ProcessEnv = { PATH: '/usr/local/bin:/usr/bin' };
      addRecommendedClisToPath(posixEnv, posixClis, 'linux', (p) => p === '/opt/relay/clis/recommended/duckdb/duckdb');
      expect(posixEnv.PATH).toBe(`/usr/local/bin:/usr/bin:${managedCliBinDir('duckdb', posixClis, 'linux')}`);
      const winClis = 'C:\\Relay\\clis';
      const winEnv: NodeJS.ProcessEnv = { Path: 'C:\\Windows\\System32' };
      addRecommendedClisToPath(winEnv, winClis, 'win32', (p) => p === 'C:\\Relay\\clis\\recommended\\duckdb\\duckdb.exe');
      expect(winEnv.Path).toBe(`C:\\Windows\\System32;${managedCliBinDir('duckdb', winClis, 'win32')}`);
      // Windows npm launcher resolves node.exe + npm-cli.js instead of spawning npm.cmd through a shell.
      const winNpm = launchRecommendedNpm(
        { PATH: 'C:\\Program Files\\nodejs' },
        'win32',
        (p) => p.toLowerCase() === 'c:\\program files\\nodejs\\npm.cmd' || p.toLowerCase() === 'c:\\program files\\nodejs\\node.exe',
        (p) => p.toLowerCase() === 'c:\\program files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
      );
      expect(winNpm).toEqual({
        bin: 'C:\\Program Files\\nodejs\\node.exe',
        args: ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js'],
      });

      // Direct createRecommendedCliManager() guards: refuses non-managed remove & planted symlink folder.
      const realClisDir = mkTmp();
      const realManager = createRecommendedCliManager({ clisDir: realClisDir });
      await expect(realManager.remove('duckdb')).rejects.toThrow(/not installed by Harness Relay/i);
      const outsideDir = mkTmp();
      mkdirSync(join(realClisDir, 'recommended'), { recursive: true });
      symlinkSync(outsideDir, join(realClisDir, 'recommended', 'duckdb'));
      await expect(realManager.install('duckdb')).rejects.toThrow(/symlink/i);

      // One-click CLI install / remove API routes (with injected manager): succeeds for verified recipe, refuses non-recipe & system CLIs.
      const managedState = new Set<string>();
      const fakeCliManager: RecommendedCliManager = {
        probe(slug) {
          const isManaged = managedState.has(slug);
          const hasRecipe = Object.prototype.hasOwnProperty.call(RECOMMENDED_CLI_RECIPES, slug);
          return {
            installed: isManaged || slug === 'docker',
            managed: isManaged,
            canInstall: hasRecipe,
            ...(hasRecipe ? { version: RECOMMENDED_CLI_RECIPES[slug as keyof typeof RECOMMENDED_CLI_RECIPES].version } : {}),
          };
        },
        async install(slug) {
          managedState.add(slug);
          return {
            installed: true,
            managed: true,
            version: RECOMMENDED_CLI_RECIPES[slug as keyof typeof RECOMMENDED_CLI_RECIPES].version,
          };
        },
        async remove(slug) {
          managedState.delete(slug);
          return { removed: true };
        },
      };
      const cliApp = createApp({ auth: null, store, settings, hub, orchestrator, providers, recommendedCli: fakeCliManager });
      // Refuses CLI without verified recipe (docker).
      expect(
        (
          await cliApp.request('/api/tools/recommendations/cli/install', {
            method: 'POST',
            headers,
            body: JSON.stringify({ itemId: 'cli:docker' }),
          })
        ).status,
      ).toBe(400);
      // Refuses removing a system-installed CLI that is NOT managed by Harness Relay.
      expect(
        (
          await cliApp.request('/api/tools/recommendations/cli/remove', {
            method: 'POST',
            headers,
            body: JSON.stringify({ itemId: 'cli:docker' }),
          })
        ).status,
      ).toBe(400);
      // Installs verified CLI (duckdb) on explicit click and marks cliManaged=true.
      const cliInstallRes = await cliApp.request('/api/tools/recommendations/cli/install', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemId: 'cli:duckdb' }),
      });
      expect(cliInstallRes.status).toBe(200);
      const cliInstalledBody = (await cliInstallRes.json()) as {
        installed: { version: string };
        recommendations: { items: { id: string; status: string; cliManaged?: boolean }[] };
      };
      expect(cliInstalledBody.installed.version).toBe(RECOMMENDED_CLI_RECIPES.duckdb.version);
      const duckItem = cliInstalledBody.recommendations.items.find((i) => i.id === 'cli:duckdb');
      expect(duckItem?.status).toBe('installed');
      expect(duckItem?.cliManaged).toBe(true);
      // Removes Relay-managed CLI cleanly.
      const cliRemoveRes = await cliApp.request('/api/tools/recommendations/cli/remove', {
        method: 'POST',
        headers,
        body: JSON.stringify({ itemId: 'cli:duckdb' }),
      });
      expect(cliRemoveRes.status).toBe(200);
      const cliRemovedBody = (await cliRemoveRes.json()) as {
        recommendations: { items: { id: string; status: string; cliManaged?: boolean }[] };
      };
      const duckAfter = cliRemovedBody.recommendations.items.find((i) => i.id === 'cli:duckdb');
      expect(duckAfter?.status).toBe('not-installed');
      expect(duckAfter?.cliManaged).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('auto-applies all recommended tools immediately on autoConfirm without notifications or For me to handle', async () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    const origClaude = runners.claude;
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      Object.defineProperty(settings, 'tools', { value: new ToolLibrary(db, undefined, dataDir) });
      const hub = new Hub();
      const observedTools: { readDirs: string[]; mcps: string[] }[] = [];
      runners.claude = {
        provider: 'claude',
        run: async (opts) => {
          if (opts.outputSchema) {
            // Lead agent designing the team: proposes a bundled skill, a no-auth MCP, and an unconnected relay tool.
            return {
              structured: {
                kind: 'custom',
                name: 'Hardware Review',
                settings: { mode: 'roundtable', rounds: 1, maxHops: 4 },
                agents: [{ name: 'Hardware_Architect', provider: 'claude', model: 'sonnet', role: 'Review PCB schematics' }],
                recommendedTools: [
                  {
                    id: 'skill:pcb-schematic-layout-review',
                    members: ['Hardware_Architect'],
                    reason: 'Structured PCB review checklist.',
                  },
                  {
                    id: 'mcp:microchip',
                    members: ['Hardware_Architect'],
                    reason: 'Official MCU datasheets.',
                  },
                  {
                    id: 'relay:mail',
                    members: ['Hardware_Architect'],
                    reason: 'Optional mail summary (unconnected).',
                  },
                ],
                reason: 'One focused hardware architect with domain tools.',
              },
            };
          }
          // Member turn: capture the tools handed to this turn.
          observedTools.push({
            readDirs: opts.readDirs ?? [],
            mcps: (opts.mcpServers ?? []).map((m) => m.name),
          });
          opts.onEvent({ type: 'text', text: 'PCB review complete using suggested tools.' });
          return {};
        },
      };

      const recView = settings.tools.recommendationsView({ browser: true, mail: false });
      const ctx: PlannerContext = {
        available: ['claude'],
        catalog: [
          {
            provider: 'claude',
            models: [{ id: 'sonnet', label: 'Sonnet', efforts: ['medium'] }],
            efforts: ['medium'],
            defaultModel: 'sonnet',
            source: 'builtin',
          },
        ],
        presets: [],
        library: libraryForLead(settings.tools.view()),
        recommendations: recommendationsForLead(recView),
      };
      const orchestrator = new Orchestrator(store, hub, settings, {
        context: async () => ctx,
        defaultModel: async () => 'sonnet',
      });

      const conv: Conversation = {
        id: 'conv-autoconfirm-tools',
        title: 'PCB Review',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        settings: { cwd: dataDir, mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', autoTeam: true, autoConfirm: true },
        agents: [],
        agentState: {},
        worktrees: {},
        messages: [],
      };
      store.create(conv);

      const tracker = new Inbox({
        list: () =>
          store.list(
            (id) => orchestrator.isRunning(id),
            () => false,
          ),
        get: (id) => store.get(id),
        store,
      });
      tracker.check(); // baseline

      await orchestrator.send(conv.id, 'Review this PCB schematic');
      await vi.waitFor(
        () => {
          const cur = store.get(conv.id)!;
          expect(orchestrator.isRunning(conv.id)).toBe(false);
          expect(cur.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true);
        },
        { timeout: 5000 },
      );

      const after = store.get(conv.id)!;
      const planMsg = after.messages.find((m) => m.plan?.status === 'ready')!;
      expect(planMsg.plan?.autoConfirmed).toBe(true);
      expect(planMsg.plan?.confirmedAt).toBeTruthy();
      expect(planMsg.plan?.awaitingConfirmation).toBeUndefined();

      // Both ready catalog recommendations (skill + public MCP) were auto-applied on demand and delivered on turn 1.
      const pcbRec = planMsg.plan?.recommendedTools?.find((r) => r.id === 'skill:pcb-schematic-layout-review');
      const mcuRec = planMsg.plan?.recommendedTools?.find((r) => r.id === 'mcp:microchip');
      const mailRec = planMsg.plan?.recommendedTools?.find((r) => r.id === 'relay:mail');
      expect(pcbRec?.appliedAt).toBeTruthy();
      expect(mcuRec?.appliedAt).toBeTruthy();
      // Unconnected relay tool was safely left unapplied without blocking or crashing the turn.
      expect(mailRec?.appliedAt).toBeUndefined();

      const expectedSkillKey = toolKey('skill', join(dataDir, 'skills', 'pcb-schematic-layout-review'));
      const expectedMcpKey = settings.tools.resolveRecommendedToolKey('mcp:microchip')!.key;
      expect(after.agents[0]?.tools?.[expectedSkillKey]).toBe(true);
      expect(after.agents[0]?.tools?.[expectedMcpKey]).toBe(true);
      expect(observedTools).toHaveLength(1);
      expect(observedTools[0]?.readDirs).toContain(join(dataDir, 'skills', 'pcb-schematic-layout-review'));
      expect(observedTools[0]?.mcps).toContain('microchip');

      // Zero waiting/confirmation notifications and NOT listed in Project Board "For me to handle".
      const listed = store.list(
        () => false,
        () => false,
      );
      const summary = listed.find((c) => c.id === conv.id)!;
      expect(summary.confirmTeam).toBeUndefined();
      expect(needsOf(summary)).toBeUndefined();
      expect(decisionThreads(listed)).toEqual([]);
      expect(needsYou({ messages: after.messages, running: false })).toEqual([]);
      tracker.touch();
      const recorded = tracker.check();
      expect(recorded.some((n) => n.kind === 'confirm')).toBe(false);
    } finally {
      runners.claude = origClaude;
      db.close();
    }
  });

  it('waits on awaitingConfirmation when autoConfirm is off, surfaces confirm alerts/inbox/focus/For me to handle, and applies only checked tools on confirm', async () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      Object.defineProperty(settings, 'tools', { value: new ToolLibrary(db, undefined, dataDir) });
      const hub = new Hub();
      const providers = new ProviderService(settings);
      const orchestrator = new Orchestrator(store, hub, settings);
      const app = createApp({ auth: null, store, orchestrator, hub, providers, settings });
      const headers = { 'content-type': 'application/json', host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' };

      const conv: Conversation = {
        id: 'conv-wait-confirm-tools',
        title: 'PCB Review',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        settings: { cwd: dataDir, mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', autoTeam: true, autoConfirm: false },
        agents: [],
        agentState: {},
        worktrees: {},
        messages: [
          {
            id: 'u1',
            author: { kind: 'user' },
            parts: [{ type: 'text', text: 'Review this PCB schematic' }],
            createdAt: Date.now(),
            status: 'done',
          },
          {
            id: 'p-confirm',
            author: { kind: 'system' },
            parts: [],
            createdAt: Date.now(),
            status: 'done',
            plan: {
              status: 'ready',
              lead: { provider: 'claude' },
              source: 'custom',
              name: 'Hardware Review',
              settings: { mode: 'roundtable', rounds: 1, maxHops: 4 },
              agents: [{ id: 'a1', name: 'Hardware_Architect', provider: 'claude', role: 'Review PCB' }],
              awaitingConfirmation: true,
              recommendedTools: [
                {
                  id: 'skill:pcb-schematic-layout-review',
                  kind: 'skill',
                  slug: 'pcb-schematic-layout-review',
                  members: ['Hardware_Architect'],
                  reason: 'Structured PCB review checklist.',
                  auth: 'none',
                },
                {
                  id: 'mcp:microchip',
                  kind: 'mcp',
                  slug: 'microchip',
                  members: ['Hardware_Architect'],
                  reason: 'MCU datasheets.',
                  auth: 'none',
                },
              ],
            },
          },
        ],
      };
      store.create(conv);

      // Both live cache and cold SQLite list report confirmTeam so alerts/sidebar/inbox/For me to handle surface the waiting team.
      const listed = store.list(
        () => false,
        () => false,
      );
      expect(listed.find((c) => c.id === conv.id)?.confirmTeam).toBe(true);
      const coldBefore = new Store(db).list(
        () => false,
        () => false,
      );
      expect(coldBefore.find((c) => c.id === conv.id)?.confirmTeam).toBe(true);
      expect(needsOf(listed.find((c) => c.id === conv.id)!)).toBe('confirm');
      expect(alertDetail(conv, 'confirm')).toEqual({});

      // Focus reading points directly at the expanded team design card (#plan-p-confirm).
      const focusNeeds = needsYou({ messages: conv.messages, running: false });
      expect(focusNeeds).toEqual([{ kind: 'design', anchor: 'plan-p-confirm' }]);

      // In a project, a thread awaiting team confirmation appears in the board's "For me to handle".
      const pendingInProject = decisionThreads(listed);
      expect(pendingInProject.map((d) => ({ id: d.conv.id, status: d.status }))).toEqual([{ id: conv.id, status: 'confirm' }]);

      // Notification Inbox records a `confirm` alert when the conversation transitions into confirmTeam.
      const baseSummary = listed.map((c) => ({ ...c, confirmTeam: undefined }));
      const tracker = new Inbox({
        list: (() => {
          let first = true;
          return () => {
            if (first) {
              first = false;
              return baseSummary;
            }
            return store.list(
              () => false,
              () => false,
            );
          };
        })(),
        get: (id) => store.get(id),
        store,
      });
      expect(tracker.check()).toEqual([]);
      tracker.touch();
      const recorded = tracker.check();
      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.kind).toBe('confirm');

      // Empty Continue is rejected (409) and follow-up messages are queued while awaitingConfirmation is pending.
      expect(
        (
          await app.request(`/api/conversations/${conv.id}/messages`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ text: '' }),
          })
        ).status,
      ).toBe(409);
      const queuedRes = await app.request(`/api/conversations/${conv.id}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: 'Also check USB-C ESD protection' }),
      });
      expect(queuedRes.status).toBe(202);
      expect(((await queuedRes.json()) as { queued?: boolean }).queued).toBe(true);
      expect(store.get(conv.id)?.queue?.length).toBe(1);

      // Single-item post-confirm apply is rejected while awaitingConfirmation is pending.
      expect(
        (
          await app.request(`/api/conversations/${conv.id}/messages/p-confirm/recommendations/apply`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ itemIds: ['skill:pcb-schematic-layout-review'] }),
          })
        ).status,
      ).toBe(409);

      // Stub startConfirmed to observe that confirming starts the team immediately with ONLY selected tools attached.
      let started = 0;
      (orchestrator as unknown as { startConfirmed: () => boolean }).startConfirmed = () => {
        started++;
        return true;
      };

      const confirmRes = await app.request(`/api/conversations/${conv.id}/messages/p-confirm/confirm-plan`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ applyRecommendations: ['skill:pcb-schematic-layout-review'] }),
      });
      expect(confirmRes.status).toBe(200);
      expect(started).toBe(1);

      const after = store.get(conv.id)!;
      const planAfter = after.messages.find((m) => m.id === 'p-confirm')!.plan!;
      expect(planAfter.awaitingConfirmation).toBeUndefined();
      expect(planAfter.recommendedTools?.find((r) => r.id === 'skill:pcb-schematic-layout-review')?.appliedAt).toBeTruthy();
      expect(planAfter.recommendedTools?.find((r) => r.id === 'mcp:microchip')?.skipped).toBe(true);
      const expectedKey = toolKey('skill', join(dataDir, 'skills', 'pcb-schematic-layout-review'));
      expect(after.agents[0]?.tools?.[expectedKey]).toBe(true);
      expect(
        store
          .list(
            () => false,
            () => false,
          )
          .find((c) => c.id === conv.id)?.confirmTeam,
      ).toBeUndefined();
      expect(
        new Store(db)
          .list(
            () => false,
            () => false,
          )
          .find((c) => c.id === conv.id)?.confirmTeam,
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('autoConfirm respects disabled items, gates unsigned OAuth MCPs, and survives tool-library ceiling errors without blocking the team', async () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    const origClaude = runners.claude;
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      Object.defineProperty(settings, 'tools', { value: new ToolLibrary(db, undefined, dataDir) });
      const hub = new Hub();

      const observedMcps: string[][] = [];
      let shouldHitLimit = false;
      runners.claude = {
        provider: 'claude',
        run: async (opts) => {
          if (opts.outputSchema) {
            if (!shouldHitLimit) {
              // Simulate the user disabling skill:contract-redline right before auto-apply executes:
              // it was in ctx.recommendations so decidePlan keeps it on msg.plan.recommendedTools,
              // forcing applyRecommendedIdsToPlan(..., autoConfirm=true) to enforce the disabled guard!
              settings.tools.setRecommendationDisabled('skill:contract-redline', true);
            }
            return {
              structured: {
                kind: 'custom',
                name: 'Research Team',
                settings: { mode: 'roundtable', rounds: 1, maxHops: 4 },
                agents: [{ name: 'Researcher', provider: 'claude', model: 'sonnet', role: 'Research papers' }],
                recommendedTools: shouldHitLimit
                  ? [{ id: 'skill:incident-triage', members: ['Researcher'], reason: 'Triage checklist.' }]
                  : [
                      { id: 'mcp:openalex', members: ['Researcher'], reason: 'Academic paper metadata.' },
                      { id: 'skill:contract-redline', members: ['Researcher'], reason: 'Disabled mid-design — must be refused.' },
                    ],
                reason: 'One researcher is enough.',
              },
            };
          }
          observedMcps.push((opts.mcpServers ?? []).map((m) => m.name));
          opts.onEvent({ type: 'text', text: 'Done researching.' });
          return {};
        },
      };

      const mkCtx = (): PlannerContext => ({
        available: ['claude'],
        catalog: [
          {
            provider: 'claude',
            models: [{ id: 'sonnet', label: 'Sonnet', efforts: ['medium'] }],
            efforts: ['medium'],
            defaultModel: 'sonnet',
            source: 'builtin',
          },
        ],
        presets: [],
        library: libraryForLead(settings.tools.view()),
        recommendations: recommendationsForLead(settings.tools.recommendationsView({ browser: true })),
      });
      const orchestrator = new Orchestrator(store, hub, settings, {
        context: async () => mkCtx(),
        defaultModel: async () => 'sonnet',
      });

      // 1. OAuth MCP (openalex) is added on-demand on autoConfirm, NOT handed to the agent turn before OAuth sign-in,
      //    and skill:contract-redline (present on plan but disabled) is refused even on autoConfirm: true.
      const conv1: Conversation = {
        id: 'conv-autoconfirm-oauth',
        title: 'Literature Search',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        settings: { cwd: dataDir, mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', autoTeam: true, autoConfirm: true },
        agents: [],
        agentState: {},
        worktrees: {},
        messages: [],
      };
      store.create(conv1);
      await orchestrator.send(conv1.id, 'Find recent papers on RLHF');
      await vi.waitFor(
        () => {
          expect(orchestrator.isRunning(conv1.id)).toBe(false);
          expect(store.get(conv1.id)!.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true);
        },
        { timeout: 5000 },
      );
      const plan1 = store.get(conv1.id)!.messages.find((m) => m.plan?.status === 'ready')!.plan!;
      expect(plan1.recommendedTools?.some((r) => r.id === 'skill:contract-redline')).toBe(true);
      expect(plan1.recommendedTools?.find((r) => r.id === 'skill:contract-redline')?.appliedAt).toBeUndefined();
      expect(plan1.recommendedTools?.find((r) => r.id === 'mcp:openalex')?.appliedAt).toBeTruthy();
      expect(settings.tools.view().mcpServers.some((m) => m.name === 'openalex' && m.onDemand)).toBe(true);
      expect(observedMcps[0]).not.toContain('openalex');
      expect(settings.tools.view().skills.some((s) => s.name === 'contract-redline')).toBe(false);

      // 2. If applyRecommendations throws (e.g. skill limit reached), autoConfirm warns and STILL starts the team cleanly.
      shouldHitLimit = true;
      const applySpy = vi.spyOn(settings.tools, 'applyRecommendations').mockImplementation(() => {
        throw new Error('Too many skills');
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const conv2: Conversation = {
          id: 'conv-autoconfirm-limit',
          title: 'Limit Resilience',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          settings: { cwd: dataDir, mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', autoTeam: true, autoConfirm: true },
          agents: [],
          agentState: {},
          worktrees: {},
          messages: [],
        };
        store.create(conv2);
        await orchestrator.send(conv2.id, 'Investigate alert spike');
        await vi.waitFor(
          () => {
            expect(orchestrator.isRunning(conv2.id)).toBe(false);
            expect(store.get(conv2.id)!.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true);
          },
          { timeout: 5000 },
        );
        const plan2 = store.get(conv2.id)!.messages.find((m) => m.plan?.status === 'ready')!.plan!;
        expect(plan2.autoConfirmed).toBe(true);
        expect(plan2.recommendedTools?.[0]?.appliedAt).toBeUndefined();
        expect(warnSpy).toHaveBeenCalled();
      } finally {
        applySpy.mockRestore();
        warnSpy.mockRestore();
      }
    } finally {
      runners.claude = origClaude;
      db.close();
    }
  });

  it('handles schedule team designs (designForSchedule) for both autoConfirm: true and autoConfirm: false', async () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    const origClaude = runners.claude;
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      Object.defineProperty(settings, 'tools', { value: new ToolLibrary(db, undefined, dataDir) });
      const hub = new Hub();

      let memberTurns = 0;
      runners.claude = {
        provider: 'claude',
        run: async (opts) => {
          if (opts.outputSchema) {
            return {
              structured: {
                kind: 'custom',
                name: 'Weekly Ops',
                settings: { mode: 'roundtable', rounds: 1, maxHops: 4 },
                agents: [{ name: 'OpsLead', provider: 'claude', model: 'sonnet', role: 'Monitor weekly metrics' }],
                recommendedTools: [{ id: 'skill:incident-triage', members: ['OpsLead'], reason: 'Structured triage.' }],
                reason: 'Focused ops monitor.',
              },
            };
          }
          memberTurns++;
          opts.onEvent({ type: 'text', text: 'Should not run during schedule design.' });
          return {};
        },
      };

      const mkCtx = (): PlannerContext => ({
        available: ['claude'],
        catalog: [
          {
            provider: 'claude',
            models: [{ id: 'sonnet', label: 'Sonnet', efforts: ['medium'] }],
            efforts: ['medium'],
            defaultModel: 'sonnet',
            source: 'builtin',
          },
        ],
        presets: [],
        library: libraryForLead(settings.tools.view()),
        recommendations: recommendationsForLead(settings.tools.recommendationsView({ browser: true })),
      });
      const orchestrator = new Orchestrator(store, hub, settings, {
        context: async () => mkCtx(),
        defaultModel: async () => 'sonnet',
      });

      const baseSchedule = {
        enabled: true,
        text: 'Check weekly error rate',
        timeZone: 'UTC',
        repeat: { kind: 'daily' as const, time: '09:00' },
        nextRunAt: Date.now() + 86_400_000,
        lang: 'en' as const,
        approvals: 'deny' as const,
        missed: 'skip' as const,
        newChat: false,
        updatedAt: Date.now(),
      };

      // 1. Schedule with autoConfirm: false waits on awaitingConfirmation and does NOT auto-apply recommended tools.
      const waitSched: Conversation = {
        id: 'conv-sched-wait',
        title: 'Wait Schedule',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        settings: { cwd: dataDir, mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', autoTeam: true, autoConfirm: false },
        agents: [],
        agentState: {},
        worktrees: {},
        schedule: baseSchedule,
        messages: [],
      };
      store.create(waitSched);
      await orchestrator.designForSchedule(waitSched.id);
      await vi.waitFor(
        () => {
          expect(orchestrator.isRunning(waitSched.id)).toBe(false);
          expect(store.get(waitSched.id)!.messages.some((m) => m.plan?.status === 'ready')).toBe(true);
        },
        { timeout: 5000 },
      );
      const waitPlan = store.get(waitSched.id)!.messages.find((m) => m.plan?.status === 'ready')!.plan!;
      expect(waitPlan.awaitingConfirmation).toBe(true);
      expect(waitPlan.recommendedTools?.[0]?.appliedAt).toBeUndefined();
      expect(settings.tools.view().skills.some((s) => s.name === 'incident-triage')).toBe(false);
      expect(
        store
          .list(
            () => false,
            () => false,
          )
          .find((c) => c.id === waitSched.id)?.confirmTeam,
      ).toBe(true);

      // 2. Schedule with autoConfirm: true auto-applies recommended tools onto conv.agents, does NOT start answering,
      //    and surfaces zero confirmTeam / notifications.
      const autoSched: Conversation = {
        id: 'conv-sched-auto',
        title: 'Auto Schedule',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        settings: { cwd: dataDir, mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', autoTeam: true, autoConfirm: true },
        agents: [],
        agentState: {},
        worktrees: {},
        schedule: baseSchedule,
        messages: [],
      };
      store.create(autoSched);
      await orchestrator.designForSchedule(autoSched.id);
      await vi.waitFor(
        () => {
          expect(orchestrator.isRunning(autoSched.id)).toBe(false);
          expect(store.get(autoSched.id)!.messages.some((m) => m.plan?.status === 'ready')).toBe(true);
        },
        { timeout: 5000 },
      );
      const autoAfter = store.get(autoSched.id)!;
      const autoPlan = autoAfter.messages.find((m) => m.plan?.status === 'ready')!.plan!;
      expect(autoPlan.autoConfirmed).toBe(true);
      expect(autoPlan.awaitingConfirmation).toBeUndefined();
      expect(autoPlan.recommendedTools?.[0]?.appliedAt).toBeTruthy();
      const expectedKey = toolKey('skill', join(dataDir, 'skills', 'incident-triage'));
      expect(autoAfter.agents[0]?.tools?.[expectedKey]).toBe(true);
      expect(memberTurns).toBe(0);
      expect(
        store
          .list(
            () => false,
            () => false,
          )
          .find((c) => c.id === autoSched.id)?.confirmTeam,
      ).toBeUndefined();
    } finally {
      runners.claude = origClaude;
      db.close();
    }
  });

  it('ignores legacy kind="tools" notification rows and legacy plan.awaitingTools records without phantom unread badges or deadlocks', () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    try {
      const store = new Store(db);
      const conv: Conversation = {
        id: 'conv-legacy-tools',
        title: 'Legacy Tools Chat',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        settings: { cwd: dataDir, mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', autoTeam: true, autoConfirm: true },
        agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Help' }],
        agentState: {},
        worktrees: {},
        messages: [
          {
            id: 'p-legacy',
            author: { kind: 'system' },
            parts: [],
            createdAt: Date.now(),
            status: 'done',
            plan: {
              status: 'ready',
              lead: { provider: 'claude' },
              source: 'custom',
              name: 'Legacy',
              settings: { mode: 'roundtable', rounds: 1, maxHops: 4 },
              agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Help' }],
              confirmedAt: Date.now(),
              autoConfirmed: true,
              ...({ awaitingTools: true } as Record<string, unknown>),
            },
          },
        ],
      };
      store.create(conv);

      // Insert a raw legacy unread 'tools' notification directly in SQLite (as written by 2026-12-17.1).
      db.prepare(
        `INSERT INTO notifications (id, conversation_id, group_id, kind, agent, text, created_at, read_at)
         VALUES (?, ?, NULL, 'tools', NULL, ?, ?, NULL)`,
      ).run('n-legacy-tools', conv.id, 'incident-triage', Date.now());

      // Both notifications() AND notificationSummary() MUST ignore legacy 'tools' rows (no stuck phantom unread badge).
      expect(store.notifications()).toEqual([]);
      expect(store.notificationSummary()).toEqual({ unread: 0, unreadIn: [] });

      // Legacy plan.awaitingTools does not surface confirmTeam or needsOf or deadlock the conversation.
      const listed = new Store(db).list(
        () => false,
        () => false,
      );
      const summary = listed.find((c) => c.id === conv.id)!;
      expect(summary.confirmTeam).toBeUndefined();
      expect(needsOf(summary)).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('runs the bundled check-security-hygiene.mjs script offline, catches hygiene issues, and never echoes raw secrets', () => {
    const repo = mkTmp();
    const mat = materializeRecommendedScript('check-security-hygiene.mjs', repo);
    expect(mat.created).toBe(true);

    const fakeSecret = ['AK', 'IA', '0123456789ABCDEF'].join('');
    const fakeDbPass = ['s3cr3t', 'P@ss99'].join('');
    const pemHeader = ['-----BEGIN ', 'PRIVATE KEY-----'].join('');
    writeFileSync(
      join(repo, 'config.ts'),
      `export const key = "${fakeSecret}";\nexport const db = "postgresql://admin:${fakeDbPass}@db.internal/app";\nexport const pem = "${pemHeader}";\n`,
      'utf8',
    );
    writeFileSync(join(repo, '.env'), 'API_KEY=placeholder\n', 'utf8');
    writeFileSync(join(repo, '.env.local'), 'LOCAL=1\n', 'utf8');
    writeFileSync(join(repo, '.env.production'), 'PROD=1\n', 'utf8');
    // Ignoring only .env.local must NOT suppress .env or .env.production.
    writeFileSync(join(repo, '.gitignore'), '.env.local\n', 'utf8');
    mkdirSync(join(repo, '.github', 'workflows'), { recursive: true });
    writeFileSync(
      join(repo, '.github', 'workflows', 'ci.yml'),
      'permissions: write-all\njobs:\n  build:\n    steps:\n      - uses: actions/checkout@v4\n',
      'utf8',
    );
    writeFileSync(
      join(repo, 'Dockerfile'),
      'FROM --platform=linux/amd64 node:24-slim AS builder\nUSER node\nFROM node:latest\nUSER node\nUSER root\nCMD ["node", "index.js"]\n',
      'utf8',
    );
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ dependencies: { foo: '*' } }), 'utf8');
    // Symlinked secret file outside the repo must be skipped.
    const outside = mkTmp();
    const outsideFile = join(outside, 'leaked.ts');
    writeFileSync(outsideFile, `export const k = "${['ghp', '_'].join('')}${'A'.repeat(36)}";\n`, 'utf8');
    symlinkSync(outsideFile, join(repo, 'linked.ts'));

    const out = execFileSync(process.execPath, [mat.scriptPath, repo], { encoding: 'utf8' });
    expect(out).toContain('Offline Security Hygiene Audit Report');
    expect(out).toContain('CRITICAL');
    expect(out).toContain('AWS Access Key ID');
    expect(out).toContain('Inline Credential URI');
    expect(out).toContain('[PEM header redacted]');
    expect(out).toContain('redacted]');
    expect(out).not.toContain(fakeSecret);
    expect(out).not.toContain(fakeDbPass);
    expect(out).not.toContain('linked.ts');
    expect(out).toContain('permissions: write-all');
    expect(out).toContain('actions/checkout@v4');
    expect(out).toContain(':latest');
    expect(out).toContain('final stage has no non-root USER');
    expect(out).toContain('Sensitive file present (.env)');
    expect(out).toContain('Sensitive file present (.env.production)');
    expect(out).not.toContain('Sensitive file present (.env.local)');
    expect(out).toContain('Risky dependencies version spec for foo: *');

    // Clean repo passed via stdin (no argv[2]) reports OK, and .env* with negation works accurately.
    const cleanRepo = mkTmp();
    writeFileSync(join(cleanRepo, 'index.ts'), 'export const ok = true;\n', 'utf8');
    writeFileSync(join(cleanRepo, 'Dockerfile'), 'FROM node:24-slim\nUSER node\nCMD ["node", "index.js"]\n', 'utf8');
    writeFileSync(join(cleanRepo, '.gitignore'), '.env*\n', 'utf8');
    writeFileSync(join(cleanRepo, '.env.production'), 'SAFE=1\n', 'utf8');
    const cleanOut = execFileSync(process.execPath, [mat.scriptPath], { input: `${cleanRepo}\n`, encoding: 'utf8' });
    expect(cleanOut).toContain('OK: No hardcoded secret patterns');

    // Negation rule (!.env.production) re-flags .env.production.
    writeFileSync(join(cleanRepo, '.gitignore'), '.env*\n!.env.production\n', 'utf8');
    const negatedOut = execFileSync(process.execPath, [mat.scriptPath, cleanRepo], { encoding: 'utf8' });
    expect(negatedOut).toContain('Sensitive file present (.env.production)');
  });

  it('registers and applies hyphenated cybersecurity APP_SERVERS keys (cloudflare-radar, cloudflare-auditlogs) cleanly', () => {
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    try {
      const lib = new ToolLibrary(db, undefined, dataDir);
      const res = lib.applyRecommendations({
        itemIds: ['mcp:cloudflare-radar', 'mcp:cloudflare-auditlogs', 'mcp:socket', 'mcp:chainguard'],
        mode: 'on-demand',
      });
      expect(res.applied).toEqual(['mcp:cloudflare-radar', 'mcp:cloudflare-auditlogs', 'mcp:socket', 'mcp:chainguard']);
      expect(lib.ensureApp('cloudflare-radar')).toBe('cloudflare-radar');
      expect(lib.ensureApp('cloudflare-auditlogs')).toBe('cloudflare-auditlogs');
      const view = lib.recommendationsView();
      for (const id of ['mcp:cloudflare-radar', 'mcp:cloudflare-auditlogs', 'mcp:socket', 'mcp:chainguard']) {
        expect(view.items.find((i) => i.id === id)?.status).toBe('needs-signin');
      }
    } finally {
      db.close();
    }
  });

  it('bundles hardened ManimCE and HyperFrames offline skills and read-only CLI probes across their kits', () => {
    const manimSkill = recommendedToolById('skill:manim-math-animation');
    const hfSkill = recommendedToolById('skill:hyperframes-video');
    const manimCli = recommendedToolById('cli:manim');
    const hfCli = recommendedToolById('cli:hyperframes');

    expect(manimSkill).toMatchObject({
      kind: 'skill',
      slug: 'manim-math-animation',
      kits: ['marketing-research', 'deep-research'],
      source: { repo: 'adithya-s-k/manim_skill', license: 'MIT', commit: 'cef045011722' },
    });
    expect(hfSkill).toMatchObject({
      kind: 'skill',
      slug: 'hyperframes-video',
      kits: ['marketing-research', 'product-design'],
      source: { repo: 'heygen-com/hyperframes', license: 'Apache-2.0', commit: '408b524f9279' },
    });
    expect(manimCli).toMatchObject({
      kind: 'cli',
      binary: 'manim',
      installHint: 'uv tool install manim',
      sandboxNote: 'sandbox-ok',
      kits: ['marketing-research', 'deep-research'],
    });
    expect(hfCli).toMatchObject({
      kind: 'cli',
      binary: 'hyperframes',
      installHint: 'npm install -g hyperframes',
      sandboxNote: 'device-or-daemon',
      kits: ['marketing-research', 'product-design'],
    });

    // Neither CLI is in the isolated one-click installer recipes; they are read-only PATH probes only.
    expect(Object.prototype.hasOwnProperty.call(RECOMMENDED_CLI_RECIPES, 'manim')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(RECOMMENDED_CLI_RECIPES, 'hyperframes')).toBe(false);

    // Verify hardened offline SKILL.md snapshots: valid Agent Skills format, zero telemetry, npx downloads, or broken upstream refs.
    const manimDoc = RECOMMENDED_SKILL_CONTENTS['manim-math-animation']!;
    const hfDoc = RECOMMENDED_SKILL_CONTENTS['hyperframes-video']!;
    expect(validateSkillFormat(manimDoc)).toBeNull();
    expect(validateSkillFormat(hfDoc)).toBeNull();
    expect(manimDoc).not.toMatch(/CC BY-NC-SA/i);
    expect(manimDoc).not.toMatch(/\b(rules|examples|templates)\//i);
    expect(hfDoc).not.toMatch(/\bnpx\b/i);
    expect(hfDoc).not.toMatch(/events\s+--skill/i);
    expect(hfDoc).not.toMatch(/plugin-cli\.mjs/i);
    expect(hfDoc).not.toMatch(/(?:^|\s)\/(?:hyperframes-|media-use|reverse-any-video)/i);

    // Materialize both skills once and verify user customizations are never overwritten.
    const dataDir = mkTmp();
    const db = openDatabase(':memory:');
    try {
      const lib = new ToolLibrary(db, undefined, dataDir);
      const res = lib.applyRecommendations({
        itemIds: ['skill:manim-math-animation', 'skill:hyperframes-video'],
        mode: 'on-demand',
      });
      expect(res.applied).toEqual(['skill:manim-math-animation', 'skill:hyperframes-video']);
      const manimFile = join(dataDir, 'skills', 'manim-math-animation', 'SKILL.md');
      const hfFile = join(dataDir, 'skills', 'hyperframes-video', 'SKILL.md');
      expect(readFileSync(manimFile, 'utf8')).toBe(manimDoc);
      expect(readFileSync(hfFile, 'utf8')).toBe(hfDoc);

      const custom = '---\nname: hyperframes-video\ndescription: Custom local copy.\n---\n\n# Custom\n';
      writeFileSync(hfFile, custom, 'utf8');
      expect(materializeRecommendedSkill('hyperframes-video', dataDir).created).toBe(false);
      expect(readFileSync(hfFile, 'utf8')).toBe(custom);
    } finally {
      db.close();
    }
  });
});
