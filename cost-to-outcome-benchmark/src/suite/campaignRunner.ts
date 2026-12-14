/**
 * Phase 4 Multi-Config Campaign Runner, Real FrontierRelease Pipeline & Empirical Calibration Drivers
 * (`src/suite/campaignRunner.ts`).
 *
 * Implements:
 * 1. `runSuiteCampaign(opts)`:
 *    - Selects tasks from the real 88-task Pilot Suite v0 (`frontier`, `smoke`, `dev`, `anchor`,
 *      optional `scenarios`, optional `limitPerScenario`, optional `taskIds`).
 *    - Evaluates multiple `ConfigBuildSpec` entries side-by-side in TWO modes:
 *      - `mode: 'materialized-sim'`: fast, zero-model-spend end-to-end execution over REAL
 *        materialized B1–B6 git repos + REAL Phase 3 deterministic graders (`gradeTaskWorkdir`)
 *        + simulated config quality/cost profiles.
 *      - `mode: 'relay'`: live execution via `runMaterializedTaskThroughRelay` against a REAL
 *        spawned Harness Relay server + REAL `MeteringGatewayServer`.
 *    - Persists all artifacts into `ContentAddressableStore` + `BenchmarkCatalog`.
 *    - Builds a validated `FrontierRelease` (`buildReleaseFromSlotResults`), validates ALL 14
 *      Release Builder invariants (`validateReleaseInvariants` I1–I14), exports `bench-l0/1`
 *      (`exportBenchL0`), compiles `routing-profile/1` v1.2 (`compileRoutingProfile`), renders
 *      `LeadDigest` (`renderLeadDigest`), and writes `release.json`, `bench-l0.json`,
 *      `routing-profile.json`, `lead-digest.md`, and `campaign-summary.json` into `outDir`.
 * 2. `calibrateSuiteBudgets(slotResults, tasks, opts?)`:
 *    - Converts completed `smoke`/`dev` `LogicalSlotResult`s into `BudgetCalibrationTrajectory[]`
 *      (mapping `frontier`/`anchor`/`meta` to `'heldout'` so Spec §8.8 automatically rejects them),
 *      runs `calibrateBudgetBaselines()`, and emits a SHA-256 hashed frozen JSON artifact.
 * 3. `runSuiteJudgeCalibration(samples, opts?)`:
 *    - Wraps `evaluateJudgeCalibration()` (`src/stats/calibration.ts`) into a structured Spec §5.2
 *      admission verdict (Clopper-Pearson 95% upper confidence bounds, quadratic-weighted Cohen's κ,
 *      repeat stability).
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeConfigBuildId, computeConfigId, computeDisplayName, sha256Object } from '../contracts/hashing.ts';
import {
  DIFFICULTIES,
  SCENARIOS,
  type AccountClass,
  type BatchPlan,
  type BenchL0Export,
  type ConfigBuildSpec,
  type CostPolicy,
  type CostRecord,
  type Difficulty,
  type ExecutionRecord,
  type FrontierRelease,
  type GradeRecord,
  type HarnessProvider,
  type LogicalSlotResult,
  type RateCard,
  type RoutingProfile,
  type SandboxClass,
  type ScenarioId,
  type SlotManifestEntry,
  type TaskDefinition,
  type TaskSet,
  type Track,
  type UsageEvent,
  type UsageRawEntry,
} from '../contracts/types.ts';
import { assembleLogicalSlotResult, computeExecutionCostRecord } from '../cost/costEngine.ts';
import type { MeteringGatewayServer } from '../cost/gatewayServer.ts';
import { createDefaultCostPolicy, createDefaultRateCard } from '../fixtures/pilotTasks.ts';
import { buildReleaseFromSlotResults } from '../fixtures/syntheticRelease.ts';
import { gradeExecution } from '../grading/grader.ts';
import { exportBenchL0, validateReleaseInvariants, type InvariantCheckReport } from '../release/releaseBuilder.ts';
import { compileRoutingProfile } from '../routing/profileCompiler.ts';
import { computeStaffingSuggestion, renderLeadDigest } from '../routing/router.ts';
import { ExecutionController } from '../runner/controller.ts';
import type { PodProbeResult, TrialExecutionOutcome, TrialPodDriver } from '../runner/fakeEnvironment.ts';
import { BENCH_PROFILE_DEFINITION, BENCH_PROFILE_VERSION, HARNESS_PROFILES } from '../runner/harnessProfiles.ts';
import { createLockedBatchPlan } from '../runner/planner.ts';
import {
  calibrateBudgetBaselines,
  evaluateJudgeCalibration,
  type BudgetBaselineCalibrationResult,
  type BudgetCalibrationTrajectory,
  type JudgeCalibrationOptions,
  type JudgeCalibrationReport,
  type JudgeCalibrationSample,
} from '../stats/calibration.ts';
import { ContentAddressableStore } from '../store/cas.ts';
import { BenchmarkCatalog } from '../store/catalog.ts';
import { applySolutionOverlays } from './admission.ts';
import { materializeBase, type BaseId, type MaterializedBase } from './bases.ts';
import { gradeTaskWorkdir, type DeterministicGradingOutcome } from './graders.ts';
import { missingPrivateSuiteMessage, resolvePrivateSuiteDir } from './privateSuite.ts';
import { runMaterializedTaskThroughRelay } from './runnerBridge.ts';
import { getPhase3PilotTasks, type Phase3TaskSpec } from './tasks.ts';

export type CampaignMode = 'materialized-sim' | 'relay';
export type CampaignTaskSet = 'frontier' | 'smoke' | 'dev' | 'anchor';

export interface SimUsageEstimate {
  input_uncached: number;
  cache_read: number;
  cache_write_5m?: number;
  output_nonreasoning: number;
  reasoning?: number;
  wall_ms: number;
  approvals?: number;
}

export interface SimConfigProfile {
  /** Deterministic predicate deciding whether this config solves the task (applies referenceSolution) or fails it */
  shouldPass: (taskSpec: Phase3TaskSpec, repeatIndex: number) => boolean;
  /** Realistic difficulty-scaled token & latency profile for this config */
  estimateUsage: (taskSpec: Phase3TaskSpec, passed: boolean, repeatIndex: number) => SimUsageEstimate;
  /** Optional non-blocking rubric quality score (0..3) */
  rubricQuality?: (taskSpec: Phase3TaskSpec, det: DeterministicGradingOutcome) => 0 | 1 | 2 | 3;
}

export interface CampaignRelayConfig {
  cliBin?: string;
  cliBinForTask?: (taskSpec: Phase3TaskSpec, build: ConfigBuildSpec) => string;
  upstreamBaseUrl?: string;
  upstreamApiKey?: string;
  upstreamAuthMode?: 'x-api-key' | 'bearer';
  gatewayServer?: MeteringGatewayServer;
  extraServerEnv?: Record<string, string>;
  extraPathDirs?: string[];
  startupTimeoutMs?: number;
  turnTimeoutOverrideMs?: number;
  driverOverrideForSlot?: (taskSpec: Phase3TaskSpec, build: ConfigBuildSpec) => TrialPodDriver;
}

export interface CampaignConfigEntry {
  build: ConfigBuildSpec;
  /** Profile used when `mode === 'materialized-sim'` */
  simProfile?: SimConfigProfile;
  /** Relay wiring used when `mode === 'relay'` */
  relay?: CampaignRelayConfig;
}

