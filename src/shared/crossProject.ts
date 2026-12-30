import { estimateTokens } from './memory';
import { ledgerEntryExternallyVisible } from './projectLedger';
import {
  CROSS_PROJECT_INTENTS,
  CROSS_PROJECT_LIMITS,
  PROJECT_LINK_RELATIONS,
  permissionAbove,
  type CrossProjectIntent,
  type CrossProjectOrigin,
  type LinkedProjectSummary,
  type Permission,
  type ProjectLink,
  type ProjectLinkRelation,
  type TaskReview,
} from './types';

/*
 * Cross-project links and Lead-to-Lead relays (pure logic shared by server, UI, and Bend cross-checks).
 *
 * Semi-automatic governance invariants (mirrored in `bend/projects.bend`):
 * - Projects are strictly isolated unless explicitly linked by the user (`canCreateProjectLink`).
 * - Only `active` ledger entries marked `shared: true` appear on a project's external surface.
 * - Cross-project `question` is auto-answered read-only by the target project's Lead (zero mutation, zero task wake).
 * - Cross-project `notice` is delivered read-only to the target project's relay log.
 * - Cross-project `request` routes into the target project's Lead Adjustment Review as `proposed` and NEVER
 *   auto-applies (`crossProjectRequestAutoApplies` is strictly `false`), even when the target project uses `review: 'auto'`.
 * - Autonomous relays obey hop caps, cycle prevention, sender manual-review holds, and permission ceilings.
 */

export function isProjectLinkRelation(value: unknown): value is ProjectLinkRelation {
  return typeof value === 'string' && (PROJECT_LINK_RELATIONS as readonly string[]).includes(value);
}

export function isCrossProjectIntent(value: unknown): value is CrossProjectIntent {
  return typeof value === 'string' && (CROSS_PROJECT_INTENTS as readonly string[]).includes(value);
}

/**
 * Whether creating a link between `fromGroupId` and `toGroupId` is permitted
 * (`can_create_project_link` in `bend/projects.bend`).
 */
export function canCreateProjectLink(o: {
  sameProject: boolean;
  fromIsProject: boolean;
  toIsProject: boolean;
  alreadyLinked: boolean;
  underLimit: boolean;
  closesDependsCycle: boolean;
}): boolean {
  return !o.sameProject && o.fromIsProject && o.toIsProject && !o.alreadyLinked && o.underLimit && !o.closesDependsCycle;
}

/**
 * Whether adding a `depends-on` link `fromGroupId -> toGroupId` would close a cycle in the project dependency graph.
 * Non-`depends-on` links (`peer`, `reference`) never create a dependency cycle.
 */
export function crossProjectLinkClosesDependsCycle(
  links: readonly Pick<ProjectLink, 'fromGroupId' | 'toGroupId' | 'relation'>[],
  fromGroupId: string,
  toGroupId: string,
  relation: ProjectLinkRelation,
): boolean {
  if (relation !== 'depends-on') return false;
  if (fromGroupId === toGroupId) return true;
  const next = new Map<string, string[]>();
  for (const l of links) {
    if (l.relation !== 'depends-on') continue;
    const list = next.get(l.fromGroupId) ?? [];
    list.push(l.toGroupId);
    next.set(l.fromGroupId, list);
  }
  const seen = new Set<string>([toGroupId]);
  const stack = [toGroupId];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === fromGroupId) return true;
    for (const n of next.get(cur) ?? []) {
      if (n === fromGroupId) return true;
      if (!seen.has(n)) {
        seen.add(n);
        stack.push(n);
      }
    }
  }
  return false;
}

/**
 * Whether a link between two projects allows a relay of `intent` in `direction` (`cross_project_link_allows_intent`
 * in `bend/projects.bend`):
 * - `depends-on` and `peer` allow all intents (`question`, `notice`, `request`).
 * - `reference` (`from` reads `to`):
 *   - `outgoing` (`from -> to`): `question` always allowed; `notice`/`request` only when explicitly sent by `user`.
 *   - `incoming` (`to -> from`): `notice` and `question` allowed; `request` only when explicitly sent by `user`.
 */
