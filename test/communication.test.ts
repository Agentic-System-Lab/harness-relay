import { describe, expect, it } from 'vitest';
import {
  buildDelegateReplyMessage,
  buildPlainExplainPrompt,
  buildPlanQuestionExplainPrompt,
  delegateAskAllowed,
  delegateUiAllowed,
  delegateUiValues,
  explainSideActionAllowed,
  isTechDepth,
  planTechDefaultsBlocking,
  resolveTechDepth,
  techDefaultsCollapsedByDefault,
} from '../src/shared/communication';
import { communicationGuidance, buildBriefing, buildSideFollowUpBriefing, taskContext } from '../src/server/prompt';
import { buildDiscoveryOpeningMessage, buildProjectBriefPrompt } from '../src/server/projectDiscovery';
import { buildProjectPlanPrompt, decideProjectPlan } from '../src/server/projectPlan';
import { buildProjectAskPrompt, projectAskContext } from '../src/server/projectAsk';
import { buildReviewPrompt } from '../src/server/reviewer';
import { readConfig } from '../src/server/config';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Store } from '../src/server/store';
import { SettingsStore } from '../src/server/settings';
import { createApp } from '../src/server/app';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { validateUiAnswer } from '../src/shared/ui';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Conversation, UiSpec } from '../src/shared/types';

function sampleConv(): Conversation {
  return {
    id: 'c1',
    title: 'Test',
    createdAt: 1,
    updatedAt: 1,
    agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Helper' }],
    settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: '/tmp' },
    messages: [],
    agentState: {},
    worktrees: {},
  };
}