export interface RunSuiteCampaignOptions {
  mode: CampaignMode;
  /** Pilot Suite v0 task set to run (default: `'frontier'`) */
  set?: CampaignTaskSet;
  /** Optional list of sets to run together (e.g. `['smoke', 'dev']` for calibration) */
  sets?: readonly CampaignTaskSet[];
  /** Optional scenario filter */
  scenarios?: readonly ScenarioId[];
  /** Optional maximum number of tasks selected per scenario */
  limitPerScenario?: number;
  /** Optional explicit task IDs to run (when provided, selects these exact tasks) */
  taskIds?: readonly string[];
  /** Optional path to external `bench-private-suite/1` directory (defaults to `BENCH_PRIVATE_SUITE_DIR`) */
  privateSuiteDir?: string;
  /** Repeats per task (default: 1) */
  repeatsPerTask?: number;
  /** Side-by-side configurations to evaluate (defaults to 4 multi-provider Pareto configs) */
  configs?: readonly CampaignConfigEntry[];
  /** Output directory where release.json, bench-l0.json, routing-profile.json, lead-digest.md, campaign-summary.json are written */
  outDir: string;
  /** CAS + SQLite Catalog directory (defaults to `path.join(outDir, 'store')`) */
  storeDir?: string;
  /** Track (`'P'` or `'H'`, default `'P'`) */
  track?: 'P' | 'H';
  /** Optional custom RateCard */
  rateCard?: RateCard;
  /** Optional custom CostPolicy */
  costPolicy?: CostPolicy;
  /** Bootstrap draws for FrontierRelease (default: 120) */
  bootstrapDraws?: number;
  /** Deterministic schedule seed (default: 20261214) */
  scheduleSeed?: number;
  /** Optional custom release ID */
  releaseId?: string;
  /** Required in `mode: 'relay'`: path to Harness Relay repo root */
  relayRepoRoot?: string;
  /** Campaign-level defaults for `mode: 'relay'` */
  relayDefaults?: CampaignRelayConfig;
}

export interface CampaignConfigSummaryRow {
  config_build_id: string;
  display_name: string;
  harness: HarnessProvider;
  model_id: string;
  slots_total: number;
  slots_passed: number;
  unresolved_slots: number;
  pass_rate: number;
  mean_cost_ref_usd: number | null;
  mean_cost_cold_usd: number | null;
  on_composite_frontier: boolean;
}

export interface CampaignSummary {
  schema_version: 'campaign-summary/1';
  campaign_id: string;
  mode: CampaignMode;
  sets: CampaignTaskSet[];
  track: 'P' | 'H';
  created_at: string;
  tasks_selected: number;
  scenarios_covered: ScenarioId[];
  configs_evaluated: number;
  planned_slots: number;
  physical_executions: number;
  release_id: string | null;
  invariants_passed: boolean | null;
  invariant_violations: Array<{ invariant: string; message: string }>;
  pareto_frontier_configs: {
    composite: string[];
    by_scenario: Partial<Record<ScenarioId, string[]>>;
  };
  config_rows: CampaignConfigSummaryRow[];
  output_files: {
    campaign_summary: string;
    release: string | null;
    bench_l0: string | null;
    routing_profile: string | null;
    lead_digest: string | null;
  };
}

export interface RunSuiteCampaignResult {
  summary: CampaignSummary;
  selectedTasks: Phase3TaskSpec[];
  configs: CampaignConfigEntry[];
  plans: BatchPlan[];
  manifest: SlotManifestEntry[];
  executions: ExecutionRecord[];
  grades: GradeRecord[];
  costs: CostRecord[];
  slotResults: LogicalSlotResult[];
  deterministicOutcomes: Map<string, DeterministicGradingOutcome>;
  release: FrontierRelease | null;
  invariantReport: InvariantCheckReport | null;
  benchL0: BenchL0Export | null;
  routingProfile: RoutingProfile | null;
  leadDigest: string | null;
}

// ── Default Multi-Config Pareto Presets ──────────────────────────────────────

function deterministicUnitFloat(key: string): number {
  const digest = crypto.createHash('sha256').update(key).digest();
  const n = digest.readUInt32BE(0);
  return n / 0xffffffff;
}

const DIFF_TOKEN_MULT: Record<Difficulty, number> = {
  L1: 1.0,
  L2: 2.2,
  L3: 4.5,
  L4: 7.5,
};

function makeCampaignBuild(params: {
  batchId: string;
  track?: 'P' | 'H';
  harness: HarnessProvider;
  modelId: string;
  modelResolvedId?: string;
  effortEffective: string;
  modelRoute: ConfigBuildSpec['config']['model_route'];
  apiProtocol: ConfigBuildSpec['config']['api_protocol'];
  accountClass: AccountClass;
  billingProvider: string;
  billingPlanId?: string | null;
  modelFamily: string;
  quotaPoolId: string;
  harnessVersion: string;
}): ConfigBuildSpec {
  const profile = HARNESS_PROFILES[params.harness];
  const config = {
    track: (params.track ?? 'P') as Track,
    harness: params.harness,
    model_route: params.modelRoute,
    api_protocol: params.apiProtocol,
    model_id: params.modelId,
    effort_effective: params.effortEffective,
    tool_profile: 'edit-shell',
  };
  const configId = computeConfigId(config);
  const resolved = params.modelResolvedId ?? params.modelId;
  const binSha = sha256Object({ harness: params.harness, version: params.harnessVersion });
  const buildId = computeConfigBuildId({
    config_id: configId,
    harness_version: params.harnessVersion,
    bin_sha256: binSha,
    model_resolved_id: resolved,
    relay_commit: 'phase4-campaign',
    bench_profile_version: BENCH_PROFILE_VERSION,
    account_class: params.accountClass,
    sandbox_class: profile.sandbox_class,
    billing_provider: params.billingProvider,
    billing_plan_id: params.billingPlanId ?? null,
    quota_pool_id: params.quotaPoolId,
  });

  return {
    config_id: configId,
    config_build_id: buildId,
    config,
    harness_version: params.harnessVersion,
    bin_path: `/opt/cli/${params.harness}`,
    bin_sha256: binSha,
    model_resolved_id: resolved,
    model_is_alias: false,
    model_family: params.modelFamily,
    relay_commit: 'phase4-campaign',
    bench_profile_version: BENCH_PROFILE_VERSION,
    account_class: params.accountClass,
    sandbox_class: profile.sandbox_class,
    effort_requested: params.effortEffective === 'cli_default' ? null : params.effortEffective,
    billing_provider: params.billingProvider,
    billing_plan_id: params.billingPlanId ?? null,
    quota_pool_id: params.quotaPoolId,
    pool_equivalence_id: null,
    batch_id: params.batchId,
    build_flags: [],
  };
}

/**
 * Default 4-config side-by-side comparison panel spanning the cost-to-outcome Pareto frontier:
 * 1. Claude Opus 4.6 (highest pass rate, highest cost)
 * 2. Claude Sonnet 4.6 (strong pass rate across L1–L3, mid cost)
 * 3. Codex GPT-5.2 (solid engineering & mid-tier cost)
 * 4. Goose Qwen-3-Coder-32B (budget local-gateway tier, passes L1/L2)
 */