export function crossProjectLinkAllowsIntent(
  relation: ProjectLinkRelation,
  direction: 'outgoing' | 'incoming' | 'peer',
  intent: CrossProjectIntent,
  origin: CrossProjectOrigin,
): boolean {
  if (relation === 'depends-on' || relation === 'peer') return true;
  if (origin === 'user') return true;
  if (direction === 'outgoing') return intent === 'question';
  if (direction === 'incoming') return intent === 'notice' || intent === 'question';
  return intent === 'question';
}

/**
 * Whether an autonomous cross-project relay from `fromPermission` to `targetPermission` is blocked by the
 * cross-project permission ceiling (`cross_project_permission_blocked` in `bend/projects.bend`):
 * only `request` checks permission elevation, and only when the sender's file permission is strictly lower than
 * the target project's (`read-only < edit < full`).
 */
export function crossProjectPermissionBlocked(
  intent: CrossProjectIntent,
  fromPermission: Permission,
  targetPermission: Permission,
): boolean {
  return intent === 'request' && permissionAbove(targetPermission, fromPermission);
}

/**
 * Whether routing a cross-project relay to `targetGroupId` closes a cycle in `chain`
 * (prevents `A -> B -> A` or `A -> B -> C -> A` autonomous loops).
 */
export function crossProjectRelayClosesCycle(chain: readonly string[], targetGroupId: string): boolean {
  return chain.includes(targetGroupId);
}

export type CrossProjectSendDisposition = 'reject' | 'hold' | 'hand_back' | 'skip' | 'send';

/**
 * Sender-side gate when creating a cross-project relay (`cross_project_send_disposition` in `bend/projects.bend`):
 * - Unlinked projects or disallowed link intents are strictly rejected (`reject`).
 * - System auto-notices (`origin === 'system'`) only send `notice` and skip silently while in cooldown (`skip`).
 * - User-initiated relays (`origin === 'user'`) always send when linked (target semi-auto rules still apply).
 * - Autonomous relays past `maxHops` or closing a cycle hand back to the user (`hand_back`).
 * - Task-originated relays in a `manual`-review sender project, or autonomous `request`s crossing upward in
 *   permission (`permissionBlocked`), wait in `pending_send` (`hold`) for explicit user confirmation.
 */
export function crossProjectSendDisposition(o: {
  hasLink: boolean;
  intentAllowed: boolean;
  origin: CrossProjectOrigin;
  intent: CrossProjectIntent;
  senderReview: TaskReview;
  hopExceeded: boolean;
  closesCycle: boolean;
  permissionBlocked: boolean;
  inCooldown: boolean;
}): CrossProjectSendDisposition {
  if (!o.hasLink || !o.intentAllowed) return 'reject';
  if (o.origin === 'system') {
    if (o.intent !== 'notice') return 'reject';
    return o.inCooldown ? 'skip' : 'send';
  }
  if (o.origin === 'user') return 'send';
  if (o.hopExceeded || o.closesCycle) return 'hand_back';
  if (o.origin === 'task' && o.senderReview === 'manual') return 'hold';
  if (o.intent === 'request' && o.permissionBlocked) return 'hold';
  return 'send';
}

export type CrossProjectTargetAction = 'auto_answer' | 'deliver_only' | 'propose_adjustment' | 'hand_back';

/**
 * Receiver-side semi-automatic dispatch rule (`cross_project_target_action` in `bend/projects.bend`):
 * - If `hopExceeded`, `closesCycle`, or `leadPaused` (when a Lead run is needed): `hand_back`.
 * - `question`: `auto_answer` (read-only Lead Q&A against target project; never mutates state or wakes tasks).
 * - `notice`: `deliver_only` (recorded in target relay timeline; never mutates state or wakes tasks).
 * - `request`: `propose_adjustment` (triggers target Lead read-only Adjustment Review with `forceProposed = true`).
 */
