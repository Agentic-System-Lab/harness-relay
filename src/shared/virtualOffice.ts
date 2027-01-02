import { handBackReason } from './handBack';
import type {
  Conversation,
  ConversationGroup,
  ConversationSummary,
  VirtualOfficeAgentState,
  VirtualOfficeAttentionKind,
  VirtualOfficeFilter,
  VirtualOfficeMacroKind,
  VirtualOfficeMember,
  VirtualOfficeRoom,
  VirtualOfficeRoomState,
  VirtualOfficeScope,
  VirtualOfficeSnapshot,
} from './types';

/*
 * Pure 2.5D Isometric Virtual Office world model, subset slicer, and non-overlapping campus layout.
 *
 * Hierarchy & Subset Guarantee:
 * - Unified HQ (`all`) contains every Project Suite (`project`), every Group Wing (`group`),
 *   and the Open Studio (`other`) for standalone conversations, plus the campus Break Lounge.
 * - Project Office (`project`) is the exact subset containing that project's suite & task rooms.
 * - Group Office (`group`) is the exact subset containing that group's wing & conversation rooms.
 * - Conversation Office (`conversation`) is the exact subset containing that single conversation's room
 *   inside its parent suite/wing context.
 */

export type OfficeZoneKind = 'project' | 'group' | 'other';
export type OfficeMacroKind = VirtualOfficeMacroKind;
export type OfficeFurnishing = 'studio' | 'roundtable' | 'workbench';

export interface OfficeZone {
  id: string;
  kind: OfficeZoneKind;
  name: string;
  /** Optional goal snippet for project zones. */
  goal?: string;
  group?: ConversationGroup;
  rooms: VirtualOfficeRoom[];
  workingCount: number;
  needsUserCount: number;
}

export interface OfficeWorldSummary {
  totalZones: number;
  projectZones: number;
  groupZones: number;
  totalRooms: number;
  workingRooms: number;
  needsUserRooms: number;
  totalAgents: number;
  workingAgents: number;
}

export interface OfficeWorld {
  generatedAt: number;
  zones: OfficeZone[];
  roomsById: Map<string, VirtualOfficeRoom>;
  zoneByRoomId: Map<string, OfficeZone>;
  summary: OfficeWorldSummary;
}

export interface SlicedOfficeWorld {
  scope: VirtualOfficeScope;
  filter: VirtualOfficeFilter;
  zones: OfficeZone[];
  /** When viewing a single conversation, its parent project/group/other zone for breadcrumbs & drill-up. */
  parentZone?: OfficeZone;
  /** When viewing a single conversation, that room if found. */
  focusRoom?: VirtualOfficeRoom;
  /** Whether the campus Break Lounge is rendered alongside the workspaces. */
  showLounge: boolean;
  /** Idle mascot guests shown relaxing in the Break Lounge (capped to 3). */
  loungeGuests: VirtualOfficeMember[];
  summary: OfficeWorldSummary;
}

export const OTHER_ZONE_ID = '__other__';

/** Standard 2:1 isometric tile geometry (pixels per grid unit). */
export const ISO_TILE_W = 56;
export const ISO_TILE_H = 28;
export const ISO_ELEVATION = 26;

export interface IsoPoint2D {
  x: number;
  y: number;
}

/** Project isometric grid coordinates `(gx, gy, gz)` into 2D SVG coordinates. */
export function isoPoint(gx: number, gy: number, gz = 0): IsoPoint2D {
  return {
    x: (gx - gy) * (ISO_TILE_W / 2),
    y: (gx + gy) * (ISO_TILE_H / 2) - gz * ISO_ELEVATION,
  };
}

/** SVG `points` string for a polygon of isometric 3D points. */
export function isoPoly(pts: readonly [number, number, number?][]): string {
  return pts
    .map(([gx, gy, gz = 0]) => {
      const p = isoPoint(gx, gy, gz);
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    })
    .join(' ');
}

/** Determine the room's furnishing archetype from its mode and task role (deterministic). */
export function roomFurnishing(room: Pick<VirtualOfficeRoom, 'mode' | 'taskRole' | 'agents'>): OfficeFurnishing {
  if (room.taskRole === 'discovery' || room.mode === 'roundtable') return 'roundtable';
  if (room.mode === 'parallel' || room.agents.length >= 3) return 'studio';
  return 'workbench';
}

/** Compute room urgency state from attention & activity flags. */
export function computeRoomState(input: {
  running: boolean;
  attention?: VirtualOfficeAttentionKind;
  lastStatus?: string;
}): VirtualOfficeRoomState {
  if (input.attention) return 'needs-user';
  if (input.running) return 'working';
  if (input.lastStatus === 'error') return 'error';
  if (input.lastStatus === 'done') return 'done';
  return 'idle';
}

/** Build the unified OfficeWorld from a `VirtualOfficeSnapshot`. */
export function buildUnifiedOffice(snapshot: VirtualOfficeSnapshot): OfficeWorld {
  const roomsById = new Map<string, VirtualOfficeRoom>();
  for (const room of snapshot.rooms) roomsById.set(room.id, room);

  const grouped = new Map<string, VirtualOfficeRoom[]>();
  const standalone: VirtualOfficeRoom[] = [];
  const validGroupIds = new Set(snapshot.groups.map((g) => g.id));

  for (const room of snapshot.rooms) {
    if (room.groupId && validGroupIds.has(room.groupId)) {
      const list = grouped.get(room.groupId);
      if (list) list.push(room);
      else grouped.set(room.groupId, [room]);
    } else {
      standalone.push(room);
    }
  }

  const sortRooms = (list: VirtualOfficeRoom[]) =>
    [...list].sort((a, b) => {
      const rank = (r: VirtualOfficeRoom) => (r.state === 'needs-user' ? 0 : r.state === 'working' ? 1 : r.state === 'error' ? 2 : 3);
      const diff = rank(a) - rank(b);
      return diff !== 0 ? diff : b.updatedAt - a.updatedAt;
    });

  const zones: OfficeZone[] = [];
  const zoneByRoomId = new Map<string, OfficeZone>();

  const projectGroups = snapshot.groups.filter((g) => Boolean(g.task));
  const plainGroups = snapshot.groups.filter((g) => !g.task);

  const pushZone = (zone: OfficeZone) => {
    zones.push(zone);
    for (const r of zone.rooms) zoneByRoomId.set(r.id, zone);
  };

  for (const g of projectGroups) {
    const rooms = sortRooms(grouped.get(g.id) ?? []);
    pushZone({
      id: g.id,
      kind: 'project',
      name: g.name,
      goal: g.task?.goal,
      group: g,
      rooms,
      workingCount: rooms.filter((r) => r.running).length,
      needsUserCount: rooms.filter((r) => r.state === 'needs-user').length,
    });
  }

  for (const g of plainGroups) {
    const rooms = sortRooms(grouped.get(g.id) ?? []);
    pushZone({
      id: g.id,
      kind: 'group',
      name: g.name,
      group: g,
      rooms,
      workingCount: rooms.filter((r) => r.running).length,
      needsUserCount: rooms.filter((r) => r.state === 'needs-user').length,
    });
  }

  if (standalone.length > 0 || zones.length === 0) {
    const rooms = sortRooms(standalone);
    pushZone({
      id: OTHER_ZONE_ID,
      kind: 'other',
      name: '',
      rooms,
      workingCount: rooms.filter((r) => r.running).length,
      needsUserCount: rooms.filter((r) => r.state === 'needs-user').length,
    });
  }

  const summary = summarizeZones(zones);
  return { generatedAt: snapshot.generatedAt, zones, roomsById, zoneByRoomId, summary };
}