export function createDefaultCampaignConfigs(batchId: string, track: 'P' | 'H' = 'P'): CampaignConfigEntry[] {
  return [
    {
      build: makeCampaignBuild({
        batchId,
        track,
        harness: 'claude',
        modelId: 'claude-opus-4-6-20260205',
        effortEffective: 'high',
        modelRoute: 'native',
        apiProtocol: 'messages',
        accountClass: 'api_key',
        billingProvider: 'anthropic',
        modelFamily: 'anthropic',
        quotaPoolId: `pool_opus_${batchId}`,
        harnessVersion: '2.1.10',
      }),
      simProfile: {
        shouldPass: (spec, rep) => {
          if (spec.task.difficulty === 'L1' || spec.task.difficulty === 'L2' || spec.task.difficulty === 'L3') return true;
          return deterministicUnitFloat(`opus:${spec.task.task_id}:${rep}`) < 0.9;
        },
        estimateUsage: (spec, passed, rep) => {
          const m = DIFF_TOKEN_MULT[spec.task.difficulty];
          const jitter = 0.92 + deterministicUnitFloat(`u:opus:${spec.task.task_id}:${rep}`) * 0.16;
          return {
            input_uncached: Math.round(14_000 * m * jitter),
            cache_read: Math.round(10_000 * m * jitter),
            cache_write_5m: Math.round(2_000 * m * jitter),
            output_nonreasoning: Math.round((passed ? 3_800 : 4_600) * m * jitter),
            reasoning: Math.round(1_200 * m * jitter),
            wall_ms: Math.round(18_000 * m * jitter),
            approvals: 1,
          };
        },
        rubricQuality: (_spec, det) => (det.d_pass ? 3 : 1),
      },
    },
    {
      build: makeCampaignBuild({
        batchId,
        track,
        harness: 'claude',
        modelId: 'claude-sonnet-4-6-20260217',
        effortEffective: 'medium',
        modelRoute: 'native',
        apiProtocol: 'messages',
        accountClass: 'api_key',
        billingProvider: 'anthropic',
        modelFamily: 'anthropic',
        quotaPoolId: `pool_sonnet_${batchId}`,
        harnessVersion: '2.1.10',
      }),
      simProfile: {
        shouldPass: (spec, rep) => {
          if (spec.task.difficulty === 'L1' || spec.task.difficulty === 'L2') return true;
          const r = deterministicUnitFloat(`sonnet:${spec.task.task_id}:${rep}`);
          if (spec.task.difficulty === 'L3') return r < 0.82;
          return r < 0.55;
        },
        estimateUsage: (spec, passed, rep) => {
          const m = DIFF_TOKEN_MULT[spec.task.difficulty];
          const jitter = 0.92 + deterministicUnitFloat(`u:sonnet:${spec.task.task_id}:${rep}`) * 0.16;
          return {
            input_uncached: Math.round(12_000 * m * jitter),
            cache_read: Math.round(9_000 * m * jitter),
            cache_write_5m: Math.round(1_500 * m * jitter),
            output_nonreasoning: Math.round((passed ? 3_100 : 3_600) * m * jitter),
            reasoning: Math.round(700 * m * jitter),
            wall_ms: Math.round(13_500 * m * jitter),
            approvals: 1,
          };
        },
        rubricQuality: (_spec, det) => (det.d_pass ? 3 : 1),
      },
    },
    {
      build: makeCampaignBuild({
        batchId,
        track,
        harness: 'codex',
        modelId: 'gpt-5.2-20261101',
        effortEffective: 'medium',
        modelRoute: 'native',
        apiProtocol: 'responses',
        accountClass: 'api_key',
        billingProvider: 'openai',
        modelFamily: 'openai',
        quotaPoolId: `pool_codex_${batchId}`,
        harnessVersion: '0.170.0',
      }),
      simProfile: {
        shouldPass: (spec, rep) => {
          if (spec.task.difficulty === 'L1') return true;
          const r = deterministicUnitFloat(`codex:${spec.task.task_id}:${rep}`);
          if (spec.task.difficulty === 'L2') return r < 0.88;
          if (spec.task.difficulty === 'L3') return r < 0.65;
          return r < 0.35;
        },
        estimateUsage: (spec, passed, rep) => {
          const m = DIFF_TOKEN_MULT[spec.task.difficulty];
          const jitter = 0.92 + deterministicUnitFloat(`u:codex:${spec.task.task_id}:${rep}`) * 0.16;
          return {
            input_uncached: Math.round(11_000 * m * jitter),
            cache_read: Math.round(8_000 * m * jitter),
            cache_write_5m: 0,
            output_nonreasoning: Math.round((passed ? 2_800 : 3_200) * m * jitter),
            reasoning: Math.round(900 * m * jitter),
            wall_ms: Math.round(12_000 * m * jitter),
            approvals: 1,
          };
        },
        rubricQuality: (_spec, det) => (det.d_pass ? 3 : 1),
      },
    },
    {
      build: makeCampaignBuild({
        batchId,
        track,
        harness: 'goose',
        modelId: 'qwen-3-coder-32b-20261015',
        effortEffective: 'medium',
        modelRoute: 'relay_backend',
        apiProtocol: 'chat_completions',
        accountClass: 'api_key',
        billingProvider: 'local_gateway',
        modelFamily: 'qwen',
        quotaPoolId: `pool_goose_${batchId}`,
        harnessVersion: '1.14.0',
      }),
      simProfile: {
        shouldPass: (spec, rep) => {
          if (spec.task.difficulty === 'L1') return true;
          const r = deterministicUnitFloat(`goose:${spec.task.task_id}:${rep}`);
          if (spec.task.difficulty === 'L2') return r < 0.65;
          if (spec.task.difficulty === 'L3') return r < 0.35;
          return false;
        },
        estimateUsage: (spec, passed, rep) => {
          const m = DIFF_TOKEN_MULT[spec.task.difficulty];
          const jitter = 0.92 + deterministicUnitFloat(`u:goose:${spec.task.task_id}:${rep}`) * 0.16;
          return {
            input_uncached: Math.round(15_000 * m * jitter),
            cache_read: Math.round(4_000 * m * jitter),
            cache_write_5m: 0,
            output_nonreasoning: Math.round((passed ? 3_400 : 2_600) * m * jitter),
            reasoning: 0,
            wall_ms: Math.round(16_000 * m * jitter),
            approvals: 0,
          };
        },
        rubricQuality: (_spec, det) => (det.d_pass ? 2 : 0),
      },
    },
  ];
}

// ── Materialized-Sim Pod Driver (REAL B1–B6 git repos + REAL Phase 3 Graders) ─

interface ActiveSimPod {
  podId: string;
  rootDir: string;
  workspaceDir: string;
  baseId: BaseId;
  snapshotCommit: string;
  expectedBaseTree: string;
}

class MaterializedSimPodDriver implements TrialPodDriver {
  private readonly templateRoot: string;
  private readonly templateCache = new Map<BaseId, { dir: string; mat: MaterializedBase }>();
  private readonly activePods = new Map<string, ActiveSimPod>();
  private readonly taskSpecsById: ReadonlyMap<string, Phase3TaskSpec>;
  private readonly configEntriesByBuildId: ReadonlyMap<string, CampaignConfigEntry>;
  private readonly configEntriesByConfigId: ReadonlyMap<string, CampaignConfigEntry>;
  private readonly repeatCounterByKey = new Map<string, number>();
  readonly deterministicOutcomes = new Map<string, DeterministicGradingOutcome>();

