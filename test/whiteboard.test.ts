import { describe, expect, it } from 'vitest';
import {
  applyBlueprintLockToPages,
  blueprintLockStatus,
  blueprintToPlannedThreads,
  buildWhiteboardPageTree,
  canReparentWhiteboardPage,
  classifyWhiteboardNodeDiff,
  computeChildPageRollup,
  computeWhiteboardProgress,
  diffWhiteboardPages,
  effectiveWhiteboardScope,
  exportWhiteboardMarkdown,
  exportWhiteboardPageSvg,
  exportWhiteboardShareHtml,
  formatWhiteboardCommentsPrompt,
  layoutWhiteboardPage,
  linkedNodeAutoSolidifies,
  normalizeWhiteboardGraph,
  splitWhiteboardPatches,
  whiteboardCommentDispatchAllowed,
  whiteboardNodeFillStyle,
  whiteboardPageAncestors,
  whiteboardPageInActiveTree,
  whiteboardRollupSuggestsSolid,
} from '../src/shared/whiteboard';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Store } from '../src/server/store';
import { SettingsStore } from '../src/server/settings';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { createApp } from '../src/server/app';
import { WhiteboardService, whiteboardTools } from '../src/server/whiteboard';
import type { GatewayContext } from '../src/server/gateway';

function makeHarness() {
  const db = openDatabase(':memory:');
  const store = new Store(db);
  const settings = new SettingsStore(db);
  const hub = new Hub();
  const providers = new ProviderService(settings);
  const orchestrator = new Orchestrator(store, hub, settings);
  const whiteboards = new WhiteboardService(db, hub);
  orchestrator.useWhiteboards(whiteboards);
  const app = createApp({
    auth: null,
    store,
    settings,
    hub,
    orchestrator,
    providers,
    whiteboards,
  });
  return { db, store, settings, hub, orchestrator, whiteboards, app };
}