function summarizeZones(zones: readonly OfficeZone[]): OfficeWorldSummary {
  let projectZones = 0;
  let groupZones = 0;
  let totalRooms = 0;
  let workingRooms = 0;
  let needsUserRooms = 0;
  let totalAgents = 0;
  let workingAgents = 0;

  for (const z of zones) {
    if (z.kind === 'project') projectZones += 1;
    else if (z.kind === 'group') groupZones += 1;
    for (const r of z.rooms) {
      totalRooms += 1;
      if (r.running) workingRooms += 1;
      if (r.state === 'needs-user') needsUserRooms += 1;
      for (const a of r.agents) {
        totalAgents += 1;
        if (a.state === 'working') workingAgents += 1;
      }
    }
  }

  return {
    totalZones: zones.length,
    projectZones,
    groupZones,
    totalRooms,
    workingRooms,
    needsUserRooms,
    totalAgents,
    workingAgents,
  };
}

function roomMatchesFilter(room: VirtualOfficeRoom, filter: VirtualOfficeFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'working') return room.running || room.state === 'working';
  return room.state === 'needs-user';
}

function pickLoungeGuests(zones: readonly OfficeZone[]): VirtualOfficeMember[] {
  const seen = new Set<string>();
  const guests: VirtualOfficeMember[] = [];
  for (const z of zones) {
    for (const r of z.rooms) {
      if (r.running || r.state === 'needs-user') continue;
      for (const a of r.agents) {
        if (a.state !== 'idle' && a.state !== 'done') continue;
        const key = `${a.provider}:${a.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        guests.push(a);
        if (guests.length >= 3) return guests;
      }
    }
  }
  return guests;
}

/**
 * Extract an exact subset of the unified `OfficeWorld` for any scope (`all`, `project`, `group`, `conversation`).
 * Guarantees every room/zone in the sliced result originates directly from `world`.
 */
export function sliceOfficeWorld(world: OfficeWorld, scope: VirtualOfficeScope, filter: VirtualOfficeFilter = 'all'): SlicedOfficeWorld {
  if (scope.kind === 'conversation') {
    const room = world.roomsById.get(scope.convId);
    const parent = room ? world.zoneByRoomId.get(room.id) : undefined;
    if (!room || !parent) {
      return {
        scope,
        filter,
        zones: [],
        showLounge: false,
        loungeGuests: [],
        summary: summarizeZones([]),
      };
    }
    const singleZone: OfficeZone = {
      ...parent,
      rooms: [room],
      workingCount: room.running ? 1 : 0,
      needsUserCount: room.state === 'needs-user' ? 1 : 0,
    };
    return {
      scope,
      filter: 'all',
      zones: [singleZone],
      parentZone: parent,
      focusRoom: room,
      showLounge: false,
      loungeGuests: [],
      summary: summarizeZones([singleZone]),
    };
  }

  let candidateZones: OfficeZone[];
  if (scope.kind === 'macro') {
    const targetKind: OfficeZoneKind = scope.macro === 'projects' ? 'project' : scope.macro === 'groups' ? 'group' : 'other';
    candidateZones = world.zones.filter((z) => z.kind === targetKind);
  } else if (scope.kind === 'project') {
    candidateZones = world.zones.filter((z) => z.kind === 'project' && z.id === scope.groupId);
  } else if (scope.kind === 'group') {
    candidateZones = world.zones.filter((z) => z.kind === 'group' && z.id === scope.groupId);
  } else {
    candidateZones = world.zones;
  }

  const zones: OfficeZone[] = [];
  for (const z of candidateZones) {
    const rooms = z.rooms.filter((r) => roomMatchesFilter(r, filter));
    if (filter !== 'all' && rooms.length === 0) continue;
    zones.push({
      ...z,
      rooms,
      workingCount: rooms.filter((r) => r.running).length,
      needsUserCount: rooms.filter((r) => r.state === 'needs-user').length,
    });
  }

  const showLounge = scope.kind === 'all' && filter === 'all';
  return {
    scope,
    filter,
    zones,
    showLounge,
    loungeGuests: showLounge ? pickLoungeGuests(zones) : [],
    summary: summarizeZones(zones),
  };
}

/** Shared refresh-signature helper for Virtual Office views so every attention transition triggers a reload. */
export function officeConvSignature(
  conversations: readonly Pick<
    ConversationSummary,
    | 'id'
    | 'updatedAt'
    | 'running'
    | 'waiting'
    | 'asking'
    | 'confirmTeam'
    | 'blocked'
    | 'handedBack'
    | 'policyHandoff'
    | 'failedReply'
    | 'lastStatus'
    | 'lastSilent'
  >[],
): string {
  return conversations
    .map(
      (c) =>
        `${c.id}:${c.updatedAt}:${c.running ? 1 : 0}:${c.waiting ? 1 : 0}:${c.asking ? 1 : 0}:${c.confirmTeam ? 1 : 0}:${c.blocked ? 1 : 0}:${c.handedBack ? 1 : 0}:${c.policyHandoff ? 1 : 0}:${c.failedReply ? 1 : 0}:${c.lastStatus ?? ''}:${c.lastSilent ?? ''}`,
    )
    .join('|');
}

/**
 * Fuse a live `Conversation` (from ChatView SSE) into a `VirtualOfficeRoom` so the
 * conversation's own virtual office reacts immediately to streaming turns, tools, and approvals.
 */
export function buildLiveConversationRoom(input: {
  conv: Conversation;
  groupId?: string;
  activeAgentIds: readonly string[];
  waitingApproval?: boolean;
}): VirtualOfficeRoom {
  const { conv, groupId, activeAgentIds, waitingApproval } = input;
  const activeSet = new Set(activeAgentIds);
  const running = activeSet.size > 0;

  // Determine attention kind from live conversation state (matching Orchestrator.virtualOffice precedence:
  // strictly states that require user intervention before the conversation can proceed).
  let attention: VirtualOfficeAttentionKind | undefined;
  const lastAgentMsg = [...conv.messages].reverse().find((m) => m.author.kind === 'agent');
  const awaitingPlan = conv.messages.some((m) => m.plan?.awaitingConfirmation);
  // Scan only the current round (after the latest user message) to match Store.list().
  let pendingPolicyHandoff = false;
  const roundErrorAgentIds = new Set<string>();
  const seenRoundAgents = new Set<string>();
  for (let i = conv.messages.length - 1; i >= 0; i -= 1) {
    const m = conv.messages[i]!;
    if (m.author.kind === 'user') break;
    if (m.author.kind !== 'agent') continue;
    if (m.status !== 'streaming' && !pendingPolicyHandoff && m.parts.some((p) => p.type === 'member-handoff' && p.status === 'pending')) {
      pendingPolicyHandoff = true;
    }
    const key = m.author.agentId ?? '';
    if (!seenRoundAgents.has(key)) {
      seenRoundAgents.add(key);
      if (!running && m.status === 'error' && !m.silent && m.limitRetryAt === undefined) {
        roundErrorAgentIds.add(key);
      }
    }
  }
  const hasFailedRoundReply = roundErrorAgentIds.size > 0;
  if (waitingApproval) attention = 'approval';
  else if (awaitingPlan) attention = 'confirm-team';
  else if (!running && conv.pause) attention = 'asking';
  else if (!running && lastAgentMsg?.parts.some((p) => p.type === 'progress' && p.status === 'blocked')) attention = 'blocked';
  else if (!running && pendingPolicyHandoff) attention = 'policy-handoff';
  else if (!running && handBackReason(conv.messages)) attention = 'handed-back';
  else if (!running && hasFailedRoundReply) attention = 'reply-error';

  // Find latest 2 distinct agent speakers for relay/handoff visualization.
  const speakers: string[] = [];
  for (let i = conv.messages.length - 1; i >= 0 && speakers.length < 2; i -= 1) {
    const m = conv.messages[i]!;
    if (m.author.kind === 'agent' && m.author.agentId) {
      if (!speakers.includes(m.author.agentId)) speakers.push(m.author.agentId);
    }
  }
  const lastSpeakerId = speakers[0];
  const handoffFromId = speakers.length >= 2 ? speakers[1] : undefined;

  // Extract latest tool / status activity per active agent from streaming messages.
  const activityByAgent = new Map<string, string>();
  const statusByAgent = new Map<string, string>();
  for (let i = conv.messages.length - 1; i >= 0; i -= 1) {
    const m = conv.messages[i]!;
    if (m.author.kind !== 'agent' || !m.author.agentId) continue;
    const aid = m.author.agentId;
    if (!statusByAgent.has(aid)) statusByAgent.set(aid, m.status);
    if (!activityByAgent.has(aid) && (m.status === 'streaming' || activeSet.has(aid))) {
      for (let p = m.parts.length - 1; p >= 0; p -= 1) {
        const part = m.parts[p]!;
        if (part.type === 'tool') {
          activityByAgent.set(aid, part.name);
          break;
        }
      }
    }
  }

  const anyRoundErrorAgent = attention === 'reply-error' && conv.agents.some((a) => roundErrorAgentIds.has(a.id));
  const agents: VirtualOfficeMember[] = conv.agents.map((a) => {
    const isWorking = activeSet.has(a.id);
    const msgStatus = statusByAgent.get(a.id);
    let state: VirtualOfficeAgentState = 'idle';
    if (isWorking) state = 'working';
    else if (attention === 'reply-error' && (roundErrorAgentIds.has(a.id) || (!anyRoundErrorAgent && a.id === lastSpeakerId)))
      state = 'needs-user';
    else if (attention && attention !== 'reply-error' && a.id === lastSpeakerId) state = 'needs-user';
    else if (msgStatus === 'error') state = 'error';
    else if (msgStatus === 'done') state = 'done';
    return {
      id: a.id,
      name: a.name,
      provider: a.provider,
      role: a.role,
      ...(a.followsLead ? { isLead: true } : {}),
      state,
      ...(activityByAgent.get(a.id) ? { activity: activityByAgent.get(a.id) } : {}),
    };
  });

  return {
    id: conv.id,
    title: conv.title,
    ...(groupId ? { groupId } : {}),
    updatedAt: conv.updatedAt,
    mode: conv.settings.mode,
    permission: conv.settings.permission,
    ...(conv.taskRole ? { taskRole: conv.taskRole } : {}),
    state: computeRoomState({ running, attention, lastStatus: lastAgentMsg?.status }),
    ...(attention ? { attention } : {}),
    running,
    agents,
    ...(lastSpeakerId ? { lastSpeakerId } : {}),
    ...(handoffFromId ? { handoffFromId } : {}),
  };
}

// --- 2.5D Isometric Campus Layout Geometry ---------------------------------------

export interface AgentStrollMotion {
  /** Isometric target coordinates `(targetGx, targetGy)` strictly within the room or lounge floor. */
  targetGx: number;
  targetGy: number;
  /** 2D SVG pixel offset from home `(gx, gy)` to `(targetGx, targetGy)`. */
  dx: number;
  dy: number;
  /** Total stroll cycle duration in seconds (`0` when anchored at workstation). */
  strollSec: number;
  /** Deterministic negative phase offset in seconds so characters stroll naturally out of sync. */
  delaySec: number;
  /** Deterministic negative phase offset in seconds for breathing/working bounce. */
  bobDelaySec: number;
}

export interface PositionedRoom {
  room: VirtualOfficeRoom;
  zoneId: string;
  zoneKind: OfficeZoneKind;
  furnishing: OfficeFurnishing;
  /** Isometric grid origin & footprint (in tiles). */
  gx: number;
  gy: number;
  gw: number;
  gd: number;
  /** Precomputed 2D SVG bounding box (including walls, sprites, and room plates) for fast frustum culling. */
  bounds: SvgRect;
  /** Normalized seat anchors inside the room for each agent (`u, v` in 0..1) plus deterministic stroll motion. */
  seats: { agent: VirtualOfficeMember; gx: number; gy: number; facing: 'se' | 'sw'; motion: AgentStrollMotion }[];
}

export interface PositionedZone {
  zone: OfficeZone;
  gx: number;
  gy: number;
  gw: number;
  gd: number;
  /** Precomputed 2D SVG bounding box for fast frustum culling. */
  bounds: SvgRect;
  rooms: PositionedRoom[];
}

export interface PositionedLounge {
  gx: number;
  gy: number;
  gw: number;
  gd: number;
  guests: { agent: VirtualOfficeMember; gx: number; gy: number; motion: AgentStrollMotion }[];
}

export interface PositionedMacroSpace {
  kind: OfficeMacroKind;
  gx: number;
  gy: number;
  gw: number;
  gd: number;
  zones: PositionedZone[];
}

export interface ConcentricRingGuide {
  cx: number;
  cy: number;
  innerRx: number;
  innerRy: number;
  outerRx: number;
  outerRy: number;
  spokes: { x1: number; y1: number; x2: number; y2: number }[];
}

export interface CampusDeck {
  /** Single continuous raised floor slab connecting all macro-wings and the central Break Lounge. */
  gx: number;
  gy: number;
  gw: number;
  gd: number;
  /** Physical walkable corridor runners bridging the central Break Lounge to each macro-space entrance. */
  corridors: { gx: number; gy: number; gw: number; gd: number }[];
  /** Potted plants flanking the central courtyard walkways. */
  decorPlants: { gx: number; gy: number }[];
}

export interface IsometricCampusLayout {
  /** Unified continuous studio floor connecting all wings & central Break Lounge (`all` scope). */
  deck?: CampusDeck;
  /** Top-level permanent macro-spaces (`projects`, `groups`, `standalone`) in Unified HQ view. */
  macroSpaces: PositionedMacroSpace[];
  /** All positioned zones in back-to-front painter's order. */
  zones: PositionedZone[];
  lounge?: PositionedLounge;
  /** Subtle concentric plaza & radial walkway geometry centered on the Break Lounge (`all` scope). */
  ring?: ConcentricRingGuide;
  viewBox: { minX: number; minY: number; width: number; height: number };
}

/** Deterministic 32-bit FNV-1a hash for staggered character motion phases. */
function motionHash(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function buildAgentMotion(input: {
  seed: string;
  homeGx: number;
  homeGy: number;
  bounds: { minGx: number; maxGx: number; minGy: number; maxGy: number };
  strolls: boolean;
  explicitTarget?: { gx: number; gy: number };
  minSec?: number;
  maxSec?: number;
}): AgentStrollMotion {
  const { seed, homeGx, homeGy, bounds, strolls, explicitTarget, minSec = 10.5, maxSec = 15.5 } = input;
  const h = motionHash(seed);
  const bobDelaySec = -Math.round((((h >>> 8) % 280) / 100) * 100) / 100;

  if (!strolls) {
    return { targetGx: homeGx, targetGy: homeGy, dx: 0, dy: 0, strollSec: 0, delaySec: 0, bobDelaySec };
  }

  let targetGx: number;
  let targetGy: number;
  if (explicitTarget) {
    targetGx = clamp(explicitTarget.gx, bounds.minGx, bounds.maxGx);
    targetGy = clamp(explicitTarget.gy, bounds.minGy, bounds.maxGy);
  } else {
    const midGx = (bounds.minGx + bounds.maxGx) / 2;
    const midGy = (bounds.minGy + bounds.maxGy) / 2;
    const dirX = homeGx <= midGx ? 1 : -1;
    const dirY = homeGy <= midGy ? 1 : -1;
    const stepX = 0.45 + (h % 35) / 100;
    const stepY = 0.35 + ((h >>> 5) % 35) / 100;
    // Alternate between primarily X-axis, Y-axis, and diagonal strolls so roommates never collide.
    const axisMode = h % 3;
    const rawGx = axisMode === 1 ? homeGx + dirX * stepX * 0.35 : homeGx + dirX * stepX;
    const rawGy = axisMode === 0 ? homeGy + dirY * stepY * 0.35 : homeGy + dirY * stepY;
    targetGx = clamp(rawGx, bounds.minGx, bounds.maxGx);
    targetGy = clamp(rawGy, bounds.minGy, bounds.maxGy);
  }

  const p0 = isoPoint(homeGx, homeGy, 0);
  const p1 = isoPoint(targetGx, targetGy, 0);
  const dx = Math.round((p1.x - p0.x) * 10) / 10;
  const dy = Math.round((p1.y - p0.y) * 10) / 10;
  const strollSec = Math.round((minSec + ((h % 100) / 100) * (maxSec - minSec)) * 10) / 10;
  const delaySec = -Math.round((((h >>> 16) % 100) / 100) * strollSec * 10) / 10;

  return { targetGx, targetGy, dx, dy, strollSec, delaySec, bobDelaySec };
}

/** Deterministic non-overlapping seat positions & bounded stroll motions inside a room of size `(gw, gd)`. */
export function roomAgentSeats(
  room: VirtualOfficeRoom,
  gx: number,
  gy: number,
  gw: number,
  gd: number,
  furnishing: OfficeFurnishing,
): { agent: VirtualOfficeMember; gx: number; gy: number; facing: 'se' | 'sw'; motion: AgentStrollMotion }[] {
  const agents = room.agents;
  if (agents.length === 0) return [];

  // Normalized (u, v) slots spread along the isometric horizontal axis (u - v) so adjacent characters
  // and their nameplates never overlap in 2D projection, while staying inside the room walls.
  const presets: Record<OfficeFurnishing, readonly [number, number, 'se' | 'sw'][]> = {
    roundtable: [
      [0.24, 0.64, 'se'],
      [0.68, 0.28, 'sw'],
      [0.32, 0.28, 'se'],
      [0.68, 0.68, 'sw'],
      [0.5, 0.22, 'se'],
      [0.5, 0.78, 'sw'],
      [0.22, 0.44, 'se'],
      [0.78, 0.5, 'sw'],
    ],
    studio: [
      [0.24, 0.62, 'se'],
      [0.68, 0.3, 'sw'],
      [0.3, 0.28, 'se'],
      [0.68, 0.68, 'sw'],
      [0.48, 0.48, 'se'],
      [0.52, 0.22, 'se'],
      [0.22, 0.42, 'se'],
      [0.76, 0.52, 'sw'],
    ],
    workbench: [
      [0.26, 0.62, 'se'],
      [0.68, 0.32, 'sw'],
      [0.32, 0.28, 'se'],
      [0.66, 0.68, 'sw'],
      [0.48, 0.76, 'se'],
      [0.24, 0.4, 'se'],
    ],
  };

  const bounds = {
    minGx: gx + gw * 0.18,
    maxGx: gx + gw * 0.82,
    minGy: gy + gd * 0.2,
    maxGy: gy + gd * 0.8,
  };
  const slots = presets[furnishing];
  return agents.slice(0, 8).map((agent, idx) => {
    const slot = slots[idx % slots.length]!;
    const homeGx = gx + gw * slot[0];
    const homeGy = gy + gd * slot[1];
    const strolls = agent.state === 'idle' || agent.state === 'done';
    return {
      agent,
      gx: homeGx,
      gy: homeGy,
      facing: slot[2],
      motion: buildAgentMotion({
        seed: `${room.id}:${agent.id}:${agent.name}:${idx}`,
        homeGx,
        homeGy,
        bounds,
        strolls,
      }),
    };
  });
}

/**
 * Lay out every visible zone, nested room, and central Break Lounge onto a guaranteed
 * non-overlapping 2.5D isometric grid in back-to-front painter's order.
 *
 * In Unified HQ (`all`), the Break Lounge sits at the exact center `(0, 0)` and the three
 * permanent dynamic macro-spaces (`projects`, `groups`, `standalone`) orbit around it in a
 * 120° concentric ring, growing dynamically as new projects, groups, or conversations are added.
 */
export function layoutIsometricCampus(sliced: SlicedOfficeWorld): IsometricCampusLayout {
  const isSingleRoom = sliced.scope.kind === 'conversation';
  const roomW = isSingleRoom ? 7.0 : 4.5;
  const roomD = isSingleRoom ? 5.8 : 3.9;
  const roomGap = 1.1;
  const zonePad = isSingleRoom ? 0.6 : 0.78;
  const innerZoneGap = 1.65;
  const macroPad = 0.95;

  const sizeZone = (zone: OfficeZone) => {
    const count = Math.max(1, zone.rooms.length);
    const cols = isSingleRoom ? 1 : count <= 2 ? count : Math.min(Math.ceil(Math.sqrt(count)), 8);
    const rows = Math.ceil(count / cols);
    const gw = zonePad * 2 + cols * roomW + (cols - 1) * roomGap;
    const gd = zonePad * 2 + rows * roomD + (rows - 1) * roomGap;
    return { zone, cols, rows, gw, gd };
  };

  const materializeZone = (item: ReturnType<typeof sizeZone>, zx: number, zy: number): PositionedZone => {
    const positionedRooms: PositionedRoom[] = item.zone.rooms.map((room, i) => {
      const col = i % item.cols;
      const row = Math.floor(i / item.cols);
      const rx = zx + zonePad + col * (roomW + roomGap);
      const ry = zy + zonePad + row * (roomD + roomGap);
      const furnishing = roomFurnishing(room);
      return {
        room,
        zoneId: item.zone.id,
        zoneKind: item.zone.kind,
        furnishing,
        gx: rx,
        gy: ry,
        gw: roomW,
        gd: roomD,
        bounds: isoBoxBounds2D(rx, ry, roomW, roomD, 2.3, 46),
        seats: roomAgentSeats(room, rx, ry, roomW, roomD, furnishing),
      };
    });
    positionedRooms.sort((a, b) => a.gx + a.gy - (b.gx + b.gy));
    return {
      zone: item.zone,
      gx: zx,
      gy: zy,
      gw: item.gw,
      gd: item.gd,
      bounds: isoBoxBounds2D(zx, zy, item.gw, item.gd, 2.8, 56),
      rooms: positionedRooms,
    };
  };

  /** Pack child zones inside a dynamic macro-space container and return its footprint + relative offsets. */
  const packMacroInner = (zones: OfficeZone[], preferCols: number) => {
    if (zones.length === 0) {
      return { gw: 6.2, gd: 4.8, items: [] as { item: ReturnType<typeof sizeZone>; rx: number; ry: number }[] };
    }
    const sized = zones.map(sizeZone);
    const maxCols = Math.max(1, Math.min(preferCols, sized.length));
    const items: { item: ReturnType<typeof sizeZone>; rx: number; ry: number }[] = [];
    let col = 0;
    let cx = macroPad;
    let cy = macroPad;
    let rowDepth = 0;
    let maxW = 0;
    let maxD = 0;

    for (const item of sized) {
      if (col >= maxCols) {
        col = 0;
        cx = macroPad;
        cy += rowDepth + innerZoneGap;
        rowDepth = 0;
      }
      items.push({ item, rx: cx, ry: cy });
      maxW = Math.max(maxW, cx + item.gw + macroPad);
      maxD = Math.max(maxD, cy + item.gd + macroPad);
      cx += item.gw + innerZoneGap;
      rowDepth = Math.max(rowDepth, item.gd);
      col += 1;
    }
    return { gw: maxW, gd: maxD, items };
  };

  const macroSpaces: PositionedMacroSpace[] = [];
  let placedZones: PositionedZone[] = [];
  let lounge: PositionedLounge | undefined;
  let ring: ConcentricRingGuide | undefined;
  let deck: CampusDeck | undefined;

  if (sliced.scope.kind === 'all') {
    const projectZones = sliced.zones.filter((z) => z.kind === 'project');
    const groupZones = sliced.zones.filter((z) => z.kind === 'group');
    const standaloneZones = sliced.zones.filter((z) => z.kind === 'other');

    // Central Break Lounge sits at the exact center (0, 0) connected via cozy flush oak hallways to all 3 wings.
    const loungeHalf = 2.45;
    const ringClearance = 3.85;

    if (sliced.showLounge) {
      const lx = -loungeHalf;
      const ly = -loungeHalf;
      const lw = loungeHalf * 2;
      const ld = loungeHalf * 2;
      // Cozy Break Lounge patrol paths between espresso bar, sage sofa, and coffee table.
      const guestPaths: readonly { home: [number, number]; target: [number, number] }[] = [
        { home: [0.34, 0.62], target: [0.42, 0.36] }, // Coffee bar <-> lounge rug
        { home: [0.68, 0.58], target: [0.52, 0.76] }, // Sofa <-> coffee table
        { home: [0.5, 0.8], target: [0.36, 0.68] }, // Rug front <-> espresso counter
      ];
      const loungeBounds = {
        minGx: lx + lw * 0.26,
        maxGx: lx + lw * 0.82,
        minGy: ly + ld * 0.28,
        maxGy: ly + ld * 0.82,
      };
      lounge = {
        gx: lx,
        gy: ly,
        gw: lw,
        gd: ld,
        guests: sliced.loungeGuests.slice(0, 3).map((agent, idx) => {
          const path = guestPaths[idx % guestPaths.length]!;
          const homeGx = lx + lw * path.home[0];
          const homeGy = ly + ld * path.home[1];
          return {
            agent,
            gx: homeGx,
            gy: homeGy,
            motion: buildAgentMotion({
              seed: `lounge:${agent.id}:${agent.name}:${idx}`,
              homeGx,
              homeGy,
              bounds: loungeBounds,
              strolls: true,
              explicitTarget: { gx: lx + lw * path.target[0], gy: ly + ld * path.target[1] },
              minSec: 11,
              maxSec: 15,
            }),
          };
        }),
      };
    }

    const pPack = packMacroInner(projectZones, projectZones.length <= 2 ? 1 : Math.min(Math.ceil(Math.sqrt(projectZones.length)), 4));
    const gPack = packMacroInner(groupZones, groupZones.length <= 2 ? 2 : Math.min(Math.ceil(Math.sqrt(groupZones.length)), 4));
    const sPack = packMacroInner(standaloneZones, 1);

    // Mathematically disjoint 120° concentric placement around the center (0, 0):
    // 1. Projects Macro-Space (10 o'clock): strictly x <= -ringClearance
    const pOriginX = -ringClearance - pPack.gw;
    const pOriginY = -pPack.gd * 0.52;

    // 2. Groups Macro-Space (2 o'clock): strictly x >= -ringClearance + 1.0 and y <= -ringClearance
    const gOriginX = Math.max(-ringClearance + 1.0, -gPack.gw * 0.34);
    const gOriginY = -ringClearance - gPack.gd;

    // 3. Standalone Macro-Space (6 o'clock): strictly x >= -ringClearance + 1.0 and y >= +ringClearance,
    // centered across gx = 0 so the south hallway connects flush into its entrance for any room count.
    const sOriginX = Math.max(-ringClearance + 1.0, -sPack.gw * 0.44);
    const sOriginY = ringClearance;

    const specs: { kind: OfficeMacroKind; ox: number; oy: number; pack: ReturnType<typeof packMacroInner> }[] = [
      { kind: 'projects', ox: pOriginX, oy: pOriginY, pack: pPack },
      { kind: 'groups', ox: gOriginX, oy: gOriginY, pack: gPack },
      { kind: 'standalone', ox: sOriginX, oy: sOriginY, pack: sPack },
    ];

    for (const sp of specs) {
      const zList = sp.pack.items.map(({ item, rx, ry }) => materializeZone(item, sp.ox + rx, sp.oy + ry));
      zList.sort((a, b) => a.gx + a.gy - (b.gx + b.gy));
      macroSpaces.push({
        kind: sp.kind,
        gx: sp.ox,
        gy: sp.oy,
        gw: sp.pack.gw,
        gd: sp.pack.gd,
        zones: zList,
      });
    }

    // Painter's order across macro-spaces (back-to-front).
    macroSpaces.sort((a, b) => a.gx + a.gy - (b.gx + b.gy));
    placedZones = macroSpaces.flatMap((m) => m.zones);
    placedZones.sort((a, b) => a.gx + a.gy - (b.gx + b.gy));

    // Interlocking Candidate A central honey-oak hallway hub + 3 flush oak hallway connectors
    // (no wasted outer bounding slab — every tile belongs to the cozy cutaway architectural floorplan).
    const hubHalf = loungeHalf + 0.55;
    const corHalf = 1.25;
    deck = {
      gx: -hubHalf,
      gy: -hubHalf,
      gw: hubHalf * 2,
      gd: hubHalf * 2,
      corridors: [
        // Central atrium hallway to Projects Wing (west/10 o'clock)
        { gx: -ringClearance - 0.12, gy: -corHalf, gw: ringClearance - hubHalf + 0.24, gd: corHalf * 2 },
        // Central atrium hallway to Groups Wing (north/2 o'clock)
        { gx: -corHalf, gy: -ringClearance - 0.12, gw: corHalf * 2, gd: ringClearance - hubHalf + 0.24 },
        // Central atrium hallway to Standalone Wing (south/6 o'clock)
        { gx: -corHalf, gy: hubHalf - 0.12, gw: corHalf * 2, gd: ringClearance - hubHalf + 0.24 },
      ],
      decorPlants: [
        { gx: -hubHalf + 0.35, gy: -hubHalf + 0.35 },
        { gx: hubHalf - 0.35, gy: -hubHalf + 0.35 },
        { gx: -hubHalf + 0.35, gy: hubHalf - 0.35 },
        { gx: hubHalf - 0.35, gy: hubHalf - 0.35 },
      ],
    };

    // Subtle concentric center coordinate metadata (rendered cleanly with no colliding rings).
    const center2D = isoPoint(0, 0, 0);
    const spokes = macroSpaces.map((m) => {
      const target = isoPoint(m.gx + m.gw / 2, m.gy + m.gd / 2, 0);
      return { x1: center2D.x, y1: center2D.y, x2: target.x, y2: target.y };
    });
    ring = {
      cx: center2D.x,
      cy: center2D.y,
      innerRx: 0,
      innerRy: 0,
      outerRx: 0,
      outerRy: 0,
      spokes,
    };
  } else if (sliced.scope.kind === 'macro') {
    // Focused macro-space wing (projects / groups / standalone): render that wing cleanly centered.
    const preferCols = sliced.scope.macro === 'standalone' ? 1 : Math.min(Math.max(2, Math.ceil(Math.sqrt(sliced.zones.length))), 4);
    const pack = packMacroInner(sliced.zones, preferCols);
    const zList = pack.items.map(({ item, rx, ry }) => materializeZone(item, rx, ry));
    zList.sort((a, b) => a.gx + a.gy - (b.gx + b.gy));
    macroSpaces.push({
      kind: sliced.scope.macro,
      gx: 0,
      gy: 0,
      gw: pack.gw,
      gd: pack.gd,
      zones: zList,
    });
    placedZones = zList;
  } else {
    // Subset views (project / group / conversation): render the exact sliced zone cleanly centered.
    const sized = sliced.zones.map(sizeZone);
    let cursorX = 0;
    for (const item of sized) {
      placedZones.push(materializeZone(item, cursorX, 0));
      cursorX += item.gw + innerZoneGap;
    }
    placedZones.sort((a, b) => a.gx + a.gy - (b.gx + b.gy));
  }

  // Compute exact SVG viewBox covering floor slabs, wall heights, macro banners, and bottom shadows.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const includeBox = (gx: number, gy: number, gw: number, gd: number, maxZ = 2.8) => {
    const corners: [number, number, number][] = [
      [gx, gy, 0],
      [gx + gw, gy, 0],
      [gx, gy + gd, 0],
      [gx + gw, gy + gd, 0],
      [gx, gy, maxZ],
      [gx + gw, gy, maxZ],
      [gx, gy + gd, maxZ],
      [gx + gw, gy + gd, maxZ],
    ];
    for (const [cx, cy, cz] of corners) {
      const p = isoPoint(cx, cy, cz);
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  };

  if (deck) includeBox(deck.gx, deck.gy, deck.gw, deck.gd, 3.2);
  for (const m of macroSpaces) includeBox(m.gx, m.gy, m.gw, m.gd, 3.2);
  for (const z of placedZones) includeBox(z.gx, z.gy, z.gw, z.gd, 3.0);
  if (lounge) includeBox(lounge.gx, lounge.gy, lounge.gw, lounge.gd, 2.2);

  if (!Number.isFinite(minX)) {
    minX = -240;
    minY = -120;
    maxX = 240;
    maxY = 200;
  }

  const isSubset = sliced.scope.kind !== 'all';
  const padX = isSingleRoom ? 26 : isSubset ? 42 : 52;
  const padTop = isSingleRoom ? 24 : isSubset ? 36 : 44;
  const padBottom = isSingleRoom ? 24 : isSubset ? 36 : 56;

  return {
    deck,
    macroSpaces,
    zones: placedZones,
    lounge,
    ring,
    viewBox: {
      minX: Math.floor(minX - padX),
      minY: Math.floor(minY - padTop),
      width: Math.ceil(maxX - minX + padX * 2),
      height: Math.ceil(maxY - minY + padTop + padBottom),
    },
  };
}

// --- Multi-Floor Office Building Partition & Viewport LOD / Frustum Culling ------

/** Maximum number of conversation rooms placed on a single virtual office floor. */
export const OFFICE_MAX_ROOMS_PER_FLOOR = 50;

export interface SvgRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type OfficeLod = 'overview' | 'medium' | 'full';

export interface OfficeFloorHighlight {
  id: string;
  name: string;
  kind: 'project' | 'group';
  roomCount: number;
  needsUserCount: number;
  workingCount: number;
}

export interface OfficeFloor {
  /** 1-based floor number (`1` = 1F, `2` = 2F, ...). */
  floor: number;
  /** Total number of floors in this building slice. */
  totalFloors: number;
  /** Exact `SlicedOfficeWorld` subset rendered on this floor (at most `maxRoomsPerFloor` rooms, with its own central Break Lounge when `sliced.showLounge` is true). */
  sliced: SlicedOfficeWorld;
  projectRooms: number;
  groupRooms: number;
  standaloneRooms: number;
  /** Highlighted named projects/groups located on this floor (up to 4). */
  highlights: OfficeFloorHighlight[];
  /** Ordered room states on this floor (for compact mini-floorplan heat dots). */
  roomStates: VirtualOfficeRoomState[];
}

export interface OfficeBuildingPlan {
  /** `true` when the sliced view exceeds `maxRoomsPerFloor` and splits into multiple floors. */
  multiFloor: boolean;
  /** Maximum rooms allowed per floor for this plan. */
  maxRoomsPerFloor: number;
  /** Ordered floors `1F..NF`; always contains at least 1 entry. */
  floors: OfficeFloor[];
  /** Overall summary across all floors (matches `sliced.summary`). */
  summary: OfficeWorldSummary;
}

function roomUrgencyRank(room: VirtualOfficeRoom): number {
  if (room.state === 'needs-user') return 0;
  if (room.running || room.state === 'working') return 1;
  if (room.state === 'error') return 2;
  return 3;
}

function buildFloorMetadata(floor: number, totalFloors: number, floorSliced: SlicedOfficeWorld): OfficeFloor {
  let projectRooms = 0;
  let groupRooms = 0;
  let standaloneRooms = 0;
  const highlights: OfficeFloorHighlight[] = [];
  const roomStates: VirtualOfficeRoomState[] = [];

  for (const z of floorSliced.zones) {
    const count = z.rooms.length;
    if (z.kind === 'project') projectRooms += count;
    else if (z.kind === 'group') groupRooms += count;
    else standaloneRooms += count;

    if ((z.kind === 'project' || z.kind === 'group') && count > 0) {
      highlights.push({
        id: z.id,
        name: z.name,
        kind: z.kind,
        roomCount: count,
        needsUserCount: z.needsUserCount,
        workingCount: z.workingCount,
      });
    }
    for (const r of z.rooms) roomStates.push(r.state);
  }

  highlights.sort((a, b) => {
    if (a.needsUserCount !== b.needsUserCount) return b.needsUserCount - a.needsUserCount;
    if (a.workingCount !== b.workingCount) return b.workingCount - a.workingCount;
    if (a.roomCount !== b.roomCount) return b.roomCount - a.roomCount;
    return a.name.localeCompare(b.name);
  });

  // Sort status mosaic dots cleanly: urgent -> working -> error -> done -> idle.
  const dotRank = (s: VirtualOfficeRoomState) => (s === 'needs-user' ? 0 : s === 'working' ? 1 : s === 'error' ? 2 : s === 'done' ? 3 : 4);
  roomStates.sort((a, b) => dotRank(a) - dotRank(b));

  return {
    floor,
    totalFloors,
    sliced: floorSliced,
    projectRooms,
    groupRooms,
    standaloneRooms,
    highlights: highlights.slice(0, 4),
    roomStates,
  };
}

/**
 * Partition any `SlicedOfficeWorld` into a multi-floor building where each floor holds at most
 * `maxRoomsPerFloor` rooms (default 50) and keeps its own central Break Lounge when `sliced.showLounge`
 * is active. Views with `<= maxRoomsPerFloor` rooms stay on a single floor (`multiFloor: false`)
 * without modifying `sliced`.
 *
 * Rooms are ordered by urgency (`needs-user` -> `working` -> `error` -> `done/idle`) and recency so
 * 1F always surfaces the rooms needing attention and the most recent work first.
 */
export function partitionOfficeFloors(sliced: SlicedOfficeWorld, maxRoomsPerFloor = OFFICE_MAX_ROOMS_PER_FLOOR): OfficeBuildingPlan {
  const cap = Number.isFinite(maxRoomsPerFloor) ? Math.max(1, Math.floor(maxRoomsPerFloor)) : OFFICE_MAX_ROOMS_PER_FLOOR;
  if (sliced.summary.totalRooms <= cap || sliced.scope.kind === 'conversation') {
    return {
      multiFloor: false,
      maxRoomsPerFloor: cap,
      floors: [buildFloorMetadata(1, 1, sliced)],
      summary: sliced.summary,
    };
  }

  // Gather every room along with its owning zone index so each floor reconstructs valid OfficeZones
  // in original zone order without losing empty zones or duplicating rooms.
  const entries: { room: VirtualOfficeRoom; zoneIdx: number }[] = [];
  const emptyZoneIndices: number[] = [];
  sliced.zones.forEach((z, zoneIdx) => {
    if (z.rooms.length === 0) {
      emptyZoneIndices.push(zoneIdx);
      return;
    }
    for (const room of z.rooms) {
      entries.push({ room, zoneIdx });
    }
  });

  entries.sort((a, b) => {
    const rankDiff = roomUrgencyRank(a.room) - roomUrgencyRank(b.room);
    if (rankDiff !== 0) return rankDiff;
    const timeDiff = b.room.updatedAt - a.room.updatedAt;
    if (timeDiff !== 0) return timeDiff;
    return a.room.id.localeCompare(b.room.id);
  });

  const totalFloors = Math.ceil(entries.length / cap);
  const floors: OfficeFloor[] = [];

  for (let f = 0; f < totalFloors; f += 1) {
    const chunk = entries.slice(f * cap, (f + 1) * cap);
    const byZone = new Map<number, VirtualOfficeRoom[]>();
    for (const item of chunk) {
      const list = byZone.get(item.zoneIdx);
      if (list) list.push(item.room);
      else byZone.set(item.zoneIdx, [item.room]);
    }
    // Preserve empty zones on the last floor so no project/group silently disappears from the building.
    if (f === totalFloors - 1) {
      for (const emptyIdx of emptyZoneIndices) {
        if (!byZone.has(emptyIdx)) byZone.set(emptyIdx, []);
      }
    }

    const floorZones: OfficeZone[] = [];
    const orderedZoneIndices = [...byZone.keys()].sort((a, b) => a - b);
    for (const zIdx of orderedZoneIndices) {
      const orig = sliced.zones[zIdx]!;
      const rooms = byZone.get(zIdx)!;
      floorZones.push({
        ...orig,
        rooms,
        workingCount: rooms.filter((r) => r.running).length,
        needsUserCount: rooms.filter((r) => r.state === 'needs-user').length,
      });
    }

    const localGuests = sliced.showLounge ? pickLoungeGuests(floorZones) : [];
    const floorSliced: SlicedOfficeWorld = {
      scope: sliced.scope,
      filter: sliced.filter,
      zones: floorZones,
      ...(sliced.parentZone ? { parentZone: sliced.parentZone } : {}),
      ...(sliced.focusRoom ? { focusRoom: sliced.focusRoom } : {}),
      showLounge: sliced.showLounge,
      loungeGuests: sliced.showLounge ? (localGuests.length > 0 ? localGuests : sliced.loungeGuests) : [],
      summary: summarizeZones(floorZones),
    };

    floors.push(buildFloorMetadata(f + 1, totalFloors, floorSliced));
  }

  return {
    multiFloor: true,
    maxRoomsPerFloor: cap,
    floors,
    summary: sliced.summary,
  };
}

/** Compute the 2D SVG bounding box of an isometric 3D box with an optional padding margin. */
export function isoBoxBounds2D(gx: number, gy: number, gw: number, gd: number, maxZ = 2.4, pad = 0): SvgRect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const corners: [number, number, number][] = [
    [gx, gy, 0],
    [gx + gw, gy, 0],
    [gx, gy + gd, 0],
    [gx + gw, gy + gd, 0],
    [gx, gy, maxZ],
    [gx + gw, gy, maxZ],
    [gx, gy + gd, maxZ],
    [gx + gw, gy + gd, maxZ],
  ];
  for (const [cx, cy, cz] of corners) {
    const p = isoPoint(cx, cy, cz);
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

/** Compute the dynamic maximum zoom factor so large floors remain zoomable down to individual rooms on mobile and desktop. */
export function officeMaxZoom(viewBox: { width: number; height: number }): number {
  const span = Math.max(viewBox.width, viewBox.height);
  return Math.min(8, Math.max(2.6, Math.round((span / 520) * 10) / 10));
}

/**
 * Determine the rendering Level of Detail (LOD) based on effective room width in CSS pixels and room count.
 * Small offices (`<= 16` rooms) and single-room views always render in `'full'` detail.
 */
export function computeOfficeLod(input: { totalRooms: number; isSingleRoom: boolean; roomPx: number }): OfficeLod {
  if (input.isSingleRoom || input.totalRooms <= 16) return 'full';
  if (input.roomPx < 58) return 'overview';
  if (input.roomPx < 112) return 'medium';
  return 'full';
}

/**
 * Compute the visible SVG coordinate rectangle for the current viewport size and camera `(zoom, panX, panY)`,
 * expanded by `overscanRatio` on each side so panning does not expose blank edges before re-commit.
 */
export function visibleSvgBounds(input: {
  viewBox: { minX: number; minY: number; width: number; height: number };
  viewportW: number;
  viewportH: number;
  zoom: number;
  panX: number;
  panY: number;
  overscanRatio?: number;
}): SvgRect {
  const { viewBox: vb, viewportW, viewportH, zoom, panX, panY, overscanRatio = 0.65 } = input;
  const w = Math.max(1, viewportW);
  const h = Math.max(1, viewportH);
  const baseScale = Math.min(w / vb.width, h / vb.height);
  const effScale = Math.max(1e-6, baseScale * zoom);
  const halfSvgW = w / 2 / effScale;
  const halfSvgH = h / 2 / effScale;
  const cx = vb.minX + vb.width / 2;
  const cy = vb.minY + vb.height / 2;
  // Stage transform maps SVG (x, y) -> (cx + panX + (x - cx) * zoom, cy + panY + (y - cy) * zoom).
  // Viewport center corresponds to SVG (cx - panX / zoom, cy - panY / zoom).
  const visCenterX = cx - panX / zoom;
  const visCenterY = cy - panY / zoom;
  const padX = halfSvgW * 2 * overscanRatio;
  const padY = halfSvgH * 2 * overscanRatio;
  return {
    minX: visCenterX - halfSvgW - padX,
    maxX: visCenterX + halfSvgW + padX,
    minY: visCenterY - halfSvgH - padY,
    maxY: visCenterY + halfSvgH + padY,
  };
}

/** Fast axis-aligned bounding box intersection test for SVG viewport frustum culling. */
export function rectIntersects(a: SvgRect, b: SvgRect): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

// --- Stage Pointer & Touch Gesture State Machine ---------------------------------

export type OfficePointerDevice = 'touch' | 'pen' | 'mouse-primary' | 'mouse-secondary';
export type OfficeStageTarget = 'canvas' | 'svg-interactive' | 'native-control';
export type OfficePointerDownAction = 'ignore' | 'start-drag' | 'start-pinch';
export type OfficeStageGestureMode = 'idle' | 'drag-pending' | 'drag-panning' | 'pinch';
export type OfficePointerReleaseOutcome = 'noop' | 'tap-end' | 'commit-and-suppress' | 'pinch-to-pan' | 'rebaseline-pinch';

/** Movement slop (in CSS pixels) before a pointer press commits from tap/click to viewport panning. */
export function officeDragThresholdPx(pointerType: string): number {
  return pointerType === 'touch' ? 6 : 4;
}

/**
 * Decide how the Virtual Office stage handles a `pointerdown` event.
 * - Native HTML controls and secondary mouse buttons are always ignored (never tracked, so no ghost pointers).
 * - Touch, pen, and primary mouse presses anywhere on the SVG canvas — including over rooms, mascots,
 *   nameplates, room plates, zone labels, and macro banners — start a pending drag (0 active pointers)
 *   or enter 2-finger pinch (1+ active pointers), so users can pan freely from anywhere while short taps
 *   below slop still activate click targets normally.
 */
export function officePointerDownAction(input: {
  device: OfficePointerDevice;
  target: OfficeStageTarget;
  activePointers: number;
}): OfficePointerDownAction {
  if (input.device === 'mouse-secondary') return 'ignore';
  if (input.target === 'native-control') return 'ignore';
  return input.activePointers >= 1 ? 'start-pinch' : 'start-drag';
}

/**
 * Decide whether a `lostpointercapture` event should release a tracked stage pointer.
 * Touch devices grant implicit pointer capture to hit child SVG elements; transferring capture to
 * `.vo-stage-viewport` emits a bubbling `lostpointercapture` from the child. Only a `lostpointercapture`
 * dispatched on the viewport itself while capture is actually gone may release the pointer.
 */
export function shouldReleaseLostCapture(input: { isOwnTarget: boolean; stillCaptured: boolean; isTracked: boolean }): boolean {
  return input.isOwnTarget && !input.stillCaptured && input.isTracked;
}

/**
 * Decide the state transition when a tracked pointer is released (`pointerup` / `pointercancel` / own `lostpointercapture`).
 */
export function officePointerReleaseOutcome(input: {
  mode: OfficeStageGestureMode;
  remainingPointers: number;
  isDragOwner: boolean;
}): OfficePointerReleaseOutcome {
  if (input.mode === 'idle') return 'noop';
  if (input.mode === 'drag-pending') return input.isDragOwner ? 'tap-end' : 'noop';
  if (input.mode === 'drag-panning') return input.isDragOwner ? 'commit-and-suppress' : 'noop';
  if (input.remainingPointers >= 2) return 'rebaseline-pinch';
  if (input.remainingPointers === 1) return 'pinch-to-pan';
  return 'commit-and-suppress';
}