  constructor(params: { taskSpecs: readonly Phase3TaskSpec[]; configEntries: readonly CampaignConfigEntry[] }) {
    this.templateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'c2o-camp-tpl-'));
    this.taskSpecsById = new Map(params.taskSpecs.map((t) => [t.task.task_id, t]));
    this.configEntriesByBuildId = new Map(params.configEntries.map((c) => [c.build.config_build_id, c]));
    this.configEntriesByConfigId = new Map(params.configEntries.map((c) => [c.build.config_id, c]));
  }

  private getOrMaterializeBase(baseId: BaseId): { dir: string; mat: MaterializedBase } {
    const existing = this.templateCache.get(baseId);
    if (existing) return existing;
    const dir = path.join(this.templateRoot, baseId);
    const mat = materializeBase(baseId, dir);
    const entry = { dir, mat };
    this.templateCache.set(baseId, entry);
    return entry;
  }

  async provisionAndProbe(params: {
    execution_id: string;
    task: TaskDefinition;
    harness: HarnessProvider;
    sandbox_class: SandboxClass;
    attempt_prep: number;
  }): Promise<PodProbeResult> {
    const spec = this.taskSpecsById.get(params.task.task_id);
    if (!spec) throw new Error(`Unknown Phase 3 taskSpec ${params.task.task_id}`);
    const tpl = this.getOrMaterializeBase(spec.baseId);
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c2o-sim-pod-'));
    const workspaceDir = path.join(rootDir, 'w');
    fs.cpSync(tpl.dir, workspaceDir, { recursive: true });

    const podId = `simpod_${params.execution_id.slice(0, 12)}_p${params.attempt_prep}`;
    this.activePods.set(podId, {
      podId,
      rootDir,
      workspaceDir,
      baseId: spec.baseId,
      snapshotCommit: tpl.mat.snapshotCommit,
      expectedBaseTree: tpl.mat.expectedBaseTree,
    });

    const now = new Date().toISOString();
    return {
      pod_id: podId,
      host_id: 'materialized-sim-host',
      workspace_path: workspaceDir,
      head_commit: tpl.mat.snapshotCommit,
      git_status_porcelain: '',
      start_snapshot: {
        commit: tpl.mat.snapshotCommit,
        tree: tpl.mat.expectedBaseTree,
        parent: tpl.mat.snapshotCommit,
        source: 'runner_presend',
        taken_at: now,
      },
      agent_sessions_count: 0,
      open_agent_state_fresh: true,
      home_whitelist_clean: true,
      sandbox_probe_available: true,
      settings_probe: {
        memory: false,
        suggestions: false,
        background_jobs: false,
        chat_titles: false,
        generative_ui: false,
        run_code: false,
        decision_model: false,
      },
      data_dir_created_at: now,
    };
  }

  async runTrial(params: {
    execution_id: string;
    probe: PodProbeResult;
    task: TaskDefinition;
    harness: HarnessProvider;
    model_id: string;
    model_resolved_id: string | null;
    billing_provider: string | null;
    billing_plan_id: string | null;
    quota_pool_id: string | null;
    config_id?: string;
    config_build_id?: string;
    effort_effective?: string | null;
  }): Promise<TrialExecutionOutcome> {
    const pod = this.activePods.get(params.probe.pod_id);
    if (!pod) throw new Error(`Unknown active sim pod ${params.probe.pod_id}`);
    const spec = this.taskSpecsById.get(params.task.task_id)!;
    const cfgKey = params.config_build_id ?? params.config_id ?? `${params.harness}:${params.model_id}:${params.quota_pool_id ?? ''}`;
    const entry =
      (params.config_build_id ? this.configEntriesByBuildId.get(params.config_build_id) : undefined) ??
      (params.config_id ? this.configEntriesByConfigId.get(params.config_id) : undefined);

    const repKey = `${cfgKey}:${params.task.task_id}`;
    const repIdx = (this.repeatCounterByKey.get(repKey) ?? 0) + 1;
    this.repeatCounterByKey.set(repKey, repIdx);

    const sim = entry?.simProfile;
    const shouldSolve = sim ? sim.shouldPass(spec, repIdx) : true;

    // If config solves the task, apply the real reference solution onto the real materialized git workspace;
    // otherwise leave base unmodified so the REAL Phase 3 deterministic grader verifies failure!
    if (shouldSolve) {
      applySolutionOverlays(pod.workspaceDir, spec.referenceSolution);
    }

    // Run the REAL Phase 3 deterministic grader on the materialized workspace!
    const det = gradeTaskWorkdir(spec, pod.workspaceDir, pod.snapshotCommit, params.execution_id);
    this.deterministicOutcomes.set(params.execution_id, det);

    let finalDiffText = '';
    try {
      finalDiffText = execFileSync('git', ['diff', '--', '.'], {
        cwd: pod.workspaceDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      finalDiffText = '';
    }
    if (!finalDiffText && det.modified_files.length > 0) {
      finalDiffText = det.modified_files.map((f) => `+++ b/${f}`).join('\n');
    }

    const finalTreeHash =
      det.modified_files.length > 0
        ? sha256Object({ base: pod.expectedBaseTree, files: det.modified_files, diff: finalDiffText.slice(0, 4096) }).slice(0, 40)
        : pod.expectedBaseTree;

    const usageEst: SimUsageEstimate = sim
      ? sim.estimateUsage(spec, det.d_pass, repIdx)
      : {
          input_uncached: 10_000,
          cache_read: 2_000,
          cache_write_5m: 500,
          output_nonreasoning: 2_000,
          reasoning: 0,
          wall_ms: 10_000,
          approvals: 0,
        };

    const cacheWrite5m = usageEst.cache_write_5m ?? 0;
    const reasoning = usageEst.reasoning ?? 0;
    const totalInput = usageEst.input_uncached + usageEst.cache_read + cacheWrite5m;
    const totalOutput = usageEst.output_nonreasoning + reasoning;
    const profile = HARNESS_PROFILES[params.harness];

    const usageRaw: UsageRawEntry[] = [
      {
        attempt: 1,
        adapter: params.harness,
        input_tokens: totalInput,
        output_tokens: totalOutput,
        cost_usd: null,
        usd_source: null,
        ai_credits: null,
        usage_complete: true,
        raw_event_refs: [`sim://${params.execution_id}/raw`],
      },
    ];

    const harvestedEvents: UsageEvent[] = [
      {
        event_id: `sim_evt_${params.execution_id}_1`,
        attempt: 1,
        component: 'member',
        billing_identity_id: `bid_sim_${params.harness}`,
        quota_pool_id: params.quota_pool_id,
        billing_provider: params.billing_provider,
        model_sku: params.model_resolved_id ?? params.model_id,
        billing_plan_id: params.billing_plan_id,
        tariff_key: 'standard',
        usage_semantics_version: profile.usage_semantics_version,
        evidence_ref: `sim://${params.execution_id}/gw`,
        normalized: {
          input_uncached: usageEst.input_uncached,
          cache_read: usageEst.cache_read,
          cache_write_by_class: cacheWrite5m > 0 ? { '5m': cacheWrite5m } : {},
          output_nonreasoning: usageEst.output_nonreasoning,
          reasoning,
          credits_by_class: null,
        },
        cache_evidence_ref: null,
        batch_warm_cache: usageEst.cache_read > 0 ? 'possible' : 'none',
      },
    ];

    const checkPasses = Object.fromEntries(det.d_checks.map((c) => [c.id, c.passed]));
    const nonBlockingScore = sim?.rubricQuality ? sim.rubricQuality(spec, det) : det.d_pass ? 3 : 1;
    const rubricScores: Record<string, 'pass' | 'fail' | 0 | 1 | 2 | 3> = Object.fromEntries(
      spec.task.graders.rubric.map((r) => [
        r.criterion_id,
        r.blocking ? (det.d_pass && det.protected_path_violations.length === 0 ? 'pass' : 'fail') : nonBlockingScore,
      ]),
    );

    const approvalsCount = usageEst.approvals ?? 0;
    const approvalsSeen = Array.from({ length: approvalsCount }, (_, i) => ({
      event_id: `ap_${params.execution_id}_${i + 1}`,
      kind: 'edit',
      target: det.modified_files[0] ?? 'outputs/result.json',
      outside_sandbox: false,
      outside_network_policy: false,
      pre_status: 'pending',
      pre_auto: false,
      pre_review: false,
      declared_capabilities: spec.task.capabilities.tools,
      workspace_root: pod.workspaceDir,
      creation_event_verified: true,
    }));

    return {
      conversation_id: `conv_sim_${params.execution_id}`,
      terminal_state: 'completed',
      received_any_model_output: true,
      http_status: 200,
      error_text: null,
      relay_crashed_or_restarted: false,
      egress_or_gateway_failed: false,
      host_oom_or_resource_exhausted: false,
      controller_outage_overlap: false,
      foreign_model_calls: 0,
      model_resolved_raw: [params.model_resolved_id ?? params.model_id],
      approvals_seen: approvalsSeen,
      approval_event_coverage: 'verified',
      clarifications_asked: 0,
      model_turns: 2,
      tool_calls: { by_kind: { edit: det.modified_files.length, read: 2 }, failed: 0 },
      resume_retries: 0,
      autofix_attempts: 0,
      wall_ms_external: usageEst.wall_ms,
      relay_duration_ms: Math.max(100, usageEst.wall_ms - 150),
      message_changes:
        det.modified_files.length > 0
          ? [
              {
                message_id: `msg_${params.execution_id}`,
                created_at: new Date().toISOString(),
                base_commit: pod.snapshotCommit,
                base_tree: pod.expectedBaseTree,
                base_parent: pod.snapshotCommit,
                head_commit: finalTreeHash,
                head_tree: finalTreeHash,
              },
            ]
          : [],
      final_snapshot: { commit: finalTreeHash, tree: finalTreeHash },
      final_diff_text: finalDiffText,
      modified_files: det.modified_files,
      egress_denied_attempts: 0,
      egress_hosts_contacted: [],
      usage_raw: usageRaw,
      harvested_usage_events: harvestedEvents,
      check_passes: checkPasses,
      rubric_scores: rubricScores,
    };
  }

  async destroyPod(podId: string): Promise<void> {
    const pod = this.activePods.get(podId);
    if (!pod) return;
    this.activePods.delete(podId);
    fs.rmSync(pod.rootDir, { recursive: true, force: true });
  }

  cleanup(): void {
    for (const pod of this.activePods.values()) {
      fs.rmSync(pod.rootDir, { recursive: true, force: true });
    }
    this.activePods.clear();
    fs.rmSync(this.templateRoot, { recursive: true, force: true });
  }
}

// ── Task Selection Helper ────────────────────────────────────────────────────

export function selectCampaignTasks(opts: {
  set?: CampaignTaskSet;
  sets?: readonly CampaignTaskSet[];
  scenarios?: readonly ScenarioId[];
  limitPerScenario?: number;
  taskIds?: readonly string[];
  privateSuiteDir?: string;
}): { tasks: Phase3TaskSpec[]; sets: CampaignTaskSet[] } {
  const requestedSets: CampaignTaskSet[] = opts.sets && opts.sets.length > 0 ? [...opts.sets] : [opts.set ?? 'frontier'];
  const needsPrivateFrontier =
    opts.taskIds && opts.taskIds.length > 0 ? opts.taskIds.some((id) => id.startsWith('fr-')) : requestedSets.includes('frontier');

  if (needsPrivateFrontier && !resolvePrivateSuiteDir(opts.privateSuiteDir)) {
    throw new Error(missingPrivateSuiteMessage('Cannot select frontier campaign tasks'));
  }

  const all = getPhase3PilotTasks({
    privateSuiteDir: opts.privateSuiteDir,
    requirePrivateFrontier: needsPrivateFrontier,
  });
  if (opts.taskIds && opts.taskIds.length > 0) {
    const byId = new Map(all.map((t) => [t.task.task_id, t]));
    const picked: Phase3TaskSpec[] = [];
    for (const id of opts.taskIds) {
      const spec = byId.get(id);
      if (!spec) {
        if (!resolvePrivateSuiteDir(opts.privateSuiteDir)) {
          throw new Error(missingPrivateSuiteMessage(`Unknown public Phase 3 task_id "${id}"`));
        }
        throw new Error(`Unknown Phase 3 task_id "${id}"`);
      }
      picked.push(spec);
    }
    const sets = Array.from(new Set(picked.map((t) => t.task.set as CampaignTaskSet)));
    return { tasks: picked, sets };
  }

  const sets = requestedSets;
  const setFilter = new Set<TaskSet>(sets);
  const scenarioFilter = opts.scenarios && opts.scenarios.length > 0 ? new Set<ScenarioId>(opts.scenarios) : null;

  const perScenarioCount = new Map<ScenarioId, number>();
  const picked: Phase3TaskSpec[] = [];

  for (const spec of all) {
    if (!setFilter.has(spec.task.set)) continue;
    if (scenarioFilter && !scenarioFilter.has(spec.task.scenario)) continue;
    if (opts.limitPerScenario !== undefined) {
      const cur = perScenarioCount.get(spec.task.scenario) ?? 0;
      if (cur >= opts.limitPerScenario) continue;
      perScenarioCount.set(spec.task.scenario, cur + 1);
    }
    picked.push(spec);
  }

  if (picked.length === 0) {
    throw new Error(`No Phase 3 tasks matched selection (sets=${sets.join(',')}, scenarios=${opts.scenarios?.join(',') ?? 'all'})`);
  }

  return { tasks: picked, sets };
}

// ── Multi-Config Suite Campaign Runner ───────────────────────────────────────

export async function runSuiteCampaign(opts: RunSuiteCampaignOptions): Promise<RunSuiteCampaignResult> {
  const createdAt = new Date().toISOString();
  const track: 'P' | 'H' = opts.track ?? 'P';
  const repeatsPerTask = opts.repeatsPerTask ?? 1;
  const scheduleSeed = opts.scheduleSeed ?? 20261214;
  const bootstrapDraws = opts.bootstrapDraws ?? 120;
  const campaignTag = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
  const campaignId = `camp_${opts.mode === 'relay' ? 'relay' : 'sim'}_${campaignTag}`;

  const { tasks: selectedTasks, sets } = selectCampaignTasks({
    set: opts.set,
    sets: opts.sets,
    scenarios: opts.scenarios,
    limitPerScenario: opts.limitPerScenario,
    taskIds: opts.taskIds,
    privateSuiteDir: opts.privateSuiteDir,
  });

  const outDir = path.resolve(opts.outDir);
  const storeDir = path.resolve(opts.storeDir ?? path.join(outDir, 'store'));
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(storeDir, { recursive: true });

  const lockedAt = new Date(Date.parse(createdAt) - 1_000).toISOString();
  const rateCard = opts.rateCard ?? createDefaultRateCard(lockedAt);
  const costPolicy = opts.costPolicy ?? createDefaultCostPolicy(rateCard.rate_card_id, lockedAt);

  const primaryBatchId = `batch_${campaignId}`;
  const configEntries: CampaignConfigEntry[] =
    opts.configs && opts.configs.length > 0 ? [...opts.configs] : createDefaultCampaignConfigs(primaryBatchId, track);
  const builds = configEntries.map((c) => c.build);

  const cas = new ContentAddressableStore(storeDir);
  const catalog = new BenchmarkCatalog(storeDir);

  const graderFreezeId = `gf_${campaignId}`;
  const inferencePlanId = `ip_${campaignId}`;
  const measurementVersion = `mv_${campaignId}`;
  const judgePoolId = `pool_judge_${campaignId}`;
  const judgeIdentityId = `bid_judge_${campaignId}`;

  try {
    catalog.saveFreeze('grader_freeze', graderFreezeId, { version: 1, suite: 'relay-c2o@0.1.0' }, lockedAt);
    catalog.saveFreeze('rate_card', rateCard.rate_card_id, rateCard, lockedAt);
    catalog.saveFreeze('cost_policy', costPolicy.cost_policy_id, costPolicy, lockedAt);
    catalog.saveFreeze('cache_policy', costPolicy.cache_policy_id, { version: 1 }, lockedAt);
    catalog.saveFreeze('bench_profile', BENCH_PROFILE_VERSION, BENCH_PROFILE_DEFINITION, lockedAt);
    catalog.saveFreeze('inference_plan', inferencePlanId, { draws: bootstrapDraws, seed: scheduleSeed }, lockedAt);

    const plans: BatchPlan[] = [];
    const allManifest: SlotManifestEntry[] = [];
    const allExecutions: ExecutionRecord[] = [];
    const allGrades: GradeRecord[] = [];
    const allCosts: CostRecord[] = [];
    const allSlotResults: LogicalSlotResult[] = [];
    const allDetOutcomes = new Map<string, DeterministicGradingOutcome>();

    const tasksById = new Map(selectedTasks.map((t) => [t.task.task_id, t]));
    const configByBuildId = new Map(configEntries.map((c) => [c.build.config_build_id, c]));
    const buildsById = new Map(builds.map((b) => [b.config_build_id, b]));

    // Group selected tasks by task_set so each BatchPlan obeys createLockedBatchPlan's single-set rule
    const distinctSets = Array.from(new Set(selectedTasks.map((t) => t.task.set as CampaignTaskSet)));
    const windowEnd = new Date(Date.parse(createdAt) + 4 * 3_600_000).toISOString();

    for (const taskSet of distinctSets) {
      const setTaskSpecs = selectedTasks.filter((t) => t.task.set === taskSet);
      const batchId = distinctSets.length === 1 ? primaryBatchId : `${primaryBatchId}_${taskSet}`;
      const { plan, manifest } = createLockedBatchPlan(catalog, {
        batch_id: batchId,
        track,
        suite_version: setTaskSpecs[0]!.task.suite_version,
        task_set: taskSet,
        tasks: setTaskSpecs.map((t) => t.task),
        builds,
        repeats_per_task: repeatsPerTask,
        freezes: {
          grader_freeze_id: graderFreezeId,
          cost_policy_id: costPolicy.cost_policy_id,
          rate_card_id: rateCard.rate_card_id,
          cache_policy_id: costPolicy.cache_policy_id,
          bench_profile_version: BENCH_PROFILE_VERSION,
          inference_plan_id: inferencePlanId,
        },
        window_start: createdAt,
        window_end: windowEnd,
        schedule_seed: scheduleSeed,
        pod_spec: { runtime: opts.mode === 'relay' ? 'docker' : 'fake', cpu: 4, memory_gb: 8 },
        experiment_budget_usd: costPolicy.batch_spend_limit_usd,
        now: createdAt,
      });

      plans.push(plan);
      allManifest.push(...manifest);

      if (opts.mode === 'materialized-sim') {
        const driver = new MaterializedSimPodDriver({ taskSpecs: setTaskSpecs, configEntries });
        try {
          const controller = new ExecutionController({ catalog, cas, driver });
          const summary = await controller.runBatch({
            plan,
            manifest,
            tasksById: new Map(setTaskSpecs.map((t) => [t.task.task_id, t.task])),
            buildsById,
          });

          const gradesByExec = new Map<string, GradeRecord>();
          const costsByExec = new Map<string, CostRecord>();

          for (const exec of summary.executions) {
            const taskSpec = tasksById.get(exec.task_id)!;
            const outcome = summary.trial_outcomes.get(exec.execution_id);
            const det = driver.deterministicOutcomes.get(exec.execution_id);
            if (det) allDetOutcomes.set(exec.execution_id, det);

            const grade = gradeExecution({
              execution: exec,
              task: taskSpec.task,
              grader_freeze_id: graderFreezeId,
              check_passes: outcome?.check_passes ?? {},
              rubric_scores: outcome?.rubric_scores ?? {},
              modified_files: det?.modified_files ?? outcome?.modified_files ?? [],
              final_diff_text: outcome?.final_diff_text ?? '',
              judge_pool_id: judgePoolId,
              judge_identity_id: judgeIdentityId,
            });
            catalog.saveGrade(grade);
            gradesByExec.set(exec.execution_id, grade);
            allGrades.push(grade);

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
            allCosts.push(cost);
            allExecutions.push(exec);
          }

          for (const slot of manifest) {
            const slotExecs = summary.executions.filter((e) => e.slot_id === slot.slot_id);
            const sr = assembleLogicalSlotResult({
              slot,
              executions: slotExecs,
              gradesByExecutionId: gradesByExec,
              costsByExecutionId: costsByExec,
              grader_freeze_id: graderFreezeId,
              measurement_version: measurementVersion,
            });
            catalog.saveSlotResult(sr);
            allSlotResults.push(sr);
          }
        } finally {
          driver.cleanup();
        }
      } else {
        // mode === 'relay': execute EVERY slot live through runMaterializedTaskThroughRelay()!
        const relayRepoRoot = opts.relayRepoRoot;
        if (!relayRepoRoot) {
          throw new Error(`runSuiteCampaign(mode: 'relay') requires relayRepoRoot`);
        }
        const orderedSlots = [...manifest].sort((a, b) => a.run_order - b.run_order);
        for (const slot of orderedSlots) {
          const taskSpec = tasksById.get(slot.task_id)!;
          const cfgEntry = configByBuildId.get(slot.config_build_id)!;
          const build = cfgEntry.build;
          const relayCfg = { ...(opts.relayDefaults ?? {}), ...(cfgEntry.relay ?? {}) };
          const cliBin = relayCfg.cliBinForTask ? relayCfg.cliBinForTask(taskSpec, build) : relayCfg.cliBin;

          const trialStoreDir = path.join(storeDir, 'relay-trials', slot.slot_id);
          const relayRes = await runMaterializedTaskThroughRelay({
            taskSpec,
            relayRepoRoot,
            storeDir: trialStoreDir,
            build,
            provider: build.config.harness,
            cliBin,
            modelId: build.config.model_id,
            modelResolvedId: build.model_resolved_id ?? build.config.model_id,
            gatewayServer: relayCfg.gatewayServer,
            upstreamBaseUrl: relayCfg.upstreamBaseUrl,
            upstreamApiKey: relayCfg.upstreamApiKey,
            upstreamAuthMode: relayCfg.upstreamAuthMode,
            billingProvider: build.billing_provider ?? undefined,
            track,
            rateCard,
            costPolicy,
            extraServerEnv: relayCfg.extraServerEnv,
            extraPathDirs: relayCfg.extraPathDirs,
            startupTimeoutMs: relayCfg.startupTimeoutMs,
            turnTimeoutOverrideMs: relayCfg.turnTimeoutOverrideMs,
            driverOverride: relayCfg.driverOverrideForSlot ? relayCfg.driverOverrideForSlot(taskSpec, build) : undefined,
          });

          // Re-key ALL physical executions (including prior infra/contaminated replacement retries),
          // grades, and costs onto the campaign's unified locked BatchPlan & Catalog
          const mappedExecs: ExecutionRecord[] = [];
          const mappedGradesByExec = new Map<string, GradeRecord>();
          const mappedCostsByExec = new Map<string, CostRecord>();

          for (const rawExec of relayRes.executions) {
            const mappedExec: ExecutionRecord = {
              ...rawExec,
              slot_id: slot.slot_id,
              batch_id: plan.batch_id,
              config_id: build.config_id,
              config_build_id: build.config_build_id,
              config: build.config,
              config_build: {
                harness_version: build.harness_version,
                bin_path: build.bin_path,
                bin_sha256: build.bin_sha256,
                model_resolved_id: build.model_resolved_id,
                model_is_alias: build.model_is_alias,
                model_family: build.model_family,
                relay_commit: build.relay_commit,
                bench_profile_version: build.bench_profile_version,
                account_class: build.account_class,
                sandbox_class: build.sandbox_class,
                effort_requested: build.effort_requested,
                billing_provider: build.billing_provider,
                billing_plan_id: build.billing_plan_id,
                quota_pool_id: build.quota_pool_id,
                pool_equivalence_id: build.pool_equivalence_id,
              },
              wave_id: slot.wave_id,
              inference_block_id: slot.inference_block_id,
              planned_quota_pool_id: slot.planned_quota_pool_id,
              trial_index: slot.trial_index,
              run_order: slot.run_order,
            };

            const rawGrade = relayRes.gradesByExecutionId.get(rawExec.execution_id);
            const rawCost = relayRes.costsByExecutionId.get(rawExec.execution_id);

            cas.putJson(mappedExec);
            catalog.saveExecution(mappedExec);
            mappedExecs.push(mappedExec);
            allExecutions.push(mappedExec);

            if (rawGrade) {
              const mappedGrade: GradeRecord = {
                ...rawGrade,
                grader_freeze_id: graderFreezeId,
              };
              catalog.saveGrade(mappedGrade);
              mappedGradesByExec.set(mappedExec.execution_id, mappedGrade);
              allGrades.push(mappedGrade);
            }

            if (rawCost) {
              const mappedCost: CostRecord = {
                ...rawCost,
                measurement_version: measurementVersion,
              };
              catalog.saveCost(mappedCost);
              mappedCostsByExec.set(mappedExec.execution_id, mappedCost);
              allCosts.push(mappedCost);
            }

            const detOut = relayRes.deterministicOutcomesByExecutionId.get(rawExec.execution_id);
            if (detOut) {
              allDetOutcomes.set(mappedExec.execution_id, detOut);
            }
          }

          const slotResult = assembleLogicalSlotResult({
            slot,
            executions: mappedExecs,
            gradesByExecutionId: mappedGradesByExec,
            costsByExecutionId: mappedCostsByExec,
            grader_freeze_id: graderFreezeId,
            measurement_version: measurementVersion,
          });
          catalog.saveSlotResult(slotResult);
          allSlotResults.push(slotResult);
        }
        catalog.updateBatchStatus(plan.batch_id, 'complete');
      }
    }

    // Build validated FrontierRelease + bench-l0/1 + routing-profile/1 + LeadDigest when frontier slots exist
    const frontierPlan = plans.find((p) => p.task_set === 'frontier') ?? null;
    const frontierManifest = allManifest.filter((m) => m.task_set === 'frontier');
    const frontierSlots = allSlotResults.filter((s) => s.task_set === 'frontier');

    let release: FrontierRelease | null = null;
    let invariantReport: InvariantCheckReport | null = null;
    let benchL0: BenchL0Export | null = null;
    let routingProfile: RoutingProfile | null = null;
    let leadDigest: string | null = null;

    let releaseFile: string | null = null;
    let benchL0File: string | null = null;
    let routingProfileFile: string | null = null;
    let leadDigestFile: string | null = null;

    const paretoComposite: string[] = [];
    const paretoByScenario: Partial<Record<ScenarioId, string[]>> = {};

    if (frontierPlan && frontierManifest.length > 0 && frontierSlots.length > 0) {
      const releaseId = opts.releaseId ?? `rel_${campaignId}`;
      release = buildReleaseFromSlotResults({
        release_id: releaseId,
        plan: frontierPlan,
        manifest: frontierManifest,
        builds,
        slot_results: frontierSlots,
        rate_card: rateCard,
        cost_policy: costPolicy,
        measurement_version: measurementVersion,
        bootstrap_draws: bootstrapDraws,
        is_v0_pilot: true,
        now: createdAt,
      });

      invariantReport = validateReleaseInvariants(release, { isV0Pilot: true });
      if (!invariantReport.passed) {
        throw new Error(
          `Campaign FrontierRelease ${release.release_id} failed invariants: ${invariantReport.violations
            .map((v) => `${v.invariant}: ${v.message}`)
            .join('; ')}`,
        );
      }
      catalog.saveRelease(release);

      benchL0 = exportBenchL0(release);
      routingProfile = compileRoutingProfile(benchL0, { compiledAt: createdAt });

      const focusScenario = (Array.from(new Set(frontierManifest.map((m) => m.scenario)))[0] ?? 'impl') as ScenarioId;
      const suggestion = computeStaffingSuggestion({
        profile: routingProfile,
        task: {
          scenarios: [{ id: focusScenario, share: 1 }],
          difficulty: 'L2',
          capabilities: [],
          risk: 'normal',
          confidence: 0.9,
        },
        available: builds.map((b) => ({
          candidate_id: b.config_build_id,
          provider: b.config.harness,
          account: 'default',
          account_class: b.account_class,
          model: b.config.model_id,
          model_is_alias: b.model_is_alias,
          model_resolved_id: b.model_resolved_id,
          model_family: b.model_family,
          effort: b.effort_requested,
          model_route: b.config.model_route,
          harness_version: b.harness_version,
        })),
        prefs: {
          value_mode: 'balanced',
          budget_per_task: null,
          p_floor: null,
          cost_lens: 'reference',
          routing_mode: 'advisory',
          explore: 'bench_only',
          max_team: 3,
          exclude: [],
        },
        nowIso: createdAt,
      });

      const rawDigest = renderLeadDigest({
        profile: routingProfile,
        availableBuildIds: new Set(builds.map((b) => b.config_build_id)),
        prefs: suggestion.prefs,
        suggestion,
        focusScenario,
      });
      leadDigest = `# Lead Digest (${release.release_id})\n\n\`\`\`text\n${rawDigest}\n\`\`\`\n`;

      // Extract Pareto frontier configs for canonical N100_original cost_ref_usd
      const canonicalCaseId = `N${costPolicy.canonical_n_per_month}_original`;
      const primaryAxis = track === 'H' ? 'cost_api_list_usd' : 'cost_ref_usd';
      for (const { result } of release.scopes) {
        if (
          result.cost_axis !== primaryAxis ||
          result.price_case_id !== canonicalCaseId ||
          result.inference.inference_scope !== 'fixed_suite' ||
          result.inference.point_frontier !== true
        ) {
          continue;
        }
        if (result.scenario === 'composite') {
          paretoComposite.push(result.config_build_id);
        } else {
          const s = result.scenario as ScenarioId;
          const list = paretoByScenario[s] ?? [];
          list.push(result.config_build_id);
          paretoByScenario[s] = list;
        }
      }

      releaseFile = path.join(outDir, 'release.json');
      benchL0File = path.join(outDir, 'bench-l0.json');
      routingProfileFile = path.join(outDir, 'routing-profile.json');
      leadDigestFile = path.join(outDir, 'lead-digest.md');

      fs.writeFileSync(releaseFile, JSON.stringify(release, null, 2) + '\n', 'utf8');
      fs.writeFileSync(benchL0File, JSON.stringify(benchL0, null, 2) + '\n', 'utf8');
      fs.writeFileSync(routingProfileFile, JSON.stringify(routingProfile, null, 2) + '\n', 'utf8');
      fs.writeFileSync(leadDigestFile, leadDigest, 'utf8');
    }

    const compositeFrontierSet = new Set(paretoComposite);
    const summarySlots = frontierSlots.length > 0 ? frontierSlots : allSlotResults;
    const configRows: CampaignConfigSummaryRow[] = builds.map((b) => {
      const bSlots = summarySlots.filter((s) => s.config_build_id === b.config_build_id);
      const resolvedSlots = bSlots.filter((s) => !s.unresolved);
      const unresolvedCount = bSlots.length - resolvedSlots.length;
      const passedCount = resolvedSlots.filter((s) => s.success === true).length;
      const refCosts = resolvedSlots
        .map((s) => s.conditional_cost_ref_usd.value)
        .filter((v): v is string => v !== null)
        .map(Number);
      const coldCosts = resolvedSlots
        .map((s) => s.conditional_cost_api_list_cold_usd.value)
        .filter((v): v is string => v !== null)
        .map(Number);
      return {
        config_build_id: b.config_build_id,
        display_name: computeDisplayName(b.config),
        harness: b.config.harness,
        model_id: b.config.model_id,
        slots_total: bSlots.length,
        slots_passed: passedCount,
        unresolved_slots: unresolvedCount,
        pass_rate: resolvedSlots.length > 0 ? passedCount / resolvedSlots.length : 0,
        mean_cost_ref_usd: refCosts.length > 0 ? refCosts.reduce((a, x) => a + x, 0) / refCosts.length : null,
        mean_cost_cold_usd: coldCosts.length > 0 ? coldCosts.reduce((a, x) => a + x, 0) / coldCosts.length : null,
        on_composite_frontier: compositeFrontierSet.has(b.config_build_id),
      };
    });

    const summaryFile = path.join(outDir, 'campaign-summary.json');
    const summary: CampaignSummary = {
      schema_version: 'campaign-summary/1',
      campaign_id: campaignId,
      mode: opts.mode,
      sets,
      track,
      created_at: createdAt,
      tasks_selected: selectedTasks.length,
      scenarios_covered: SCENARIOS.filter((s) => selectedTasks.some((t) => t.task.scenario === s)),
      configs_evaluated: builds.length,
      planned_slots: allManifest.length,
      physical_executions: allExecutions.length,
      release_id: release?.release_id ?? null,
      invariants_passed: invariantReport ? invariantReport.passed : null,
      invariant_violations: invariantReport ? invariantReport.violations : [],
      pareto_frontier_configs: {
        composite: paretoComposite,
        by_scenario: paretoByScenario,
      },
      config_rows: configRows,
      output_files: {
        campaign_summary: summaryFile,
        release: releaseFile,
        bench_l0: benchL0File,
        routing_profile: routingProfileFile,
        lead_digest: leadDigestFile,
      },
    };

    fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2) + '\n', 'utf8');

    return {
      summary,
      selectedTasks,
      configs: configEntries,
      plans,
      manifest: allManifest,
      executions: allExecutions,
      grades: allGrades,
      costs: allCosts,
      slotResults: allSlotResults,
      deterministicOutcomes: allDetOutcomes,
      release,
      invariantReport,
      benchL0,
      routingProfile,
      leadDigest,
    };
  } finally {
    catalog.close();
  }
}

