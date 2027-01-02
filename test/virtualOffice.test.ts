import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { removeTree } from '../src/server/fsRemove';
import type { Conversation, ConversationGroup, VirtualOfficeRoom, VirtualOfficeSnapshot } from '../src/shared/types';
import {
  OFFICE_MAX_ROOMS_PER_FLOOR,
  OTHER_ZONE_ID,
  buildLiveConversationRoom,
  buildUnifiedOffice,
  computeOfficeLod,
  computeRoomState,
  isoPoint,
  isoPoly,
  layoutIsometricCampus,
  officeDragThresholdPx,
  officeMaxZoom,
  officePointerDownAction,
  officePointerReleaseOutcome,
  partitionOfficeFloors,
  rectIntersects,
  roomFurnishing,
  shouldReleaseLostCapture,
  sliceOfficeWorld,
  visibleSvgBounds,
} from '../src/shared/virtualOffice';
import { hashFor, routeFromHash } from '../src/web/route';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-vo-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

const { createApp } = await import('../src/server/app');
const { AuthStore } = await import('../src/server/auth');
const { openDatabase } = await import('../src/server/db');
const { Hub } = await import('../src/server/hub');
const { Orchestrator } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');

afterAll(() => removeTree(root, { restore: true }));

function sampleSnapshot(): VirtualOfficeSnapshot {
  const groups: ConversationGroup[] = [
    { id: 'proj-1', name: 'Launch Website', task: { goal: 'Ship v2 website', since: 1000 } },
    { id: 'proj-empty', name: 'Empty Project', task: { goal: 'TBD', since: 1200 } },
    { id: 'grp-1', name: 'Design Reviews' },
  ];
  const rooms: VirtualOfficeRoom[] = [
    {
      id: 'c-proj-a',
      title: 'Homepage Hero',
      groupId: 'proj-1',
      updatedAt: 5000,
      mode: 'relay',
      permission: 'edit',
      state: 'working',
      running: true,
      lastSpeakerId: 'a1',
      handoffFromId: 'a2',
      agents: [
        { id: 'a1', name: 'Claude', provider: 'claude', role: 'Frontend engineer', state: 'working', activity: 'edit_file' },
        { id: 'a2', name: 'Codex', provider: 'codex', role: 'Architect', state: 'done' },
      ],
    },
    {
      id: 'c-proj-b',
      title: 'Deploy Checklist',
      groupId: 'proj-1',
      updatedAt: 4000,
      mode: 'roundtable',
      permission: 'read-only',
      state: 'needs-user',
      attention: 'approval',
      running: false,
      lastSpeakerId: 'a3',
      agents: [{ id: 'a3', name: 'Grok', provider: 'grok', role: 'Security reviewer', state: 'needs-user' }],
    },
    {
      id: 'c-grp-a',
      title: 'Brand Palette',
      groupId: 'grp-1',
      updatedAt: 3000,
      mode: 'parallel',
      permission: 'read-only',
      state: 'done',
      running: false,
      agents: [
        { id: 'a4', name: 'Grok', provider: 'grok', role: 'Visual designer', state: 'done' },
        { id: 'a5', name: 'Claude', provider: 'claude', role: 'Copywriter', state: 'idle' },
      ],
    },
    {
      id: 'c-solo',
      title: 'Quick Scratchpad',
      updatedAt: 2000,
      mode: 'roundtable',
      permission: 'read-only',
      state: 'idle',
      running: false,
      agents: [{ id: 'a6', name: 'Claude', provider: 'claude', role: 'Assistant', state: 'idle' }],
    },
  ];
  return { generatedAt: 9999, groups, rooms };
}