export function crossProjectTargetAction(o: {
  intent: CrossProjectIntent;
  hopExceeded: boolean;
  closesCycle: boolean;
  leadPaused: boolean;
}): CrossProjectTargetAction {
  if (o.hopExceeded || o.closesCycle) return 'hand_back';
  if (o.intent === 'notice') return 'deliver_only';
  if (o.leadPaused) return 'hand_back';
  if (o.intent === 'question') return 'auto_answer';
  return 'propose_adjustment';
}

/**
 * Semi-automatic safety invariant (`cross_project_request_auto_applies` in `bend/projects.bend`):
 * a cross-project `request` NEVER auto-applies adjustments on the target project without explicit human
 * confirmation, even when the target project uses `review: 'auto'`.
 */
export function crossProjectRequestAutoApplies(_targetReview: TaskReview): false {
  return false;
}

/**
 * Whether a Lead adjustment item of `kind: 'relay'` may auto-apply during an automatic review
 * (`cross_project_adjustment_relay_auto_applies` in `bend/projects.bend`):
 * ONLY read-only `question` and informational `notice` may auto-dispatch in `auto` mode;
 * `request` ALWAYS stays proposed for explicit user confirmation.
 */
export function crossProjectAdjustmentRelayAutoApplies(intent: CrossProjectIntent): boolean {
  return intent !== 'request';
}

/** Normalize a project title for matching `<task-relay project="...">`. */
export function projectNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Find a linked project by id or case/whitespace-folded name. */
export function findLinkedProject(linked: readonly LinkedProjectSummary[], query: string): LinkedProjectSummary | undefined {
  const trimmed = query.trim();
  if (!trimmed) return undefined;
  const byId = linked.find((l) => l.projectId === trimmed);
  if (byId) return byId;
  const key = projectNameKey(trimmed);
  return linked.find((l) => projectNameKey(l.name) === key);
}

/** Parsed `<task-relay>` block emitted by a project execution task (trigger c). */
export interface TaskRelayOp {
  project: string;
  intent: CrossProjectIntent;
  text: string;
}

const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const RELAY_SINGLE_RE = /^[ \t]{0,3}<task-relay\b([^>\n]*)>([\s\S]*?)<\/task-relay>[ \t]*$/i;
const RELAY_OPEN_RE = /^[ \t]{0,3}<task-relay\b([^>\n]*)>(.*)$/i;
const RELAY_CLOSE_RE = /^(.*?)<\/task-relay>[ \t]*$/i;
const RAW_RELAY_CAP = 12_000;

