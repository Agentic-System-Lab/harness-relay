import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  PERMISSION_ORDER,
  applyConvPermissionToAgents,
  effectiveMemberApprovals,
  effectiveMemberPermission,
  memberInheritsConvAllowRules,
  memberPermissionOnConvChange,
  normalizeAutoTeamMemberPermission,
  normalizePlannedMemberPermission,
  permissionAbove,
  type AgentConfig,
  type Conversation,
  type Permission,
  type TeamPreset,
} from '../src/shared/types';
import { createApp } from '../src/server/app';
import { Hub } from '../src/server/hub';
import { ProviderService } from '../src/server/providers';
import { validateAgents } from '../src/server/validate';
import { buildBriefing, hooksRules } from '../src/server/prompt';
import { sharesWithProject } from '../src/server/taskGroups';
import { gatewayDecision, ToolGateway } from '../src/server/gateway';
import { Outbox } from '../src/server/outbox';
import { AppPreviews } from '../src/server/appPreviews';
import { previewObserveTool } from '../src/server/previewObserve';
import {
  buildPlannerPrompt,
  buildRevisePrompt,
  decidePlan,
  decideRevision,
  fallbackPlan,
  fromTemplate,
  sameTeam,
} from '../src/server/planner';
import { calls, db, fake, finish, orchestrator, project, root, runners, settings, Store, store } from './orchestrator-harness';

function mkAgent(name: string, permission?: Permission): AgentConfig {
  return {
    id: `agent-${name.toLowerCase()}`,
    name,
    provider: 'claude',
    role: permission === 'read-only' ? 'Code reviewer and evaluator' : 'Software engineer',
    ...(permission ? { permission } : {}),
  };
}

function mkConv(id: string, convPerm: Permission, agents: AgentConfig[], extra: Partial<Conversation['settings']> = {}): Conversation {
  return {
    id,
    title: `Conv ${id}`,
    createdAt: 1,
    updatedAt: 1,
    agents,
    settings: {
      mode: 'roundtable',
      rounds: 1,
      maxHops: 4,
      cwd: project,
      permission: convPerm,
      ...extra,
    },
    messages: [],
    agentState: {},
    worktrees: {},
    allowRules: [],
  };
}

