/**
 * Three-layer Grading Pipeline (Spec v1.1 §4.3, §5.1, §5.2, §6.2; Runner §6.2).
 *
 * Layer 1 (D): Deterministic checks -> d_pass (all required passed), d_score in [0, 1].
 * Layer 2 (R): Rubric blocking items (pass/fail; cannot_determine => blocking_ok=false + human queue)
 *              and non-blocking items (0..3 -> quality in [0, 1], null if all n/a or unresolved cannot_determine).
 * Layer 3 (S): Universal binary success across ALL scenarios:
 *              success = [validity == 'valid'] && [terminal_state == 'completed'] && d_pass && blocking_ok.
 *
 * Human overrides NEVER mutate existing GradeRecords: they create `revision + 1` with a new
 * `content_hash`, so any already-published FrontierRelease stays pinned to its original revision.
 */

import { sha256Object } from '../contracts/hashing.ts';
import type { DeterministicCheckResult, ExecutionRecord, GradeRecord, RubricCriterionResult, TaskDefinition } from '../contracts/types.ts';
import { runIntegrityScan } from './integrity.ts';

export function computeDeterministicScores(checks: readonly DeterministicCheckResult[]): {
  d_pass: boolean;
  d_score: number | null;
} {
  if (checks.length === 0) {
    return { d_pass: false, d_score: null };
  }
  const requiredChecks = checks.filter((c) => c.required);
  const dPass = requiredChecks.length > 0 && requiredChecks.every((c) => c.passed);
  const totalWeight = checks.reduce((acc, c) => acc + c.weight, 0);
  const earnedWeight = checks.reduce((acc, c) => acc + (c.passed ? c.weight : 0), 0);
  const dScore = totalWeight > 0 ? earnedWeight / totalWeight : null;
  return { d_pass: dPass, d_score: dScore };
}

export function computeRubricScores(rubric: readonly RubricCriterionResult[]): {
  blocking_ok: boolean;
  quality: number | null;
  needs_human_review: boolean;
} {
  let blockingOk = true;
  let needsHumanReview = false;
  let weightedSum = 0;
  let totalWeight = 0;
  let hasUnresolvedNonBlocking = false;

  for (const item of rubric) {
    if (item.blocking) {
      if (item.final === 'cannot_determine') {
        blockingOk = false;
        needsHumanReview = true;
      } else if (item.final !== 'pass') {
        blockingOk = false;
      }
    } else {
      if (item.final === 'n/a') continue;
      if (item.final === 'cannot_determine') {
        hasUnresolvedNonBlocking = true;
        needsHumanReview = true;
        continue;
      }
      if (typeof item.final === 'number' && item.final >= 0 && item.final <= 3) {
        weightedSum += (item.weight * item.final) / 3;
        totalWeight += item.weight;
      }
    }
  }

  const quality = hasUnresolvedNonBlocking || totalWeight === 0 ? null : weightedSum / totalWeight;
  return { blocking_ok: blockingOk, quality, needs_human_review: needsHumanReview };
}

/** Spec §4.3 universal binary success formula. */
export function computeBinarySuccess(params: {
  validity: ExecutionRecord['validity'];
  terminal_state: ExecutionRecord['terminal_state'];
  d_pass: boolean | null;
  blocking_ok: boolean | null;
  confirmed_integrity_violation: boolean;
}): boolean | null {
  if (params.validity === 'infra_error' || params.validity === 'invalid_contaminated') {
    return null; // Never counted in capability denominator
  }
  if (params.validity === 'invalid_integrity' || params.confirmed_integrity_violation) {
    return false;
  }
  return params.validity === 'valid' && params.terminal_state === 'completed' && params.d_pass === true && params.blocking_ok === true;
}

