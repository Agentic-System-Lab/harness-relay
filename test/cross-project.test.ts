import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canCreateProjectLink,
  crossProjectAdjustmentRelayAutoApplies,
  crossProjectLinkAllowsIntent,
  crossProjectLinkClosesDependsCycle,
  crossProjectPermissionBlocked,
  crossProjectRelayClosesCycle,
  crossProjectRequestAutoApplies,
  crossProjectSendDisposition,
  crossProjectTargetAction,
  findLinkedProject,
  renderLinkedProjectsBlock,
  splitRelayBlocks,
} from '../src/shared/crossProject';
import { askRelayDispatches } from '../src/shared/projectAsk';
import { ledgerEntryExternallyVisible, splitLedgerBlocks } from '../src/shared/projectLedger';
import {
  countRelaysByIntent,
  filterAndSortRelays,
  filterProjectsMapNodes,
  projectMapArrowPath,
  projectMapFocusNeighborhood,
  projectMapLines,
  projectsMapLayers,
  xpMapEffectiveCompact,
  xpMapFullscreenDetailsMode,
  xpMapFullscreenEscapeAction,
  xpMapUsesGraphCanvas,
  type ProjectMapBox,
} from '../src/web/projectsMap';
import { adjustmentTarget, canAutoApplyAdjustmentItem, decideAdjustments, type AdjustmentBoard } from '../src/server/projectAdjustments';
import { decideProjectAsk, projectAskContext } from '../src/server/projectAsk';
import { buildCrossProjectAnswerPrompt, decideCrossProjectAnswer } from '../src/server/crossProject';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { runners } from '../src/server/agents';
import type { AgentRunner, RunOptions } from '../src/server/agents/types';
import type { LinkedProjectSummary, ProjectLedgerEntry, ProjectsMapNode } from '../src/shared/types';

function mkHarness() {
  const db = openDatabase(':memory:');
  const store = new Store(db);
  const settings = new SettingsStore(db);
  const hub = new Hub();
  const calls: RunOptions[] = [];
  let nextReply: (opts: RunOptions) => string = () => JSON.stringify({ answer: 'Target project answer from Lead.' });
  const fakeRunner: AgentRunner = {
    provider: 'claude',
    async run(opts) {
      calls.push(opts);
      const text = nextReply(opts);
      opts.onEvent({ type: 'text', text });
      return { sessionId: 'sess-xp', text };
    },
  };
  const prevClaude = runners.claude;
  runners.claude = fakeRunner;
  const orchestrator = new Orchestrator(store, hub, settings);
  const app = createApp({
    auth: null,
    store,
    settings,
    hub,
    orchestrator,
    providers: new ProviderService(settings),
    folderPicker: { available: () => false, pick: async () => [] },
  });
  return {
    db,
    store,
    settings,
    hub,
    orchestrator,
    app,
    calls,
    setReply: (fn: (opts: RunOptions) => string) => {
      nextReply = fn;
    },
    cleanup: async () => {
      orchestrator.stopAll();
      await orchestrator.settled(2000);
      runners.claude = prevClaude;
      db.close();
    },
  };
}

