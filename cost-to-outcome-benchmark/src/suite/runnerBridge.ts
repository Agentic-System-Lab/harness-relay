/**
 * Phase 3 Suite Runner Bridge (`src/suite/runnerBridge.ts`).
 *
 * Connects any concrete `Phase3TaskSpec` (`src/suite/tasks.ts`) directly to the real
 * Phase 2 execution & metering pipeline:
 *   1. Deterministic base materialization (`materializeBase`) -> exact `snapshotCommit` & `expectedBaseTree`
 *   2. Real spawned Harness Relay server + `MeteringGatewayServer` via `RelayPodDriver` + `ExecutionController`
 *   3. Post-freeze real Phase 3 deterministic grading (`gradeTaskWorkdir`) before pod teardown
 *   4. Three-layer `GradeRecord` (`gradeExecution`), exact `CostRecord` (`computeExecutionCostRecord`),
 *      and assembled `LogicalSlotResult` (`assembleLogicalSlotResult`) persisted to CAS + SQLite Catalog.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { computeConfigBuildId, computeConfigId, sha256Object } from '../contracts/hashing.ts';
import type {
  ConfigBuildSpec,
  CostPolicy,
  CostRecord,
  ExecutionRecord,
  GradeRecord,
  HarnessProvider,
  LogicalSlotResult,
  RateCard,
  SlotManifestEntry,
  Track,
  UsageEvent,
} from '../contracts/types.ts';
import { assembleLogicalSlotResult, computeExecutionCostRecord } from '../cost/costEngine.ts';
import { MeteringGatewayServer } from '../cost/gatewayServer.ts';
import { createDefaultCostPolicy, createDefaultRateCard } from '../fixtures/pilotTasks.ts';
import { gradeExecution } from '../grading/grader.ts';
import { ExecutionController } from '../runner/controller.ts';
import type { TrialExecutionOutcome } from '../runner/fakeEnvironment.ts';
import { BENCH_PROFILE_DEFINITION, BENCH_PROFILE_VERSION, HARNESS_PROFILES } from '../runner/harnessProfiles.ts';
import { createLockedBatchPlan } from '../runner/planner.ts';
import { RelayPodDriver } from '../runner/relayPodDriver.ts';
import { ContentAddressableStore } from '../store/cas.ts';
import { BenchmarkCatalog } from '../store/catalog.ts';
import { materializeBase } from './bases.ts';
import { gradeTaskWorkdir, type DeterministicGradingOutcome } from './graders.ts';
import type { Phase3TaskSpec } from './tasks.ts';

export { gradeTaskWorkdir };

export interface RunMaterializedTaskThroughRelayOptions {
  /** Concrete Phase 3 task specification (from `getPhase3PilotTasks()` or `getPhase3TaskById()`) */
  taskSpec: Phase3TaskSpec;
  /** Absolute path to the Harness Relay repository root (contains `src/server/index.ts`) */
  relayRepoRoot: string;
  /** Persistent or temporary store directory for CAS + SQLite Catalog + gateway ledger */
  storeDir: string;
  /** Harness provider to run (default: `'claude'`) */
  provider?: HarnessProvider;
  /** Path to CLI binary (or shim) for the chosen provider */
  cliBin?: string;
  /** Model ID requested from the CLI / gateway */
  modelId?: string;
  /** Resolved concrete model ID (defaults to `modelId`) */
  modelResolvedId?: string;
  /** Existing started MeteringGatewayServer (if provided, caller owns its lifecycle) */
  gatewayServer?: MeteringGatewayServer;
  /** Upstream base URL if bridge should start and stop its own MeteringGatewayServer */
  upstreamBaseUrl?: string;
  /** API key injected by bridge-managed MeteringGatewayServer */
  upstreamApiKey?: string;
  /** Upstream auth header mode when bridge manages the gateway (default: `'x-api-key'` for claude else `'bearer'`) */
  upstreamAuthMode?: 'x-api-key' | 'bearer';
  /** Billing provider label (default: `'anthropic'` for claude, `'local_gateway'` when upstream set) */
  billingProvider?: string;
  /** Track (`'P'` or `'H'`, default `'P'`) */
  track?: Track;
  /** Optional custom RateCard (defaults to `createDefaultRateCard`) */
  rateCard?: RateCard;
  /** Optional custom CostPolicy (defaults to `createDefaultCostPolicy`) */
  costPolicy?: CostPolicy;
  /** Optional extra environment variables passed to the spawned Relay server */
  extraServerEnv?: Record<string, string>;
  /** Optional extra PATH directories for the spawned Relay server */
  extraPathDirs?: string[];
  /** Override wall-clock turn timeout in milliseconds */
  turnTimeoutOverrideMs?: number;
  /** Optional custom rubric score mapper (defaults to passing blocking + 3/3 non-blocking when deterministic grading passes) */
  rubricScoresFromDeterministic?: (
    det: DeterministicGradingOutcome,
    taskSpec: Phase3TaskSpec,
  ) => Record<string, 'pass' | 'fail' | 'n/a' | 'cannot_determine' | 0 | 1 | 2 | 3>;
}

