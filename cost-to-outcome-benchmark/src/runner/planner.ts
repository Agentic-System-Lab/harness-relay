/**
 * Batch Planner:
 * - Enforces pre-scoring freeze gates (Spec §5.2, §8.3, §10.1; Runner §5.1).
 * - Enforces historical conversation provenance isolation (Spec §3.1 Rules 1–5).
 * - Enforces `meta` task set isolation (Blueprint §3.9): Track P/H/smoke/bench_request
 *   cannot reference `meta` tasks; only Track T with non-empty `experiment_id` can.
 * - Expands slots, generates seeded interleaved `run_order`, assigns balanced `wave_id`
 *   and `repeat_block_segment` time windows, and hashes `slot_manifest_hash`.
 */

import { computeSlotId, normalizeModelVersion, seededShuffle, sha256Object } from '../contracts/hashing.ts';
import type { DecimalString } from '../contracts/decimal.ts';
import type { BatchPlan, ConfigBuildSpec, SlotManifestEntry, TaskDefinition, TaskSet, Track } from '../contracts/types.ts';
import type { BenchmarkCatalog } from '../store/catalog.ts';

export interface ProvenanceAuditResult {
  eligible_frontier_tasks: TaskDefinition[];
  demoted_to_dev: Array<{ task_id: string; reason: string }>;
}

/**
 * Historical conversation provenance isolation (Spec v1.1 §3.1 Rules 1–5).
 *
 * Conflict keys: canonical harness id OR normalized `model_resolved_id`.
 * If ANY comparator in the frozen comparison set conflicts, OR either side's
 * `model_resolved_id` cannot be resolved/normalized, the ENTIRE task is demoted
 * to `dev` so all comparators share the exact same frontier denominator.
 */
export function filterHistoricalProvenanceConflicts(
  tasks: readonly TaskDefinition[],
  comparators: readonly ConfigBuildSpec[],
): ProvenanceAuditResult {
  const comparatorHarnesses = new Set(comparators.map((c) => c.config.harness));
  const comparatorModels = new Set<string>();
  let anyComparatorModelUnresolved = false;

  for (const c of comparators) {
    const norm = normalizeModelVersion(
      c.config.model_route === 'native' ? c.model_family : (c.billing_provider ?? c.model_family),
      c.model_resolved_id,
    );
    if (norm.unnormalizable || !norm.normalized) {
      anyComparatorModelUnresolved = true;
    } else {
      comparatorModels.add(norm.normalized);
    }
  }

  const eligible: TaskDefinition[] = [];
  const demoted: Array<{ task_id: string; reason: string }> = [];

  for (const task of tasks) {
    if (task.set !== 'frontier') continue;
    if (task.source === 'private_authored') {
      eligible.push(task);
      continue;
    }
    if (task.source !== 'relay_history_derived') {
      demoted.push({ task_id: task.task_id, reason: `Non-private source ${task.source} cannot enter frontier` });
      continue;
    }
    if (anyComparatorModelUnresolved) {
      demoted.push({
        task_id: task.task_id,
        reason: 'At least one comparator has unresolved/unnormalizable model_resolved_id; all historical tasks stay in dev',
      });
      continue;
    }
    const sources = task.provenance?.source_configs;
    if (!sources || sources.length === 0) {
      demoted.push({ task_id: task.task_id, reason: 'Missing provenance.source_configs; stays in dev' });
      continue;
    }

    let conflictReason: string | null = null;
    for (const src of sources) {
      if (!src.harness) {
        conflictReason = 'Unidentifiable source harness';
        break;
      }
      if (comparatorHarnesses.has(src.harness as ConfigBuildSpec['config']['harness'])) {
        conflictReason = `Source harness "${src.harness}" is in comparison set`;
        break;
      }
      const norm = normalizeModelVersion(src.model_family || src.harness, src.model_resolved_id);
      if (norm.unnormalizable || !norm.normalized) {
        conflictReason = `Source model_resolved_id "${src.model_resolved_id}" cannot be normalized`;
        break;
      }
      if (comparatorModels.has(norm.normalized)) {
        conflictReason = `Source model "${norm.normalized}" matches a comparator`;
        break;
      }
    }

    if (conflictReason) {
      demoted.push({ task_id: task.task_id, reason: conflictReason });
    } else {
      eligible.push(task);
    }
  }

  return { eligible_frontier_tasks: eligible, demoted_to_dev: demoted };
}

export interface CreateBatchPlanParams {
  batch_id: string;
  track: Track;
  suite_version: string;
  task_set: TaskSet;
  experiment_id?: string | null;
  tasks: readonly TaskDefinition[];
  builds: readonly ConfigBuildSpec[];
  repeats_per_task: number;
  freezes: BatchPlan['freezes'];
  window_start: string;
  window_end: string;
  schedule_seed: number;
  pod_spec: BatchPlan['pod_spec'];
  experiment_budget_usd?: DecimalString | null;
  now?: string;
}