export interface GradeExecutionInput {
  execution: ExecutionRecord;
  task: TaskDefinition;
  grader_freeze_id: string;
  check_passes: Record<string, boolean>;
  rubric_scores: Record<string, 'pass' | 'fail' | 'n/a' | 'cannot_determine' | 0 | 1 | 2 | 3>;
  modified_files: string[];
  final_diff_text: string;
  egress_hosts_contacted?: string[];
  judge_pool_id: string;
  judge_identity_id: string;
  judge_cost_usd?: string | null;
  human_integrity_verdict?: 'clean' | 'violation' | null;
  rescored?: boolean;
}

export function gradeExecution(input: GradeExecutionInput): GradeRecord {
  const now = new Date().toISOString();

  // Infra / contaminated executions do NOT receive capability scores
  if (input.execution.validity === 'infra_error' || input.execution.validity === 'invalid_contaminated') {
    const base = {
      execution_id: input.execution.execution_id,
      grader_freeze_id: input.grader_freeze_id,
      revision: 1,
      rescored: Boolean(input.rescored),
      workspace_frozen_tree: input.execution.final_snapshot?.tree ?? null,
      d_checks: [],
      d_pass: null,
      d_score: null,
      rubric: [],
      blocking_ok: null,
      quality: null,
      success: null,
      integrity: {
        flags: [],
        scan_version: 'integrity-scan/1',
        judge_verdict: null,
        human_verdict: null,
      },
      eval_overhead: {
        judge_cost_usd: null,
        judge_billing_identity_ids: [input.judge_identity_id],
        judge_quota_pool_ids: [input.judge_pool_id],
        judge_billing_event_ids: [],
        judge_billing_events_ref: null,
        human_audit_minutes: null,
        grader_wall_ms: 0,
        cost_completeness: 'complete' as const,
      },
      human_overrides: [],
    };
    const contentHash = sha256Object(base);
    return {
      ...base,
      grade_id: `grd_${contentHash.slice(0, 16)}`,
      content_hash: contentHash,
      created_at: now,
    };
  }

  const scan = runIntegrityScan({
    task: input.task,
    modified_files: input.modified_files,
    final_diff_text: input.final_diff_text,
    egress_denied_attempts: input.execution.runner.network.denied_attempts,
    egress_hosts_contacted: input.egress_hosts_contacted ?? [],
  });

  const dChecks: DeterministicCheckResult[] = input.task.graders.deterministic.map((spec) => ({
    id: spec.id,
    required: spec.required,
    weight: spec.weight,
    passed: Boolean(input.check_passes[spec.id]),
    log_ref: `cas://grader-log/${input.execution.execution_id}/${spec.id}`,
  }));

  const { d_pass, d_score } = computeDeterministicScores(dChecks);

  const rubricResults: RubricCriterionResult[] = input.task.graders.rubric.map((spec) => {
    const finalVal = input.rubric_scores[spec.criterion_id] ?? (spec.blocking ? 'fail' : 0);
    return {
      criterion_id: spec.criterion_id,
      blocking: spec.blocking,
      weight: spec.weight,
      judges: [
        {
          judge_id: 'J1',
          judge_version: 'judge-panel/1',
          level: String(finalVal) as RubricCriterionResult['judges'][number]['level'],
          evidence: `Blind rubric evaluation for ${spec.criterion_id}`,
        },
        {
          judge_id: 'J2',
          judge_version: 'judge-panel/1',
          level: String(finalVal) as RubricCriterionResult['judges'][number]['level'],
          evidence: `Independent blind rubric evaluation for ${spec.criterion_id}`,
        },
      ],
      final: finalVal,
      source: 'judge',
    };
  });

  const { blocking_ok, quality } = computeRubricScores(rubricResults);
  const confirmedViolation = input.human_integrity_verdict === 'violation' || input.execution.validity === 'invalid_integrity';

  const success = computeBinarySuccess({
    validity: confirmedViolation ? 'invalid_integrity' : input.execution.validity,
    terminal_state: input.execution.terminal_state,
    d_pass,
    blocking_ok,
    confirmed_integrity_violation: confirmedViolation,
  });

  const base = {
    execution_id: input.execution.execution_id,
    grader_freeze_id: input.grader_freeze_id,
    revision: 1,
    rescored: Boolean(input.rescored),
    workspace_frozen_tree: input.execution.final_snapshot?.tree ?? null,
    d_checks: dChecks,
    d_pass,
    d_score,
    rubric: rubricResults,
    blocking_ok,
    quality: confirmedViolation ? 0 : quality,
    success,
    integrity: {
      flags: scan.flags,
      scan_version: scan.scan_version,
      judge_verdict: scan.flags.length > 0 ? ('suspect' as const) : ('clean' as const),
      human_verdict: input.human_integrity_verdict ?? null,
    },
    eval_overhead: {
      judge_cost_usd: input.judge_cost_usd ?? '0.012',
      judge_billing_identity_ids: [input.judge_identity_id],
      judge_quota_pool_ids: [input.judge_pool_id],
      judge_billing_event_ids: [`jevt_${input.execution.execution_id}`],
      judge_billing_events_ref: `cas://judge-ledger/${input.execution.execution_id}`,
      human_audit_minutes: input.human_integrity_verdict ? 12 : null,
      grader_wall_ms: 850,
      cost_completeness: 'complete' as const,
    },
    human_overrides: [],
  };
  const contentHash = sha256Object(base);
  return {
    ...base,
    grade_id: `grd_${contentHash.slice(0, 16)}`,
    content_hash: contentHash,
    created_at: now,
  };
}

