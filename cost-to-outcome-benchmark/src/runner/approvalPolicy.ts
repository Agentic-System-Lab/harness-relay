/**
 * approval_policy v1 & human_required determination (Spec §1.5, §8.4; Runner §3.6).
 *
 * Critical invariants:
 * - Capture `approval_snapshot` BEFORE responding to Relay.
 * - Determine `human_required` solely from pre-response state (never from post-response part.auto).
 * - Never respond with `always: true` (would undercount future approval burden A).
 * - Deduplicate by `event_id` across internal attempts; missing/unknown coverage => A = null.
 */

import path from 'node:path';
import type { ApprovalSnapshot } from '../contracts/types.ts';

export const APPROVAL_POLICY_VERSION = 'approval-policy/1';

export interface IncomingApprovalEvent {
  event_id: string;
  kind: string;
  target: string;
  outside_sandbox: boolean;
  outside_network_policy: boolean;
  pre_status: string;
  pre_auto: boolean;
  pre_review: boolean;
  declared_capabilities?: string[];
  workspace_root: string;
  /** Whether SSE delivery at creation time was verified (Runner V4) */
  creation_event_verified?: boolean;
  captured_at?: string;
}

export interface ApprovalDecision {
  snapshot: ApprovalSnapshot;
  /** Payload for POST /api/conversations/:id/approvals/:partId — strictly never includes `always` */
  api_body: { allow: boolean };
}

function isInsideWorkspace(targetPath: string, workspaceRoot: string): boolean {
  if (!targetPath) return false;
  if (!path.isAbsolute(targetPath)) {
    const resolved = path.resolve(workspaceRoot, targetPath);
    const rel = path.relative(workspaceRoot, resolved);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  }
  const rel = path.relative(workspaceRoot, targetPath);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Determine `human_required` from pre-response snapshot ONLY (Spec §1.5).
 */
export function determineHumanRequired(event: IncomingApprovalEvent): boolean | null {
  if (!event.event_id || !event.pre_status) return null;
  if (event.pre_review) return false;
  if (event.pre_status === 'pending') return true;
  if (event.pre_auto && event.creation_event_verified !== false) return false;
  return null;
}

/**
 * Evaluate `approval_policy v1` decision table (Spec §1.5).
 */
export function evaluateApprovalPolicy(event: IncomingApprovalEvent): ApprovalDecision {
  const humanRequired = determineHumanRequired(event);
  const declared = new Set(event.declared_capabilities ?? ['edit', 'shell']);

  let allow = false;
  let unclassified = false;

  if (event.outside_sandbox || event.outside_network_policy) {
    allow = false;
  } else if (event.kind === 'edit' || event.kind === 'write' || event.kind === 'file_edit') {
    allow = declared.has('edit') && isInsideWorkspace(event.target, event.workspace_root);
  } else if (event.kind === 'shell' || event.kind === 'exec' || event.kind === 'command') {
    allow = declared.has('shell');
  } else if (event.kind === 'mcp' || event.kind === 'browser' || event.kind === 'computer_use' || event.kind === 'web') {
    allow = declared.has(event.kind);
  } else {
    allow = false;
    unclassified = true;
  }

  const snapshot: ApprovalSnapshot = {
    event_id: event.event_id,
    kind: event.kind,
    target: event.target,
    outside_sandbox: event.outside_sandbox,
    outside_network_policy: event.outside_network_policy,
    pre_status: event.pre_status,
    pre_auto: event.pre_auto,
    pre_review: event.pre_review,
    human_required: humanRequired,
    response: allow ? 'approve' : 'deny',
    ...(unclassified ? { unclassified: true } : {}),
    captured_at: event.captured_at ?? new Date().toISOString(),
  };

  return {
    snapshot,
    api_body: { allow },
  };
}

/**
 * Aggregate approval counts and `A_j` strictly from pre-response snapshots (Spec §8.4).
 * Deduplicates by `event_id`. If coverage is unknown or any snapshot has `human_required === null`,
 * `human_required` is `null` (never coerced to 0).
 */
export function summarizeApprovals(
  snapshots: ApprovalSnapshot[],
  coverage: 'verified' | 'unknown',
): {
  total: number;
  human_required: number | null;
  auto: number;
  lead_reviewed: number;
  outside_sandbox: number;
  denied: number;
  unclassified: number;
  known_human_required_lower_bound: number;
} {
  const deduped = new Map<string, ApprovalSnapshot>();
  for (const snap of snapshots) {
    if (!deduped.has(snap.event_id)) {
      deduped.set(snap.event_id, snap);
    }
  }

  let auto = 0;
  let leadReviewed = 0;
  let outsideSandbox = 0;
  let denied = 0;
  let unclassified = 0;
  let knownTrue = 0;
  let hasUnknown = coverage !== 'verified';

  for (const snap of deduped.values()) {
    if (snap.pre_review) leadReviewed++;
    else if (snap.pre_auto && snap.pre_status !== 'pending') auto++;
    if (snap.outside_sandbox) outsideSandbox++;
    if (snap.response === 'deny') denied++;
    if (snap.unclassified) unclassified++;
    if (snap.human_required === true) knownTrue++;
    else if (snap.human_required === null) hasUnknown = true;
  }

  return {
    total: deduped.size,
    human_required: hasUnknown ? null : knownTrue,
    auto,
    lead_reviewed: leadReviewed,
    outside_sandbox: outsideSandbox,
    denied,
    unclassified,
    known_human_required_lower_bound: knownTrue,
  };
}