function parseRelayAttr(attrs: string, name: 'project' | 'to' | 'intent'): string | undefined {
  for (const m of attrs.matchAll(/(?<![\w-])([A-Za-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/g)) {
    if (m[1]!.toLowerCase() !== name) continue;
    return (m[2] ?? m[3] ?? m[4] ?? '').trim() || undefined;
  }
  return undefined;
}

function parseRelayIntent(raw: string | undefined): CrossProjectIntent {
  const v = raw?.trim().toLowerCase();
  if (v === 'notice' || v === 'info' || v === 'update') return 'notice';
  if (v === 'request' || v === 'action' || v === 'change') return 'request';
  return 'question';
}

/**
 * Extracts `<task-relay project="..." intent="question|notice|request">...</task-relay>` blocks outside
 * fenced code blocks and returns cleaned reply text + parsed ops.
 */
export function splitRelayBlocks(text: string): { text: string; ops: TaskRelayOp[] } {
  if (!text.toLowerCase().includes('<task-relay')) return { text, ops: [] };
  const lines = text.split('\n');
  const kept: string[] = [];
  const ops: TaskRelayOp[] = [];
  let fence: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fm = FENCE_RE.exec(line);
    if (fm) {
      if (!fence) fence = fm[1]![0]!.repeat(fm[1]!.length);
      else if (line.trim().startsWith(fence)) fence = undefined;
      kept.push(line);
      continue;
    }
    if (fence) {
      kept.push(line);
      continue;
    }

    const single = RELAY_SINGLE_RE.exec(line);
    if (single) {
      const attrs = single[1] ?? '';
      const project = parseRelayAttr(attrs, 'project') ?? parseRelayAttr(attrs, 'to');
      const intent = parseRelayIntent(parseRelayAttr(attrs, 'intent'));
      const body = (single[2] ?? '').trim().slice(0, RAW_RELAY_CAP).trim();
      if (project && body) {
        ops.push({ project, intent, text: body });
        continue;
      }
      kept.push(line);
      continue;
    }

    const open = RELAY_OPEN_RE.exec(line);
    if (open) {
      const attrs = open[1] ?? '';
      const project = parseRelayAttr(attrs, 'project') ?? parseRelayAttr(attrs, 'to');
      const intent = parseRelayIntent(parseRelayAttr(attrs, 'intent'));
      if (project) {
        const buf: string[] = [];
        if (open[2]?.trim()) buf.push(open[2].trim());
        let closed = -1;
        for (let j = i + 1; j < lines.length; j++) {
          if (FENCE_RE.test(lines[j]!)) break;
          const cm = RELAY_CLOSE_RE.exec(lines[j]!);
          if (cm) {
            if (cm[1]?.trim()) buf.push(cm[1].trim());
            closed = j;
            break;
          }
          buf.push(lines[j]!);
        }
        if (closed >= 0) {
          const body = buf.join('\n').trim().slice(0, RAW_RELAY_CAP).trim();
          if (body) ops.push({ project, intent, text: body });
          i = closed;
          continue;
        }
      }
    }
    kept.push(line);
  }

  return {
    text: kept
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    ops,
  };
}

const escapeLinkedTags = (s: string) => s.replace(/<(\/?linked_projects\b)/gi, '&lt;$1');
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

function relationDescriptor(item: LinkedProjectSummary): string {
  const { relation } = item.link;
  if (relation === 'peer') return 'peer';
  if (relation === 'depends-on') {
    return item.direction === 'outgoing'
      ? 'upstream dependency (this project depends on it)'
      : 'downstream dependent (depends on this project)';
  }
  return item.direction === 'outgoing' ? 'read-only reference' : 'referenced by this project';
}

/**
 * Deterministic, zero-model token-budgeted `<linked_projects>` prompt block exposing linked projects'
 * goals, progress, relationship notes, and ONLY `active && shared` ledger entries.
 */
export function renderLinkedProjectsBlock(
  linked: readonly LinkedProjectSummary[],
  maxTokens: number = CROSS_PROJECT_LIMITS.surfaceTokens,
): string {
  if (!linked.length) return '';
  const wrapperOverhead = 50;
  const budget = Math.max(0, maxTokens - wrapperOverhead);
  let used = 0;
  const sections: string[] = [];

  for (const item of linked) {
    const progress = item.progress && item.progress.total > 0 ? ` [${item.progress.done}/${item.progress.total} tasks done]` : '';
    const note = item.link.note?.trim() ? ` — ${oneLine(item.link.note)}` : '';
    const goal = item.goal.trim() ? oneLine(item.goal).slice(0, 260) : '(no goal set)';
    const header = `- "${oneLine(item.name)}" (id: ${item.projectId}, ${relationDescriptor(item)}${progress})${note}\n  Goal: ${goal}`;
    const visibleLedger = item.sharedLedger
      .filter((e) => ledgerEntryExternallyVisible(e.state, Boolean(e.shared)))
      .slice(0, CROSS_PROJECT_LIMITS.surfaceSharedLedgerPerProject);
    const ledgerLines = visibleLedger.map((e) => `  - [${e.category}] ${oneLine(e.text).slice(0, 240)}`);
    let block = escapeLinkedTags(header);
    const headerCost = estimateTokens(block) + 4;
    if (sections.length > 0 && used + headerCost > budget) break;
    used += headerCost;
    for (const line of ledgerLines) {
      const safe = escapeLinkedTags(line);
      const cost = estimateTokens(safe) + 2;
      if (used + cost > budget) break;
      block += `\n${safe}`;
      used += cost;
    }
    sections.push(block);
  }

  if (!sections.length) return '';
  return `<linked_projects>\n${sections.join('\n')}\n</linked_projects>`;
}