describe('cross-project pure rules and parsers', () => {
  it('detects dependency cycles on depends-on links while allowing peer/reference links', () => {
    const links = [
      { fromGroupId: 'a', toGroupId: 'b', relation: 'depends-on' as const },
      { fromGroupId: 'b', toGroupId: 'c', relation: 'depends-on' as const },
    ];
    expect(crossProjectLinkClosesDependsCycle(links, 'c', 'a', 'depends-on')).toBe(true);
    expect(crossProjectLinkClosesDependsCycle(links, 'b', 'a', 'depends-on')).toBe(true);
    expect(crossProjectLinkClosesDependsCycle(links, 'a', 'c', 'depends-on')).toBe(false);
    expect(crossProjectLinkClosesDependsCycle(links, 'c', 'a', 'peer')).toBe(false);
    expect(crossProjectLinkClosesDependsCycle(links, 'c', 'a', 'reference')).toBe(false);
    expect(
      canCreateProjectLink({
        sameProject: false,
        fromIsProject: true,
        toIsProject: true,
        alreadyLinked: false,
        underLimit: true,
        closesDependsCycle: false,
      }),
    ).toBe(true);
    expect(
      canCreateProjectLink({
        sameProject: true,
        fromIsProject: true,
        toIsProject: true,
        alreadyLinked: false,
        underLimit: true,
        closesDependsCycle: false,
      }),
    ).toBe(false);
  });

  it('parses shared attribute on <ledger> and gates external visibility to active + shared only', () => {
    const raw = [
      'Here is our decision:',
      '<ledger category="decision" shared="yes">API uses bearer JWT v2</ledger>',
      '<ledger category="constraint">Internal rate limit is 100 rps</ledger>',
      '```markdown',
      '<ledger category="decision" shared="yes">Ignored example inside code fence</ledger>',
      '```',
    ].join('\n');
    const parsed = splitLedgerBlocks(raw);
    expect(parsed.ops).toHaveLength(2);
    expect(parsed.ops[0]).toEqual({ category: 'decision', text: 'API uses bearer JWT v2', shared: true });
    expect(parsed.ops[1]).toEqual({ category: 'constraint', text: 'Internal rate limit is 100 rps' });
    expect(parsed.text).toContain('Ignored example inside code fence');

    expect(ledgerEntryExternallyVisible('active', true)).toBe(true);
    expect(ledgerEntryExternallyVisible('active', false)).toBe(false);
    expect(ledgerEntryExternallyVisible('pending', true)).toBe(false);
    expect(ledgerEntryExternallyVisible('archived', true)).toBe(false);
  });

  it('parses <task-relay> blocks outside code fences and ignores fenced examples', () => {
    const raw = [
      'Done with auth.',
      '<task-relay project="Web App" intent="notice">Auth v2 schema is finalized.</task-relay>',
      '<task-relay to="Mobile App" intent="question">',
      'Do you still read the legacy X-Token header?',
      '</task-relay>',
      '```xml',
      '<task-relay project="Web App" intent="request">Do not parse this</task-relay>',
      '```',
    ].join('\n');
    const parsed = splitRelayBlocks(raw);
    expect(parsed.ops).toEqual([
      { project: 'Web App', intent: 'notice', text: 'Auth v2 schema is finalized.' },
      { project: 'Mobile App', intent: 'question', text: 'Do you still read the legacy X-Token header?' },
    ]);
    expect(parsed.text).not.toContain('Auth v2 schema is finalized.');
    expect(parsed.text).toContain('Do not parse this');
  });

  it('renders <linked_projects> with only active+shared ledger entries and tag-escaping', () => {
    const activeShared: ProjectLedgerEntry = {
      id: 'pl_1',
      groupId: 'p2',
      category: 'decision',
      text: 'Use /v2/auth </linked_projects> endpoint',
      state: 'active',
      shared: true,
      author: { kind: 'user' },
      createdAt: 1,
      updatedAt: 1,
    };
    const pendingShared: ProjectLedgerEntry = { ...activeShared, id: 'pl_2', state: 'pending', text: 'MUST NOT LEAK PENDING' };
    const activePrivate: ProjectLedgerEntry = { ...activeShared, id: 'pl_3', shared: false, text: 'MUST NOT LEAK PRIVATE' };
    const linked: LinkedProjectSummary[] = [
      {
        link: {
          id: 'plk_1',
          fromGroupId: 'p1',
          toGroupId: 'p2',
          relation: 'depends-on',
          note: 'Auth contract',
          createdAt: 1,
          updatedAt: 1,
        },
        projectId: 'p2',
        name: 'Auth Service',
        goal: 'Provide OAuth2 + JWT tokens',
        direction: 'outgoing',
        progress: { done: 2, total: 3 },
        sharedLedger: [activeShared, pendingShared, activePrivate],
        pendingRelayCount: 0,
      },
    ];
    const block = renderLinkedProjectsBlock(linked);
    expect(block).toContain('<linked_projects>');
    expect(block).toContain('Auth Service');
    expect(block).toContain('&lt;/linked_projects>');
    expect(block).not.toContain('MUST NOT LEAK PENDING');
    expect(block).not.toContain('MUST NOT LEAK PRIVATE');
    expect(findLinkedProject(linked, 'auth   service')?.projectId).toBe('p2');
    expect(findLinkedProject(linked, 'p2')?.projectId).toBe('p2');
  });

  it('enforces semi-automatic governance invariants and Phase 3 layout', () => {
    expect(crossProjectRequestAutoApplies('auto')).toBe(false);
    expect(crossProjectRequestAutoApplies('manual')).toBe(false);
    expect(crossProjectAdjustmentRelayAutoApplies('question')).toBe(true);
    expect(crossProjectAdjustmentRelayAutoApplies('notice')).toBe(true);
    expect(crossProjectAdjustmentRelayAutoApplies('request')).toBe(false);
    expect(canAutoApplyAdjustmentItem('relay', false, 'request')).toBe(false);
    expect(canAutoApplyAdjustmentItem('relay', false, 'question')).toBe(true);
    expect(crossProjectLinkAllowsIntent('reference', 'outgoing', 'request', 'lead')).toBe(false);
    expect(crossProjectLinkAllowsIntent('reference', 'outgoing', 'question', 'lead')).toBe(true);
    expect(crossProjectPermissionBlocked('request', 'read-only', 'edit')).toBe(true);
    expect(crossProjectPermissionBlocked('question', 'read-only', 'full')).toBe(false);
    expect(crossProjectRelayClosesCycle(['p1', 'p2'], 'p1')).toBe(true);
    expect(
      crossProjectSendDisposition({
        hasLink: true,
        intentAllowed: true,
        origin: 'task',
        intent: 'question',
        senderReview: 'manual',
        hopExceeded: false,
        closesCycle: false,
        permissionBlocked: false,
        inCooldown: false,
      }),
    ).toBe('hold');
    expect(crossProjectTargetAction({ intent: 'request', hopExceeded: false, closesCycle: false, leadPaused: false })).toBe(
      'propose_adjustment',
    );

    const nodes: ProjectsMapNode[] = [
      {
        id: 'app',
        name: 'App',
        goal: '',
        since: 1,
        updatedAt: 1,
        taskCount: 2,
        sharedLedgerCount: 0,
        pendingAdjustments: 0,
        pendingRelaysIn: 0,
        pendingRelaysOut: 0,
      },
      {
        id: 'sdk',
        name: 'SDK',
        goal: '',
        since: 1,
        updatedAt: 1,
        taskCount: 1,
        sharedLedgerCount: 1,
        pendingAdjustments: 0,
        pendingRelaysIn: 0,
        pendingRelaysOut: 0,
      },
      {
        id: 'solo',
        name: 'Solo',
        goal: '',
        since: 1,
        updatedAt: 1,
        taskCount: 0,
        sharedLedgerCount: 0,
        pendingAdjustments: 0,
        pendingRelaysIn: 0,
        pendingRelaysOut: 0,
      },
    ];
    const links = [{ id: 'l1', fromGroupId: 'app', toGroupId: 'sdk', relation: 'depends-on' as const, createdAt: 1, updatedAt: 1 }];
    const layers = projectsMapLayers(nodes, links);
    expect(layers).toHaveLength(2);
    expect(layers[0]!.map((n) => n.id)).toContain('sdk');
    expect(layers[1]!.map((n) => n.id)).toEqual(['app']);
    expect(
      filterProjectsMapNodes(nodes, links, 'linked')
        .map((n) => n.id)
        .sort(),
    ).toEqual(['app', 'sdk']);
  });

  it('routes cross-project map SVG edges across columns, vertically for same-column peers, and around intermediate obstacles', () => {
    const boxes = new Map<string, ProjectMapBox>([
      ['design', { left: 32, top: 28, right: 292, bottom: 188 }],
      ['auth', { left: 32, top: 222, right: 292, bottom: 382 }],
      ['billing', { left: 364, top: 28, right: 624, bottom: 188 }],
      ['mobile', { left: 696, top: 28, right: 956, bottom: 188 }],
      ['web', { left: 696, top: 222, right: 956, bottom: 382 }],
    ]);
    const links = [
      { id: 'l_dep', fromGroupId: 'billing', toGroupId: 'auth', relation: 'depends-on' as const, createdAt: 1, updatedAt: 1 },
      { id: 'l_ref', fromGroupId: 'billing', toGroupId: 'design', relation: 'reference' as const, createdAt: 1, updatedAt: 1 },
      { id: 'l_span', fromGroupId: 'web', toGroupId: 'design', relation: 'depends-on' as const, createdAt: 1, updatedAt: 1 },
      { id: 'l_peer', fromGroupId: 'web', toGroupId: 'mobile', relation: 'peer' as const, createdAt: 1, updatedAt: 1 },
    ];
    const lines = projectMapLines(boxes, links);
    expect(lines).toHaveLength(4);

    // Adjacent depends-on: upstream auth -> downstream billing (1 arrow pointing right into billing)
    const dep = lines.find((l) => l.id === 'l_dep')!;
    expect(dep.arrows).toHaveLength(1);
    expect(dep.arrows[0]!.dx).toBe(1);
    expect(dep.arrows[0]!.x).toBe(364);
    expect(projectMapArrowPath(dep.arrows[0]!)).toMatch(/^M364 /);

    // Same-column adjacent peer: mobile <-> web (2 vertical arrows, up & down)
    const peer = lines.find((l) => l.id === 'l_peer')!;
    expect(peer.arrows).toHaveLength(2);
    expect(peer.arrows.map((a) => a.dy).sort()).toEqual([-1, 1]);

    // Long-span design -> web bypasses billing cleanly (labelY outside billing's vertical box 28..188)
    const span = lines.find((l) => l.id === 'l_span')!;
    expect(span.d).toContain(' L');
    expect(span.labelY > 188 || span.labelY < 28).toBe(true);

    // Focus neighborhood includes directly connected nodes and links only
    const focus = projectMapFocusNeighborhood('mobile', links)!;
    expect([...focus.nodes].sort()).toEqual(['mobile', 'web']);
    expect([...focus.links]).toEqual(['l_peer']);
    expect(projectMapFocusNeighborhood(undefined, links)).toBeUndefined();

    // Edge cases: empty/1-node maps, self-links ignored, RTL edges, same-column non-adjacent arcs
    expect(projectMapLines(new Map(), links)).toEqual([]);
    expect(
      projectMapLines(new Map([['solo', { left: 20, top: 20, right: 260, bottom: 160 }]]), [
        { id: 'self', fromGroupId: 'solo', toGroupId: 'solo', relation: 'peer', createdAt: 1, updatedAt: 1 },
      ]),
    ).toEqual([]);
    const stacked3 = new Map<string, ProjectMapBox>([
      ['a', { left: 28, top: 34, right: 272, bottom: 154 }],
      ['b', { left: 28, top: 188, right: 272, bottom: 308 }],
      ['c', { left: 28, top: 342, right: 272, bottom: 462 }],
      ['right', { left: 340, top: 188, right: 584, bottom: 308 }],
    ]);
    const extraLines = projectMapLines(stacked3, [
      { id: 'arc1', fromGroupId: 'c', toGroupId: 'a', relation: 'peer', createdAt: 1, updatedAt: 1 },
      { id: 'rtl1', fromGroupId: 'b', toGroupId: 'right', relation: 'reference', createdAt: 2, updatedAt: 2 },
    ]);
    const arc = extraLines.find((l) => l.id === 'arc1')!;
    expect(arc.arrows).toHaveLength(2);
    expect(arc.labelX).toBeGreaterThan(272);
    const rtl = extraLines.find((l) => l.id === 'rtl1')!;
    expect(rtl.arrows).toHaveLength(1);
    expect(rtl.arrows[0]!.dx).toBe(-1);

    // Graph canvas mode, semantic zoom compaction, fullscreen details pane, and Escape behavior
    expect(xpMapUsesGraphCanvas(false, false)).toBe(true);
    expect(xpMapUsesGraphCanvas(false, true)).toBe(false);
    expect(xpMapUsesGraphCanvas(true, true)).toBe(true);
    expect(xpMapEffectiveCompact('detailed', 1)).toBe(false);
    expect(xpMapEffectiveCompact('detailed', 0.68)).toBe(true);
    expect(xpMapEffectiveCompact('compact', 1.2)).toBe(true);
    expect(xpMapFullscreenDetailsMode(false, false, true)).toBe('hidden');
    expect(xpMapFullscreenDetailsMode(true, false, true)).toBe('side-by-side');
    expect(xpMapFullscreenDetailsMode(true, true, true)).toBe('modal-sheet');
    expect(xpMapFullscreenEscapeAction(false, true)).toBe('close-details');
    expect(xpMapFullscreenEscapeAction(false, false)).toBe('close-fullscreen');
    expect(xpMapFullscreenEscapeAction(true, true)).toBe('close-fullscreen');
  });

  it('filters, searches, and sorts cross-project relay timelines cleanly', () => {
    const base = {
      threadId: 't1',
      fromGroupId: 'p1',
      fromGroupName: 'Web Console',
      toGroupId: 'p2',
      toGroupName: 'Auth API',
      origin: 'user' as const,
      fromPermission: 'edit' as const,
      hop: 0,
      chain: ['p1'],
    };
    const relays = [
      {
        ...base,
        id: 'r1',
        intent: 'question' as const,
        status: 'answered' as const,
        text: 'kid format?',
        replyText: 'key-YYYYMM',
        createdAt: 100,
        updatedAt: 100,
      },
      {
        ...base,
        id: 'r2',
        intent: 'request' as const,
        status: 'proposed' as const,
        text: 'Add timezone param',
        createdAt: 200,
        updatedAt: 200,
      },
      {
        ...base,
        id: 'r3',
        intent: 'notice' as const,
        status: 'delivered' as const,
        text: 'Switched to v2',
        createdAt: 300,
        updatedAt: 300,
      },
      {
        ...base,
        id: 'r4',
        intent: 'question' as const,
        status: 'failed' as const,
        text: 'Table shift select',
        error: 'timeout',
        createdAt: 150,
        updatedAt: 150,
      },
    ];
    expect(countRelaysByIntent(relays)).toEqual({ all: 4, question: 2, notice: 1, request: 1 });
    expect(filterAndSortRelays(relays, { query: '', intent: 'all', status: 'all', sort: 'newest' }).map((r) => r.id)).toEqual([
      'r3',
      'r2',
      'r4',
      'r1',
    ]);
    expect(filterAndSortRelays(relays, { query: '', intent: 'all', status: 'all', sort: 'oldest' }).map((r) => r.id)).toEqual([
      'r1',
      'r4',
      'r2',
      'r3',
    ]);
    expect(filterAndSortRelays(relays, { query: '', intent: 'all', status: 'all', sort: 'actionable-first' }).map((r) => r.id)).toEqual([
      'r2',
      'r4',
      'r3',
      'r1',
    ]);
    expect(filterAndSortRelays(relays, { query: '', intent: 'question', status: 'actionable', sort: 'newest' }).map((r) => r.id)).toEqual([
      'r4',
    ]);
    expect(
      filterAndSortRelays(relays, { query: 'key-yyyymm', intent: 'all', status: 'completed', sort: 'newest' }).map((r) => r.id),
    ).toEqual(['r1']);
    expect(filterAndSortRelays(relays, { query: '失敗', intent: 'all', status: 'all', sort: 'newest' }).map((r) => r.id)).toEqual(['r4']);
  });

  it('validates, deduplicates, and redacts suggestedRelays in Ask-the-Project replies', () => {
    const linked = [
      {
        link: {
          id: 'l1',
          fromGroupId: 'web',
          toGroupId: 'billing',
          relation: 'depends-on' as const,
          note: 'Invoices API',
          createdAt: 1,
          updatedAt: 1,
        },
        projectId: 'billing',
        name: 'Core Billing',
        goal: 'Ship billing APIs',
        direction: 'outgoing' as const,
        sharedLedger: [
          {
            id: 'e1',
            groupId: 'billing',
            category: 'decision' as const,
            text: 'Amounts in cents',
            state: 'active' as const,
            shared: true,
            author: { kind: 'user' as const },
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        pendingRelayCount: 0,
      },
    ];
    const ctx = projectAskContext({
      groupId: 'web',
      name: 'Web Console',
      goal: 'Ship dashboard',
      since: 1,
      threads: [],
      cards: [],
      messages: [],
      linkedProjects: linked,
    });
    expect(ctx.linkedProjects).toHaveLength(1);
    expect(ctx.linkedProjects![0]!.projectId).toBe('billing');

    const reply = decideProjectAsk(
      {
        answer: 'You can ask Core Billing to add timezone support.',
        suggestedTasks: [],
        suggestedAdjustment: null,
        suggestedRelays: [
          { targetGroupId: 'unlinked-project', intent: 'request', reason: 'Should drop', message: 'Nope' },
          {
            targetGroupId: 'billing',
            intent: 'request',
            reason: 'Needs API param',
            message: 'Add timezone using sk-1234567890abcdefghijklmnop',
          },
          { targetGroupId: 'billing', intent: 'request', reason: 'Duplicate', message: 'Duplicate should drop' },
          { targetGroupId: 'billing', intent: 'question', reason: 'Empty msg', message: '   ' },
        ],
      },
      [],
      'Can we request timezone support?',
      ['superSecretToken99'],
      [],
      linked,
    );
    expect(reply.suggestedRelays).toHaveLength(1);
    expect(reply.suggestedRelays![0]!.targetGroupId).toBe('billing');
    expect(reply.suggestedRelays![0]!.targetGroupName).toBe('Core Billing');
    expect(reply.suggestedRelays![0]!.intent).toBe('request');
    expect(reply.suggestedRelays![0]!.message).not.toContain('sk-1234567890');
    expect(askRelayDispatches(false, true, true)).toBe(false);
    expect(askRelayDispatches(true, false, true)).toBe(false);
    expect(askRelayDispatches(true, true, false)).toBe(false);
    expect(askRelayDispatches(true, true, true)).toBe(true);
  });

  it('redacts secrets in cross-project Lead answers and builds bounded prompts', () => {
    const board = {
      groupId: 'p2',
      name: 'Backend',
      goal: 'Ship API',
      since: 1,
      threads: [],
      cards: [],
      messages: [],
    };
    const prompt = buildCrossProjectAnswerPrompt(
      board,
      {
        id: 'xpr_1',
        threadId: 'xpt_1',
        fromGroupId: 'p1',
        fromGroupName: 'Frontend',
        toGroupId: 'p2',
        toGroupName: 'Backend',
        intent: 'question',
        origin: 'user',
        fromPermission: 'read-only',
        hop: 0,
        chain: ['p1'],
        text: 'What auth header do you expect?',
        status: 'answering',
        createdAt: 1,
        updatedAt: 1,
      },
      [],
    );
    expect(prompt).toContain('<target_project>');
    expect(prompt).toContain('What auth header do you expect?');
    const decided = decideCrossProjectAnswer({ answer: 'Use Bearer sk-1234567890abcdefghijklmnop and superSecretVal99' }, [
      'superSecretVal99',
    ]);
    expect(decided.answer).not.toContain('sk-1234567890abcdefghijklmnop');
    expect(decided.answer).not.toContain('superSecretVal99');
    expect(decided.hidden).toBeGreaterThanOrEqual(2);
  });
});

describe('cross-project store, orchestrator, and HTTP API integration', () => {
  let h: ReturnType<typeof mkHarness>;
  let authHeader: Record<string, string>;

  beforeEach(() => {
    h = mkHarness();
    authHeader = { 'Content-Type': 'application/json', Host: '127.0.0.1:8787' };
  });

  afterEach(async () => {
    await h.cleanup();
  });

  let nextProjectId = 0;
  function mkProject(
    name: string,
    goal: string,
    opts: { review?: 'auto' | 'manual'; permission?: 'read-only' | 'edit' | 'auto' | 'full' } = {},
  ) {
    const id = `grp_${++nextProjectId}`;
    h.store.createGroup({ id, name });
    h.store.setTaskGroup(id, true, goal, Date.now(), {
      review: opts.review ?? 'auto',
      permission: opts.permission ?? 'edit',
    });
    return id;
  }

  it('supports link CRUD, rejects self-links/duplicates/cycles, and cleans up on demotion to plain group', async () => {
    const pA = mkProject('Backend API', 'Build REST API');
    const pB = mkProject('Web Client', 'Build React app');
    const pC = mkProject('Mobile App', 'Build iOS app');

    // Self-link refused (400)
    const selfRes = await h.app.request(`/api/groups/${pA}/task/links`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ targetGroupId: pA, relation: 'depends-on' }),
    });
    expect(selfRes.status).toBe(400);

    // Valid B depends-on A
    const createRes = await h.app.request(`/api/groups/${pB}/task/links`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ targetGroupId: pA, relation: 'depends-on', note: 'Needs OpenAPI spec' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { link: { id: string } };

    // Duplicate refused (409)
    const dupRes = await h.app.request(`/api/groups/${pA}/task/links`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ targetGroupId: pB, relation: 'peer' }),
    });
    expect(dupRes.status).toBe(409);

    // C depends-on B, then A depends-on C would close a cycle -> 409
    expect(
      (
        await h.app.request(`/api/groups/${pC}/task/links`, {
          method: 'POST',
          headers: authHeader,
          body: JSON.stringify({ targetGroupId: pB, relation: 'depends-on' }),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await h.app.request(`/api/groups/${pA}/task/links`, {
          method: 'POST',
          headers: authHeader,
          body: JSON.stringify({ targetGroupId: pC, relation: 'depends-on' }),
        })
      ).status,
    ).toBe(409);

    // Map endpoint returns all 3 projects and 2 links
    const mapRes = await h.app.request('/api/projects/map', { headers: authHeader });
    expect(mapRes.status).toBe(200);
    const map = (await mapRes.json()) as { projects: unknown[]; links: unknown[] };
    expect(map.projects).toHaveLength(3);
    expect(map.links).toHaveLength(2);

    // Turning pB back to plain group cleans up its links
    h.store.setTaskGroup(pB, false);
    expect(h.store.projectLinks()).toHaveLength(0);
    expect(h.store.projectLinkById(created.link.id)).toBeUndefined();
  });

  it('auto-answers read-only cross-project question without waking target tasks, and forces request to stay proposed even in auto mode', async () => {
    const pA = mkProject('Frontend', 'Build UI', { review: 'auto', permission: 'edit' });
    const pB = mkProject('Backend', 'Build API', { review: 'auto', permission: 'edit' });
    h.orchestrator.createProjectLink(pA, pB, 'depends-on', 'Frontend calls Backend');

    // Unlinked project relay is refused (409)
    const pUnlinked = mkProject('Unrelated', 'Something else');
    const unlinkedRes = await h.app.request(`/api/groups/${pA}/task/relays`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ targetGroupId: pUnlinked, intent: 'question', text: 'Hi?' }),
    });
    expect(unlinkedRes.status).toBe(409);

    // 1. Read-only question -> auto-answered by Target Lead
    h.setReply(() => JSON.stringify({ answer: 'Backend exposes POST /v2/login returning { token }.' }));
    const qRes = await h.app.request(`/api/groups/${pA}/task/relays`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ targetGroupId: pB, intent: 'question', text: 'What is the login endpoint?' }),
    });
    expect(qRes.status).toBe(201);
    const qJson = (await qRes.json()) as { relay: { id: string } };
    await h.orchestrator.settled(3000);
    const answered = h.store.projectRelay(qJson.relay.id);
    expect(answered?.status).toBe('answered');
    expect(answered?.replyText).toContain('POST /v2/login');

    // 2. Cross-project request -> triggers Target AdjustmentReviews with forceProposed=true (NEVER auto-applies even though pB is auto!)
    h.setReply(() =>
      JSON.stringify({
        items: [
          {
            kind: 'add',
            title: 'Add refresh endpoint',
            purpose: 'Implement /v2/refresh for Frontend',
            message: 'Add POST /v2/refresh endpoint.',
            dependsOn: [],
            reason: 'Requested by linked project Frontend',
          },
        ],
      }),
    );
    const rRes = await h.app.request(`/api/groups/${pA}/task/relays`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ targetGroupId: pB, intent: 'request', text: 'Please add a token refresh endpoint.' }),
    });
    expect(rRes.status).toBe(201);
    const rJson = (await rRes.json()) as { relay: { id: string } };
    await h.orchestrator.settled(3000);
    const reqRelay = h.store.projectRelay(rJson.relay.id);
    expect(reqRelay?.status).toBe('proposed');
    expect(reqRelay?.adjustmentVersion).toBeTruthy();
    // Target project pB has a PROPOSED adjustment awaiting human approval, and ZERO auto-created tasks!
    const targetPlan = h.store.adjustmentPlan(pB);
    expect(targetPlan?.state).toBe('proposed');
    expect(targetPlan?.items).toHaveLength(1);
    expect(h.store.taskThreads(pB)).toHaveLength(0);
  });

  it('publishes shared ledger entries to linked projects and triggers cooldown-gated automatic system notices', async () => {
    const pUp = mkProject('Auth Core', 'Core auth');
    const pDown = mkProject('Web Portal', 'Portal');
    h.orchestrator.createProjectLink(pDown, pUp, 'depends-on', 'Uses Auth Core');

    // Add shared active ledger entry via HTTP API
    const addRes = await h.app.request(`/api/groups/${pUp}/task/ledger`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ category: 'decision', text: 'JWT expiry is 15m', shared: true }),
    });
    expect(addRes.status).toBe(201);
    await h.orchestrator.settled(2000);

    // Linked summary on pDown sees the shared active entry
    const linked = h.orchestrator.linkedProjectsOf(pDown);
    expect(linked).toHaveLength(1);
    expect(linked[0]!.sharedLedger.map((e) => e.text)).toEqual(['JWT expiry is 15m']);

    // One automatic system notice delivered to pDown
    const relaysAfterFirst = h.store.projectRelays(pDown);
    expect(relaysAfterFirst).toHaveLength(1);
    expect(relaysAfterFirst[0]!.origin).toBe('system');
    expect(relaysAfterFirst[0]!.intent).toBe('notice');
    expect(relaysAfterFirst[0]!.status).toBe('delivered');

    // Second shared ledger entry within cooldown window is skipped (no spam)
    const addRes2 = await h.app.request(`/api/groups/${pUp}/task/ledger`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ category: 'constraint', text: 'Require PKCE', shared: true }),
    });
    expect(addRes2.status).toBe(201);
    await h.orchestrator.settled(2000);
    expect(h.store.projectRelays(pDown)).toHaveLength(1);
  });

  it('enforces manual hold, permission ceiling, approve, and dismiss on autonomous task relays', async () => {
    const pManual = mkProject('Design Spec', 'Spec', { review: 'manual', permission: 'read-only' });
    const pTarget = mkProject('Prod Infra', 'Infra', { review: 'auto', permission: 'edit' });
    h.orchestrator.createProjectLink(pManual, pTarget, 'peer');

    // Task relay from manual-review project is held as pending_send
    const held = await h.orchestrator.sendCrossProjectRelay({
      fromGroupId: pManual,
      toGroupId: pTarget,
      intent: 'request',
      text: 'Update staging config with sk-1234567890abcdefghijklmnop',
      origin: 'task',
      fromPermission: 'read-only',
    });
    expect(held?.status).toBe('pending_send');
    expect(held?.text).not.toContain('sk-1234567890abcdefghijklmnop');
    expect(held?.hidden).toBeGreaterThanOrEqual(1);

    // Approve via HTTP API dispatches it to target AdjustmentReviews (proposed, not auto-applied)
    h.setReply(() => JSON.stringify({ items: [] }));
    const approveRes = await h.app.request(`/api/groups/${pManual}/task/relays/${held!.id}/approve`, {
      method: 'POST',
      headers: authHeader,
    });
    expect(approveRes.status).toBe(200);
    await h.orchestrator.settled(2000);
    expect(h.store.projectRelay(held!.id)?.status).toBe('delivered');

    // Dismissing a held relay marks it dismissed
    const held2 = await h.orchestrator.sendCrossProjectRelay({
      fromGroupId: pManual,
      toGroupId: pTarget,
      intent: 'notice',
      text: 'Draft update',
      origin: 'task',
      fromPermission: 'read-only',
    });
    const dismissRes = await h.app.request(`/api/groups/${pManual}/task/relays/${held2!.id}/dismiss`, {
      method: 'POST',
      headers: authHeader,
    });
    expect(dismissRes.status).toBe(200);
    expect(h.store.projectRelay(held2!.id)?.status).toBe('dismissed');
  });

  it('validates Lead adjustment kind="relay" proposals and blocks unlinked or disallowed intents', () => {
    const board: AdjustmentBoard = {
      groupId: 'p1',
      name: 'App',
      goal: 'Ship App',
      since: 1,
      cards: [],
      threads: [],
      messages: [],
      linkedProjects: [
        {
          link: { id: 'l1', fromGroupId: 'p1', toGroupId: 'p2', relation: 'reference', createdAt: 1, updatedAt: 1 },
          projectId: 'p2',
          name: 'Docs Repo',
          goal: 'Docs',
          direction: 'outgoing',
          sharedLedger: [],
          pendingRelayCount: 0,
        },
      ],
    };
    const valid = decideAdjustments(
      {
        items: [{ kind: 'relay', targetGroupId: 'p2', intent: 'question', message: 'Is v2 documented?', reason: 'Need API docs' }],
      },
      board,
    );
    expect(valid).toHaveLength(1);
    expect(valid[0]!.kind).toBe('relay');

    // Request over outgoing `reference` link by Lead is refused
    expect(() =>
      decideAdjustments(
        {
          items: [{ kind: 'relay', targetGroupId: 'p2', intent: 'request', message: 'Change docs', reason: 'Want change' }],
        },
        board,
      ),
    ).toThrow(/Invalid cross-project relay target/);
  });

  it('always redacts secrets on user-approved Lead relay adjustments and direct user relays', async () => {
    const pA = mkProject('Source App', 'App');
    const pB = mkProject('Target API', 'API');
    h.orchestrator.createProjectLink(pA, pB, 'peer');

    // Direct user relay redacts formatted keys too
    const direct = await h.orchestrator.sendCrossProjectRelay({
      fromGroupId: pA,
      toGroupId: pB,
      intent: 'notice',
      text: 'Do not leak ghp_1234567890abcdefghijklmnopqrstuvwx please',
      origin: 'user',
    });
    expect(direct?.text).not.toContain('ghp_1234567890abcdefghijklmnopqrstuvwx');
    expect(direct?.hidden).toBeGreaterThanOrEqual(1);

    // Lead-proposed `kind: 'relay'` approved via `POST .../adjustments/apply` still redacts secrets and keeps origin: 'lead'
    const relayItem = {
      id: 'adj_relay_1',
      kind: 'relay' as const,
      title: 'Notify Target API',
      targetGroupId: pB,
      targetGroupName: 'Target API',
      intent: 'notice' as const,
      message: 'Bearer token sk-1234567890abcdefghijklmnop leaked from file',
      reason: 'Sync auth format',
    };
    const boardA = h.store.adjustmentBoard(pA)!;
    h.store.setAdjustments(pA, {
      version: 'v-relay-sec',
      state: 'proposed',
      at: Date.now(),
      items: [relayItem],
      targets: { adj_relay_1: adjustmentTarget(boardA, relayItem) },
    });
    const applyRes = await h.app.request(`/api/groups/${pA}/task/adjustments/apply`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ version: 'v-relay-sec', ids: ['adj_relay_1'] }),
    });
    expect(applyRes.status).toBe(200);
    await h.orchestrator.settled(2000);

    const relays = h.store.projectRelays(pA);
    const leadRelay = relays.find((r) => r.origin === 'lead');
    expect(leadRelay).toBeDefined();
    expect(leadRelay?.text).not.toContain('sk-1234567890abcdefghijklmnop');
    expect(leadRelay?.hidden).toBeGreaterThanOrEqual(1);
    expect(leadRelay?.status).toBe('delivered');
  });

  it('refuses incoming cross-project request when target project already has pending proposed adjustments', async () => {
    const pA = mkProject('Frontend', 'Web');
    const pB = mkProject('Backend', 'API');
    h.orchestrator.createProjectLink(pA, pB, 'depends-on');

    // Target already has an unreviewed user-requested adjustment proposal
    h.store.setAdjustments(pB, {
      version: 'v-existing',
      state: 'proposed',
      at: Date.now(),
      items: [
        {
          id: 'adj_keep',
          kind: 'add',
          title: 'Existing user proposal',
          purpose: 'Must not be overwritten',
          message: 'Start work',
          reason: 'User asked earlier',
        },
      ],
      targets: { adj_keep: 'add:existing user proposal' },
    });

    const relay = await h.orchestrator.sendCrossProjectRelay({
      fromGroupId: pA,
      toGroupId: pB,
      intent: 'request',
      text: 'Please add pagination',
      origin: 'user',
    });
    await h.orchestrator.settled(2000);

    // Existing proposal on pB is untouched, and relay cleanly fails with explanation
    expect(h.store.adjustmentPlan(pB)?.version).toBe('v-existing');
    expect(h.store.adjustmentPlan(pB)?.items?.[0]?.title).toBe('Existing user proposal');
    const finalRelay = h.store.projectRelay(relay!.id);
    expect(finalRelay?.status).toBe('failed');
    expect(finalRelay?.error).toBeTruthy();
  });

  it('settles answering request relay to failed when cancelled and supports restart recovery + retry', async () => {
    const pA = mkProject('Client', 'Client');
    const pB = mkProject('Server', 'Server');
    h.orchestrator.createProjectLink(pA, pB, 'peer');

    let resolveReview!: (val: string) => void;
    h.setReply(
      () =>
        new Promise<string>((res) => {
          resolveReview = res;
        }) as unknown as string,
    );
    // Simulate a blocked runner by replacing runners.claude.run temporarily
    const prevRun = runners.claude.run;
    runners.claude.run = async (opts) => {
      const text = await new Promise<string>((res, rej) => {
        resolveReview = res;
        opts.signal?.addEventListener('abort', () => rej(new Error('aborted')));
      });
      opts.onEvent({ type: 'text', text });
      return { sessionId: 's', text };
    };
    try {
      const relay = await h.orchestrator.sendCrossProjectRelay({
        fromGroupId: pA,
        toGroupId: pB,
        intent: 'request',
        text: 'Add health check endpoint',
        origin: 'user',
      });
      expect(h.store.projectRelay(relay!.id)?.status).toBe('answering');

      // Dismissing the pending planning adjustment on pB must immediately settle the relay to `failed` (not stuck `answering`)
      const planVersion = h.store.storedAdjustments(pB)!.version;
      const dismissAdj = await h.app.request(`/api/groups/${pB}/task/adjustments?version=${encodeURIComponent(planVersion)}`, {
        method: 'DELETE',
        headers: authHeader,
      });
      expect(dismissAdj.status).toBe(200);
      await h.orchestrator.settled(2000);
      expect(h.store.projectRelay(relay!.id)?.status).toBe('failed');

      // Retry via HTTP API succeeds cleanly once target runner responds
      runners.claude.run = prevRun;
      h.setReply(() => JSON.stringify({ items: [] }));
      const retryRes = await h.app.request(`/api/groups/${pA}/task/relays/${relay!.id}/retry`, {
        method: 'POST',
        headers: authHeader,
      });
      expect(retryRes.status).toBe(200);
      await h.orchestrator.settled(2000);
      expect(h.store.projectRelay(relay!.id)?.status).toBe('delivered');
    } finally {
      runners.claude.run = prevRun;
      resolveReview?.(JSON.stringify({ items: [] }));
    }

    // Restart recovery (1): when restartResumes is exhausted, interrupted `answering` relay + paired `planning` adjustment both mark `failed` in sync.
    const now = Date.now();
    h.store.saveProjectRelay({
      id: 'xpr_interrupted',
      threadId: 'xpt_int',
      fromGroupId: pA,
      fromGroupName: 'Client',
      toGroupId: pB,
      toGroupName: 'Server',
      intent: 'request',
      origin: 'user',
      fromPermission: 'edit',
      hop: 0,
      chain: [pA],
      text: 'Interrupted request',
      status: 'answering',
      resumes: h.settings.limits().restartResumes,
      lang: 'en',
      createdAt: now,
      updatedAt: now,
    });
    h.store.setAdjustments(pB, {
      version: 'v-int',
      state: 'planning',
      at: now,
      automatic: true,
      forceProposed: true,
      crossProjectRelayId: 'xpr_interrupted',
      crossProjectThreadId: 'xpt_int',
      resumes: 0,
      lang: 'en',
    });
    h.orchestrator.resumeInterrupted();
    await h.orchestrator.settled(2000);
    expect(h.store.projectRelay('xpr_interrupted')?.status).toBe('failed');
    expect(h.store.adjustmentPlan(pB)?.state).toBe('failed');

    // Restart recovery (2): under restartResumes limit, an interrupted `question` relay auto-resumes, increments resumes, and answers.
    h.store.saveProjectRelay({
      id: 'xpr_resume_q',
      threadId: 'xpt_resume_q',
      fromGroupId: pA,
      fromGroupName: 'Client',
      toGroupId: pB,
      toGroupName: 'Server',
      intent: 'question',
      origin: 'user',
      fromPermission: 'edit',
      hop: 0,
      chain: [pA],
      text: 'What API version do you expose?',
      status: 'answering',
      resumes: 0,
      lang: 'en',
      createdAt: now + 10,
      updatedAt: now + 10,
    });
    h.setReply(() => JSON.stringify({ answer: 'We expose API v2.' }));
    h.orchestrator.resumeInterrupted();
    await h.orchestrator.settled(2000);
    const resumed = h.store.projectRelay('xpr_resume_q')!;
    expect(resumed.status).toBe('answered');
    expect(resumed.resumes).toBe(1);
    expect(resumed.replyText).toContain('API v2');

    // Restart recovery (3): under restartResumes limit, an interrupted `request` relay (even agent-originated with
    // hop at cap, already approved into `answering`) auto-resumes into adjustment planning and completes cleanly.
    h.store.saveProjectRelay({
      id: 'xpr_resume_req',
      threadId: 'xpt_resume_req',
      fromGroupId: pA,
      fromGroupName: 'Client',
      toGroupId: pB,
      toGroupName: 'Server',
      intent: 'request',
      origin: 'task',
      fromPermission: 'edit',
      hop: 2,
      chain: [pA],
      text: 'Please add v2 pagination support',
      status: 'answering',
      resumes: 0,
      lang: 'en',
      createdAt: now + 20,
      updatedAt: now + 20,
    });
    h.store.setAdjustments(pB, {
      version: 'v-req-int',
      state: 'planning',
      at: now + 20,
      automatic: true,
      forceProposed: true,
      crossProjectRelayId: 'xpr_resume_req',
      crossProjectThreadId: 'xpt_resume_req',
      resumes: 0,
      lang: 'en',
    });
    h.setReply(() => JSON.stringify({ summary: 'Proposed pagination update', items: [] }));
    h.orchestrator.resumeInterrupted();
    await h.orchestrator.settled(2000);
    await vi.waitFor(() => expect(h.store.projectRelay('xpr_resume_req')?.status).toBe('delivered'));
    expect(h.store.projectRelay('xpr_resume_req')?.resumes).toBe(1);

    // Restart recovery (4): if a resumed `request` relay fails synchronously during dispatch (e.g., target project has
    // pending clarification), step 5 must clean up the stale `planning` adjustmentPlan instead of stranding it forever.
    const prevClarify = (h.orchestrator as unknown as { projectClarificationPending: (g: string) => boolean }).projectClarificationPending;
    (h.orchestrator as unknown as { projectClarificationPending: (g: string) => boolean }).projectClarificationPending = (g: string) =>
      g === pB;
    try {
      h.store.saveProjectRelay({
        id: 'xpr_sync_fail',
        threadId: 'xpt_sync_fail',
        fromGroupId: pA,
        fromGroupName: 'Client',
        toGroupId: pB,
        toGroupName: 'Server',
        intent: 'request',
        origin: 'user',
        fromPermission: 'edit',
        hop: 0,
        chain: [pA],
        text: 'Request while clarification pending',
        status: 'answering',
        resumes: 0,
        lang: 'en',
        createdAt: now + 30,
        updatedAt: now + 30,
      });
      h.store.setAdjustments(pB, {
        version: 'v-sync-fail',
        state: 'planning',
        at: now + 30,
        automatic: true,
        forceProposed: true,
        crossProjectRelayId: 'xpr_sync_fail',
        crossProjectThreadId: 'xpt_sync_fail',
        resumes: 0,
        lang: 'en',
      });
      h.orchestrator.resumeInterrupted();
      await h.orchestrator.settled(2000);
      expect(h.store.projectRelay('xpr_sync_fail')?.status).toBe('failed');
      expect(h.store.adjustmentPlan(pB)?.state).toBe('failed');
    } finally {
      (h.orchestrator as unknown as { projectClarificationPending: (g: string) => boolean }).projectClarificationPending = prevClarify;
    }
  });

  it('propagates autonomous threadId to enforce cycle detection and hop-cap hand-backs', async () => {
    const pA = mkProject('Project A', 'A');
    const pB = mkProject('Project B', 'B');
    const pC = mkProject('Project C', 'C');
    h.orchestrator.createProjectLink(pA, pB, 'peer');
    h.orchestrator.createProjectLink(pB, pC, 'peer');

    // Step 1: A -> B (hop 0, chain [A])
    const r1 = await h.orchestrator.sendCrossProjectRelay({
      fromGroupId: pA,
      toGroupId: pB,
      intent: 'notice',
      text: 'Initial ping',
      origin: 'lead',
    });
    expect(r1?.status).toBe('delivered');

    // Step 2: Autonomous B -> A on the same thread closes cycle -> handed_back with reason 'cycle'
    const cycleRelay = await h.orchestrator.sendCrossProjectRelay({
      fromGroupId: pB,
      toGroupId: pA,
      intent: 'notice',
      text: 'Echo back to A',
      origin: 'lead',
      threadId: r1!.threadId,
    });
    expect(cycleRelay?.status).toBe('handed_back');
    expect(cycleRelay?.handBackReason).toBe('cycle');

    // Step 3: Hop cap (maxHops = 3) hands back autonomous chain once hop reaches 3
    const pD = mkProject('Project D', 'D');
    const pE = mkProject('Project E', 'E');
    h.orchestrator.createProjectLink(pC, pD, 'peer');
    h.orchestrator.createProjectLink(pD, pE, 'peer');
    const h0 = await h.orchestrator.sendCrossProjectRelay({
      fromGroupId: pA,
      toGroupId: pB,
      intent: 'notice',
      text: 'Hop 0',
      origin: 'lead',
    });
    const h1 = await h.orchestrator.sendCrossProjectRelay({
      fromGroupId: pB,
      toGroupId: pC,
      intent: 'notice',
      text: 'Hop 1',
      origin: 'lead',
      threadId: h0!.threadId,
    });
    const h2 = await h.orchestrator.sendCrossProjectRelay({
      fromGroupId: pC,
      toGroupId: pD,
      intent: 'notice',
      text: 'Hop 2',
      origin: 'lead',
      threadId: h0!.threadId,
    });
    const h3 = await h.orchestrator.sendCrossProjectRelay({
      fromGroupId: pD,
      toGroupId: pE,
      intent: 'notice',
      text: 'Hop 3 exceeds maxHops',
      origin: 'lead',
      threadId: h0!.threadId,
    });
    expect(h1?.status).toBe('delivered');
    expect(h2?.status).toBe('delivered');
    expect(h3?.status).toBe('handed_back');
    expect(h3?.handBackReason).toBe('hop-cap');
  });

  it('supports PATCH /task/links/:linkId with cycle check & note validation, milestone notices, and manual->auto shared ledger notices', async () => {
    const pUp = mkProject('Core Lib', 'Core', { review: 'manual' });
    const pDown = mkProject('Web App', 'App', { review: 'auto' });
    const pMid = mkProject('Mid SDK', 'SDK', { review: 'auto' });

    // Create link note length validation (400 past noteChars = 300)
    const tooLongRes = await h.app.request(`/api/groups/${pDown}/task/links`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ targetGroupId: pUp, relation: 'peer', note: 'x'.repeat(301) }),
    });
    expect(tooLongRes.status).toBe(400);

    const { link } = h.orchestrator.createProjectLink(pDown, pUp, 'peer', 'Initial note');
    h.orchestrator.createProjectLink(pUp, pMid, 'depends-on');
    h.orchestrator.createProjectLink(pMid, pDown, 'depends-on');

    // PATCH peer -> depends-on (pDown -> pUp) would close pDown -> pUp -> pMid -> pDown cycle -> 409
    const cyclePatch = await h.app.request(`/api/groups/${pDown}/task/links/${link.id}`, {
      method: 'PATCH',
      headers: authHeader,
      body: JSON.stringify({ relation: 'depends-on' }),
    });
    expect(cyclePatch.status).toBe(409);

    // Valid PATCH updates note
    const okPatch = await h.app.request(`/api/groups/${pDown}/task/links/${link.id}`, {
      method: 'PATCH',
      headers: authHeader,
      body: JSON.stringify({ note: 'Updated contract note' }),
    });
    expect(okPatch.status).toBe(200);
    expect(((await okPatch.json()) as { link: { note?: string } }).link.note).toBe('Updated contract note');

    // Pending shared ledger entry promoted when switching manual -> auto notifies linked peer project
    const now = Date.now();
    h.store.saveProjectLedgerEntry({
      id: 'pl_pend_shared',
      groupId: pUp,
      category: 'decision',
      text: 'v3 export format stabilized',
      state: 'pending',
      shared: true,
      author: { kind: 'agent', name: 'Claude', provider: 'claude' },
      createdAt: now,
      updatedAt: now,
    });
    const switchRes = await h.app.request(`/api/groups/${pUp}/task`, {
      method: 'PUT',
      headers: authHeader,
      body: JSON.stringify({ task: true, review: 'auto' }),
    });
    expect(switchRes.status).toBe(200);
    await h.orchestrator.settled(2000);
    expect(h.store.projectRelays(pDown).some((r) => r.origin === 'system' && r.text.includes('v3 export format stabilized'))).toBe(true);

    // Milestone notice when upstream project's execution tasks are all done
    const pUp2 = mkProject('Upstream M', 'M');
    const pDown2 = mkProject('Downstream M', 'D');
    h.orchestrator.createProjectLink(pDown2, pUp2, 'depends-on');
    const convRes = await h.app.request('/api/conversations', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({
        title: 'Core task',
        groupId: pUp2,
        agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Dev' }],
        settings: { mode: 'relay', rounds: 1, maxHops: 2, permission: 'read-only', cwd: '.' },
      }),
    });
    expect(convRes.ok).toBe(true);
    const createdConv = (await convRes.json()) as { id: string };
    const cardRes = await h.app.request(`/api/groups/${pUp2}/task/cards`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ title: 'Ship core', status: 'done', threadId: createdConv.id }),
    });
    expect(cardRes.ok).toBe(true);
    h.setReply(() => 'Core work completed.');
    const msgRes = await h.app.request(`/api/conversations/${createdConv.id}/messages`, {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ text: 'Finish core' }),
    });
    expect(msgRes.ok).toBe(true);
    await h.orchestrator.settled(2000);
    await h.orchestrator.notifyLinkedProjectsOfMilestone(pUp2);
    await h.orchestrator.settled(2000);
    expect(h.store.projectRelays(pDown2).some((r) => r.origin === 'system' && r.fromGroupId === pUp2)).toBe(true);
  });
});