describe('member-level permissions (single source of truth & all entry points)', () => {
  it('enforces effectiveMemberPermission() <= convPermission AND <= memberPermission across the full matrix', () => {
    const convPerms: Permission[] = [...PERMISSION_ORDER];
    const memberPerms: (Permission | undefined)[] = [undefined, ...PERMISSION_ORDER];

    for (const conv of convPerms) {
      for (const mem of memberPerms) {
        const eff = effectiveMemberPermission(conv, mem);
        // Never escalates above conversation permission.
        expect(permissionAbove(eff, conv), `conv=${conv} mem=${mem}`).toBe(false);
        // Never escalates above member's own cap.
        if (mem) expect(permissionAbove(eff, mem), `conv=${conv} mem=${mem}`).toBe(false);
        // Matches exact min under read-only < edit < full.
        if (!mem) expect(eff).toBe(conv);
        else if (conv === 'read-only' || mem === 'read-only') expect(eff).toBe('read-only');
        else if (conv === 'edit' || mem === 'edit') expect(eff).toBe('edit');
        else expect(eff).toBe('full');

        // Auto approvals ("Approve for me") only apply when effective permission is 'edit'.
        const auto = effectiveMemberApprovals(conv, 'auto', mem);
        expect(auto).toBe(eff === 'edit' ? 'auto' : undefined);
        expect(effectiveMemberApprovals(conv, 'deny', mem)).toBe('deny');
        expect(effectiveMemberApprovals(conv, 'ask', mem)).toBeUndefined();
      }
    }
  });

  it('validates optional agent.permission in validateAgents() and persists it in SQLite (conversations + presets)', () => {
    const valid = validateAgents([
      { name: 'Builder', provider: 'claude', role: 'dev' },
      { name: 'Reviewer', provider: 'claude', role: 'review', permission: 'read-only' },
      { name: 'Helper', provider: 'codex', role: 'helper', permission: 'edit' },
    ]);
    expect(valid[0]?.permission).toBeUndefined();
    expect(valid[1]?.permission).toBe('read-only');
    expect(valid[2]?.permission).toBe('edit');

    expect(() => validateAgents([{ name: 'Bad', provider: 'claude', role: 'x', permission: 'root' }])).toThrow();

    // Round-trip conversation_agents persistence (reloaded from a fresh Store to bypass cache)
    const conv = mkConv('conv-persist', 'edit', valid);
    store.create(conv);
    const reloaded = new Store(db).get('conv-persist')!;
    expect(reloaded.agents.map((a) => a.permission)).toEqual([undefined, 'read-only', 'edit']);

    // Round-trip preset_agents persistence
    store.savePreset({
      id: 'preset-perm',
      name: 'Build + Review',
      agents: valid,
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit' },
    });
    const preset = store.listPresets().find((p) => p.id === 'preset-perm');
    expect(preset?.agents.map((a) => a.permission)).toEqual([undefined, 'read-only', 'edit']);
  });

  it('preserves member permission across planner team revisions', () => {
    const existing = mkConv('conv-rev', 'edit', [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')]);
    const revised = decideRevision(
      {
        reason: 'Keep the reviewer read-only and refine Builder role.',
        agents: [
          { name: 'Builder', provider: 'claude', role: 'Senior engineer' },
          { name: 'Reviewer', provider: 'claude', role: 'Code reviewer and evaluator' },
        ],
        mode: 'roundtable',
        rounds: 1,
        maxHops: 4,
      },
      { agents: existing.agents, settings: existing.settings },
      {
        available: ['claude'],
        presets: [],
        catalog: [{ provider: 'claude', models: [], efforts: [], source: 'cli' }],
      },
      { provider: 'claude' },
    );
    expect(revised.agents.find((a) => a.name === 'Reviewer')?.permission).toBe('read-only');
    expect(revised.agents.find((a) => a.name === 'Builder')?.permission).toBeUndefined();

    // sameTeam() distinguishes agent.permission, and fromTemplate() preserves template member permission caps.
    const preset: TeamPreset = {
      id: 'tpl-1',
      name: 'Build + Review',
      agents: [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit' },
    };
    const sameSettings = { mode: 'roundtable' as const, rounds: 1, maxHops: 4 };
    expect(sameTeam(preset, sameSettings, [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')])).toBe(true);
    expect(sameTeam(preset, sameSettings, [mkAgent('Builder'), mkAgent('Reviewer')])).toBe(false);
    expect(sameTeam(preset, sameSettings, [mkAgent('Builder', 'edit'), mkAgent('Reviewer', 'read-only')])).toBe(false);

    const adapted = fromTemplate([mkAgent('Builder'), mkAgent('Reviewer')], preset);
    expect(adapted.find((a) => a.name === 'Reviewer')?.permission).toBe('read-only');
    expect(adapted.find((a) => a.name === 'Builder')?.permission).toBeUndefined();
    const adaptedExplicit = fromTemplate([mkAgent('Builder'), mkAgent('Reviewer', 'edit')], preset);
    expect(adaptedExplicit.find((a) => a.name === 'Reviewer')?.permission).toBe('edit');
  });

  it('routes every turn entry point through effectiveMemberPermission() with zero escalation across all pairs', async () => {
    // Table-driven end-to-end test driving real Orchestrator turns for every (convPerm, memberPerm) pair.
    const table: Array<{ convPerm: Permission; memberPerm?: Permission; expected: Permission }> = [
      { convPerm: 'read-only', memberPerm: undefined, expected: 'read-only' },
      { convPerm: 'read-only', memberPerm: 'read-only', expected: 'read-only' },
      { convPerm: 'read-only', memberPerm: 'edit', expected: 'read-only' },
      { convPerm: 'read-only', memberPerm: 'full', expected: 'read-only' },
      { convPerm: 'edit', memberPerm: undefined, expected: 'edit' },
      { convPerm: 'edit', memberPerm: 'read-only', expected: 'read-only' },
      { convPerm: 'edit', memberPerm: 'edit', expected: 'edit' },
      { convPerm: 'edit', memberPerm: 'full', expected: 'edit' },
      { convPerm: 'full', memberPerm: undefined, expected: 'full' },
      { convPerm: 'full', memberPerm: 'read-only', expected: 'read-only' },
      { convPerm: 'full', memberPerm: 'edit', expected: 'edit' },
      { convPerm: 'full', memberPerm: 'full', expected: 'full' },
    ];

    // Add an index.html so preview_observe is granted even for read-only evaluators.
    writeFileSync(join(project, 'index.html'), '<!doctype html><title>App</title>');
    const previews = new AppPreviews('test-perm');
    const gw = new ToolGateway(join(root, 'gw-data'), join(root, 'gw-tmp'), () => process.execPath);
    gw.register([previewObserveTool({ previews, getConversation: (id) => store.get(id) })]);
    await gw.start();
    const outbox = new Outbox(store['db' as never]);
    orchestrator.gateway = gw;
    orchestrator.outbox = outbox;
    orchestrator.usePreviews(previews);

    try {
      for (let i = 0; i < table.length; i++) {
        const { convPerm, memberPerm, expected } = table[i]!;
        calls.length = 0;
        const member = mkAgent('Tester', memberPerm);
        const conv = mkConv(`conv-matrix-${i}`, convPerm, [member], {
          approvals: convPerm === 'edit' ? 'auto' : undefined,
          checks: {
            protectedPaths: ['.env'],
            hooks: [{ id: 'h1', when: 'before', tools: 'edit', run: 'true' }],
          },
        });
        store.create(conv);

        fake.reply = () => 'Checked.';
        await orchestrator.send(conv.id, 'Please review.');
        await finish(conv.id);

        expect(calls, `conv=${convPerm} member=${memberPerm}`).toHaveLength(1);
        const call = calls[0]!;
        // 1. CLI adapter receives exact effective permission (never escalated above convPerm).
        expect(call.permission, `adapter permission conv=${convPerm} member=${memberPerm}`).toBe(expected);
        // 2. Briefing matches exact effective permission and notes member cap when stricter.
        if (expected === 'read-only') {
          expect(call.systemPrompt).toContain('READ-ONLY');
          expect(call.systemPrompt).not.toContain('Team checks:');
          expect(call.systemPrompt).not.toContain('Team hooks:');
        } else if (expected === 'edit') {
          expect(call.systemPrompt).toContain('read and edit files inside the working directory');
        } else {
          expect(call.systemPrompt).toContain('Full access');
        }
        if (expected !== convPerm) {
          expect(call.systemPrompt).toContain(`capped at ${expected}`);
        }
        // 3. Read-only evaluators still get preview_observe (tier: 'read') and can inspect previews!
        expect(call.systemPrompt).toContain('preview_observe');
        expect(gatewayDecision('read', expected, false)).toBe('run');
        // 4. Hooks briefing rule follows effective permission.
        const hookText = hooksRules(conv, 'claude', 'darwin', expected);
        expect(Boolean(hookText)).toBe(expected !== 'read-only');
        // 5. Session state records exact effective permission (so later raising it resets session).
        expect(store.get(conv.id)?.agentState[member.id]?.permission).toBe(expected);
      }
    } finally {
      await gw.stop();
      await previews.close();
      orchestrator.gateway = undefined;
      orchestrator.outbox = undefined;
      orchestrator.previews = undefined;
    }
  });

  it('refuses <task-share> and project writes for a read-only member inside an edit project conversation', async () => {
    const group = { id: 'g-perm', name: 'PermProj' };
    store.createGroup(group);
    store.setTaskGroup(group.id, true, 'Ship cleanly', Date.now(), { root: project });
    const builder = mkAgent('Builder');
    const reviewer = mkAgent('Reviewer', 'read-only');
    const conv = mkConv('conv-proj-perm', 'edit', [builder, reviewer]);
    store.create(conv);
    store.moveToGroup(conv.id, group.id);

    expect(sharesWithProject(store, conv, builder)).toBe(true);
    expect(sharesWithProject(store, conv, reviewer)).toBe(false);

    const refused = await orchestrator.shareWork(conv.id, 'Trying to share', reviewer);
    expect(refused.status).toBe('refused');
    expect(refused.reason).toBe('failed');
  });

  it('invalidates a member session when its per-member permission is raised from read-only to edit', async () => {
    const member = mkAgent('Evaluator', 'read-only');
    const conv = mkConv('conv-raise', 'edit', [member]);
    store.create(conv);

    fake.reply = () => 'First read-only pass.';
    await orchestrator.send(conv.id, 'Inspect first.');
    await finish(conv.id);
    expect(calls.at(-1)?.permission).toBe('read-only');
    expect(store.get(conv.id)?.agentState[member.id]?.sessionId).toBe('session-Evaluator');

    // Now remove the member's read-only cap so it runs at the conversation's 'edit' permission.
    conv.agents[0]!.permission = undefined;
    store.saveMeta(conv);
    calls.length = 0;

    fake.reply = () => 'Now editing.';
    await orchestrator.send(conv.id, 'Apply fix.');
    await finish(conv.id);
    expect(calls.at(-1)?.permission).toBe('edit');
    // Crucial security invariant: session from the lower-privilege run was NOT resumed!
    expect(calls.at(-1)?.sessionId).toBeUndefined();
  });

  it('documents read-only evaluator cap in buildBriefing() team roster and workspace access', () => {
    const conv = mkConv('conv-brief', 'edit', [mkAgent('Coder'), mkAgent('Reviewer', 'read-only')], { approvals: 'auto' });
    const reviewerBrief = buildBriefing(conv, conv.agents[1]!, { kind: 'shared' }, { skills: [], preview: true });
    expect(reviewerBrief).toContain('@Reviewer (Anthropic Claude Code, read-only) — this is you');
    expect(reviewerBrief).toContain('READ-ONLY');
    expect(reviewerBrief).toContain("capped at read-only, stricter than the conversation's edit");
    expect(reviewerBrief).not.toContain('reviewed by the lead agent');
    expect(reviewerBrief).toContain('preview_observe');

    const coderBrief = buildBriefing(conv, conv.agents[0]!, { kind: 'shared' }, { skills: [] });
    expect(coderBrief).toContain('@Reviewer (Anthropic Claude Code, read-only)');
    expect(coderBrief).toContain('read and edit files inside the working directory');
    expect(coderBrief).toContain('reviewed by the lead agent');
  });

  it('prevents conversation-wide conv.allowRules from bypassing a capped member and blocks capped always-allow persistence', async () => {
    expect(memberInheritsConvAllowRules('edit', undefined)).toBe(true);
    expect(memberInheritsConvAllowRules('edit', 'edit')).toBe(true);
    expect(memberInheritsConvAllowRules('edit', 'read-only')).toBe(false);
    expect(memberInheritsConvAllowRules('full', 'read-only')).toBe(false);
    expect(memberInheritsConvAllowRules('full', 'edit')).toBe(false);

    const builder = mkAgent('Builder');
    const reviewer = mkAgent('Reviewer', 'read-only');
    const conv = mkConv('conv-allow-rules', 'edit', [builder, reviewer]);
    conv.allowRules = [{ kind: 'command', key: 'npm test' }];
    store.create(conv);

    let builderAutoAllowed = false;
    let reviewerAskedUser = false;
    let reviewerRuleLabel: string | undefined = 'unset';

    fake.inTurn = async (name, o) => {
      if (!o.requestApproval) return;
      if (name === 'Builder') {
        // Uncapped Builder inherits conv.allowRules -> immediately allowed without waiting on user.
        const ans = await o.requestApproval({ kind: 'command', tool: 'Bash', command: 'npm test', detail: 'npm test' });
        builderAutoAllowed = ans.allow;
      } else if (name === 'Reviewer') {
        // Read-only capped Reviewer MUST NOT inherit conv.allowRules: waits for explicit user decision.
        const pending = o.requestApproval({ kind: 'command', tool: 'Bash', command: 'npm test', detail: 'npm test' });
        // Poll briefly for the pending approval card to appear in the conversation.
        let partId: string | undefined;
        for (let i = 0; i < 50 && !partId; i++) {
          const msg = store.get(conv.id)?.messages.find((m) => m.agentName === 'Reviewer');
          const p = msg?.parts.find((x) => x.type === 'approval' && x.status === 'pending');
          if (p && p.type === 'approval') {
            partId = p.id;
            reviewerRuleLabel = p.ruleLabel;
          } else {
            await new Promise((r) => setTimeout(r, 10));
          }
        }
        expect(partId).toBeDefined();
        reviewerAskedUser = true;
        // Even if the user clicks "always allow", a capped member MUST NOT persist a conversation-wide allowRule.
        orchestrator.answerApproval(conv.id, partId!, { allow: true, always: true });
        await pending;
      }
    };
    fake.reply = () => 'Done.';

    await orchestrator.send(conv.id, 'Run checks.');
    await finish(conv.id);

    expect(builderAutoAllowed).toBe(true);
    expect(reviewerAskedUser).toBe(true);
    expect(reviewerRuleLabel).toBeUndefined();
    // conv.allowRules was not widened by the capped Reviewer's approval.
    expect(store.get(conv.id)?.allowRules).toEqual([{ kind: 'command', key: 'npm test' }]);
  });

  it('probes models in checkTeam() using each member effective permission rather than conv.settings.permission', async () => {
    const builder = mkAgent('Builder');
    const reviewer = mkAgent('Reviewer', 'read-only');
    const conv = mkConv('conv-check-team', 'full', [builder, reviewer]);
    store.create(conv);

    const probedPerms: string[] = [];
    const origClaude = runners.claude;
    runners.claude = {
      provider: 'claude',
      async run(o) {
        probedPerms.push(o.permission);
        o.onEvent({ type: 'text', text: 'RELAY_MODEL_OK' });
        return {};
      },
    };
    const dummyMsg = {
      id: 'm-plan',
      author: { kind: 'agent' as const, agentId: 'lead' },
      agentName: 'Lead',
      provider: 'claude' as const,
      createdAt: 1,
      parts: [],
      status: 'streaming' as const,
    };
    const dummyRun = { abort: new AbortController() };
    try {
      await (
        orchestrator as unknown as {
          checkTeam: (
            conv: Conversation,
            run: { abort: AbortController },
            msg: typeof dummyMsg,
            ctx: { available: ['claude']; presets: []; catalog: [{ provider: 'claude'; models: []; efforts: []; source: 'cli' }] },
            lead: { provider: 'claude' },
            decision: {
              source: 'custom';
              name: string;
              reason: string;
              settings: { mode: 'roundtable'; rounds: 1; maxHops: 4 };
              agents: AgentConfig[];
            },
            usage: unknown[],
            replace?: boolean,
          ) => Promise<unknown>;
        }
      ).checkTeam(
        conv,
        dummyRun,
        dummyMsg,
        { available: ['claude'], presets: [], catalog: [{ provider: 'claude', models: [], efforts: [], source: 'cli' }] },
        { provider: 'claude' },
        {
          source: 'custom',
          name: 'Team',
          reason: 'test',
          settings: { mode: 'roundtable', rounds: 1, maxHops: 4 },
          agents: [builder, reviewer],
        },
        [],
        false,
      );
    } finally {
      runners.claude = origClaude;
    }

    expect(probedPerms.sort()).toEqual(['full', 'read-only']);
  });

  it('evaluates librarySkills() using effectiveMemberPermission()', () => {
    // Configure claude nativeOff to disable builtin tools below full access so read-only vs full differs.
    const spy = vi.spyOn(settings, 'runNative');
    const conv = mkConv('conv-lib-skills', 'full', [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')]);
    try {
      (
        orchestrator as unknown as {
          librarySkills: (s: Pick<Conversation['settings'], 'permission'>, a: AgentConfig) => unknown[];
        }
      ).librarySkills(conv.settings, conv.agents[1]!);
      expect(spy).toHaveBeenLastCalledWith('claude', undefined, 'read-only');

      (
        orchestrator as unknown as {
          librarySkills: (s: Pick<Conversation['settings'], 'permission'>, a: AgentConfig) => unknown[];
        }
      ).librarySkills(conv.settings, conv.agents[0]!);
      expect(spy).toHaveBeenLastCalledWith('claude', undefined, 'full');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('lead-member proactive per-member permission caps (planner)', () => {
  const ctx = { available: ['claude' as const, 'codex' as const], catalog: [], presets: [] };
  const lead = { provider: 'claude' as const };

  it('normalizes planned member permissions without ever escalating above conversation permission', () => {
    expect(normalizePlannedMemberPermission('read-only', undefined)).toBeUndefined();
    expect(normalizePlannedMemberPermission('read-only', 'read-only')).toBeUndefined();
    expect(normalizePlannedMemberPermission('read-only', 'edit')).toBeUndefined();
    expect(normalizePlannedMemberPermission('read-only', 'full')).toBeUndefined();

    expect(normalizePlannedMemberPermission('edit', undefined)).toBeUndefined();
    expect(normalizePlannedMemberPermission('edit', 'read-only')).toBe('read-only');
    expect(normalizePlannedMemberPermission('edit', 'edit')).toBeUndefined();
    expect(normalizePlannedMemberPermission('edit', 'full')).toBeUndefined();

    expect(normalizePlannedMemberPermission('full', undefined)).toBeUndefined();
    expect(normalizePlannedMemberPermission('full', 'read-only')).toBe('read-only');
    expect(normalizePlannedMemberPermission('full', 'edit')).toBe('edit');
    expect(normalizePlannedMemberPermission('full', 'full')).toBeUndefined();
  });

  it('keeps all auto-planned members at full access under a full conversation while still allowing edit caps', () => {
    expect(normalizeAutoTeamMemberPermission('read-only', 'read-only')).toBeUndefined();
    expect(normalizeAutoTeamMemberPermission('edit', 'read-only')).toBe('read-only');
    expect(normalizeAutoTeamMemberPermission('edit', 'full')).toBeUndefined();
    expect(normalizeAutoTeamMemberPermission('full', undefined)).toBeUndefined();
    expect(normalizeAutoTeamMemberPermission('full', 'read-only')).toBeUndefined();
    expect(normalizeAutoTeamMemberPermission('full', 'edit')).toBeUndefined();
    expect(normalizeAutoTeamMemberPermission('full', 'full')).toBeUndefined();

    const presetWithReadOnly: TeamPreset = {
      id: 'review-preset',
      name: 'Build and Review',
      description: 'Builder + read-only Reviewer',
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit' },
      agents: [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')],
    };
    const ctxWithPreset = { ...ctx, presets: [presetWithReadOnly] };

    // Custom Auto Team plan in a `full` conversation strips proposed read-only/edit caps.
    const customFull = decidePlan(
      {
        choice: 'custom',
        name: 'Full Team',
        mode: 'roundtable',
        rounds: 1,
        agents: [
          { name: 'Builder', provider: 'claude', role: 'Implement', permission: 'edit' },
          { name: 'Reviewer', provider: 'codex', role: 'Review', permission: 'read-only' },
        ],
        reason: 'Full access team.',
      },
      ctxWithPreset,
      lead,
      undefined,
      'full',
    );
    expect(customFull.agents.every((a) => a.permission === undefined)).toBe(true);

    // Template Auto Team plan in a `full` conversation also strips template read-only caps.
    const templateFull = decidePlan(
      {
        choice: 'template',
        templateId: 'review-preset',
        reason: 'Use preset.',
      },
      ctxWithPreset,
      lead,
      undefined,
      'full',
    );
    expect(templateFull.agents.every((a) => a.permission === undefined)).toBe(true);

    // Template fallback in a `full` conversation strips template read-only caps immediately.
    const fbTemplateFull = fallbackPlan(ctxWithPreset, lead, 'lead failed', undefined, 'full');
    expect(fbTemplateFull.source).toBe('fallback');
    expect(fbTemplateFull.presetId).toBe('review-preset');
    expect(fbTemplateFull.agents.every((a) => a.permission === undefined)).toBe(true);

    // Current-team fallback in a `full` conversation preserves manually capped members (`!presetId`).
    const fbCurrentFull = fallbackPlan(
      ctxWithPreset,
      lead,
      'lead failed',
      { settings: { mode: 'roundtable', rounds: 1, maxHops: 4 }, agents: [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')] },
      'full',
    );
    expect(fbCurrentFull.source).toBe('fallback');
    expect(fbCurrentFull.presetId).toBeUndefined();
    expect(fbCurrentFull.agents.find((a) => a.name === 'Reviewer')?.permission).toBe('read-only');

    // buildPlannerPrompt in `full` mode instructs the lead not to cap members and strips template caps.
    const fullPrompt = buildPlannerPrompt(
      'Investigate and fix',
      { mode: 'roundtable', rounds: 1, maxHops: 4, cwd: '/repo', permission: 'full' },
      ctxWithPreset,
    );
    expect(fullPrompt).toContain('every planned member runs with full access');
    expect(fullPrompt).not.toContain('"permission":"read-only"');
    expect(fullPrompt).not.toContain('stricter "permission" cap');

    // buildRevisePrompt in `full` mode tells the lead not to add stricter caps unless explicitly requested.
    const reviseFull = buildRevisePrompt(
      'Add a tester',
      { settings: { mode: 'roundtable', rounds: 1, maxHops: 4 }, agents: [mkAgent('Builder')] },
      { permission: 'full', cwd: '/repo' },
      ctxWithPreset,
    );
    expect(reviseFull).toContain('do not add a stricter "permission" cap unless the user explicitly asks');
  });

  it('clears member caps when switching a conversation into full access while allowing manual per-member overrides afterward', async () => {
    expect(memberPermissionOnConvChange('edit', 'full', 'read-only')).toBeUndefined();
    expect(memberPermissionOnConvChange('read-only', 'full', 'read-only')).toBeUndefined();
    expect(memberPermissionOnConvChange('full', 'full', 'read-only')).toBe('read-only');
    expect(memberPermissionOnConvChange('full', 'edit', 'read-only')).toBe('read-only');
    expect(memberPermissionOnConvChange('edit', 'edit', 'read-only')).toBe('read-only');

    const initialAgents = [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')];
    const cleared = applyConvPermissionToAgents('edit', 'full', initialAgents);
    expect(cleared.map((a) => a.permission)).toEqual([undefined, undefined]);
    expect(applyConvPermissionToAgents('full', 'full', initialAgents).map((a) => a.permission)).toEqual([undefined, 'read-only']);

    // Verify PATCH /api/conversations/:id clears caps on settings-only transition to `full`
    // and preserves a subsequent manual per-member cap.
    const app = createApp({ auth: null, store, settings, hub: new Hub(), orchestrator, providers: new ProviderService(settings) });
    const conv = mkConv('conv-switch-full', 'edit', [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')]);
    store.create(conv);

    // 1. Settings-only PATCH switching edit -> full clears existing read-only member cap.
    const toFullRes = await app.request(`/api/conversations/${conv.id}`, {
      method: 'PATCH',
      headers: { host: '127.0.0.1:8787', 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { ...conv.settings, permission: 'full' } }),
    });
    expect(toFullRes.status).toBe(200);
    const afterFull = store.get(conv.id)!;
    expect(afterFull.settings.permission).toBe('full');
    expect(afterFull.agents.find((a) => a.name === 'Reviewer')?.permission).toBeUndefined();

    // 2. Manual PATCH afterward can still restrict a single member to read-only in the full conversation.
    const manualCapRes = await app.request(`/api/conversations/${conv.id}`, {
      method: 'PATCH',
      headers: { host: '127.0.0.1:8787', 'content-type': 'application/json' },
      body: JSON.stringify({
        agents: afterFull.agents.map((a) => (a.name === 'Reviewer' ? { ...a, permission: 'read-only' } : a)),
      }),
    });
    expect(manualCapRes.status).toBe(200);
    const afterManualCap = store.get(conv.id)!;
    expect(afterManualCap.settings.permission).toBe('full');
    expect(afterManualCap.agents.find((a) => a.name === 'Reviewer')?.permission).toBe('read-only');
    expect(
      effectiveMemberPermission(afterManualCap.settings.permission, afterManualCap.agents.find((a) => a.name === 'Reviewer')?.permission),
    ).toBe('read-only');

    // 3. Settings-only PATCH switching edit -> full also clears caps on a pending `kept` plan awaiting confirmation.
    const pendingConv = mkConv('conv-pending-plan-full', 'edit', [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')], {
      autoTeam: true,
    });
    pendingConv.messages.push({
      id: 'plan-msg-1',
      author: { kind: 'system' },
      status: 'done',
      parts: [],
      createdAt: 2,
      plan: {
        status: 'ready',
        source: 'kept',
        lead,
        awaitingConfirmation: true,
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4 },
        agents: [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')],
      },
    });
    store.create(pendingConv);
    const pendingToFullRes = await app.request(`/api/conversations/${pendingConv.id}`, {
      method: 'PATCH',
      headers: { host: '127.0.0.1:8787', 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { ...pendingConv.settings, permission: 'full' } }),
    });
    expect(pendingToFullRes.status).toBe(200);
    const updatedPending = store.get(pendingConv.id)!;
    const planMsg = updatedPending.messages.find((m) => m.id === 'plan-msg-1')!;
    expect(planMsg.plan?.agents?.every((a) => a.permission === undefined)).toBe(true);
  });

  it('keeps a proposed read-only Reviewer in an edit chat while Builder inherits edit', () => {
    const decision = decidePlan(
      {
        choice: 'custom',
        name: 'Build and Review',
        mode: 'roundtable',
        rounds: 1,
        agents: [
          { name: 'Builder', provider: 'claude', role: 'Implement the feature.' },
          { name: 'Reviewer', provider: 'codex', role: 'Inspect code, diffs, and previews.', permission: 'read-only' },
        ],
        reason: 'Keep the reviewer read-only.',
      },
      ctx,
      lead,
      undefined,
      'edit',
    );
    expect(decision.agents.find((a) => a.name === 'Builder')?.permission).toBeUndefined();
    expect(decision.agents.find((a) => a.name === 'Reviewer')?.permission).toBe('read-only');
  });

  it('clamps and omits escalation attempts in decidePlan() (full proposed in read-only or edit chat)', () => {
    for (const convPerm of ['read-only', 'edit'] as const) {
      const decision = decidePlan(
        {
          choice: 'custom',
          name: 'Escalation Attempt',
          mode: 'roundtable',
          rounds: 1,
          agents: [
            { name: 'Member', provider: 'claude', role: 'Try full', permission: 'full' },
            { name: 'Editor', provider: 'codex', role: 'Try edit', permission: 'edit' },
          ],
          reason: 'Attempted higher permission.',
        },
        ctx,
        lead,
        undefined,
        convPerm,
      );
      for (const a of decision.agents) {
        expect(a.permission).toBeUndefined();
        expect(permissionAbove(effectiveMemberPermission(convPerm, a.permission), convPerm)).toBe(false);
      }
    }
  });

  it('shows existing member permission caps and guidance in buildPlannerPrompt() and buildRevisePrompt() when permission !== read-only', () => {
    const currentTeam = {
      settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 4 },
      agents: [mkAgent('Builder'), mkAgent('Reviewer', 'read-only')],
    };
    const editPrompt = buildPlannerPrompt(
      'Build the feature and review it',
      { mode: 'roundtable', rounds: 1, maxHops: 4, cwd: '/repo', permission: 'edit' },
      ctx,
      { current: currentTeam },
    );
    expect(editPrompt).toContain('"permission":"read-only"');
    expect(editPrompt).toContain('stricter "permission" cap');
    expect(editPrompt).toContain('never raise a member above "edit"');

    const roPrompt = buildPlannerPrompt(
      'Review the repo',
      { mode: 'roundtable', rounds: 1, maxHops: 4, cwd: '/repo', permission: 'read-only' },
      ctx,
      { current: currentTeam },
    );
    // In a read-only conversation, a read-only member cap equals conversation permission so it is omitted,
    // and proactive stricter-cap guidance is omitted.
    expect(roPrompt).not.toContain('"permission":"read-only"');
    expect(roPrompt).not.toContain('stricter "permission" cap');

    const reviseEdit = buildRevisePrompt('Make Reviewer read-only', currentTeam, { permission: 'edit', cwd: '/repo' }, ctx);
    expect(reviseEdit).toContain('"permission": "read-only"');
    expect(reviseEdit).toContain('stricter "permission" cap');
    expect(reviseEdit).toContain('clear a cap');

    const reviseRo = buildRevisePrompt('Adjust roles', currentTeam, { permission: 'read-only', cwd: '/repo' }, ctx);
    expect(reviseRo).not.toContain('stricter "permission" cap');
  });

  it('allows decideRevision() to add, tighten, preserve, or clear a member cap without ever exceeding convPermission', () => {
    const draft = {
      agents: [mkAgent('Builder'), mkAgent('Reviewer', 'edit')],
      settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 4 },
    };

    // 1. Omit permission -> preserves existing cap (clamped to convPermission)
    const preserved = decideRevision(
      {
        mode: 'roundtable',
        rounds: 1,
        maxHops: 4,
        agents: [
          { name: 'Builder', provider: 'claude' },
          { name: 'Reviewer', provider: 'claude' },
        ],
        reason: 'No cap changes.',
      },
      draft,
      ctx,
      lead,
      'full',
    );
    expect(preserved.agents[0]!.permission).toBeUndefined();
    expect(preserved.agents[1]!.permission).toBe('edit');

    // 2. Add a cap to Builder & tighten Reviewer from edit -> read-only
    const tightened = decideRevision(
      {
        mode: 'roundtable',
        rounds: 1,
        maxHops: 4,
        agents: [
          { name: 'Builder', provider: 'claude', permission: 'edit' },
          { name: 'Reviewer', provider: 'claude', permission: 'read-only' },
        ],
        reason: 'Tighten caps.',
      },
      draft,
      ctx,
      lead,
      'full',
    );
    expect(tightened.agents[0]!.permission).toBe('edit');
    expect(tightened.agents[1]!.permission).toBe('read-only');

    // 3. Clear cap via null, empty string "", or same as conversation permission
    for (const clearVal of [null, '', 'full'] as const) {
      const cleared = decideRevision(
        {
          mode: 'roundtable',
          rounds: 1,
          maxHops: 4,
          agents: [
            { name: 'Builder', provider: 'claude' },
            { name: 'Reviewer', provider: 'claude', permission: clearVal },
          ],
          reason: 'Clear Reviewer cap.',
        },
        draft,
        ctx,
        lead,
        'full',
      );
      expect(cleared.agents[1]!.permission, `clearVal=${String(clearVal)}`).toBeUndefined();
    }

    // 4. Escalation attempt in an edit chat is clamped/omitted
    const clamped = decideRevision(
      {
        mode: 'roundtable',
        rounds: 1,
        maxHops: 4,
        agents: [
          { name: 'Builder', provider: 'claude', permission: 'full' },
          { name: 'Reviewer', provider: 'claude', permission: 'read-only' },
        ],
        reason: 'Try full on Builder.',
      },
      draft,
      ctx,
      lead,
      'edit',
    );
    expect(clamped.agents[0]!.permission).toBeUndefined();
    expect(clamped.agents[1]!.permission).toBe('read-only');
  });
});
