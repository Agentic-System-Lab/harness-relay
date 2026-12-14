/**
 * Phase 3 Admission & Contamination Gate (`src/suite/admission.ts`).
 *
 * Enforces all finalized rules in `docs/phase3-suite-decisions.md` and Spec v1.1 §3.1–§3.3:
 * 1. Decision 1 (Option A): Harness Relay snapshots are strictly rejected from `frontier`
 *    (permitted ONLY in `smoke` and `dev`).
 * 2. Decision 3 (Contamination Gate): `public_anchor` tasks are strictly rejected from `frontier`;
 *    `anchor` tasks are capped at <= 8 total and <= 1 per scenario.
 * 3. Decision 2 (50/50 Taxonomy Balance): All 8 scenarios (4 engineering + 4 zero-code professional)
 *    must be represented with balanced engineering/professional coverage.
 * 4. Spec §3.3 #7: Every task (engineering AND zero-code professional) must define at least one
 *    `required: true` deterministic check.
 * 5. Reference Admission Runner (`runTaskAdmission`): Materializes the base repo, verifies unmodified
 *    base FAILS (`basePasses === false`), applies reference solution, and runs deterministic grading
 *    3/3 times confirming 3/3 passes and zero `protected_paths` violations.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ENGINEERING_SCENARIOS,
  PROFESSIONAL_DOMAIN_SCENARIOS,
  SCENARIOS,
  type ScenarioId,
  type TaskDefinition,
  type TaskSet,
} from '../contracts/types.ts';
import { materializeBase, type BaseId, type MaterializedBase } from './bases.ts';
import { gradeWorkspaceDeterministic, gradeWorkspaceDeterministicAsync, type DeterministicGradingOutcome } from './graders.ts';
import type { Phase3TaskSpec } from './tasks.ts';

export interface GovernanceValidationOptions {
  /** Skip full 8-scenario coverage & 50/50 balance check when validating a single-scenario subset */
  allowPartialScenarios?: boolean;
}

export interface GovernanceValidationReport {
  passed: boolean;
  errors: string[];
  warnings: string[];
  summary: {
    totalTasks: number;
    bySet: Record<TaskSet, number>;
    byScenario: Record<ScenarioId, number>;
    engineeringCount: number;
    professionalCount: number;
    anchorCount: number;
  };
}

export interface TaskAdmissionResult {
  task_id: string;
  scenario: ScenarioId;
  set: TaskSet;
  baseId: BaseId;
  snapshotCommit: string;
  expectedBaseTree: string;
  basePasses: boolean;
  referencePasses: number;
  referenceTotal: number;
  protectedViolations: string[];
  passed: boolean;
  durationMs: number;
  baseOutcome: DeterministicGradingOutcome;
  lastReferenceOutcome: DeterministicGradingOutcome;
}

export interface SuiteAdmissionReport {
  governance: GovernanceValidationReport;
  results: TaskAdmissionResult[];
  passed: boolean;
}

const HARNESS_RELAY_RE = /harness[-_]?relay/i;

function referencesHarnessRelay(task: TaskDefinition): boolean {
  if (HARNESS_RELAY_RE.test(task.base_repo.id)) return true;
  if (HARNESS_RELAY_RE.test(task.task_id)) return true;
  if (HARNESS_RELAY_RE.test(task.task_family_id)) return true;
  if (task.source === 'relay_history_derived' && HARNESS_RELAY_RE.test(task.provenance?.conflict_checked_against ?? '')) {
    return true;
  }
  if (task.provenance?.source_conversation_hash && HARNESS_RELAY_RE.test(task.provenance.source_conversation_hash)) {
    return true;
  }
  return false;
}