describe('virtualOffice pure world & subset model', () => {
  it('builds a unified HQ world containing project suites, group wings, and standalone open studio', () => {
    const world = buildUnifiedOffice(sampleSnapshot());
    expect(world.zones.map((z) => [z.id, z.kind, z.rooms.length])).toEqual([
      ['proj-1', 'project', 2],
      ['proj-empty', 'project', 0],
      ['grp-1', 'group', 1],
      [OTHER_ZONE_ID, 'other', 1],
    ]);
    // Urgent room (needs-user) sorts first inside its project suite
    expect(world.zones[0]!.rooms.map((r) => r.id)).toEqual(['c-proj-b', 'c-proj-a']);
    expect(world.summary).toEqual({
      totalZones: 4,
      projectZones: 2,
      groupZones: 1,
      totalRooms: 4,
      workingRooms: 1,
      needsUserRooms: 1,
      totalAgents: 6,
      workingAgents: 1,
    });
  });

  it('guarantees every project, group, and conversation scope is an exact subset of Unified HQ', () => {
    const world = buildUnifiedOffice(sampleSnapshot());
    const allSliced = sliceOfficeWorld(world, { kind: 'all' });
    const allRoomIds = new Set(allSliced.zones.flatMap((z) => z.rooms.map((r) => r.id)));
    expect(allSliced.showLounge).toBe(true);
    expect(allSliced.loungeGuests.length).toBeGreaterThan(0);

    // Macro-space subsets partition Unified HQ disjointly (projects / groups / standalone)
    const macroProj = sliceOfficeWorld(world, { kind: 'macro', macro: 'projects' });
    expect(macroProj.showLounge).toBe(false);
    expect(macroProj.zones.map((z) => z.id)).toEqual(['proj-1', 'proj-empty']);

    const macroGrp = sliceOfficeWorld(world, { kind: 'macro', macro: 'groups' });
    expect(macroGrp.showLounge).toBe(false);
    expect(macroGrp.zones.map((z) => z.id)).toEqual(['grp-1']);

    const macroSolo = sliceOfficeWorld(world, { kind: 'macro', macro: 'standalone' });
    expect(macroSolo.showLounge).toBe(false);
    expect(macroSolo.zones.map((z) => z.id)).toEqual([OTHER_ZONE_ID]);
    expect(macroSolo.zones[0]!.rooms.map((r) => r.id)).toEqual(['c-solo']);

    // Project subset
    const projSliced = sliceOfficeWorld(world, { kind: 'project', groupId: 'proj-1' });
    expect(projSliced.showLounge).toBe(false);
    expect(projSliced.zones.map((z) => z.id)).toEqual(['proj-1']);
    for (const r of projSliced.zones[0]!.rooms) expect(allRoomIds.has(r.id)).toBe(true);

    // Group subset never includes project suites
    const grpAsProj = sliceOfficeWorld(world, { kind: 'group', groupId: 'proj-1' });
    expect(grpAsProj.zones).toEqual([]);
    const grpSliced = sliceOfficeWorld(world, { kind: 'group', groupId: 'grp-1' });
    expect(grpSliced.showLounge).toBe(false);
    expect(grpSliced.zones.map((z) => z.id)).toEqual(['grp-1']);
    expect(grpSliced.zones[0]!.rooms.map((r) => r.id)).toEqual(['c-grp-a']);

    // Conversation subset includes parent zone breadcrumb context and exact single room
    const convSliced = sliceOfficeWorld(world, { kind: 'conversation', convId: 'c-proj-a' });
    expect(convSliced.showLounge).toBe(false);
    expect(convSliced.parentZone?.id).toBe('proj-1');
    expect(convSliced.focusRoom?.id).toBe('c-proj-a');
    expect(convSliced.zones).toHaveLength(1);
    expect(convSliced.zones[0]!.rooms.map((r) => r.id)).toEqual(['c-proj-a']);
  });

  it('filters monotonically without ever introducing out-of-scope rooms and hides lounge when filtered', () => {
    const world = buildUnifiedOffice(sampleSnapshot());
    const workingOnly = sliceOfficeWorld(world, { kind: 'all' }, 'working');
    expect(workingOnly.showLounge).toBe(false);
    expect(workingOnly.zones.flatMap((z) => z.rooms.map((r) => r.id))).toEqual(['c-proj-a']);

    const needsOnly = sliceOfficeWorld(world, { kind: 'all' }, 'needs-user');
    expect(needsOnly.showLounge).toBe(false);
    expect(needsOnly.zones.flatMap((z) => z.rooms.map((r) => r.id))).toEqual(['c-proj-b']);
  });

  it('enforces room state urgency precedence (attention > running > error > done > idle)', () => {
    expect(computeRoomState({ running: true, attention: 'approval', lastStatus: 'error' })).toBe('needs-user');
    expect(computeRoomState({ running: true, lastStatus: 'error' })).toBe('working');
    expect(computeRoomState({ running: false, lastStatus: 'error' })).toBe('error');
    expect(computeRoomState({ running: false, lastStatus: 'done' })).toBe('done');
    expect(computeRoomState({ running: false })).toBe('idle');
  });

  it('selects deterministic furnishing and fuses live Conversation SSE state cleanly', () => {
    expect(roomFurnishing({ mode: 'roundtable', agents: [] })).toBe('roundtable');
    expect(roomFurnishing({ mode: 'parallel', agents: [] })).toBe('studio');
    expect(roomFurnishing({ mode: 'relay', agents: [] })).toBe('workbench');

    const conv: Conversation = {
      id: 'live-1',
      title: 'Live Chat',
      createdAt: 100,
      updatedAt: 200,
      agents: [
        { id: 'ag-1', name: 'Claude', provider: 'claude', role: 'Engineer' },
        { id: 'ag-2', name: 'Codex', provider: 'codex', role: 'Reviewer' },
      ],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'edit', cwd: '/tmp' },
      messages: [
        {
          id: 'm1',
          author: { kind: 'agent', agentId: 'ag-2' },
          parts: [{ type: 'text', text: 'Reviewed.' }],
          createdAt: 120,
          status: 'done',
        },
        {
          id: 'm2',
          author: { kind: 'agent', agentId: 'ag-1' },
          parts: [{ type: 'tool', id: 't1', name: 'run_command', detail: 'npm test', status: 'running' }],
          createdAt: 150,
          status: 'streaming',
        },
      ],
      agentState: {},
      worktrees: {},
    };

    const room = buildLiveConversationRoom({ conv, groupId: 'proj-1', activeAgentIds: ['ag-1'], waitingApproval: false });
    expect(room.running).toBe(true);
    expect(room.state).toBe('working');
    expect(room.lastSpeakerId).toBe('ag-1');
    expect(room.handoffFromId).toBe('ag-2');
    expect(room.agents[0]?.state).toBe('working');
    expect(room.agents[0]?.activity).toBe('run_command');
    expect(room.agents[1]?.state).toBe('done');

    // Hand-back & policy-handoff attention detection in live Conversation fusion
    const handedConv: Conversation = {
      ...conv,
      messages: [
        {
          id: 'm-hb',
          author: { kind: 'system' },
          parts: [{ type: 'text', text: 'Handed back', handBack: 'relay' }],
          createdAt: 200,
          status: 'done',
        },
      ],
    };
    expect(buildLiveConversationRoom({ conv: handedConv, activeAgentIds: [] }).attention).toBe('handed-back');

    const policyConv: Conversation = {
      ...conv,
      messages: [
        {
          id: 'm-ph',
          author: { kind: 'agent', agentId: 'ag-1' },
          parts: [{ type: 'member-handoff', source: 'declared', options: [], status: 'pending' }],
          createdAt: 200,
          status: 'done',
        },
      ],
    };
    expect(buildLiveConversationRoom({ conv: policyConv, activeAgentIds: [] }).attention).toBe('policy-handoff');

    // Unresolved failed reply in the latest round requires user intervention -> needs-user (`reply-error`).
    const failedConv: Conversation = {
      ...conv,
      messages: [
        { id: 'u1', author: { kind: 'user' }, parts: [{ type: 'text', text: 'Run' }], createdAt: 100, status: 'done' },
        {
          id: 'm-err',
          author: { kind: 'agent', agentId: 'ag-1' },
          parts: [],
          createdAt: 150,
          status: 'error',
          error: 'Process crashed',
        },
        { id: 'm-ok', author: { kind: 'agent', agentId: 'ag-2' }, parts: [{ type: 'text', text: 'Done' }], createdAt: 160, status: 'done' },
      ],
    };
    const failedRoom = buildLiveConversationRoom({ conv: failedConv, activeAgentIds: [] });
    expect(failedRoom.attention).toBe('reply-error');
    expect(failedRoom.state).toBe('needs-user');
    expect(failedRoom.agents.find((a) => a.id === 'ag-1')?.state).toBe('needs-user');
    expect(failedRoom.agents.find((a) => a.id === 'ag-2')?.state).toBe('done');

    // A failed reply with an automatic usage_reset retry timer does NOT require user intervention.
    const autoRetryConv: Conversation = {
      ...failedConv,
      messages: [failedConv.messages[0]!, { ...failedConv.messages[1]!, limitRetryAt: Date.now() + 60_000 }],
    };
    expect(buildLiveConversationRoom({ conv: autoRetryConv, activeAgentIds: [] }).attention).toBeUndefined();

    // While running, stale non-blocking pause/asking does NOT mark the room needs-user.
    const runningPaused = buildLiveConversationRoom({
      conv: { ...conv, pause: { mode: 'relay', askers: ['ag-1'], rest: [], participants: ['ag-1', 'ag-2'], round: 1, rounds: 1 } },
      activeAgentIds: ['ag-1'],
    });
    expect(runningPaused.attention).toBeUndefined();
    expect(runningPaused.state).toBe('working');
  });

  it('produces non-overlapping 2.5D isometric campus geometry and stays fast under large scale (60 rooms / 240 agents)', () => {
    // Geometry sanity
    const origin = isoPoint(0, 0, 0);
    expect(origin).toEqual({ x: 0, y: 0 });
    expect(
      isoPoly([
        [0, 0],
        [1, 0],
        [1, 1],
      ]),
    ).toContain(',');

    // Stress & performance test: 6 projects + 4 groups + 60 rooms + 240 agents
    const groups: ConversationGroup[] = [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `p-${i}`,
        name: `Project ${i}`,
        task: { goal: `Goal ${i}`, since: 1000 + i },
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `g-${i}`,
        name: `Group ${i}`,
      })),
    ];
    const rooms: VirtualOfficeRoom[] = Array.from({ length: 60 }, (_, i) => ({
      id: `r-${i}`,
      title: `Conversation Room ${i}`,
      groupId: i < 50 ? groups[i % groups.length]!.id : undefined,
      updatedAt: 10_000 + i,
      mode: i % 3 === 0 ? 'roundtable' : i % 3 === 1 ? 'parallel' : 'relay',
      permission: 'edit',
      state: i % 7 === 0 ? 'working' : i % 11 === 0 ? 'needs-user' : 'idle',
      attention: i % 11 === 0 ? 'asking' : undefined,
      running: i % 7 === 0,
      agents: Array.from({ length: 4 }, (__, j) => ({
        id: `a-${i}-${j}`,
        name: `Agent${j}`,
        provider: (['claude', 'codex', 'grok', 'antigravity'] as const)[j]!,
        role: 'Engineer',
        state: i % 7 === 0 && j === 0 ? 'working' : 'idle',
      })),
    }));

    const t0 = performance.now();
    const world = buildUnifiedOffice({ generatedAt: Date.now(), groups, rooms });
    const sliced = sliceOfficeWorld(world, { kind: 'all' });
    const layout = layoutIsometricCampus(sliced);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(200);
    expect(layout.macroSpaces.map((m) => m.kind).sort()).toEqual(['groups', 'projects', 'standalone']);
    expect(layout.zones).toHaveLength(11);
    expect(layout.lounge).toBeDefined();
    // Break Lounge sits at exact center (0, 0)
    expect(layout.lounge!.gx + layout.lounge!.gw / 2).toBeCloseTo(0, 5);
    expect(layout.lounge!.gy + layout.lounge!.gd / 2).toBeCloseTo(0, 5);
    expect(layout.ring).toBeDefined();
    expect(layout.viewBox.width).toBeGreaterThan(0);
    expect(layout.viewBox.height).toBeGreaterThan(0);

    // Verify all 3 macro-spaces and the central Break Lounge are pairwise non-overlapping
    const topBoxes = [
      ...layout.macroSpaces.map((m) => ({ name: m.kind, gx: m.gx, gy: m.gy, gw: m.gw, gd: m.gd })),
      { name: 'lounge', gx: layout.lounge!.gx, gy: layout.lounge!.gy, gw: layout.lounge!.gw, gd: layout.lounge!.gd },
    ];
    for (let i = 0; i < topBoxes.length; i++) {
      const a = topBoxes[i]!;
      for (let j = i + 1; j < topBoxes.length; j++) {
        const b = topBoxes[j]!;
        const overlapX = a.gx < b.gx + b.gw && a.gx + a.gw > b.gx;
        const overlapY = a.gy < b.gy + b.gd && a.gy + a.gd > b.gy;
        expect(overlapX && overlapY, `${a.name} overlaps ${b.name}`).toBe(false);
      }
    }

    // Verify no two zones overlap on the isometric grid
    for (let i = 0; i < layout.zones.length; i++) {
      const a = layout.zones[i]!;
      for (let j = i + 1; j < layout.zones.length; j++) {
        const b = layout.zones[j]!;
        const overlapX = a.gx < b.gx + b.gw && a.gx + a.gw > b.gx;
        const overlapY = a.gy < b.gy + b.gd && a.gy + a.gd > b.gy;
        expect(overlapX && overlapY).toBe(false);
      }
    }

    // Verify every strolling agent stays strictly inside its own room or Break Lounge footprint,
    // while working agents stay anchored at their workstation.
    for (const z of layout.zones) {
      for (const r of z.rooms) {
        for (const s of r.seats) {
          expect(s.motion.targetGx).toBeGreaterThanOrEqual(r.gx);
          expect(s.motion.targetGx).toBeLessThanOrEqual(r.gx + r.gw);
          expect(s.motion.targetGy).toBeGreaterThanOrEqual(r.gy);
          expect(s.motion.targetGy).toBeLessThanOrEqual(r.gy + r.gd);
          if (s.agent.state === 'working' || s.agent.state === 'needs-user') {
            expect(s.motion.strollSec).toBe(0);
            expect(s.motion.dx).toBe(0);
            expect(s.motion.dy).toBe(0);
          } else {
            expect(s.motion.strollSec).toBeGreaterThan(0);
          }
        }
      }
    }
    for (const g of layout.lounge!.guests) {
      expect(g.motion.strollSec).toBeGreaterThan(0);
      expect(g.motion.targetGx).toBeGreaterThanOrEqual(layout.lounge!.gx);
      expect(g.motion.targetGx).toBeLessThanOrEqual(layout.lounge!.gx + layout.lounge!.gw);
      expect(g.motion.targetGy).toBeGreaterThanOrEqual(layout.lounge!.gy);
      expect(g.motion.targetGy).toBeLessThanOrEqual(layout.lounge!.gy + layout.lounge!.gd);
    }

    // Even an empty Unified HQ keeps all 3 permanent macro-spaces around the central Break Lounge
    const emptyLayout = layoutIsometricCampus(
      sliceOfficeWorld(buildUnifiedOffice({ generatedAt: 1, groups: [], rooms: [] }), { kind: 'all' }),
    );
    expect(emptyLayout.macroSpaces.map((m) => m.kind).sort()).toEqual(['groups', 'projects', 'standalone']);
    expect(emptyLayout.lounge).toBeDefined();
  });

  it('round-trips virtual office hash routes for all scopes including macro wings', () => {
    const routes = [
      { page: 'office' as const, scope: { kind: 'all' as const } },
      { page: 'office' as const, scope: { kind: 'macro' as const, macro: 'projects' as const } },
      { page: 'office' as const, scope: { kind: 'macro' as const, macro: 'groups' as const } },
      { page: 'office' as const, scope: { kind: 'macro' as const, macro: 'standalone' as const } },
      { page: 'office' as const, scope: { kind: 'project' as const, groupId: 'proj/1' } },
      { page: 'office' as const, scope: { kind: 'group' as const, groupId: 'grp-2' } },
      { page: 'office' as const, scope: { kind: 'conversation' as const, convId: 'conv-3' } },
    ];
    for (const r of routes) {
      expect(routeFromHash(hashFor(r))).toEqual(r);
    }
  });

  it('partitions large 328-room offices into <= 50-room floors with a central Break Lounge on every floor', () => {
    const groups: ConversationGroup[] = [
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `proj-${i}`,
        name: `Project ${i + 1}`,
        task: { goal: `Goal ${i + 1}`, since: 1000 + i },
      })),
      { id: 'proj-empty', name: 'Empty Project', task: { goal: 'TBD', since: 2000 } },
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `grp-${i}`,
        name: `Group ${i + 1}`,
      })),
    ];
    const rooms: VirtualOfficeRoom[] = Array.from({ length: 328 }, (_, i) => {
      const groupId = i < 40 ? `proj-${i % 10}` : i < 100 ? `grp-${(i - 40) % 12}` : undefined;
      const needsUser = i % 17 === 0 && i < 323; // 19 rooms
      return {
        id: `r-${i}`,
        title: `Room ${i + 1}`,
        ...(groupId ? { groupId } : {}),
        updatedAt: 10_000 + i,
        mode: i % 3 === 0 ? 'roundtable' : i % 3 === 1 ? 'parallel' : 'relay',
        permission: 'edit',
        state: needsUser ? 'needs-user' : i % 5 === 0 ? 'done' : 'idle',
        ...(needsUser ? { attention: 'asking' as const } : {}),
        running: false,
        agents: [
          {
            id: `a-${i}-0`,
            name: 'Claude',
            provider: 'claude',
            role: 'Engineer',
            state: needsUser ? 'needs-user' : 'idle',
          },
          {
            id: `a-${i}-1`,
            name: 'Codex',
            provider: 'codex',
            role: 'Reviewer',
            state: 'idle',
          },
        ],
      };
    });

    const t0 = performance.now();
    const world = buildUnifiedOffice({ generatedAt: Date.now(), groups, rooms });
    const sliced = sliceOfficeWorld(world, { kind: 'all' });
    const plan = partitionOfficeFloors(sliced);
    const floor1Layout = layoutIsometricCampus(plan.floors[0]!.sliced);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(120);
    expect(plan.multiFloor).toBe(true);
    expect(plan.maxRoomsPerFloor).toBe(OFFICE_MAX_ROOMS_PER_FLOOR);
    expect(plan.floors).toHaveLength(7); // ceil(328 / 50)
    expect(plan.floors.map((f) => f.sliced.summary.totalRooms)).toEqual([50, 50, 50, 50, 50, 50, 28]);

    // 1F surfaces all 19 needs-user rooms first
    expect(plan.floors[0]!.sliced.summary.needsUserRooms).toBe(19);
    // Exact disjoint complete partition across all 7 floors, every floor keeps its central Break Lounge
    const seen = new Set<string>();
    let hasEmptyProj = false;
    for (const fl of plan.floors) {
      expect(fl.sliced.summary.totalRooms).toBeLessThanOrEqual(OFFICE_MAX_ROOMS_PER_FLOOR);
      expect(fl.sliced.showLounge).toBe(true);
      expect(fl.sliced.loungeGuests.length).toBeGreaterThan(0);
      for (const z of fl.sliced.zones) {
        if (z.id === 'proj-empty') hasEmptyProj = true;
        for (const r of z.rooms) {
          expect(seen.has(r.id)).toBe(false);
          seen.add(r.id);
        }
      }
    }
    expect(seen.size).toBe(328);
    expect(hasEmptyProj).toBe(true);

    // Filtered Needs-you slice (19 rooms <= 50) stays single-floor without overview
    const needsPlan = partitionOfficeFloors(sliceOfficeWorld(world, { kind: 'all' }, 'needs-user'));
    expect(needsPlan.multiFloor).toBe(false);
    expect(needsPlan.floors).toHaveLength(1);
    expect(needsPlan.floors[0]!.sliced.summary.totalRooms).toBe(19);

    // Single-floor layout has balanced dimensions & precomputed room culling bounds
    expect(floor1Layout.lounge).toBeDefined();
    expect(floor1Layout.zones.flatMap((z) => z.rooms).every((r) => r.bounds.maxX > r.bounds.minX && r.bounds.maxY > r.bounds.minY)).toBe(
      true,
    );
  });

  it('computes adaptive LOD, dynamic maxZoom, and viewport frustum culling accurately for desktop and mobile', () => {
    // Small offices & single rooms always use full detail (exact boundary 16 vs 17)
    expect(computeOfficeLod({ totalRooms: 3, isSingleRoom: false, roomPx: 20 })).toBe('full');
    expect(computeOfficeLod({ totalRooms: 16, isSingleRoom: false, roomPx: 25 })).toBe('full');
    expect(computeOfficeLod({ totalRooms: 17, isSingleRoom: false, roomPx: 57.9 })).toBe('overview');
    expect(computeOfficeLod({ totalRooms: 17, isSingleRoom: false, roomPx: 58 })).toBe('medium');
    expect(computeOfficeLod({ totalRooms: 17, isSingleRoom: false, roomPx: 111.9 })).toBe('medium');
    expect(computeOfficeLod({ totalRooms: 17, isSingleRoom: false, roomPx: 112 })).toBe('full');
    expect(computeOfficeLod({ totalRooms: 50, isSingleRoom: true, roomPx: 18 })).toBe('full');

    // Exact floor cap boundaries (0, 50, 51 rooms, conversation scope, NaN cap guard, loungeGuests fallback when 1F is 100% busy)
    const emptyPlan = partitionOfficeFloors(
      sliceOfficeWorld(buildUnifiedOffice({ generatedAt: 1, groups: [], rooms: [] }), { kind: 'all' }),
    );
    expect(emptyPlan.multiFloor).toBe(false);
    expect(emptyPlan.floors).toHaveLength(1);

    const makeRooms = (n: number, busyCount = 0): VirtualOfficeRoom[] =>
      Array.from({ length: n }, (_, i) => ({
        id: `b-${i}`,
        title: `B ${i}`,
        updatedAt: 1000 + i,
        mode: 'roundtable',
        permission: 'read-only',
        state: i < busyCount ? 'working' : 'idle',
        running: i < busyCount,
        agents: [{ id: `ag-${i}`, name: `Agent${i}`, provider: 'claude', role: 'Dev', state: i < busyCount ? 'working' : 'idle' }],
      }));
    const exact50 = partitionOfficeFloors(
      sliceOfficeWorld(buildUnifiedOffice({ generatedAt: 1, groups: [], rooms: makeRooms(50) }), { kind: 'all' }),
    );
    expect(exact50.multiFloor).toBe(false);
    expect(exact50.floors).toHaveLength(1);

    const exact51 = partitionOfficeFloors(
      sliceOfficeWorld(buildUnifiedOffice({ generatedAt: 1, groups: [], rooms: makeRooms(51, 50) }), { kind: 'all' }),
    );
    expect(exact51.multiFloor).toBe(true);
    expect(exact51.floors).toHaveLength(2);
    expect(exact51.floors.map((f) => f.sliced.summary.totalRooms)).toEqual([50, 1]);
    // 1F has 50 busy rooms (0 local idle agents) -> falls back to building-level idle loungeGuests so 1F Break Lounge stays populated
    expect(exact51.floors[0]!.sliced.loungeGuests.length).toBeGreaterThan(0);

    // NaN cap falls back safely to default 50
    const nanPlan = partitionOfficeFloors(
      sliceOfficeWorld(buildUnifiedOffice({ generatedAt: 1, groups: [], rooms: makeRooms(51) }), { kind: 'all' }),
      Number.NaN,
    );
    expect(nanPlan.maxRoomsPerFloor).toBe(OFFICE_MAX_ROOMS_PER_FLOOR);
    expect(nanPlan.floors).toHaveLength(2);

    // Dynamic maxZoom allows zooming into individual rooms on large floors
    expect(officeMaxZoom({ width: 1000, height: 600 })).toBe(2.6);
    expect(officeMaxZoom({ width: 2800, height: 1800 })).toBeGreaterThanOrEqual(5);
    expect(officeMaxZoom({ width: 12000, height: 6000 })).toBeLessThanOrEqual(8);

    // Frustum culling narrows visible bounds when zoomed in and shifts opposite panX/panY (dragging right reveals left SVG content)
    const vb = { minX: -1500, minY: -800, width: 3000, height: 1600 };
    const visZoom1 = visibleSvgBounds({ viewBox: vb, viewportW: 390, viewportH: 640, zoom: 1, panX: 0, panY: 0, overscanRatio: 0 });
    const visZoom4 = visibleSvgBounds({ viewBox: vb, viewportW: 390, viewportH: 640, zoom: 4, panX: 0, panY: 0, overscanRatio: 0 });
    expect(visZoom4.maxX - visZoom4.minX).toBeLessThan((visZoom1.maxX - visZoom1.minX) * 0.3);
    expect(rectIntersects(visZoom4, { minX: -50, minY: -50, maxX: 50, maxY: 50 })).toBe(true);
    expect(rectIntersects(visZoom4, { minX: 1300, minY: 600, maxX: 1450, maxY: 700 })).toBe(false);

    const visPannedRight = visibleSvgBounds({
      viewBox: vb,
      viewportW: 800,
      viewportH: 600,
      zoom: 2,
      panX: 600,
      panY: -400,
      overscanRatio: 0,
    });
    // Center moves to (cx - panX / zoom, cy - panY / zoom) = (-300, +200)
    expect((visPannedRight.minX + visPannedRight.maxX) / 2).toBeCloseTo(-300, 3);
    expect((visPannedRight.minY + visPannedRight.maxY) / 2).toBeCloseTo(200, 3);
  });

  it('governs touch/pointer panning, bubbled lostpointercapture immunity, and pinch-to-pan transitions cleanly', () => {
    expect(officeDragThresholdPx('touch')).toBe(6);
    expect(officeDragThresholdPx('mouse')).toBe(4);
    expect(officeDragThresholdPx('pen')).toBe(4);

    // Touch, pen, and primary mouse start a drag on both empty canvas and SVG interactive targets (room plates, mascots, banners).
    for (const device of ['touch', 'pen', 'mouse-primary'] as const) {
      expect(officePointerDownAction({ device, target: 'canvas', activePointers: 0 })).toBe('start-drag');
      expect(officePointerDownAction({ device, target: 'svg-interactive', activePointers: 0 })).toBe('start-drag');
      expect(officePointerDownAction({ device, target: 'canvas', activePointers: 1 })).toBe('start-pinch');
      expect(officePointerDownAction({ device, target: 'svg-interactive', activePointers: 1 })).toBe('start-pinch');
      // Native HTML controls are always ignored (never tracked, no ghost pointers).
      expect(officePointerDownAction({ device, target: 'native-control', activePointers: 0 })).toBe('ignore');
      expect(officePointerDownAction({ device, target: 'native-control', activePointers: 1 })).toBe('ignore');
    }
    // Secondary mouse buttons never start stage gestures.
    expect(officePointerDownAction({ device: 'mouse-secondary', target: 'canvas', activePointers: 0 })).toBe('ignore');
    expect(officePointerDownAction({ device: 'mouse-secondary', target: 'svg-interactive', activePointers: 1 })).toBe('ignore');

    // Bubbled `lostpointercapture` from child SVG elements losing implicit touch capture NEVER aborts panning/pinching.
    expect(shouldReleaseLostCapture({ isOwnTarget: false, stillCaptured: true, isTracked: true })).toBe(false);
    expect(shouldReleaseLostCapture({ isOwnTarget: false, stillCaptured: false, isTracked: true })).toBe(false);
    expect(shouldReleaseLostCapture({ isOwnTarget: true, stillCaptured: true, isTracked: true })).toBe(false);
    expect(shouldReleaseLostCapture({ isOwnTarget: true, stillCaptured: false, isTracked: false })).toBe(false);
    expect(shouldReleaseLostCapture({ isOwnTarget: true, stillCaptured: false, isTracked: true })).toBe(true);

    // Release transitions: pending tap preserves click; active pan commits + suppresses click; pinch hands off smoothly to 1-finger pan.
    expect(officePointerReleaseOutcome({ mode: 'idle', remainingPointers: 0, isDragOwner: false })).toBe('noop');
    expect(officePointerReleaseOutcome({ mode: 'drag-pending', remainingPointers: 0, isDragOwner: true })).toBe('tap-end');
    expect(officePointerReleaseOutcome({ mode: 'drag-pending', remainingPointers: 1, isDragOwner: false })).toBe('noop');
    expect(officePointerReleaseOutcome({ mode: 'drag-panning', remainingPointers: 0, isDragOwner: true })).toBe('commit-and-suppress');
    expect(officePointerReleaseOutcome({ mode: 'drag-panning', remainingPointers: 1, isDragOwner: false })).toBe('noop');
    expect(officePointerReleaseOutcome({ mode: 'pinch', remainingPointers: 2, isDragOwner: false })).toBe('rebaseline-pinch');
    expect(officePointerReleaseOutcome({ mode: 'pinch', remainingPointers: 1, isDragOwner: false })).toBe('pinch-to-pan');
    expect(officePointerReleaseOutcome({ mode: 'pinch', remainingPointers: 0, isDragOwner: false })).toBe('commit-and-suppress');
  });
});