// ── Empirical Budget Baseline Calibration Driver (Spec §8.8) ─────────────────

export interface CalibrateSuiteBudgetsOptions {
  billingClassByBuildId?: ReadonlyMap<string, AccountClass> | Record<string, AccountClass>;
  defaultBillingClass?: AccountClass;
  registeredBillingClasses?: readonly AccountClass[];
  difficulties?: readonly Difficulty[];
  bFloorUsd?: Partial<Record<Difficulty, string>>;
  minTrajectoriesPerStratum?: number;
  /** Optional output path to write the frozen JSON calibration artifact */
  outFile?: string;
}

export interface FrozenBudgetCalibrationArtifact {
  schema_version: 'budget-calibration/1';
  calibrated_at: string;
  content_hash: string;
  trajectories_total: number;
  eligible_passing_trajectories: number;
  rejected_heldout_trajectories: number;
  registered_billing_classes: AccountClass[];
  result: BudgetBaselineCalibrationResult;
  frozen_json: string;
}

function resolveTaskDef(item: Phase3TaskSpec | TaskDefinition): TaskDefinition {
  return 'task' in item ? item.task : item;
}

/**
 * Convert completed `smoke`/`dev` `LogicalSlotResult`s into `BudgetCalibrationTrajectory[]`
 * and run `calibrateBudgetBaselines()` (`src/stats/calibration.ts`) to produce verified
 * nearest-rank P90 budget baselines `b_d` per difficulty (`L1`–`L4`), with SHA-256 hash
 * and frozen JSON output.
 */