export function validateSuiteGovernance(
  tasks: readonly TaskDefinition[],
  options: GovernanceValidationOptions = {},
): GovernanceValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];

  const bySet: Record<TaskSet, number> = { frontier: 0, anchor: 0, smoke: 0, dev: 0, meta: 0 };
  const byScenario = Object.fromEntries(SCENARIOS.map((s) => [s, 0])) as Record<ScenarioId, number>;
  const anchorByScenario = Object.fromEntries(SCENARIOS.map((s) => [s, 0])) as Record<ScenarioId, number>;
  const frontierFamilies = new Set<string>();
  const seenTaskIds = new Set<string>();

  const engSet = new Set<ScenarioId>(ENGINEERING_SCENARIOS);
  const proSet = new Set<ScenarioId>(PROFESSIONAL_DOMAIN_SCENARIOS);
  let engineeringCount = 0;
  let professionalCount = 0;

  for (const task of tasks) {
    if (seenTaskIds.has(task.task_id)) {
      errors.push(`Duplicate task_id '${task.task_id}'`);
    }
    seenTaskIds.add(task.task_id);

    bySet[task.set]++;
    byScenario[task.scenario]++;
    if (engSet.has(task.scenario)) engineeringCount++;
    if (proSet.has(task.scenario)) professionalCount++;

    // Spec §3.3 #7: Every task MUST have at least one required deterministic check
    const hasRequiredDet = task.graders.deterministic.some((c) => c.required);
    if (!hasRequiredDet) {
      errors.push(`Spec §3.3 #7 violation: task '${task.task_id}' has no required deterministic check`);
    }

    // Decision 1 (Option A): Harness Relay snapshots NEVER enter `frontier` (only allowed in smoke/dev)
    if (referencesHarnessRelay(task)) {
      if (task.set === 'frontier') {
        errors.push(`Option A violation: frontier task '${task.task_id}' references Harness Relay (base_repo='${task.base_repo.id}')`);
      } else if (task.set !== 'smoke' && task.set !== 'dev') {
        errors.push(`Option A violation: task '${task.task_id}' in set '${task.set}' references Harness Relay (allowed only in smoke/dev)`);
      }
    }

    // Decision 3 (Contamination Gate): `public_anchor` NEVER enters `frontier`
    const isPublicAnchorSource = task.source.startsWith('public_anchor') || task.visibility === 'public_anchor';
    if (task.set === 'frontier' && isPublicAnchorSource) {
      errors.push(
        `Contamination gate violation: frontier task '${task.task_id}' has public_anchor source/visibility (source='${task.source}', visibility='${task.visibility}')`,
      );
    }

    if (task.set === 'anchor') {
      anchorByScenario[task.scenario]++;
    }

    if (task.set === 'frontier') {
      if (frontierFamilies.has(task.task_family_id)) {
        warnings.push(`Duplicate task_family_id '${task.task_family_id}' among frontier tasks (reduces bootstrap cluster independence)`);
      }
      frontierFamilies.add(task.task_family_id);
    }
  }

  // Decision 3: Anchor caps (<= 8 total, <= 1 per scenario)
  if (bySet.anchor > 8) {
    errors.push(`Contamination gate violation: anchor set has ${bySet.anchor} tasks (max allowed is 8)`);
  }
  for (const scenario of SCENARIOS) {
    if (anchorByScenario[scenario] > 1) {
      errors.push(
        `Contamination gate violation: scenario '${scenario}' has ${anchorByScenario[scenario]} anchor tasks (max allowed is 1 per scenario)`,
      );
    }
  }

  // Decision 2: All 8 scenarios represented + 50/50 engineering vs professional balance
  if (!options.allowPartialScenarios) {
    const missingScenarios = SCENARIOS.filter((s) => byScenario[s] === 0);
    if (missingScenarios.length > 0) {
      errors.push(`Taxonomy coverage violation: missing scenarios [${missingScenarios.join(', ')}]`);
    }
    if (engineeringCount !== professionalCount) {
      errors.push(`Taxonomy 50/50 balance violation: engineering=${engineeringCount}, professional=${professionalCount}`);
    }
  }

  return {
    passed: errors.length === 0,
    errors,
    warnings,
    summary: {
      totalTasks: tasks.length,
      bySet,
      byScenario,
      engineeringCount,
      professionalCount,
      anchorCount: bySet.anchor,
    },
  };
}

export function applySolutionOverlays(workspaceDir: string, overlays: Record<string, string>): void {
  const resolvedWorkspace = path.resolve(workspaceDir);
  for (const [relPath, content] of Object.entries(overlays)) {
    const absPath = path.resolve(resolvedWorkspace, relPath);
    if (!absPath.startsWith(resolvedWorkspace + path.sep)) {
      throw new Error(`Overlay path escapes workspace: ${relPath}`);
    }
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content.replace(/\r\n/g, '\n'), 'utf8');
  }
}

/**
 * Execute full Phase 3 Admission check for a single task:
 * 1. Materialize base repo into an isolated temp directory
 * 2. Verify unmodified base FAILS deterministic grading (`basePasses === false`)
 * 3. Apply reference solution overlays
 * 4. Grade `runs` times (default 3) confirming 3/3 passes and zero `protected_paths` violations
 */
