/**
 * Start-state verification & post-send MessageChanges crosscheck
 * per Spec v1.1 §4.2 and §14 Ruling 1 (superseding Runner v0.3 §2.3 on D1).
 *
 * Key rules:
 * 1. Pre-send check is the SOLE determinant of `workspace_start` & `session_start`:
 *    - Workspace path is fresh (never previously used)
 *    - HEAD == snapshot_commit and `git status` is clean
 *    - Runner captures `start_snapshot` (commit, tree, parent, source='runner_presend')
 *      and verifies `tree == expected_base_tree` and `parent == snapshot_commit`
 *    - No CLI session id passed, `agent_sessions` empty, open-agent state dir newly created
 *    If ANY pre-send check fails -> DO NOT dispatch; does not count as a trial;
 *    increment `start_prep_failures`.
 * 2. Post-send crosscheck:
 *    - No `MessageChanges` => `relay_base_crosscheck = 'no_changes'` (valid, graded normally!).
 *    - With `MessageChanges` => compare ONLY the chronologically first entry's base against
 *      `start_snapshot` (`base_tree == start_snapshot.tree && base_parent == snapshot_commit`).
 *    - Subsequent entries check chain continuity (`entry[i].base_tree == entry[i-1].head_tree`).
 *    - On `mismatch` or `break`: DO NOT invalidate this single trial alone; pause dispatch
 *      and flag the pre-defined scope (same host, same wave) for batch audit.
 */

import type { StartSnapshot } from '../contracts/types.ts';

export interface PreSendStartCheckInput {
  workspace_path: string;
  previously_used_paths: ReadonlySet<string>;
  head_commit: string | null;
  expected_snapshot_commit: string;
  git_status_porcelain: string | null;
  expected_base_tree: string;
  start_snapshot: StartSnapshot | null;
  cli_session_id_passed: boolean;
  agent_sessions_count: number | null;
  open_agent_state_fresh: boolean | null;
  home_whitelist_clean: boolean | null;
  worktree_mode: 'shared' | 'isolated';
}

export interface PreSendStartCheckResult {
  passed: boolean;
  workspace_start: 'fresh_snapshot' | 'reused_worktree' | 'unknown';
  session_start: 'new' | 'resumed' | 'unknown';
  reasons: string[];
}

export function verifyPreSendStart(input: PreSendStartCheckInput): PreSendStartCheckResult {
  const reasons: string[] = [];

  if (input.worktree_mode !== 'shared') {
    reasons.push(`bench-v1 only allows worktree_mode=shared, got ${input.worktree_mode}`);
  }

  let workspaceStart: 'fresh_snapshot' | 'reused_worktree' | 'unknown' = 'fresh_snapshot';
  if (input.head_commit === null || input.git_status_porcelain === null || input.start_snapshot === null) {
    workspaceStart = 'unknown';
    reasons.push('Missing pre-send workspace evidence (head_commit, git_status, or start_snapshot)');
  } else {
    if (input.previously_used_paths.has(input.workspace_path)) {
      workspaceStart = 'reused_worktree';
      reasons.push(`Workspace path already used: ${input.workspace_path}`);
    }
    if (input.head_commit !== input.expected_snapshot_commit) {
      workspaceStart = 'reused_worktree';
      reasons.push(`HEAD ${input.head_commit} != expected snapshot_commit ${input.expected_snapshot_commit}`);
    }
    if (input.git_status_porcelain.trim() !== '') {
      workspaceStart = 'reused_worktree';
      reasons.push('Working tree is dirty before dispatch');
    }
    if (input.start_snapshot.tree !== input.expected_base_tree) {
      workspaceStart = 'reused_worktree';
      reasons.push(`start_snapshot.tree ${input.start_snapshot.tree} != expected_base_tree ${input.expected_base_tree}`);
    }
    if (input.start_snapshot.parent !== input.expected_snapshot_commit) {
      workspaceStart = 'reused_worktree';
      reasons.push(`start_snapshot.parent ${input.start_snapshot.parent} != expected snapshot_commit ${input.expected_snapshot_commit}`);
    }
  }

  let sessionStart: 'new' | 'resumed' | 'unknown' = 'new';
  if (input.agent_sessions_count === null || input.open_agent_state_fresh === null || input.home_whitelist_clean === null) {
    sessionStart = 'unknown';
    reasons.push('Missing pre-send session/state evidence');
  } else {
    if (input.cli_session_id_passed) {
      sessionStart = 'resumed';
      reasons.push('CLI session id was passed at start');
    }
    if (input.agent_sessions_count > 0) {
      sessionStart = 'resumed';
      reasons.push(`agent_sessions table not empty (count=${input.agent_sessions_count})`);
    }
    if (!input.open_agent_state_fresh) {
      sessionStart = 'resumed';
      reasons.push('Open agent state directory is not freshly created');
    }
    if (!input.home_whitelist_clean) {
      sessionStart = 'resumed';
      reasons.push('Bench HOME contains files outside login whitelist');
    }
  }

  const passed = reasons.length === 0 && workspaceStart === 'fresh_snapshot' && sessionStart === 'new';
  return { passed, workspace_start: workspaceStart, session_start: sessionStart, reasons };
}