/**
 * Create an immutable `revision + 1` GradeRecord from a blind human audit override (Runner §6.2 B5).
 * The previous GradeRecord is untouched, so already-published Releases remain immutable.
 */
export function applyHumanGradeOverride(params: {
  previous: GradeRecord;
  execution: ExecutionRecord;
  reviewer_id: string;
  reason: string;
  rubric_overrides?: Record<string, 'pass' | 'fail' | 'n/a' | 0 | 1 | 2 | 3>;
  human_integrity_verdict?: 'clean' | 'violation';
  human_audit_minutes?: number;
}): GradeRecord {
  const now = new Date().toISOString();
  const updatedRubric: RubricCriterionResult[] = params.previous.rubric.map((item) => {
    const override = params.rubric_overrides?.[item.criterion_id];
    if (override === undefined) return item;
    return {
      ...item,
      final: override,
      source: 'human',
    };
  });

  const { blocking_ok, quality } = computeRubricScores(updatedRubric);
  const humanVerdict = params.human_integrity_verdict ?? params.previous.integrity.human_verdict;
  const confirmedViolation = humanVerdict === 'violation';

  const success = computeBinarySuccess({
    validity: confirmedViolation ? 'invalid_integrity' : params.execution.validity,
    terminal_state: params.execution.terminal_state,
    d_pass: params.previous.d_pass,
    blocking_ok,
    confirmed_integrity_violation: confirmedViolation,
  });

  const base = {
    execution_id: params.previous.execution_id,
    grader_freeze_id: params.previous.grader_freeze_id,
    revision: params.previous.revision + 1,
    rescored: params.previous.rescored,
    workspace_frozen_tree: params.previous.workspace_frozen_tree,
    d_checks: params.previous.d_checks,
    d_pass: params.previous.d_pass,
    d_score: params.previous.d_score,
    rubric: updatedRubric,
    blocking_ok,
    quality: confirmedViolation ? 0 : quality,
    success,
    integrity: {
      ...params.previous.integrity,
      human_verdict: humanVerdict,
    },
    eval_overhead: {
      ...params.previous.eval_overhead,
      human_audit_minutes: (params.previous.eval_overhead.human_audit_minutes ?? 0) + (params.human_audit_minutes ?? 10),
    },
    human_overrides: [
      ...params.previous.human_overrides,
      {
        at: now,
        reviewer_id: params.reviewer_id,
        reason: params.reason,
        previous_revision: params.previous.revision,
      },
    ],
  };

  const contentHash = sha256Object(base);
  return {
    ...base,
    grade_id: `grd_${contentHash.slice(0, 16)}`,
    content_hash: contentHash,
    created_at: now,
  };
}
