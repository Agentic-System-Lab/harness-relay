import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_SERVERS } from '../src/shared/apps';
import {
  MAX_PLAN_RECOMMENDATIONS,
  RECOMMENDED_TOOLS,
  SCENARIO_KIT_IDS,
  SCENARIO_KITS,
  recommendedToolById,
} from '../src/shared/recommendedTools';
import { toolKey, type AgentConfig, type Conversation, type LeadAgentSettings, type ProviderModels } from '../src/shared/types';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { buildPlannerPrompt, decidePlan, libraryForLead, recommendationsForLead, type PlannerContext } from '../src/server/planner';
import { ProviderService } from '../src/server/providers';
import { RECOMMENDED_SKILL_CONTENTS, materializeRecommendedSkill } from '../src/server/recommendedSkills';
import { SettingsStore } from '../src/server/settings';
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
    expect(SCENARIO_KITS).toHaveLength(10);
    expect(skillSpecs.length).toBe(42);
  });

  it('audits all recommended MCP servers for official first-party HTTPS endpoints and OAuth registration', () => {
    const mcpSpecs = RECOMMENDED_TOOLS.filter((item) => item.kind === 'mcp');
    expect(mcpSpecs.length).toBe(41);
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
        expect(recommendedToolById(id), `unknown item ${id} in kit ${kit.id}`).toBeTruthy();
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

  it('applies selected recommendations on confirmPlan and supports post-confirm apply/dismiss without autoConfirm silent installs', () => {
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
    } finally {
      db.close();
    }
  }, 20_000);
});