export interface MaterializedRelayRunResult {
  taskSpec: Phase3TaskSpec;
  batchId: string;
  slot: SlotManifestEntry;
  execution: ExecutionRecord;
  outcome: TrialExecutionOutcome;
  deterministicOutcome: DeterministicGradingOutcome;
  grade: GradeRecord;
  cost: CostRecord;
  slotResult: LogicalSlotResult;
  gatewayEvents: UsageEvent[];
}

/**
 * Execute any materialized Phase 3 task end-to-end through a real spawned Harness Relay server,
 * real MeteringGatewayServer, real Phase 3 deterministic graders (`gradeTaskWorkdir`),
 * `gradeExecution`, `computeExecutionCostRecord`, and `assembleLogicalSlotResult`.
 */
export async function runMaterializedTaskThroughRelay(opts: RunMaterializedTaskThroughRelayOptions): Promise<MaterializedRelayRunResult> {
  const { taskSpec, relayRepoRoot, storeDir } = opts;
  const provider: HarnessProvider = opts.provider ?? 'claude';
  const modelId = opts.modelId ?? 'claude-opus-4-6-20260205';
  const modelResolvedId = opts.modelResolvedId ?? modelId;
  const track: Track = opts.track ?? 'P';
  const lockedAt = new Date().toISOString();

  fs.mkdirSync(storeDir, { recursive: true });

  const rateCard = opts.rateCard ?? createDefaultRateCard(lockedAt);
  const costPolicy = opts.costPolicy ?? createDefaultCostPolicy(rateCard.rate_card_id, lockedAt);

  let ownedGateway: MeteringGatewayServer | null = null;
  let gateway = opts.gatewayServer;
  if (!gateway && opts.upstreamBaseUrl) {
    ownedGateway = new MeteringGatewayServer({
      rate_card: rateCard,
      upstream: {
        base_url: opts.upstreamBaseUrl,
        api_key: opts.upstreamApiKey,
        auth_mode: opts.upstreamAuthMode ?? (provider === 'claude' ? 'x-api-key' : 'bearer'),
        billing_provider: opts.billingProvider ?? (provider === 'claude' ? 'anthropic' : 'local_gateway'),
      },
      ledger_file_path: path.join(storeDir, 'gateway.jsonl'),
      default_models: [modelId],
    });
    await ownedGateway.start(0);
    gateway = ownedGateway;
  }

  const cas = new ContentAddressableStore(storeDir);
  const catalog = new BenchmarkCatalog(storeDir);

  try {
    const runTag = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
    const batchId = `batch_p3_${taskSpec.task.task_id}_${runTag}`;
    const graderFreezeId = `gf_p3_${runTag}`;
    const inferencePlanId = `ip_p3_${runTag}`;
    const measurementVersion = `mv_p3_${runTag}`;

    catalog.saveFreeze('grader_freeze', graderFreezeId, { version: 1, suite: taskSpec.task.suite_version }, lockedAt);
    catalog.saveFreeze('rate_card', rateCard.rate_card_id, rateCard, lockedAt);
    catalog.saveFreeze('cost_policy', costPolicy.cost_policy_id, costPolicy, lockedAt);
    catalog.saveFreeze('cache_policy', costPolicy.cache_policy_id, { version: 1 }, lockedAt);
    catalog.saveFreeze('bench_profile', BENCH_PROFILE_VERSION, BENCH_PROFILE_DEFINITION, lockedAt);
    catalog.saveFreeze('inference_plan', inferencePlanId, { draws: 10, seed: 1 }, lockedAt);

    const profile = HARNESS_PROFILES[provider];
    const billingProvider = opts.billingProvider ?? (gateway ? (provider === 'claude' ? 'anthropic' : 'local_gateway') : provider);
    const modelRoute = gateway ? ('endpoint' as const) : ('native' as const);
    const apiProtocol = profile.protocol_for_route[modelRoute] ?? profile.protocol_for_route.native ?? 'messages';
    const config = {
      track,
      harness: provider,
      model_route: modelRoute,
      api_protocol: apiProtocol,
      model_id: modelId,
      effort_effective: 'cli_default',
      tool_profile: 'edit-shell',
    };
    const configId = computeConfigId(config);
    const binPath = opts.cliBin ?? provider;
    const binSha =
      opts.cliBin && fs.existsSync(opts.cliBin)
        ? crypto.createHash('sha256').update(fs.readFileSync(opts.cliBin)).digest('hex')
        : sha256Object({ bin: binPath });

    const quotaPoolId = `pool_p3_${provider}_${runTag}`;
    const build: ConfigBuildSpec = {
      config_id: configId,
      config_build_id: computeConfigBuildId({
        config_id: configId,
        harness_version: 'phase3-bridge',
        bin_sha256: binSha,
        model_resolved_id: modelResolvedId,
        relay_commit: 'phase3-bridge',
        bench_profile_version: BENCH_PROFILE_VERSION,
        account_class: 'api_key',
        sandbox_class: profile.sandbox_class,
        billing_provider: billingProvider,
        billing_plan_id: null,
        quota_pool_id: quotaPoolId,
      }),
      config,
      harness_version: 'phase3-bridge',
      bin_path: binPath,
      bin_sha256: binSha,
      model_resolved_id: modelResolvedId,
      model_is_alias: false,
      model_family: provider === 'claude' ? 'anthropic' : provider,
      relay_commit: 'phase3-bridge',
      bench_profile_version: BENCH_PROFILE_VERSION,
      account_class: 'api_key',
      sandbox_class: profile.sandbox_class,
      effort_requested: null,
      billing_provider: billingProvider,
      billing_plan_id: null,
      quota_pool_id: quotaPoolId,
      pool_equivalence_id: null,
      batch_id: batchId,
      build_flags: [],
    };

    const windowEnd = new Date(Date.parse(lockedAt) + 3_600_000).toISOString();
    const { plan, manifest } = createLockedBatchPlan(catalog, {
      batch_id: batchId,
      track,
      suite_version: taskSpec.task.suite_version,
      task_set: taskSpec.task.set,
      tasks: [taskSpec.task],
      builds: [build],
      repeats_per_task: 1,
      freezes: {
        grader_freeze_id: graderFreezeId,
        cost_policy_id: costPolicy.cost_policy_id,
        rate_card_id: rateCard.rate_card_id,
        cache_policy_id: costPolicy.cache_policy_id,
        bench_profile_version: BENCH_PROFILE_VERSION,
        inference_plan_id: inferencePlanId,
      },
      window_start: lockedAt,
      window_end: windowEnd,
      schedule_seed: 42,
      pod_spec: { runtime: 'docker', cpu: taskSpec.task.resources.cpu, memory_gb: taskSpec.task.resources.memory_gb },
      experiment_budget_usd: '25.00',
      now: lockedAt,
    });

    const deterministicOutcomes = new Map<string, DeterministicGradingOutcome>();

    const driver = new RelayPodDriver({
      relay_repo_root: relayRepoRoot,
      cli_bins: opts.cliBin ? { [provider]: opts.cliBin } : undefined,
      gateway_server: gateway,
      materialize_workspace_for_task: (_task, workspaceDir) => {
        const mat = materializeBase(taskSpec.baseId, workspaceDir);
        return {
          snapshot_commit: mat.snapshotCommit,
          expected_base_tree: mat.expectedBaseTree,
        };
      },
      run_deterministic_checks: async (_task, workspaceDir, executionId) => {
        const det = gradeTaskWorkdir(taskSpec, workspaceDir, taskSpec.task.base_repo.snapshot_commit, executionId);
        deterministicOutcomes.set(executionId, det);
        return Object.fromEntries(det.d_checks.map((c) => [c.id, c.passed]));
      },
      extra_server_env: opts.extraServerEnv,
      extra_path_dirs: opts.extraPathDirs,
      turn_timeout_override_ms: opts.turnTimeoutOverrideMs,
    });

    const controller = new ExecutionController({ catalog, cas, driver });
    const summary = await controller.runBatch({
      plan,
      manifest,
      tasksById: new Map([[taskSpec.task.task_id, taskSpec.task]]),
      buildsById: new Map([[build.config_build_id, build]]),
    });

    if (summary.executions.length === 0) {
      throw new Error(`No executions produced for task ${taskSpec.task.task_id}`);
    }

    const slot = manifest[0]!;
    const gradesByExec = new Map<string, GradeRecord>();
    const costsByExec = new Map<string, CostRecord>();
    const judgePoolId = `pool_judge_${runTag}`;
    const judgeIdentityId = `bid_judge_${runTag}`;

    for (const exec of summary.executions) {
      const outcome = summary.trial_outcomes.get(exec.execution_id);
      const det = deterministicOutcomes.get(exec.execution_id);

      const checkPasses = det
        ? Object.fromEntries(det.d_checks.map((c) => [c.id, c.passed]))
        : (outcome?.check_passes ?? Object.fromEntries(taskSpec.task.graders.deterministic.map((c) => [c.id, false])));

      const rubricScores: Record<string, 'pass' | 'fail' | 'n/a' | 'cannot_determine' | 0 | 1 | 2 | 3> =
        det && opts.rubricScoresFromDeterministic
          ? opts.rubricScoresFromDeterministic(det, taskSpec)
          : Object.fromEntries(
              taskSpec.task.graders.rubric.map((r) => {
                const detOk = det ? det.d_pass && det.protected_path_violations.length === 0 : false;
                return [r.criterion_id, r.blocking ? (detOk ? 'pass' : 'fail') : detOk ? 3 : 1];
              }),
            );

      const grade = gradeExecution({
        execution: exec,
        task: taskSpec.task,
        grader_freeze_id: graderFreezeId,
        check_passes: checkPasses,
        rubric_scores: rubricScores,
        modified_files: det ? det.modified_files : (outcome?.modified_files ?? []),
        final_diff_text: outcome?.final_diff_text ?? '',
        judge_pool_id: judgePoolId,
        judge_identity_id: judgeIdentityId,
      });
      catalog.saveGrade(grade);
      gradesByExec.set(exec.execution_id, grade);

      const cost = computeExecutionCostRecord({
        execution: exec,
        track,
        rate_card: rateCard,
        cost_policy: costPolicy,
        measurement_version: measurementVersion,
        judge_quota_pool_ids: new Set([judgePoolId]),
        judge_billing_identity_ids: new Set([judgeIdentityId]),
      });
      catalog.saveCost(cost);
      costsByExec.set(exec.execution_id, cost);
    }

    const slotResult = assembleLogicalSlotResult({
      slot,
      executions: summary.executions,
      gradesByExecutionId: gradesByExec,
      costsByExecutionId: costsByExec,
      grader_freeze_id: graderFreezeId,
      measurement_version: measurementVersion,
    });
    catalog.saveSlotResult(slotResult);

    const terminalExec =
      summary.executions.find((e) => e.execution_id === slotResult.terminal_execution_id) ??
      summary.executions[summary.executions.length - 1]!;
    const outcome = summary.trial_outcomes.get(terminalExec.execution_id);
    const det = deterministicOutcomes.get(terminalExec.execution_id);
    if (!outcome || !det) {
      throw new Error(
        `Trial did not reach post-freeze deterministic grading (validity=${terminalExec.validity}, terminal_state=${String(terminalExec.terminal_state)})`,
      );
    }

    const gatewayEvents = gateway ? gateway.gateway.getEventsForExecution(terminalExec.execution_id) : [];

    return {
      taskSpec,
      batchId,
      slot,
      execution: terminalExec,
      outcome,
      deterministicOutcome: det,
      grade: gradesByExec.get(terminalExec.execution_id)!,
      cost: costsByExec.get(terminalExec.execution_id)!,
      slotResult,
      gatewayEvents,
    };
  } finally {
    catalog.close();
    if (ownedGateway) {
      await ownedGateway.stop();
    }
  }
}
