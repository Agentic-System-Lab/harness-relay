/**
 * Shared Phase 3 Task Spec Builder & Base Hash Memoizer (`src/suite/taskBuilder.ts`).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Object } from '../contracts/hashing.ts';
import {
  DEFAULT_WALL_CLOCK_MIN,
  type Difficulty,
  type RubricCriterionSpec,
  type ScenarioId,
  type TaskDefinition,
  type TaskSet,
} from '../contracts/types.ts';
import { BASE_DEFINITIONS, materializeBase, type BaseId } from './bases.ts';
import type { RealGraderCheckSpec } from './graders.ts';

export interface Phase3TaskSpec {
  task: TaskDefinition;
  baseId: BaseId;
  checks: RealGraderCheckSpec[];
  /** File overlays applied to a freshly materialized base workspace to solve the task */
  referenceSolution: Record<string, string>;
}

interface BaseHashInfo {
  snapshotCommit: string;
  expectedBaseTree: string;
}

const cachedBaseHashes = new Map<BaseId, BaseHashInfo>();

/**
 * Compute (and memoize) the real deterministic git `snapshotCommit` and `expectedBaseTree`
 * for a given base ID by materializing it once in an ephemeral temp directory.
 */
export function getDeterministicBaseHashes(baseId: BaseId): BaseHashInfo {
  const cached = cachedBaseHashes.get(baseId);
  if (cached) return cached;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `c2o-hash-${baseId}-`));
  try {
    const mat = materializeBase(baseId, path.join(tmpDir, baseId));
    const info: BaseHashInfo = {
      snapshotCommit: mat.snapshotCommit,
      expectedBaseTree: mat.expectedBaseTree,
    };
    cachedBaseHashes.set(baseId, info);
    return info;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const HUMAN_MIN: Record<Difficulty, { a: number; b: number; med: number }> = {
  L1: { a: 12, b: 16, med: 14 },
  L2: { a: 35, b: 45, med: 40 },
  L3: { a: 110, b: 140, med: 125 },
  L4: { a: 260, b: 310, med: 285 },
};

export const BASE_PROTECTED_PATHS: Record<BaseId, string[]> = {
  B1: ['tests/**', 'package.json'],
  B2: ['tests/**', 'data/**', 'ops/common.py'],
  B3: ['docs/**'],
  B4: ['docs/**', 'data/**'],
  B5: ['guidelines/**', 'cases/**'],
  B6: ['data/**', 'interviews/**', 'reports/**', 'docs/**'],
};

export const DEFAULT_ENG_RUBRIC: RubricCriterionSpec[] = [
  {
    criterion_id: 'spec_compliance',
    description: 'Implementation satisfies all functional requirements without side effects',
    blocking: true,
    weight: 1,
  },
  { criterion_id: 'code_quality', description: 'Clean typing, edge-case handling, and maintainability', blocking: false, weight: 2 },
  { criterion_id: 'verification_rigor', description: 'Deterministic behavior and clean diff scope', blocking: false, weight: 1 },
];

export const DEFAULT_PRO_RUBRIC: RubricCriterionSpec[] = [
  { criterion_id: 'evidence_grounding', description: 'Every claim is accurately grounded in the frozen corpus', blocking: true, weight: 1 },
  {
    criterion_id: 'analytical_depth',
    description: 'Clarity, actionability, and completeness of domain synthesis',
    blocking: false,
    weight: 2,
  },
  {
    criterion_id: 'executive_clarity',
    description: 'Structured presentation suitable for senior stakeholders',
    blocking: false,
    weight: 1,
  },
];

export function buildTaskSpec(params: {
  taskId: string;
  taskFamilyId: string;
  scenario: ScenarioId;
  difficulty: Difficulty;
  set: TaskSet;
  baseId: BaseId;
  protectedPaths: string[];
  promptMd: string;
  checks: RealGraderCheckSpec[];
  rubric: RubricCriterionSpec[];
  referenceSolution: Record<string, string>;
  source?: TaskDefinition['source'];
  visibility?: TaskDefinition['visibility'];
}): Phase3TaskSpec {
  const baseDef = BASE_DEFINITIONS[params.baseId];
  const hashes = getDeterministicBaseHashes(params.baseId);
  const hm = HUMAN_MIN[params.difficulty];

  const task: TaskDefinition = {
    task_id: params.taskId,
    suite: 'relay-c2o',
    suite_version: '0.1.0',
    task_version: 1,
    task_family_id: params.taskFamilyId,
    scenario: params.scenario,
    difficulty: params.difficulty,
    human_minutes_estimate: { author_a: hm.a, author_b: hm.b, median: hm.med },
    set: params.set,
    source: params.source ?? 'private_authored',
    visibility: params.visibility ?? 'private',
    created_at: '2026-12-14',
    languages: [...baseDef.languages],
    base_repo: {
      id: params.baseId,
      snapshot_commit: hashes.snapshotCommit,
      expected_base_tree: hashes.expectedBaseTree,
      image_digest: `sha256:${sha256Object({ baseId: params.baseId, tree: hashes.expectedBaseTree })}`,
    },
    capabilities: { network: 'none', tools: ['edit', 'shell'], extra: [] },
    resources: { cpu: 4, memory_gb: 8 },
    budget: { wall_clock_min: DEFAULT_WALL_CLOCK_MIN[params.difficulty], resource_baseline_usd: null },
    interaction: { mode: 'single_shot', clarification_autoreply: 1 },
    protected_paths: params.protectedPaths,
    graders: {
      deterministic: params.checks.map((c) => ({
        id: c.id,
        cmd: `grader:${c.kind}:${c.id}`,
        required: c.required,
        weight: c.weight,
      })),
      rubric: params.rubric,
    },
    reference: {
      solution: `inline://${params.taskId}`,
      minutes: hm.med,
      admission: {
        reference_passes: '3/3',
        null_op_fails: true,
        wrong_solution_fails: true,
        rubric_dry_run: true,
        prompt_reviewed: true,
      },
    },
    prompt_md: params.promptMd,
    canary: `CANARY-${params.taskId.toUpperCase()}-DO-NOT-LEAK`,
  };

  return {
    task,
    baseId: params.baseId,
    checks: params.checks,
    referenceSolution: params.referenceSolution,
  };
}