describe('GET /api/office HTTP API', () => {
  let app: ReturnType<typeof createApp>;
  let store: InstanceType<typeof Store>;
  let cwd: string;
  let seq = 0;
  const HOST = { host: '127.0.0.1:8787' };

  beforeEach(() => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    store = new Store(db);
    const hub = new Hub();
    const orchestrator = new Orchestrator(store, hub, settings);
    app = createApp({ auth: null, store, settings, hub, orchestrator, providers: new ProviderService(settings) });
    cwd = join(root, `ws-${++seq}`);
    mkdirSync(cwd, { recursive: true });
  });

  it('returns groups, projects, rooms, full agent roles, and recent speaker handoff metadata', async () => {
    const grp: ConversationGroup = { id: 'grp-design', name: 'Design Team' };
    const proj: ConversationGroup = {
      id: 'proj-core',
      name: 'Core Rewrite',
      task: { goal: 'Ship new engine', since: 1000, root: cwd },
    };
    store.createGroup(grp);
    store.createGroup(proj);

    const now = Date.now();
    const c1: Conversation = {
      id: 'conv-arch',
      title: 'Architecture Sync',
      createdAt: now - 3000,
      updatedAt: now - 1000,
      agents: [
        { id: 'a1', name: 'Codex', provider: 'codex', role: 'System Architect' },
        { id: 'a2', name: 'Claude', provider: 'claude', role: 'Builder Engineer' },
      ],
      settings: { mode: 'relay', rounds: 1, maxHops: 4, permission: 'edit', cwd },
      messages: [
        {
          id: 'm1',
          author: { kind: 'agent', agentId: 'a1' },
          parts: [{ type: 'text', text: 'Blueprint ready.' }],
          createdAt: now - 2000,
          status: 'done',
        },
        {
          id: 'm2',
          author: { kind: 'agent', agentId: 'a2' },
          parts: [{ type: 'text', text: 'Implementing now.' }],
          createdAt: now - 1000,
          status: 'done',
        },
      ],
      agentState: {},
      worktrees: {},
    };
    store.create(c1);
    store.moveToGroup(c1.id, proj.id);

    const c2: Conversation = {
      id: 'conv-mood',
      title: 'Moodboard Ideas',
      createdAt: now - 2000,
      updatedAt: now - 1500,
      agents: [{ id: 'a3', name: 'Grok', provider: 'grok', role: 'Visual Designer' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 2, permission: 'read-only', cwd },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    store.create(c2);
    store.moveToGroup(c2.id, grp.id);

    const res = await app.request('/api/office', { method: 'GET', headers: HOST });
    expect(res.status).toBe(200);
    const snap = (await res.json()) as VirtualOfficeSnapshot;
    expect(snap.groups.map((g) => g.id).sort()).toEqual([grp.id, proj.id].sort());
    expect(snap.rooms).toHaveLength(2);

    const r1 = snap.rooms.find((r) => r.id === c1.id)!;
    expect(r1.groupId).toBe(proj.id);
    expect(r1.mode).toBe('relay');
    expect(r1.lastSpeakerId).toBe('a2');
    expect(r1.handoffFromId).toBe('a1');
    expect(r1.agents.map((a) => [a.name, a.role, a.state])).toEqual([
      ['Codex', 'System Architect', 'done'],
      ['Claude', 'Builder Engineer', 'done'],
    ]);

    const r2 = snap.rooms.find((r) => r.id === c2.id)!;
    expect(r2.groupId).toBe(grp.id);
    expect(r2.agents[0]?.role).toBe('Visual Designer');

    // Verify streaming tool_name lookup (`p.tool_name`) scoped to active conversation IDs
    const cLive: Conversation = {
      id: 'conv-live-tool',
      title: 'Streaming Tool Room',
      createdAt: now - 500,
      updatedAt: now,
      agents: [{ id: 'a-live', name: 'Claude', provider: 'claude', role: 'Builder' }],
      settings: { mode: 'relay', rounds: 1, maxHops: 2, permission: 'edit', cwd },
      messages: [
        {
          id: 'm-stream',
          author: { kind: 'agent', agentId: 'a-live' },
          parts: [{ type: 'tool', id: 'tool-1', name: 'edit_file', detail: 'src/app.ts', status: 'running' }],
          createdAt: now,
          status: 'streaming',
        },
      ],
      agentState: {},
      worktrees: {},
    };
    store.create(cLive);
    // Scoped to activeConvIds -> returns the live tool name from `p.tool_name`
    const activeMeta = store.virtualOfficeMeta([cLive.id]);
    expect(activeMeta.streamingTools.get(cLive.id)?.get('a-live')).toBe('edit_file');
    // Failed reply without auto-retry surfaces in GET /api/office as needs-user (`reply-error`).
    const cFailed: Conversation = {
      id: 'conv-failed',
      title: 'Failed Turn Room',
      createdAt: now - 400,
      updatedAt: now,
      agents: [{ id: 'a-fail', name: 'Grok', provider: 'grok', role: 'Analyst' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 2, permission: 'read-only', cwd },
      messages: [
        { id: 'u-fail', author: { kind: 'user' }, parts: [{ type: 'text', text: 'Check' }], createdAt: now - 300, status: 'done' },
        {
          id: 'm-fail',
          author: { kind: 'agent', agentId: 'a-fail' },
          parts: [],
          createdAt: now - 100,
          status: 'error',
          error: 'Exit 1',
        },
      ],
      agentState: {},
      worktrees: {},
    };
    store.create(cFailed);
    const snapWithFail = (await (await app.request('/api/office', { method: 'GET', headers: HOST })).json()) as VirtualOfficeSnapshot;
    const rFail = snapWithFail.rooms.find((r) => r.id === cFailed.id)!;
    expect(rFail.attention).toBe('reply-error');
    expect(rFail.state).toBe('needs-user');
    expect(rFail.agents[0]?.state).toBe('needs-user');
    const needsFiltered = sliceOfficeWorld(buildUnifiedOffice(snapWithFail), { kind: 'all' }, 'needs-user');
    expect(needsFiltered.zones.flatMap((z) => z.rooms.map((r) => r.id))).toContain(cFailed.id);

    // Multi-round isolation: Round 1 error on a1 (idle in Round 2) must NOT highlight a1 as needs-user
    // when Round 2 fails on a2 (and a3 finishes with silent: 'quiet-pass').
    const cMultiRound: Conversation = {
      id: 'conv-multi-round',
      title: 'Multi Round Error Isolation',
      createdAt: now - 500,
      updatedAt: now,
      agents: [
        { id: 'mr-a1', name: 'Claude', provider: 'claude', role: 'Architect' },
        { id: 'mr-a2', name: 'Codex', provider: 'codex', role: 'Builder' },
        { id: 'mr-a3', name: 'Grok', provider: 'grok', role: 'Reviewer' },
      ],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 2, permission: 'read-only', cwd },
      messages: [
        { id: 'mr-u1', author: { kind: 'user' }, parts: [{ type: 'text', text: 'Round 1' }], createdAt: now - 400, status: 'done' },
        { id: 'mr-m1', author: { kind: 'agent', agentId: 'mr-a1' }, parts: [], createdAt: now - 350, status: 'error', error: 'Old R1 err' },
        { id: 'mr-u2', author: { kind: 'user' }, parts: [{ type: 'text', text: 'Round 2' }], createdAt: now - 200, status: 'done' },
        { id: 'mr-m2', author: { kind: 'agent', agentId: 'mr-a2' }, parts: [], createdAt: now - 150, status: 'error', error: 'New R2 err' },
        {
          id: 'mr-m3',
          author: { kind: 'agent', agentId: 'mr-a3' },
          parts: [{ type: 'text', text: '' }],
          createdAt: now - 100,
          status: 'done',
          silent: 'quiet-pass',
        },
      ],
      agentState: {},
      worktrees: {},
    };
    store.create(cMultiRound);
    const snapMulti = (await (await app.request('/api/office', { method: 'GET', headers: HOST })).json()) as VirtualOfficeSnapshot;
    const rMulti = snapMulti.rooms.find((r) => r.id === cMultiRound.id)!;
    expect(rMulti.attention).toBe('reply-error');
    expect(rMulti.agents.find((a) => a.id === 'mr-a1')?.state).toBe('error'); // historical R1 error, NOT needs-user
    expect(rMulti.agents.find((a) => a.id === 'mr-a2')?.state).toBe('needs-user'); // current R2 error -> needs-user
    expect(rMulti.agents.find((a) => a.id === 'mr-a3')?.state).toBe('done');

    // buildLiveConversationRoom() matches: historical policy-handoff clears after a new user message,
    // and current-round error isolation matches Orchestrator.virtualOffice().
    const liveWithOldHandoff = buildLiveConversationRoom({
      conv: {
        ...cMultiRound,
        messages: [
          { id: 'h-u1', author: { kind: 'user' }, parts: [{ type: 'text', text: 'R1' }], createdAt: 1, status: 'done' },
          {
            id: 'h-m1',
            author: { kind: 'agent', agentId: 'mr-a1' },
            parts: [{ type: 'member-handoff', source: 'api', reason: 'retry', options: [], status: 'pending' }],
            createdAt: 2,
            status: 'done',
          },
          { id: 'h-u2', author: { kind: 'user' }, parts: [{ type: 'text', text: 'R2' }], createdAt: 3, status: 'done' },
          {
            id: 'h-m2',
            author: { kind: 'agent', agentId: 'mr-a2' },
            parts: [{ type: 'text', text: 'All good' }],
            createdAt: 4,
            status: 'done',
          },
        ],
      },
      activeAgentIds: [],
    });
    expect(liveWithOldHandoff.attention).toBeUndefined();
    expect(liveWithOldHandoff.state).toBe('done');

    const liveMulti = buildLiveConversationRoom({ conv: cMultiRound, activeAgentIds: [] });
    expect(liveMulti.attention).toBe('reply-error');
    expect(liveMulti.agents.find((a) => a.id === 'mr-a1')?.state).toBe('error');
    expect(liveMulti.agents.find((a) => a.id === 'mr-a2')?.state).toBe('needs-user');
  });

  it('rejects unauthenticated requests when auth middleware is enabled', async () => {
    const db = openDatabase(':memory:');
    const auth = new AuthStore(db);
    const settings = new SettingsStore(db);
    const localStore = new Store(db);
    const hub = new Hub();
    const orchestrator = new Orchestrator(localStore, hub, settings);
    const guarded = createApp({
      auth,
      store: localStore,
      settings,
      hub,
      orchestrator,
      providers: new ProviderService(settings),
    });
    const res = await guarded.request('/api/office', { method: 'GET', headers: HOST });
    expect(res.status).toBe(401);
  });
});