describe('accessible technical communication', () => {
  it('validates and resolves TechDepth with strict precedence (conv > project > global > plain)', () => {
    expect(isTechDepth('plain')).toBe(true);
    expect(isTechDepth('balanced')).toBe(true);
    expect(isTechDepth('technical')).toBe(true);
    expect(isTechDepth('novice')).toBe(false);
    expect(isTechDepth(undefined)).toBe(false);

    expect(resolveTechDepth('plain', 'technical', 'balanced')).toBe('plain');
    expect(resolveTechDepth(undefined, 'technical', 'plain')).toBe('technical');
    expect(resolveTechDepth(undefined, undefined, 'balanced')).toBe('balanced');
    expect(resolveTechDepth(undefined, undefined, undefined)).toBe('plain');
  });

  it('enforces delegation and side-explain guard invariants', () => {
    expect(
      delegateUiAllowed({ waiting: true, plainMode: false, running: false, connected: true, unattended: false, restrictedCard: false }),
    ).toBe(true);
    expect(
      delegateUiAllowed({ waiting: true, plainMode: true, running: false, connected: true, unattended: false, restrictedCard: false }),
    ).toBe(false);
    expect(
      delegateUiAllowed({ waiting: true, plainMode: false, running: false, connected: true, unattended: true, restrictedCard: false }),
    ).toBe(false);
    expect(
      delegateUiAllowed({ waiting: true, plainMode: false, running: false, connected: true, unattended: false, restrictedCard: true }),
    ).toBe(false);

    expect(delegateAskAllowed({ waiting: true, running: false, connected: true, unattended: false, restrictedCard: false })).toBe(true);
    expect(delegateAskAllowed({ waiting: true, running: false, connected: true, unattended: true, restrictedCard: false })).toBe(false);
    expect(delegateAskAllowed({ waiting: true, running: false, connected: true, unattended: false, restrictedCard: true })).toBe(false);

    expect(
      explainSideActionAllowed({
        replyExists: true,
        isAgentReply: true,
        isDone: true,
        isPassed: false,
        hasReplyText: true,
        afterCutoff: true,
        memberPresent: true,
        threadBusy: false,
        convDeleted: false,
        budgetExceeded: false,
      }),
    ).toBe(true);
    expect(
      explainSideActionAllowed({
        replyExists: true,
        isAgentReply: true,
        isDone: true,
        isPassed: true,
        hasReplyText: true,
        afterCutoff: true,
        memberPresent: true,
        threadBusy: false,
        convDeleted: false,
        budgetExceeded: false,
      }),
    ).toBe(false);

    expect(planTechDefaultsBlocking(true, false)).toBe(false);
    expect(planTechDefaultsBlocking(true, true)).toBe(false);
    expect(techDefaultsCollapsedByDefault('plain')).toBe(true);
    expect(techDefaultsCollapsedByDefault('balanced')).toBe(true);
    expect(techDefaultsCollapsedByDefault('technical')).toBe(false);
  });

  it('computes validation-safe recommended values for relay-ui delegation', () => {
    const spec: UiSpec = {
      title: 'Choose setup',
      intent: 'decide',
      components: [
        {
          type: 'choice',
          id: 'storage',
          label: 'Where to keep data',
          required: true,
          options: [
            { value: 'cloud', label: 'Cloud database' },
            { value: 'local', label: 'Local file', recommended: true },
          ],
        },
        {
          type: 'choice',
          id: 'extras',
          label: 'Extras',
          multiple: true,
          required: true,
          options: [
            { value: 'backup', label: 'Auto backup', recommended: true },
            { value: 'csv', label: 'CSV export' },
          ],
        },
        {
          type: 'input',
          id: 'note',
          label: 'Custom note',
          kind: 'text',
          required: true,
        },
      ],
    };
    const vals = delegateUiValues(spec, 'Use recommended default');
    expect(vals.storage).toBe('local');
    expect(vals.extras).toEqual(['backup']);
    expect(vals.note).toBe('Use recommended default');
    expect(validateUiAnswer(spec, vals).ok).toBe(true);

    // Regression 1: actions-only decision card (no id -> defaults to '__action', prefers primary submit)
    const actionsSpec: UiSpec = {
      title: 'Confirm direction',
      intent: 'decide',
      components: [
        {
          type: 'actions',
          buttons: [
            { label: 'Skip', value: 'skip', behavior: 'submit', style: 'ghost' },
            { label: 'Use simple default', value: 'simple', behavior: 'submit', style: 'primary' },
          ],
        },
      ],
    };
    const actionVals = delegateUiValues(actionsSpec, 'Use recommended default');
    expect(actionVals.__action).toBe('simple');
    expect(validateUiAnswer(actionsSpec, actionVals).ok).toBe(true);

    // Regression 2: required number input with min > 0 and max < 0 clamps defaults & fallback to [min, max]
    const numSpec: UiSpec = {
      title: 'Numeric bounds',
      intent: 'decide',
      components: [
        { type: 'input', id: 'port', label: 'Port', kind: 'number', required: true, min: 3000, max: 9000 },
        { type: 'input', id: 'offset', label: 'Offset', kind: 'number', required: true, min: -10, max: -2, default: '50' },
      ],
    };
    const numVals = delegateUiValues(numSpec, 'Use recommended default');
    expect(numVals.port).toBe('3000');
    expect(numVals.offset).toBe('-2');
    expect(validateUiAnswer(numSpec, numVals).ok).toBe(true);

    // Regression 3: optional-only input card still produces a non-empty answer accepted by validateUiAnswer()
    const optInputSpec: UiSpec = {
      title: 'Optional note',
      intent: 'decide',
      components: [{ type: 'input', id: 'extra', label: 'Extra preferences', kind: 'text', required: false }],
    };
    const optVals = delegateUiValues(optInputSpec, 'Use recommended default');
    expect(optVals.extra).toBe('Use recommended default');
    expect(validateUiAnswer(optInputSpec, optVals).ok).toBe(true);

    // Regression 4: invalid c.default on choice / select / comparison falls back to valid recommended/first option
    const invalidDefaultSpec: UiSpec = {
      title: 'Invalid defaults',
      intent: 'decide',
      components: [
        {
          type: 'choice',
          id: 'db',
          label: 'Database',
          required: true,
          default: 'nonexistent',
          options: [
            { value: 'pg', label: 'PostgreSQL' },
            { value: 'sqlite', label: 'SQLite', recommended: true },
          ],
        },
        {
          type: 'select',
          id: 'region',
          label: 'Region',
          required: true,
          default: 'mars',
          options: [{ value: 'us', label: 'US' }],
        },
        {
          type: 'comparison',
          id: 'plan',
          label: 'Plan',
          columns: ['Cost'],
          selectable: true,
          default: 'enterprise',
          options: [
            { value: 'free', title: 'Free', recommended: true, cells: ['$0'] },
            { value: 'pro', title: 'Pro', cells: ['$20'] },
          ],
        },
      ],
    };
    const fixedVals = delegateUiValues(invalidDefaultSpec, 'Use recommended default');
    expect(fixedVals.db).toBe('sqlite');
    expect(fixedVals.region).toBe('us');
    expect(fixedVals.plan).toBe('free');
    expect(validateUiAnswer(invalidDefaultSpec, fixedVals).ok).toBe(true);

    // Regression 5: label-only actions submit button (no `value`) falls back to `label`
    const labelOnlyActionsSpec: UiSpec = {
      title: 'Continue?',
      intent: 'decide',
      components: [
        {
          type: 'actions',
          buttons: [{ label: 'Proceed with defaults', behavior: 'submit', style: 'primary' }],
        },
      ],
    };
    const labelActionVals = delegateUiValues(labelOnlyActionsSpec, 'Use recommended default');
    expect(labelActionVals.__action).toBe('Proceed with defaults');
    expect(validateUiAnswer(labelOnlyActionsSpec, labelActionVals).ok).toBe(true);

    // Regression 6: optional multi-choice-only card (no default, no recommended) still passes validateUiAnswer()
    const optMultiSpec: UiSpec = {
      title: 'Optional extras',
      intent: 'decide',
      components: [
        {
          type: 'choice',
          id: 'extras',
          label: 'Extras',
          multiple: true,
          required: false,
          options: [
            { value: 'dark', label: 'Dark theme' },
            { value: 'export', label: 'Export PDF' },
          ],
        },
      ],
    };
    const optMultiVals = delegateUiValues(optMultiSpec, 'Use recommended default');
    expect(optMultiVals.extras).toEqual(['dark']);
    expect(validateUiAnswer(optMultiSpec, optMultiVals).ok).toBe(true);
  });

  it('builds localized plain-language explain and delegation prompts', () => {
    expect(buildPlainExplainPrompt('zh-TW', 'selection')).toContain('白話');
    expect(buildPlainExplainPrompt('en', 'selection')).toContain('plain everyday language');
    expect(buildPlainExplainPrompt('zh-TW', 'decision')).toContain('非技術白話');
    expect(buildPlainExplainPrompt('en', 'reply')).toContain('plain everyday language');
    expect(buildDelegateReplyMessage('zh-TW', 'discovery')).toContain('最簡單');
    expect(buildDelegateReplyMessage('en', 'ui', 'Local file')).toContain('Local file');
    expect(buildPlanQuestionExplainPrompt('zh-TW', '是否需要登入？')).toContain('是否需要登入？');
    expect(buildPlanQuestionExplainPrompt('en', 'Need sign-in?')).toContain('Need sign-in?');
  });

  it('injects communication depth guidance into briefings, discovery, planning, briefs, and reviews', () => {
    expect(communicationGuidance('plain')).toContain('PLAIN LANGUAGE FIRST');
    expect(communicationGuidance('plain')).toContain('Do NOT ask the user to choose pure implementation');
    expect(communicationGuidance('balanced')).toContain('BALANCED');
    expect(communicationGuidance('technical')).toContain('TECHNICAL');

    const conv = sampleConv();
    const briefingPlain = buildBriefing(conv, conv.agents[0]!, { kind: 'shared' }, { skills: [] }, [], {}, false, undefined, undefined, {
      techDepth: 'plain',
    });
    expect(briefingPlain).toContain('PLAIN LANGUAGE FIRST');

    const sidePlain = buildSideFollowUpBriefing(conv.agents[0]!, 'plain');
    expect(sidePlain).toContain('zero unexplained jargon');

    const discoveryCtx = taskContext({
      name: 'Demo',
      goal: 'Build a habit tracker',
      self: { id: 'c1', title: 'Clarify', role: 'discovery' },
      threads: [{ id: 'c1', title: 'Clarify', role: 'discovery' }],
      cards: [],
      techDepth: 'plain',
    });
    expect(discoveryCtx).toContain('do NOT ask the user to choose technical architecture');

    const openingZh = buildDiscoveryOpeningMessage({ name: 'Demo', goal: '做一個記帳工具', lang: 'zh-TW', techDepth: 'plain' });
    expect(openingZh).toContain('純技術架構或實作細節請先由你採用最簡單穩妥的預設做法');
    const openingTech = buildDiscoveryOpeningMessage({ name: 'Demo', goal: 'Build API', lang: 'en', techDepth: 'technical' });
    expect(openingTech).toContain('architecture trade-offs');

    const planPrompt = buildProjectPlanPrompt('Demo', 'Build a tracker', '', [], '', 6, 'plain');
    expect(planPrompt).toContain('"techDefaults"');
    expect(planPrompt).toContain('plain outcome-oriented language');

    const decided = decideProjectPlan({
      direction: 'Two clear steps.',
      assumptions: ['Single user'],
      techDefaults: ['Store data in local SQLite file so no server setup is needed'],
      openQuestions: ['Do you need export to Excel?'],
      threads: [{ title: 'Build page', purpose: 'Create the tracker view', message: 'Build the UI', dependsOn: [] }],
    });
    expect(decided.techDefaults).toEqual(['Store data in local SQLite file so no server setup is needed']);
    expect(decided.openQuestions).toEqual(['Do you need export to Excel?']);

    const briefPrompt = buildProjectBriefPrompt({
      name: 'Demo',
      goal: 'Build tracker',
      transcript: [{ from: 'user', text: 'Keep it simple' }],
      techDepth: 'plain',
    });
    expect(briefPrompt).toContain('Technical Defaults & Implementation Notes');

    const reviewPrompt = buildReviewPrompt(
      { history: '', recent: '<reply n="1" from="@Claude">Done</reply>', replies: [] },
      conv.agents,
      conv.settings,
      [],
      [],
      'plain',
    );
    expect(reviewPrompt).toContain('plain everyday language focused on user-visible impact');

    const askCtx = projectAskContext(
      {
        groupId: 'g1',
        name: 'Demo',
        goal: 'Build tracker',
        since: 1,
        cards: [],
        threads: [],
        messages: [],
        techDepth: 'plain',
      },
      {},
    );
    expect(buildProjectAskPrompt(askCtx, 'What database are we using?', [], undefined, undefined, 'plain')).toContain(
      'plain language first',
    );
    expect(buildProjectAskPrompt(askCtx, 'What database are we using?', [], undefined, undefined, 'balanced')).toContain(
      'Explanation depth (balanced)',
    );
    expect(buildProjectAskPrompt(askCtx, 'What database are we using?', [], undefined, undefined, 'technical')).toContain(
      'full technical details',
    );
  });

  it('parses RELAY_TECH_DEPTH config and persists techDepth across settings, conversations, and projects via HTTP API', async () => {
    expect(readConfig({}).config.techDepth).toBe('plain');
    expect(readConfig({ RELAY_TECH_DEPTH: 'balanced' }).config.techDepth).toBe('balanced');
    expect(readConfig({ RELAY_TECH_DEPTH: 'TECHNICAL' }).config.techDepth).toBe('technical');
    expect(readConfig({ RELAY_TECH_DEPTH: 'invalid' }).problems.length).toBeGreaterThan(0);

    const dir = mkdtempSync(join(tmpdir(), 'relay-comm-'));
    try {
      const db = openDatabase(':memory:');
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const providers = new ProviderService(settings);
      const orchestrator = new Orchestrator(store, hub, settings);
      const app = createApp({ auth: null, store, settings, hub, orchestrator, providers });
      const headers = {
        host: '127.0.0.1:8789',
        origin: 'http://127.0.0.1:8789',
        'content-type': 'application/json',
        'x-relay-lang': 'en',
      };
      const req = (path: string, method = 'GET', body?: unknown) =>
        app.request(`http://127.0.0.1:8789${path}`, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });

      // Global settings techDepth (defaults to 'plain')
      const s0 = (await (await req('/api/settings')).json()) as { techDepth: string };
      expect(s0.techDepth).toBe('plain');
      expect((await req('/api/settings', 'PUT', { techDepth: 'bogus' })).status).toBe(400);
      const s1 = (await (await req('/api/settings', 'PUT', { techDepth: 'balanced' })).json()) as { techDepth: string };
      expect(s1.techDepth).toBe('balanced');
      expect(settings.techDepth).toBe('balanced');

      // Project techDepth persistence + keptTechDepth survival on demote + clearing via null on re-promote
      const gRes = await req('/api/groups', 'POST', { name: 'DemoProj' });
      const group = (await gRes.json()) as { id: string };
      expect((await req(`/api/groups/${group.id}/task`, 'PUT', { task: true, goal: 'Build app', techDepth: 'bad' })).status).toBe(400);
      const p1 = (await (
        await req(`/api/groups/${group.id}/task`, 'PUT', { task: true, goal: 'Build app', techDepth: 'plain' })
      ).json()) as { task?: { techDepth?: string } };
      expect(p1.task?.techDepth).toBe('plain');
      const board1 = (await (await req(`/api/groups/${group.id}/task`)).json()) as { techDepth?: string };
      expect(board1.techDepth).toBe('plain');
      const demoted = (await (await req(`/api/groups/${group.id}/task`, 'PUT', { task: false })).json()) as {
        task?: unknown;
        keptTechDepth?: string;
      };
      expect(demoted.task).toBeUndefined();
      expect(demoted.keptTechDepth).toBe('plain');
      const repromotedCleared = (await (
        await req(`/api/groups/${group.id}/task`, 'PUT', { task: true, goal: 'Build app', techDepth: null })
      ).json()) as { task?: { techDepth?: string } };
      expect(repromotedCleared.task?.techDepth).toBeUndefined();

      // Conversation techDepth persistence
      const cRes = await req('/api/conversations', 'POST', {
        title: 'Plain chat',
        agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Helper' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: dir, techDepth: 'plain' },
      });
      expect(cRes.status).toBe(200);
      const created = (await cRes.json()) as Conversation;
      expect(created.settings.techDepth).toBe('plain');
      const reloaded = store.get(created.id);
      expect(reloaded?.settings.techDepth).toBe('plain');

      // PATCH conversation techDepth back to balanced
      const patchRes = await req(`/api/conversations/${created.id}`, 'PATCH', {
        settings: { ...created.settings, techDepth: 'technical' },
      });
      expect(patchRes.status).toBe(200);
      expect(store.get(created.id)?.settings.techDepth).toBe('technical');

      // Invalid delegated flag on ui-answer is rejected with 400
      const badUiRes = await req(`/api/conversations/${created.id}/messages/m1/ui-answer`, 'POST', {
        partId: 'p1',
        values: {},
        delegated: 'yes',
      });
      expect(badUiRes.status).toBe(400);

      // Valid delegated ui-answer records delegated UiPart.answer & passes delegated reply to Orchestrator.send
      const uiSpec: UiSpec = {
        title: 'Choose storage',
        intent: 'decide',
        components: [
          {
            type: 'choice',
            id: 'storage',
            label: 'Where to keep data',
            required: true,
            options: [
              { value: 'local', label: 'Keep on this computer', recommended: true },
              { value: 'cloud', label: 'Sync in cloud' },
            ],
          },
        ],
      };
      const uiMsg = {
        id: 'm-ui',
        author: { kind: 'agent' as const, agentId: 'a1' },
        createdAt: Date.now(),
        status: 'done' as const,
        asked: true,
        parts: [{ type: 'ui' as const, id: 'ui-1', spec: uiSpec, asks: true }],
      };
      const liveConv = store.get(created.id)!;
      liveConv.messages.push(uiMsg);
      liveConv.pause = { round: 1, mode: 'roundtable', askers: ['a1'], rest: [], participants: ['a1'], rounds: 1 };
      store.saveMessage(created.id, uiMsg, true);
      const sentCalls: Array<{ text: string; uiReply?: unknown }> = [];
      const origSend = orchestrator.send.bind(orchestrator);
      orchestrator.send = (async (_id, text, _att, _int, _fu, meta) => {
        sentCalls.push({ text, uiReply: meta?.uiReply });
        return { queued: false };
      }) as typeof orchestrator.send;
      try {
        const okUiRes = await req(`/api/conversations/${created.id}/messages/m-ui/ui-answer`, 'POST', {
          partId: 'ui-1',
          values: delegateUiValues(uiSpec, 'Use recommended default'),
          delegated: true,
        });
        expect(okUiRes.status).toBe(202);
        const body = (await okUiRes.json()) as { queued: boolean; summary: string };
        expect(body.summary).toContain('recommended defaults');
        expect(body.summary).toContain('Keep on this computer');
        const afterUi = store.get(created.id)!;
        const answeredMsg = afterUi.messages.find((m) => m.id === 'm-ui')!;
        const answeredPart = answeredMsg.parts.find((p) => p.type === 'ui' && p.id === 'ui-1');
        expect(answeredPart && answeredPart.type === 'ui' ? answeredPart.answer?.summary : '').toContain('Keep on this computer');
        expect(answeredPart && answeredPart.type === 'ui' ? answeredPart.answer?.summary : '').toContain('recommended defaults');
        expect(sentCalls).toHaveLength(1);
        expect(sentCalls[0]!.text).toContain('recommended defaults');
        expect(sentCalls[0]!.uiReply).toEqual({ messageId: 'm-ui', partId: 'ui-1', values: { storage: 'local' } });
      } finally {
        orchestrator.send = origSend;
      }

      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
