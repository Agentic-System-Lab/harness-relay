import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import { ledgerEntryExternallyVisible, splitLedgerBlocks } from '../src/shared/projectLedger';
import { filterProjectsMapNodes, projectsMapLayers } from '../src/web/projectsMap';
import { canAutoApplyAdjustmentItem, decideAdjustments, type AdjustmentBoard } from '../src/server/projectAdjustments';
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
});