describe('Workflow Whiteboard pure logic', () => {
  it('encodes hollow/partial/solid/blocked fill styles and blueprint lock resets cleanly', () => {
    expect(whiteboardNodeFillStyle('planned')).toBe('hollow');
    expect(whiteboardNodeFillStyle('in_progress')).toBe('partial');
    expect(whiteboardNodeFillStyle('done')).toBe('solid');
    expect(whiteboardNodeFillStyle('blocked')).toBe('blocked');
    expect(blueprintLockStatus(true, 'done')).toBe('planned');
    expect(blueprintLockStatus(false, 'done')).toBe('done');
    expect(effectiveWhiteboardScope(true)).toBe('project');
    expect(effectiveWhiteboardScope(false)).toBe('conversation');
    expect(whiteboardPageInActiveTree(true)).toBe(false);
    expect(whiteboardPageInActiveTree(false)).toBe(true);
    expect(whiteboardCommentDispatchAllowed('open')).toBe(true);
    expect(whiteboardCommentDispatchAllowed('resolved')).toBe(false);
  });

  it('normalizes graphs, strips invalid edge targets, and computes deterministic 3+4 layout', () => {
    const graph = normalizeWhiteboardGraph({
      subtitle: '  Pipeline  ',
      groups: Array.from({ length: 7 }, (_, i) => ({ id: `g${i + 1}`, title: `Stage ${i + 1}`, order: i })),
      nodes: [
        { id: 'n1', groupId: 'g1', label: 'Collect', actor: 'code', status: 'done' },
        { id: 'n2', groupId: 'g4', label: 'Human pick', actor: 'human', status: 'planned' },
        { id: 'n3', groupId: 'g7', label: 'Diagnose', actor: 'ai', status: 'done' },
        { id: 'n_bad', groupId: 'missing', label: 'Free node', actor: 'invalid', status: 'unknown' },
      ],
      edges: [
        { id: 'e1', from: 'g1', to: 'g4', label: 'Filtered' },
        { id: 'e2', from: 'g7', to: 'g4', label: 'Feedback', style: 'dashed' },
        { id: 'e_self', from: 'g1', to: 'g1' },
        { id: 'e_missing', from: 'g1', to: 'nope' },
      ],
      notes: ['Solid = Done', 'Hollow = Planned'],
    });
    expect(graph.groups).toHaveLength(7);
    expect(graph.nodes).toHaveLength(4);
    expect(graph.nodes[3]!.groupId).toBeUndefined();
    expect(graph.nodes[3]!.actor).toBe('ai');
    expect(graph.nodes[3]!.status).toBe('planned');
    expect(graph.edges).toHaveLength(2);

    const layout = layoutWhiteboardPage(graph, 3);
    expect(layout.groupBoxes.size).toBe(7);
    // Stages 1..3 on row 1, stages 4..7 on row 2
    expect(layout.groupBoxes.get('g1')!.y).toBe(layout.groupBoxes.get('g3')!.y);
    expect(layout.groupBoxes.get('g4')!.y).toBeGreaterThan(layout.groupBoxes.get('g1')!.y);
    expect(layout.edges).toHaveLength(2);
    expect(layout.edges.find((e) => e.edge.id === 'e2')!.isFeedback).toBe(true);
  });

  it('prevents page cycles, enforces archive separation, and rolls up child-page completion', () => {
    const pages = [
      {
        id: 'p_root',
        boardId: 'wb1',
        title: 'Overview',
        parentPageId: null,
        parentTargetId: null,
        sortOrder: 0,
        archived: false,
        graph: normalizeWhiteboardGraph({
          nodes: [{ id: 'n_parent', label: 'Stage 1', actor: 'ai', status: 'planned', childPageId: 'p_child' }],
        }),
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'p_child',
        boardId: 'wb1',
        title: 'Stage 1 Detail',
        parentPageId: 'p_root',
        parentTargetId: 'n_parent',
        sortOrder: 1,
        archived: false,
        graph: normalizeWhiteboardGraph({
          nodes: [
            { id: 'c1', label: 'Sub A', actor: 'code', status: 'done' },
            { id: 'c2', label: 'Sub B', actor: 'ai', status: 'done' },
          ],
        }),
        createdAt: 2,
        updatedAt: 2,
      },
      {
        id: 'p_arch',
        boardId: 'wb1',
        title: 'Old Draft',
        parentPageId: null,
        parentTargetId: null,
        sortOrder: 2,
        archived: true,
        graph: normalizeWhiteboardGraph({
          nodes: [{ id: 'a1', label: 'Archived node', actor: 'code', status: 'planned' }],
        }),
        createdAt: 3,
        updatedAt: 3,
      },
    ];

    expect(canReparentWhiteboardPage(pages, 'p_root', 'p_root')).toBe(false);
    expect(canReparentWhiteboardPage(pages, 'p_root', 'p_child')).toBe(false);
    expect(canReparentWhiteboardPage(pages, 'p_child', 'p_root')).toBe(true);

    const tree = buildWhiteboardPageTree(pages);
    expect(tree.totalActiveCount).toBe(2);
    expect(tree.active).toHaveLength(1);
    expect(tree.active[0]!.children).toHaveLength(1);
    expect(tree.archived).toHaveLength(1);
    expect(whiteboardPageAncestors(pages, 'p_child').map((p) => p.id)).toEqual(['p_root', 'p_child']);

    // Archived nodes do not count in total progress
    const totalProg = computeWhiteboardProgress(pages);
    expect(totalProg.total).toBe(3);
    expect(totalProg.done).toBe(2);

    // Child page is 2/2 done -> suggests solidifying parent node
    const rollup = computeChildPageRollup(pages, 'p_child', 'planned');
    expect(rollup.done).toBe(2);
    expect(rollup.total).toBe(2);
    expect(rollup.suggestSolid).toBe(true);
    expect(whiteboardRollupSuggestsSolid(false, true, 'planned')).toBe(false);
    expect(whiteboardRollupSuggestsSolid(true, true, 'done')).toBe(false);
  });

  it('classifies revision diffs (solidified, reopened, added, removed, changed) and exports XSS-safe SVG/Share HTML', () => {
    const basePage = {
      id: 'p1',
      boardId: 'wb1',
      title: 'Overview <script>',
      parentPageId: null,
      parentTargetId: null,
      sortOrder: 0,
      archived: false,
      graph: normalizeWhiteboardGraph({
        nodes: [
          { id: 'n1', label: 'Step 1', actor: 'code', status: 'planned' },
          { id: 'n2', label: 'Step 2', actor: 'ai', status: 'done' },
          { id: 'n3', label: 'Step 3', actor: 'human', status: 'planned' },
        ],
      }),
      createdAt: 1,
      updatedAt: 1,
    };
    const locked = applyBlueprintLockToPages([basePage], true);
    expect(locked[0]!.graph.nodes.every((n) => n.status === 'planned')).toBe(true);

    const afterPage = {
      ...basePage,
      graph: normalizeWhiteboardGraph({
        nodes: [
          { id: 'n1', label: 'Step 1', actor: 'code', status: 'done' }, // solidified
          { id: 'n2', label: 'Step 2', actor: 'ai', status: 'planned' }, // reopened
          { id: 'n4', label: 'Step 4', actor: 'ai', status: 'planned' }, // added (n3 removed)
        ],
      }),
    };
    const diff = diffWhiteboardPages({ version: 1, label: 'V1', pages: [basePage] }, { version: 2, label: 'V2', pages: [afterPage] });
    expect(diff.summary.solidifiedNodes).toBe(1);
    expect(diff.summary.reopenedNodes).toBe(1);
    expect(diff.summary.addedNodes).toBe(1);
    expect(diff.summary.removedNodes).toBe(1);
    expect(classifyWhiteboardNodeDiff(true, true, 'planned', 'done', false)).toBe('solidified');

    const svg = exportWhiteboardPageSvg({ title: 'Board', version: 2 }, afterPage, { theme: 'dark', lang: 'en' });
    expect(svg).toContain('<svg');
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;script&gt;');

    const md = exportWhiteboardMarkdown({
      id: 'wb1',
      scope: 'conversation',
      scopeId: 'c1',
      title: 'My Board',
      version: 2,
      pages: [afterPage],
      comments: [],
      revisions: [],
      createdAt: 1,
      updatedAt: 1,
    });
    expect(md).toContain('# My Board (V2)');
    expect(md).toContain('[x] `code` **Step 1**');
    expect(md).toContain('[ ] `ai` **Step 4**');

    const shareHtml = exportWhiteboardShareHtml(
      {
        id: 'wb1',
        scope: 'project',
        scopeId: 'g1',
        title: 'My Board',
        version: 2,
        pages: [afterPage],
        comments: [],
        revisions: [],
        createdAt: 1,
        updatedAt: 1,
      },
      'en',
    );
    expect(shareHtml).toContain('wb-share-page');
    expect(shareHtml).not.toContain('<script>');
  });

  it('parses declarative <whiteboard-patch> blocks outside code fences and ignores fenced examples', () => {
    const raw = [
      'Here is an example in code:',
      '```xml',
      '<whiteboard-patch>',
      '{"action":"set_status","updates":[{"nodeId":"fake","status":"done"}]}',
      '</whiteboard-patch>',
      '```',
      '',
      'Applied real update:',
      '<whiteboard-patch>',
      '{"action":"set_status","updates":[{"nodeId":"n_real","status":"done","evidence":"tests pass"}]}',
      '</whiteboard-patch>',
    ].join('\n');

    const parsed = splitWhiteboardPatches(raw);
    expect(parsed.ops).toHaveLength(1);
    expect(parsed.ops[0]!.action).toBe('set_status');
    expect(parsed.text).toContain('```xml');
    expect(parsed.text).not.toContain('"n_real"');
  });

  it('respects TaskReview manual vs auto for linked node solidification', () => {
    expect(linkedNodeAutoSolidifies('auto', false, 'planned')).toBe(true);
    expect(linkedNodeAutoSolidifies('manual', false, 'planned')).toBe(false);
    expect(linkedNodeAutoSolidifies('manual', true, 'planned')).toBe(true);
    expect(linkedNodeAutoSolidifies('auto', true, 'done')).toBe(false);
  });
});