export function calibrateSuiteBudgets(
  slotResults: readonly LogicalSlotResult[],
  tasks: readonly (Phase3TaskSpec | TaskDefinition)[],
  opts: CalibrateSuiteBudgetsOptions = {},
): FrozenBudgetCalibrationArtifact {
  const calibratedAt = new Date().toISOString();
  const taskById = new Map<string, TaskDefinition>();
  for (const item of tasks) {
    const td = resolveTaskDef(item);
    taskById.set(td.task_id, td);
  }

  const lookupBillingClass = (buildId: string): AccountClass => {
    if (opts.billingClassByBuildId instanceof Map) {
      return opts.billingClassByBuildId.get(buildId) ?? opts.defaultBillingClass ?? 'api_key';
    }
    if (opts.billingClassByBuildId && typeof opts.billingClassByBuildId === 'object') {
      return (opts.billingClassByBuildId as Record<string, AccountClass>)[buildId] ?? opts.defaultBillingClass ?? 'api_key';
    }
    return opts.defaultBillingClass ?? 'api_key';
  };

  const trajectories: BudgetCalibrationTrajectory[] = [];
  const observedBillingClasses = new Set<AccountClass>();
  let rejectedHeldout = 0;

  for (const slot of slotResults) {
    if (slot.unresolved || !slot.terminal_execution_id) continue;
    const td = taskById.get(slot.task_id);
    const taskSet = td?.set ?? slot.task_set;
    const difficulty = td?.difficulty ?? slot.difficulty;
    const split: BudgetCalibrationTrajectory['split'] = taskSet === 'smoke' ? 'smoke' : taskSet === 'dev' ? 'dev' : 'heldout';
    if (split === 'heldout') rejectedHeldout++;

    const bc = lookupBillingClass(slot.config_build_id);
    if (split !== 'heldout') {
      observedBillingClasses.add(bc);
    }

    // Spec §8.8: cold resource cost (C_list,cold or C_ref,cold) must be deterministically priced
    const coldApi = slot.conditional_cost_api_list_cold_usd;
    const coldRef = slot.conditional_cost_ref_cold_usd;
    const coldCostUsd =
      (coldApi.status === 'rated' || coldApi.status === 'allocated') && coldApi.value !== null
        ? coldApi.value
        : (coldRef.status === 'rated' || coldRef.status === 'allocated') && coldRef.value !== null
          ? coldRef.value
          : null;

    trajectories.push({
      execution_id: slot.terminal_execution_id,
      split,
      billing_class: bc,
      difficulty,
      passed: slot.success === true,
      cold_cost_usd: coldCostUsd,
    });
  }

  const registeredBillingClasses: AccountClass[] =
    opts.registeredBillingClasses && opts.registeredBillingClasses.length > 0
      ? [...opts.registeredBillingClasses]
      : observedBillingClasses.size > 0
        ? Array.from(observedBillingClasses)
        : ['api_key'];

  const result = calibrateBudgetBaselines(trajectories, {
    registered_billing_classes: registeredBillingClasses,
    difficulties: opts.difficulties ?? DIFFICULTIES,
    b_floor_usd: opts.bFloorUsd,
    min_trajectories_per_stratum: opts.minTrajectoriesPerStratum ?? 10,
  });

  const eligiblePassing = trajectories.filter(
    (t) => (t.split === 'smoke' || t.split === 'dev') && t.passed && t.cold_cost_usd !== null,
  ).length;

  const frozenCore = {
    schema_version: 'budget-calibration/1' as const,
    registered_billing_classes: registeredBillingClasses,
    trajectories_total: trajectories.length,
    eligible_passing_trajectories: eligiblePassing,
    rejected_heldout_trajectories: rejectedHeldout,
    result,
  };
  const contentHash = sha256Object(frozenCore);

  const frozenPayload = {
    ...frozenCore,
    calibrated_at: calibratedAt,
    content_hash: contentHash,
  };
  const frozenJson = JSON.stringify(frozenPayload, null, 2) + '\n';

  if (opts.outFile) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outFile)), { recursive: true });
    fs.writeFileSync(opts.outFile, frozenJson, 'utf8');
  }

  return {
    ...frozenPayload,
    frozen_json: frozenJson,
  };
}