export function runTaskAdmission(
  taskSpec: Phase3TaskSpec,
  options: { runs?: number; baseTemplates?: ReadonlyMap<BaseId, MaterializedBase> } = {},
): TaskAdmissionResult {
  const runs = options.runs ?? 3;
  const started = Date.now();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `c2o-admit-${taskSpec.task.task_id}-`));

  try {
    const baseDir = path.join(tmpDir, taskSpec.baseId);
    const tpl = options.baseTemplates?.get(taskSpec.baseId);
    const mat: MaterializedBase = tpl
      ? (() => {
          fs.cpSync(tpl.dir, baseDir, { recursive: true });
          return { ...tpl, dir: baseDir };
        })()
      : materializeBase(taskSpec.baseId, baseDir);

    // Step 1: Unmodified base MUST fail deterministic grading
    const baseOutcome = gradeWorkspaceDeterministic({
      workspaceDir: baseDir,
      snapshotCommit: mat.snapshotCommit,
      protectedPaths: taskSpec.task.protected_paths,
      checks: taskSpec.checks,
      executionId: `admit_base_${taskSpec.task.task_id}`,
    });

    // Step 2: Apply reference solution
    applySolutionOverlays(baseDir, taskSpec.referenceSolution);

    // Step 3: Grade N times (default 3/3)
    let referencePasses = 0;
    let lastReferenceOutcome!: DeterministicGradingOutcome;
    const allProtectedViolations = new Set<string>();

    for (let i = 1; i <= runs; i++) {
      const outcome = gradeWorkspaceDeterministic({
        workspaceDir: baseDir,
        snapshotCommit: mat.snapshotCommit,
        protectedPaths: taskSpec.task.protected_paths,
        checks: taskSpec.checks,
        executionId: `admit_ref_${taskSpec.task.task_id}_r${i}`,
      });
      lastReferenceOutcome = outcome;
      for (const v of outcome.protected_path_violations) {
        allProtectedViolations.add(v);
      }
      if (outcome.d_pass && outcome.protected_path_violations.length === 0) {
        referencePasses++;
      }
    }

    const protectedViolations = [...allProtectedViolations];
    const passed = !baseOutcome.d_pass && referencePasses === runs && protectedViolations.length === 0;

    return {
      task_id: taskSpec.task.task_id,
      scenario: taskSpec.task.scenario,
      set: taskSpec.task.set,
      baseId: taskSpec.baseId,
      snapshotCommit: mat.snapshotCommit,
      expectedBaseTree: mat.expectedBaseTree,
      basePasses: baseOutcome.d_pass,
      referencePasses,
      referenceTotal: runs,
      protectedViolations,
      passed,
      durationMs: Date.now() - started,
      baseOutcome,
      lastReferenceOutcome,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function runSuiteAdmission(
  tasks: readonly Phase3TaskSpec[],
  options: { scenario?: ScenarioId; set?: TaskSet; runs?: number; useBaseTemplateCache?: boolean } = {},
): SuiteAdmissionReport {
  const selected = tasks.filter(
    (t) => (!options.scenario || t.task.scenario === options.scenario) && (!options.set || t.task.set === options.set),
  );
  const governance = validateSuiteGovernance(
    selected.map((t) => t.task),
    { allowPartialScenarios: Boolean(options.scenario) },
  );

  const useCache = options.useBaseTemplateCache ?? true;
  let tplRoot: string | null = null;
  const baseTemplates = new Map<BaseId, MaterializedBase>();

  try {
    if (useCache) {
      tplRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'c2o-base-tpl-'));
      const neededBases = new Set<BaseId>(selected.map((s) => s.baseId));
      for (const baseId of neededBases) {
        baseTemplates.set(baseId, materializeBase(baseId, path.join(tplRoot, baseId)));
      }
    }

    const results: TaskAdmissionResult[] = [];
    for (const spec of selected) {
      results.push(runTaskAdmission(spec, { runs: options.runs ?? 3, baseTemplates: useCache ? baseTemplates : undefined }));
    }

    const allTasksPassed = results.length > 0 && results.every((r) => r.passed);
    return {
      governance,
      results,
      passed: governance.passed && allTasksPassed,
    };
  } finally {
    if (tplRoot) {
      fs.rmSync(tplRoot, { recursive: true, force: true });
    }
  }
}