describe('WhiteboardService, HTTP API, Gateway MCP tools & Project integration', () => {
  it('persists multi-layer pages, comments, revisions, diffs, exports, and blueprint-to-project-plan', async () => {
    const { store, whiteboards, app } = makeHarness();
    const now = Date.now();
    store.createGroup({ id: 'grp_1', name: 'Video Pipeline' });
    store.setTaskGroup('grp_1', true, 'Build automated video workflow', now, {
      root: '/tmp/video-pipeline',
      permission: 'auto',
      review: 'manual',
      start: 'review',
    });
    store.create({
      id: 'conv_1',
      title: 'Stage 1 Task',
      createdAt: now,
      updatedAt: now,
      agents: [],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'edit', cwd: '/tmp/video-pipeline' },
      messages: [],
      agentState: {},
      worktrees: {},
    });
    store.moveToGroup('conv_1', 'grp_1');

    // Project chat resolves to project-level whiteboard scope
    expect(whiteboards.resolveScopeForConversation('conv_1')?.scope).toBe('project');

    const req = (path: string, init?: RequestInit) =>
      app.request(path, { ...init, headers: { host: '127.0.0.1:8787', ...(init?.headers as Record<string, string> | undefined) } });

    // Security middleware blocks cross-origin requests on whiteboard routes
    const badOrigin = await req('/api/whiteboards/project/grp_1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ title: 'Blocked' }),
    });
    expect(badOrigin.status).toBe(403);

    // Create whiteboard via HTTP API
    const createRes = await req('/api/whiteboards/project/grp_1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '全流程全景圖', initialPageTitle: '全景流程' }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { board: { id: string; pages: { id: string }[] } };
    const rootPageId = created.board.pages[0]!.id;

    // Populate root overview page with 2 stages + edge + linked task ref
    const updRes = await req(`/api/whiteboards/project/grp_1/pages/${rootPageId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '全景流程',
        graph: {
          groups: [
            { id: 'g1', title: '① 雷達', order: 0 },
            { id: 'g2', title: '② 門檻', order: 1 },
          ],
          nodes: [
            { id: 'n1', groupId: 'g1', label: '盯人', actor: 'code', status: 'done', refs: { threadId: 'conv_1' } },
            { id: 'n2', groupId: 'g2', label: '人定案', actor: 'human', status: 'planned', refs: { threadId: 'conv_1' } },
          ],
          edges: [{ id: 'e1', from: 'g1', to: 'g2', label: '新片' }],
        },
      }),
    });
    expect(updRes.status).toBe(200);

    // Create nested child page under g1
    const childRes = await req('/api/whiteboards/project/grp_1/pages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '① 雷達細部',
        parentPageId: rootPageId,
        parentTargetId: 'g1',
        graph: { nodes: [{ id: 'rn1', label: 'RSS 抓取', actor: 'code', status: 'done' }] },
      }),
    });
    expect(childRes.status).toBe(200);
    const childData = (await childRes.json()) as {
      page: { id: string };
      board: { pages: { id: string; graph: { groups: { id: string; childPageId?: string }[] } }[] };
    };
    expect(childData.board.pages.find((p) => p.id === rootPageId)!.graph.groups[0]!.childPageId).toBe(childData.page.id);

    // Lock as hollow blueprint (resets all nodes to planned)
    const lockRes = await req('/api/whiteboards/project/grp_1/revisions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'blueprint_lock', label: 'V2 Hollow', resetToPlanned: true }),
    });
    expect(lockRes.status).toBe(200);
    const locked = (await lockRes.json()) as {
      board: { version: number; pages: { graph: { nodes: { status: string }[] } }[] };
      revision: { id: string };
    };
    expect(locked.board.version).toBe(2);
    expect(locked.board.pages.flatMap((p) => p.graph.nodes).every((n) => n.status === 'planned')).toBe(true);

    // Manual task review blocks unapproved linked-node solidification; approval solidifies both linked nodes!
    expect(whiteboards.syncLinkedTaskDone('grp_1', 'conv_1', { review: 'manual', userApproved: false })).toEqual([]);
    const solidified = whiteboards.syncLinkedTaskDone('grp_1', 'conv_1', {
      review: 'manual',
      userApproved: true,
      evidence: 'Approved by user',
    });
    expect(solidified).toEqual(['n1', 'n2']);

    // Diff locked revision vs current -> shows 2 solidified nodes
    const diffRes = await req(`/api/whiteboards/project/grp_1/diff?from=${locked.revision.id}&to=current`);
    expect(diffRes.status).toBe(200);
    const { diff } = (await diffRes.json()) as { diff: { summary: { solidifiedNodes: number } } };
    expect(diff.summary.solidifiedNodes).toBe(2);

    // Add anchored comment and verify formatting
    const commentRes = await req('/api/whiteboards/project/grp_1/comments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageId: rootPageId, targetType: 'node', targetId: 'n2', body: '補上分數門檻標準' }),
    });
    expect(commentRes.status).toBe(200);
    const currentBoard = whiteboards.get('project', 'grp_1')!;
    const commentPrompt = formatWhiteboardCommentsPrompt(currentBoard, currentBoard.comments, 'zh-TW');
    expect(commentPrompt).toContain('<whiteboard_comments');
    expect(commentPrompt).toContain('補上分數門檻標準');

    // Generate ProjectPlan from whiteboard stages
    const planRes = await req('/api/groups/grp_1/task/plan-from-whiteboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageId: rootPageId }),
    });
    expect(planRes.status).toBe(200);
    const planBoard = (await planRes.json()) as { plan?: { state: string; threads?: { title: string; dependsOn?: string[] }[] } };
    expect(planBoard.plan?.state).toBe('proposed');
    expect(planBoard.plan?.threads).toHaveLength(2);
    expect(planBoard.plan?.threads?.[1]?.dependsOn).toEqual(['① 雷達']);

    // Export SVG & Markdown
    const svgRes = await req(`/api/whiteboards/project/grp_1/export?format=svg&pageId=${rootPageId}`);
    expect(svgRes.status).toBe(200);
    expect(await svgRes.text()).toContain('<svg');
    const mdRes = await req('/api/whiteboards/project/grp_1/export?format=md');
    expect(mdRes.status).toBe(200);
    expect(await mdRes.text()).toContain('# 全流程全景圖');

    // Verify blueprintToPlannedThreads skips already-existing titles
    const plannedSkip = blueprintToPlannedThreads(currentBoard, rootPageId, ['① 雷達'], 'zh-TW');
    expect(plannedSkip.map((t) => t.title)).toEqual(['② 門檻']);
  });

  it('exposes Gateway MCP tools scoped strictly to the calling conversation and redacts secrets', async () => {
    const { store, whiteboards } = makeHarness();
    const now = Date.now();
    store.create({
      id: 'conv_a',
      title: 'Chat A',
      createdAt: now,
      updatedAt: now,
      agents: [],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: '/tmp' },
      messages: [],
      agentState: {},
      worktrees: {},
    });
    store.create({
      id: 'conv_b',
      title: 'Chat B',
      createdAt: now,
      updatedAt: now,
      agents: [],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: '/tmp' },
      messages: [],
      agentState: {},
      worktrees: {},
    });

    const tools = new Map(whiteboardTools(whiteboards).map((tl) => [tl.name, tl]));
    const ctxA: GatewayContext = {
      convId: 'conv_a',
      agentId: 'a1',
      agentName: 'Claude',
      messageId: 'm1',
      cwd: '/tmp',
      permission: 'read-only',
      unattended: false,
      signal: new AbortController().signal,
    };
    const ctxB: GatewayContext = { ...ctxA, convId: 'conv_b' };

    // Upsert page in Chat A with a fake OpenAI key -> must be redacted!
    const upsertRes = await tools.get('whiteboard_upsert_page')!.run!(
      {
        boardTitle: 'Agent Flow',
        title: 'Overview',
        graph: {
          groups: [{ id: 'g1', title: 'Stage 1', order: 0 }],
          nodes: [{ id: 'n1', groupId: 'g1', label: 'Key sk-proj-1234567890abcdef1234567890abcdef', actor: 'code', status: 'planned' }],
        },
      },
      ctxA,
    );
    expect(upsertRes.isError).toBeFalsy();
    const boardA = whiteboards.get('conversation', 'conv_a')!;
    expect(boardA.pages[0]!.graph.nodes[0]!.label).not.toContain('sk-proj-1234567890');

    // Chat B cannot see Chat A's whiteboard
    const getB = await tools.get('whiteboard_get')!.run!({}, ctxB);
    expect(JSON.parse(getB.text).exists).toBe(false);

    // Flip node solid in Chat A
    const flipRes = await tools.get('whiteboard_set_status')!.run!(
      { updates: [{ nodeId: 'n1', status: 'done', evidence: 'src/radar.ts verified' }] },
      ctxA,
    );
    expect(JSON.parse(flipRes.text).updated).toEqual(['n1']);
    expect(whiteboards.get('conversation', 'conv_a')!.pages[0]!.graph.nodes[0]!.status).toBe('done');

    // Prompt digest injection skips unchanged board and refreshes on change
    const p1 = whiteboards.forPrompt('conv_a');
    expect(p1?.block).toContain('<whiteboard_state');
    expect(p1?.block).toContain('SOLID/code');
    expect(whiteboards.forPrompt('conv_a', p1?.digest)).toBeUndefined();
  });

  it('prevents cross-board pageId PK collisions, reuses initial blank root page for agents, redacts agent titles, and sanitizes refs', async () => {
    const { store, whiteboards, app } = makeHarness();
    const now = Date.now();
    for (const id of ['conv_x', 'conv_y']) {
      store.create({
        id,
        title: id,
        createdAt: now,
        updatedAt: now,
        agents: [],
        settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: '/tmp' },
        messages: [],
        agentState: {},
        worktrees: {},
      });
    }
    const req = (path: string, init?: RequestInit) =>
      app.request(path, { ...init, headers: { host: '127.0.0.1:8787', ...(init?.headers as Record<string, string> | undefined) } });

    // Agent calls whiteboard_upsert_page WITHOUT boardTitle on a brand-new conversation:
    // must reuse initial blank root page (1 page total, not 2) AND redact secrets in boardTitle/title.
    const tools = new Map(whiteboardTools(whiteboards).map((tl) => [tl.name, tl]));
    const ctxX: GatewayContext = {
      convId: 'conv_x',
      agentId: 'a1',
      agentName: 'Claude',
      messageId: 'm1',
      cwd: '/tmp',
      permission: 'read-only',
      unattended: false,
      signal: new AbortController().signal,
    };
    const r1 = await tools.get('whiteboard_upsert_page')!.run!(
      {
        title: 'Overview sk-proj-9999999999abcdef9999999999abcdef',
        graph: {
          groups: [{ id: 'g1', title: 'Stage 1', order: 0 }],
          nodes: [{ id: 'n1', groupId: 'g1', label: 'Step 1', actor: 'ai', status: 'planned' }],
        },
      },
      ctxX,
    );
    expect(r1.isError).toBeFalsy();
    const boardX = whiteboards.get('conversation', 'conv_x')!;
    expect(boardX.pages).toHaveLength(1);
    expect(boardX.pages[0]!.title).not.toContain('sk-proj-9999999999');

    // Second conversation passing the EXACT SAME pageId as Chat X must NOT collide or leak (PUT -> 404, POST -> fresh ID)
    const crossPut = await req(`/api/whiteboards/conversation/conv_y/pages/${boardX.pages[0]!.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Hijack attempt' }),
    });
    expect(crossPut.status).toBe(404);

    const crossPost = await req('/api/whiteboards/conversation/conv_y/pages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageId: boardX.pages[0]!.id, title: 'Chat Y Page', graph: { groups: [], nodes: [] } }),
    });
    expect(crossPost.status).toBe(200);
    const crossPostBody = (await crossPost.json()) as { page: { id: string } };
    expect(crossPostBody.page.id).not.toBe(boardX.pages[0]!.id);

    // Archiving or deleting the last active page on Chat X is refused with 400
    const archLast = await req(`/api/whiteboards/conversation/conv_x/pages/${boardX.pages[0]!.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    });
    expect(archLast.status).toBe(400);
    const delLast = await req(`/api/whiteboards/conversation/conv_x/pages/${boardX.pages[0]!.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(delLast.status).toBe(400);

    // setNodeStatuses sanitizes refs (rejecting array/unknown keys)
    const badRefRes = await req('/api/whiteboards/conversation/conv_x/nodes/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updates: [{ nodeId: 'n1', status: 'done', refs: { threadId: 't_ok', evilProto: 'bad', files: ['a.ts'] } }],
      }),
    });
    expect(badRefRes.status).toBe(200);
    const updatedNode = whiteboards.get('conversation', 'conv_x')!.pages[0]!.graph.nodes[0]!;
    expect(updatedNode.refs).toEqual({ threadId: 't_ok', files: ['a.ts'] });
    expect((updatedNode.refs as Record<string, unknown>).evilProto).toBeUndefined();

    // SVG export includes sandboxed CSP & unique per-page <defs> IDs in multi-page Share HTML
    const svgRes = await req('/api/whiteboards/conversation/conv_x/export?format=svg');
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-security-policy')).toBe('sandbox');

    // Add a second page with XSS payloads across group/node/edge/notes and verify full escaping + unique <defs> IDs
    const p2Res = await req('/api/whiteboards/conversation/conv_x/pages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Child <img src=x onerror=alert(1)>',
        parentPageId: boardX.pages[0]!.id,
        graph: {
          groups: [{ id: 'gx', title: '<b>Stage</b>', order: 0 }],
          nodes: [{ id: 'nx', groupId: 'gx', label: '<script>evil()</script>', actor: 'code', status: 'planned', x: 9999999 }],
          edges: [{ id: 'ex', from: 'nx', to: 'nx', label: '<svg onload=x>' }],
          notes: ['note <script>x</script>'],
        },
      }),
    });
    expect(p2Res.status).toBe(200);
    const fullBoardX = whiteboards.get('conversation', 'conv_x')!;
    expect(fullBoardX.pages[1]!.graph.nodes[0]!.x).toBe(50_000);
    const shareHtml = exportWhiteboardShareHtml(fullBoardX, 'en');
    expect(shareHtml).not.toContain('<script>');
    expect(shareHtml).not.toContain('<img ');
    expect(shareHtml).not.toContain('<svg onload');
    expect(shareHtml).toContain(`id="wb-grid-${fullBoardX.pages[0]!.id}"`);
    expect(shareHtml).toContain(`id="wb-grid-${fullBoardX.pages[1]!.id}"`);
    expect(shareHtml).toContain(`id="wb-arrow-${fullBoardX.pages[0]!.id}"`);
    expect(shareHtml).toContain(`id="wb-arrow-${fullBoardX.pages[1]!.id}"`);

    // Reparenting parent under its own child is rejected with 400
    const cycleRes = await req(`/api/whiteboards/conversation/conv_x/pages/${fullBoardX.pages[0]!.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentPageId: fullBoardX.pages[1]!.id }),
    });
    expect(cycleRes.status).toBe(400);

    // Archiving then unarchiving the child page succeeds
    const archChild = await req(`/api/whiteboards/conversation/conv_x/pages/${fullBoardX.pages[1]!.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    });
    expect(archChild.status).toBe(200);
    expect(whiteboards.get('conversation', 'conv_x')!.pages[1]!.archived).toBe(true);
    const unarchChild = await req(`/api/whiteboards/conversation/conv_x/pages/${fullBoardX.pages[1]!.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: false }),
    });
    expect(unarchChild.status).toBe(200);
    expect(whiteboards.get('conversation', 'conv_x')!.pages[1]!.archived).toBe(false);

    // <whiteboard-patch> persists directly into SQLite on a fresh conversation (reusing blank root page)
    store.create({
      id: 'conv_patch',
      title: 'Patch Chat',
      createdAt: now,
      updatedAt: now,
      agents: [],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: '/tmp' },
      messages: [],
      agentState: {},
      worktrees: {},
    });
    const parsedPatch = splitWhiteboardPatches(
      [
        'Updated diagram:',
        '<whiteboard-patch>',
        JSON.stringify({
          action: 'upsert_page',
          title: 'Patched Overview',
          graph: {
            groups: [{ id: 'gp', title: 'S1', order: 0 }],
            nodes: [{ id: 'np', groupId: 'gp', label: 'Node P', actor: 'ai', status: 'planned' }],
          },
        }),
        '</whiteboard-patch>',
      ].join('\n'),
    );
    expect(whiteboards.applyPatchesForConversation('conv_patch', parsedPatch.ops, 'en')).toBe(1);
    const patchedBoard = whiteboards.get('conversation', 'conv_patch')!;
    expect(patchedBoard.pages).toHaveLength(1);
    expect(patchedBoard.pages[0]!.title).toBe('Patched Overview');
  });

  it('clones a conversation whiteboard to a project, validates comment dispatch scoping, and handles plan-from-whiteboard errors', async () => {
    const { store, whiteboards, app } = makeHarness();
    const now = Date.now();
    store.create({
      id: 'conv_src',
      title: 'Design Chat',
      createdAt: now,
      updatedAt: now,
      agents: [],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: '/tmp' },
      messages: [],
      agentState: {},
      worktrees: {},
    });
    store.create({
      id: 'conv_other',
      title: 'Unrelated Chat',
      createdAt: now,
      updatedAt: now,
      agents: [],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: '/tmp' },
      messages: [],
      agentState: {},
      worktrees: {},
    });
    store.createGroup({ id: 'grp_plain', name: 'Plain Folder' });
    store.createGroup({ id: 'grp_proj', name: 'Target Project' });
    store.setTaskGroup('grp_proj', true, 'Ship workflow', now, { permission: 'auto', review: 'auto', start: 'manual' });
    store.create({
      id: 'conv_in_proj',
      title: 'Discovery',
      createdAt: now,
      updatedAt: now,
      agents: [],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'read-only', cwd: '/tmp' },
      messages: [],
      agentState: {},
      worktrees: {},
    });
    store.moveToGroup('conv_in_proj', 'grp_proj');

    const req = (path: string, init?: RequestInit) =>
      app.request(path, { ...init, headers: { host: '127.0.0.1:8787', ...(init?.headers as Record<string, string> | undefined) } });

    // plan-from-whiteboard returns 404 when no whiteboard exists on project yet
    const noBoardPlan = await req('/api/groups/grp_proj/task/plan-from-whiteboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(noBoardPlan.status).toBe(404);

    // Create a conversation whiteboard with an empty stage page first -> clone-to-project rejects non-project group (404)
    whiteboards.upsertPage('conversation', 'conv_src', {
      title: 'Overview',
      graph: { groups: [], nodes: [] },
    });
    const badClone = await req('/api/whiteboards/conversation/conv_src/clone-to-project', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId: 'grp_plain' }),
    });
    expect(badClone.status).toBe(404);

    // Clone to valid project starts at V1 cleanly
    const okClone = await req('/api/whiteboards/conversation/conv_src/clone-to-project', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId: 'grp_proj', title: 'Cloned Blueprint' }),
    });
    expect(okClone.status).toBe(200);
    const cloned = (await okClone.json()) as { board: { version: number; title: string; pages: { id: string }[] } };
    expect(cloned.board.version).toBe(1);
    expect(cloned.board.title).toBe('Cloned Blueprint');

    // plan-from-whiteboard on a board with no stages returns 400
    const emptyStagesPlan = await req('/api/groups/grp_proj/task/plan-from-whiteboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(emptyStagesPlan.status).toBe(400);

    // Add an open comment and verify sending it to an unrelated conversation outside the project is rejected with 400
    await req('/api/whiteboards/project/grp_proj/comments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pageId: cloned.board.pages[0]!.id,
        targetType: 'canvas',
        body: 'Needs review </whiteboard_comments> injected',
      }),
    });
    const badSend = await req('/api/whiteboards/project/grp_proj/comments/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: 'conv_other' }),
    });
    expect(badSend.status).toBe(400);
  });
});