export interface ObservedMessageChanges {
  message_id: string;
  created_at: string;
  base_commit: string;
  base_tree: string;
  base_parent: string | null;
  head_commit: string;
  head_tree: string;
}

export interface PostSendCrosscheckResult {
  relay_base_crosscheck: 'match' | 'mismatch' | 'no_changes';
  relay_chain_check: 'ok' | 'break' | 'not_applicable';
  requires_batch_audit: boolean;
  audit_reason: string | null;
}

/**
 * Post-send crosscheck on Relay MessageChanges (Spec v1.1 §4.2 Note 4).
 */
export function evaluatePostSendCrosscheck(params: {
  start_snapshot: StartSnapshot;
  expected_snapshot_commit: string;
  message_changes: ObservedMessageChanges[];
}): PostSendCrosscheckResult {
  if (params.message_changes.length === 0) {
    return {
      relay_base_crosscheck: 'no_changes',
      relay_chain_check: 'not_applicable',
      requires_batch_audit: false,
      audit_reason: null,
    };
  }

  const ordered = [...params.message_changes].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const first = ordered[0];
  const baseMatches = first.base_tree === params.start_snapshot.tree && first.base_parent === params.expected_snapshot_commit;
  const relayBaseCrosscheck: 'match' | 'mismatch' = baseMatches ? 'match' : 'mismatch';

  let relayChainCheck: 'ok' | 'break' | 'not_applicable' = 'not_applicable';
  let chainBreakReason: string | null = null;
  if (ordered.length >= 2) {
    relayChainCheck = 'ok';
    for (let i = 1; i < ordered.length; i++) {
      if (ordered[i].base_tree !== ordered[i - 1].head_tree) {
        relayChainCheck = 'break';
        chainBreakReason = `Chain break at message ${ordered[i].message_id}: base_tree ${ordered[i].base_tree} != prev head_tree ${ordered[i - 1].head_tree}`;
        break;
      }
    }
  }

  const requiresBatchAudit = relayBaseCrosscheck === 'mismatch' || relayChainCheck === 'break';
  const auditReason =
    relayBaseCrosscheck === 'mismatch'
      ? `First MessageChanges base mismatch (tree=${first.base_tree}, parent=${first.base_parent} vs start_snapshot tree=${params.start_snapshot.tree}, commit=${params.expected_snapshot_commit})`
      : chainBreakReason;

  return {
    relay_base_crosscheck: relayBaseCrosscheck,
    relay_chain_check: relayChainCheck,
    requires_batch_audit: requiresBatchAudit,
    audit_reason: auditReason,
  };
}