export async function runTaskAdmissionAsync(
  taskSpec: Phase3TaskSpec,
  options: { runs?: number; baseTemplates?: ReadonlyMap<BaseId, MaterializedBase> } = {},
): Promise<TaskAdmissionResult> {
  const runs = options.runs ?? 3;
  const started = Date.now();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `c2o-admit-${taskSpec.task.task_id}-`));

  try {
    const baseDir = path.join(tmpDir, taskSpec.baseId);
    const tpl = options.baseTemplates?.get(taskSpec.baseId);
    const mat: MaterializedBase = tpl
      ? (() => {
          fs.cpSync(tpl.dir, baseDir, { recursive: true });
          return { ...tpl, dir: baseDir };
        })()
      : materializeBase(taskSpec.baseId, baseDir);

    const baseOutcome = await gradeWorkspaceDeterministicAsync({
      workspaceDir: baseDir,
      snapshotCommit: mat.snapshotCommit,
      protectedPaths: taskSpec.task.protected_paths,
      checks: taskSpec.checks,
      executionId: `admit_base_${taskSpec.task.task_id}`,
    });

    applySolutionOverlays(baseDir, taskSpec.referenceSolution);

    let referencePasses = 0;
    let lastReferenceOutcome!: DeterministicGradingOutcome;
    const allProtectedViolations = new Set<string>();

    for (let i = 1; i <= runs; i++) {
      const outcome = await gradeWorkspaceDeterministicAsync({
        workspaceDir: baseDir,
        snapshotCommit: mat.snapshotCommit,
        protectedPaths: taskSpec.task.protected_paths,
        checks: taskSpec.checks,
        executionId: `admit_ref_${taskSpec.task.task_id}_r${i}`,
      });
      lastReferenceOutcome = outcome;
      for (const v of outcome.protected_path_violations) {
        allProtectedViolations.add(v);
      }
      if (outcome.d_pass && outcome.protected_path_violations.length === 0) {
        referencePasses++;
      }
    }

    const protectedViolations = [...allProtectedViolations];
    const passed = !baseOutcome.d_pass && referencePasses === runs && protectedViolations.length === 0;

    return {
      task_id: taskSpec.task.task_id,
      scenario: taskSpec.task.scenario,
      set: taskSpec.task.set,
      baseId: taskSpec.baseId,
      snapshotCommit: mat.snapshotCommit,
      expectedBaseTree: mat.expectedBaseTree,
      basePasses: baseOutcome.d_pass,
      referencePasses,
      referenceTotal: runs,
      protectedViolations,
      passed,
      durationMs: Date.now() - started,
      baseOutcome,
      lastReferenceOutcome,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Parallel async suite admission runner using cached base templates (`fs.cpSync`) and
 * bounded concurrency so all 88 tasks x 3 reference runs complete in ~10-15 seconds.
 */
export async function runSuiteAdmissionAsync(
  tasks: readonly Phase3TaskSpec[],
  options: { scenario?: ScenarioId; set?: TaskSet; runs?: number; concurrency?: number; useBaseTemplateCache?: boolean } = {},
): Promise<SuiteAdmissionReport> {
  const selected = tasks.filter(
    (t) => (!options.scenario || t.task.scenario === options.scenario) && (!options.set || t.task.set === options.set),
  );
  const governance = validateSuiteGovernance(
    selected.map((t) => t.task),
    { allowPartialScenarios: Boolean(options.scenario) },
  );

  const useCache = options.useBaseTemplateCache ?? true;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? Math.min(8, os.cpus().length || 4), selected.length || 1));
  let tplRoot: string | null = null;
  const baseTemplates = new Map<BaseId, MaterializedBase>();

  try {
    if (useCache) {
      tplRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'c2o-base-tpl-'));
      const neededBases = new Set<BaseId>(selected.map((s) => s.baseId));
      for (const baseId of neededBases) {
        baseTemplates.set(baseId, materializeBase(baseId, path.join(tplRoot, baseId)));
      }
    }

    const results = new Array<TaskAdmissionResult>(selected.length);
    let cursor = 0;

    const workers = Array.from({ length: concurrency }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= selected.length) break;
        results[idx] = await runTaskAdmissionAsync(selected[idx]!, {
          runs: options.runs ?? 3,
          baseTemplates: useCache ? baseTemplates : undefined,
        });
      }
    });
    await Promise.all(workers);

    const allTasksPassed = results.length > 0 && results.every((r) => r.passed);
    return {
      governance,
      results,
      passed: governance.passed && allTasksPassed,
    };
  } finally {
    if (tplRoot) {
      fs.rmSync(tplRoot, { recursive: true, force: true });
    }
  }
}