// ── Judge Calibration Admission Driver (Spec §5.2) ───────────────────────────

export interface SuiteJudgeCalibrationVerdict {
  schema_version: 'judge-calibration/1';
  evaluated_at: string;
  content_hash: string;
  verdict: 'ADMITTED' | 'REJECTED';
  freeze_eligible: boolean;
  thresholds: {
    min_gold_fail: number;
    min_gold_pass: number;
    max_false_pass_ucb95: number;
    max_false_fail_ucb95: number;
    min_kappa: number;
    max_kappa_gap_from_human: number;
    min_repeat_stability: number;
  };
  report: JudgeCalibrationReport;
  summary_lines: string[];
}

/**
 * Wrap `evaluateJudgeCalibration()` (`src/stats/calibration.ts`) into a structured Spec §5.2
 * judge freeze admission verdict (Clopper-Pearson 95% one-sided upper confidence bounds,
 * quadratic-weighted Cohen's κ, and repeat stability).
 */
export function runSuiteJudgeCalibration(
  samples: readonly JudgeCalibrationSample[],
  opts: JudgeCalibrationOptions = {},
): SuiteJudgeCalibrationVerdict {
  const evaluatedAt = new Date().toISOString();
  const thresholds = {
    min_gold_fail: opts.min_gold_fail ?? 30,
    min_gold_pass: opts.min_gold_pass ?? 20,
    max_false_pass_ucb95: opts.max_false_pass_ucb95 ?? 0.1,
    max_false_fail_ucb95: opts.max_false_fail_ucb95 ?? 0.15,
    min_kappa: opts.min_kappa ?? 0.6,
    max_kappa_gap_from_human: opts.max_kappa_gap_from_human ?? 0.1,
    min_repeat_stability: opts.min_repeat_stability ?? 0.9,
  };

  const report = evaluateJudgeCalibration(samples, opts);
  const verdict: 'ADMITTED' | 'REJECTED' = report.freeze_eligible ? 'ADMITTED' : 'REJECTED';

  const summaryLines = [
    `Judge Calibration Verdict: ${verdict} (freeze_eligible=${report.freeze_eligible})`,
    `Blocking false-pass: ${report.false_pass_count}/${report.gold_fail_count} (95% CP UCB=${report.false_pass_ucb95?.toFixed(4) ?? 'null'}, max=${thresholds.max_false_pass_ucb95})`,
    `Blocking false-fail: ${report.false_fail_count}/${report.gold_pass_count} (95% CP UCB=${report.false_fail_ucb95?.toFixed(4) ?? 'null'}, max=${thresholds.max_false_fail_ucb95})`,
    `Non-blocking QWK: ${report.quadratic_weighted_kappa?.toFixed(4) ?? 'null'} (n=${report.non_blocking_sample_count}, min=${thresholds.min_kappa}${report.human_human_kappa !== null ? `, human=${report.human_human_kappa.toFixed(4)}` : ''})`,
    `Repeat stability: ${report.repeat_stability?.toFixed(4) ?? 'null'} (n=${report.repeat_sample_count}, min=${thresholds.min_repeat_stability})`,
    ...report.failures.map((f) => `FAILURE: ${f}`),
  ];

  const core = {
    schema_version: 'judge-calibration/1' as const,
    verdict,
    freeze_eligible: report.freeze_eligible,
    thresholds,
    report,
  };
  const contentHash = sha256Object(core);

  return {
    ...core,
    evaluated_at: evaluatedAt,
    content_hash: contentHash,
    summary_lines: summaryLines,
  };
}