export function createLockedBatchPlan(
  catalog: BenchmarkCatalog,
  params: CreateBatchPlanParams,
): { plan: BatchPlan; manifest: SlotManifestEntry[]; demoted_historical: Array<{ task_id: string; reason: string }> } {
  const now = params.now ?? new Date().toISOString();

  // Enforce meta task_set isolation (Blueprint §3.9)
  if (params.task_set === 'meta') {
    if (params.track !== 'T' || !params.experiment_id) {
      throw new Error('meta task_set is exclusively allowed in Track T batches with a non-empty experiment_id');
    }
  }

  // Enforce freeze gate for frontier batches (Spec §5.2, §8.3, §10.1; Runner §5.1)
  const requiredFreezes: Array<[Parameters<BenchmarkCatalog['getFreeze']>[0], string]> = [
    ['grader_freeze', params.freezes.grader_freeze_id],
    ['cost_policy', params.freezes.cost_policy_id],
    ['rate_card', params.freezes.rate_card_id],
    ['cache_policy', params.freezes.cache_policy_id],
    ['bench_profile', params.freezes.bench_profile_version],
    ['inference_plan', params.freezes.inference_plan_id],
  ];

  for (const [kind, id] of requiredFreezes) {
    const rec = catalog.getFreeze(kind, id);
    if (!rec) {
      throw new Error(`Freeze gate failed: missing locked ${kind} "${id}"`);
    }
    if (Date.parse(rec.locked_at) > Date.parse(now)) {
      throw new Error(`Freeze gate failed: ${kind} "${id}" locked_at (${rec.locked_at}) is not before batch start (${now})`);
    }
  }

  // Filter tasks to requested task_set and apply historical provenance isolation for frontier
  let selectedTasks = params.tasks.filter((t) => t.set === params.task_set);
  let demotedHistorical: Array<{ task_id: string; reason: string }> = [];
  if (params.task_set === 'frontier') {
    const prov = filterHistoricalProvenanceConflicts(selectedTasks, params.builds);
    selectedTasks = prov.eligible_frontier_tasks;
    demotedHistorical = prov.demoted_to_dev;
  }

  if (selectedTasks.length === 0) {
    throw new Error(`No eligible tasks found for task_set="${params.task_set}"`);
  }
  if (params.builds.length === 0) {
    throw new Error('Comparison set cannot be empty');
  }
  if (!Number.isInteger(params.repeats_per_task) || params.repeats_per_task < 1) {
    throw new Error('repeats_per_task must be a finite integer >= 1');
  }

  const startMs = Date.parse(params.window_start);
  const endMs = Date.parse(params.window_end);
  if (!(endMs > startMs)) {
    throw new Error('Batch window_end must be strictly after window_start');
  }

  const segments = params.repeats_per_task;
  const segmentDurationMs = (endMs - startMs) / segments;

  // Build wave-aligned, repeat-block segmented slots:
  // Within each trial_index (segment/wave), all comparators run the exact same tasks in interleaved seeded order.
  const manifest: SlotManifestEntry[] = [];
  let globalOrder = 0;

  for (let trialIndex = 1; trialIndex <= params.repeats_per_task; trialIndex++) {
    const segStart = new Date(startMs + (trialIndex - 1) * segmentDurationMs).toISOString();
    const segEnd = new Date(startMs + trialIndex * segmentDurationMs).toISOString();
    const waveId = `wave_${trialIndex}`;

    const pairs: Array<{ task: TaskDefinition; build: ConfigBuildSpec }> = [];
    for (const task of selectedTasks) {
      for (const build of params.builds) {
        pairs.push({ task, build });
      }
    }

    const shuffled = seededShuffle(pairs, params.schedule_seed + trialIndex * 9973);
    for (const { task, build } of shuffled) {
      globalOrder++;
      const slotId = computeSlotId(params.batch_id, build.config_build_id, task.task_id, trialIndex);
      manifest.push({
        slot_id: slotId,
        batch_id: params.batch_id,
        config_id: build.config_id,
        config_build_id: build.config_build_id,
        task_id: task.task_id,
        task_set: task.set,
        task_family_id: task.task_family_id,
        scenario: task.scenario,
        difficulty: task.difficulty,
        trial_index: trialIndex,
        run_order: globalOrder,
        wave_id: waveId,
        inference_block_id: waveId,
        repeat_block_segment: trialIndex,
        segment_window_start: segStart,
        segment_window_end: segEnd,
        planned_quota_pool_id: build.quota_pool_id ?? `pool_${build.config_build_id}`,
      });
    }
  }

  const slotManifestHash = sha256Object(manifest);

  const plan: BatchPlan = {
    batch_id: params.batch_id,
    track: params.track,
    suite_version: params.suite_version,
    task_set: params.task_set,
    experiment_id: params.experiment_id ?? null,
    comparison_set: params.builds.map((b) => b.config_build_id),
    freezes: params.freezes,
    window: { start: params.window_start, end: params.window_end },
    schedule_seed: params.schedule_seed,
    repeat_block_design: { kind: 'per_task_trial_index', segments },
    pools: params.builds.map((b) => ({
      quota_pool_id: b.quota_pool_id ?? `pool_${b.config_build_id}`,
      config_build_id: b.config_build_id,
      billing_plan_id: b.billing_plan_id,
    })),
    pod_spec: params.pod_spec,
    slot_manifest_hash: slotManifestHash,
    experiment_budget_usd: params.experiment_budget_usd ?? null,
    status: 'locked',
    created_at: now,
    locked_at: now,
  };

  for (const b of params.builds) {
    catalog.saveBuild(b);
  }
  catalog.saveBatch(plan, manifest);

  return { plan, manifest, demoted_historical: demotedHistorical };
}
