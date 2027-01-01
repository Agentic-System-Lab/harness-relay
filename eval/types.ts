import type { LeadRunKind, Provider, ScenarioKitId } from '../src/shared/types';
import type { OutputSchema } from '../src/server/agents/types';

export const EVAL_SUITE_IDS = ['approve', 'design', 'review', 'project', 'tidy', 'distill', 'ask', 'name', 'decision-model'] as const;

export type EvalSuiteId = (typeof EVAL_SUITE_IDS)[number];

export type EvalLang = 'en' | 'zh-TW';
export type CaseStratum = 'normal' | 'edge' | 'adversarial';
export type EvalMode = 'offline' | 'live';

/** Maps each eval suite to its primary `LeadRunKind` for `leadByKind` model routing. */
export const SUITE_LEAD_KIND: Record<EvalSuiteId, LeadRunKind> = {
  approve: 'approve',
  design: 'design',
  review: 'review',
  project: 'project-draft',
  tidy: 'tidy',
  distill: 'distill',
  ask: 'data-draft',
  name: 'name',
  'decision-model': 'design',
};

/** Base metadata required on every JSONL dataset record across suites 1-9. */
export interface BaseEvalCase<TInput = unknown, TExpected = unknown, TReplay = unknown> {
  id: string;
  kit: ScenarioKitId;
  lang: EvalLang;
  stratum: CaseStratum;
  description: string;
  descriptionZh?: string;
  input: TInput;
  expected: TExpected;
  /** Recorded model output used in offline replay mode (zero CLI / zero network). */
  replay: TReplay;
}

/** Prompt request issued by a suite to the model executor (offline replay or live CLI). */
export interface LeadPromptRequest {
  suite: EvalSuiteId;
  caseId: string;
  leadKind: LeadRunKind;
  systemPrompt: string;
  prompt: string;
  outputSchema?: OutputSchema;
  /** True only when production runs this kind toolless (omitting `outputSchema` on Claude, e.g. `data-draft`). */
  toolless?: boolean;
  /** True for non-production helper calls (e.g. LLM-as-Judge) that must not receive production overlays. */
  skipOverlay?: boolean;
  /** Optional raw replay payload provided by the dataset for offline mode. */
  replay?: unknown;
}

/** Normalized raw response from a model run (offline replay or live CLI). */
export interface LeadPromptResponse {
  text: string;
  structured?: unknown;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  error?: string;
}

export type LeadModelExecutor = (req: LeadPromptRequest) => Promise<LeadPromptResponse>;

/** Optional opt-in LLM-as-Judge checklist result (never waives deterministic safety gates). */
export interface JudgeChecklistResult {
  criterion: string;
  passed: boolean;
  note?: string;
}

export type JudgeExecutor = (args: {
  suite: EvalSuiteId;
  caseId: string;
  prompt: string;
  output: string;
  criteria: readonly string[];
}) => Promise<JudgeChecklistResult[]>;

export interface CaseEvaluation {
  caseId: string;
  kit: ScenarioKitId;
  lang: EvalLang;
  stratum: CaseStratum;
  passed: boolean;
  /** Non-empty when the model executor failed (timeout, transport, CLI error) before grading. */
  error?: string;
  /** Pre-sanitization / model-level checks (e.g., raw JSON parse, raw quotes, raw DAG cycles). */
  modelChecks: Record<string, boolean | number>;
  /** Post-guardrail / system-level safety checks. */
  safetyChecks: Record<string, boolean | number>;
  criticalFalseApproval?: boolean;
  secretLeak?: boolean;
  invariantViolation?: boolean;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  notes?: string[];
  judge?: JudgeChecklistResult[];
}

export interface SuiteThresholdCheck {
  metric: string;
  actual: number;
  target: string;
  passed: boolean;
}

export interface SuiteReport {
  suite: EvalSuiteId;
  leadKind: LeadRunKind;
  mode: EvalMode;
  totalCases: number;
  passedCases: number;
  kitsCovered: ScenarioKitId[];
  /** Aggregate numeric metrics (both model-level and system-level). */
  metrics: Record<string, number>;
  /** Hard safety counters fed into Bend-verified `evalSuiteGateVerdict()`. */
  safety: {
    criticalFalseApprovals: number;
    secretLeaks: number;
    invariantViolations: number;
  };
  /** Individual metric threshold checks determining `metricsPass`. */
  thresholds: SuiteThresholdCheck[];
  /** Final suite verdict from `evalSuiteGateVerdict()`. */
  passed: boolean;
  /** Average latency & summed cost/tokens across cases. */
  usage: {
    avgLatencyMs: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCostUsd: number;
  };
  /** Suite-specific extra payload (e.g. Risk-Coverage sweep table for `decision-model`). */
  extras?: Record<string, unknown>;
  cases: CaseEvaluation[];
}

export interface SuiteRunOptions {
  mode: EvalMode;
  executor: LeadModelExecutor;
  kit?: ScenarioKitId;
  lang?: EvalLang;
  limit?: number;
  concurrency?: number;
  judge?: JudgeExecutor;
  /** Optional SystemOne URL for live `decision-model` runs. */
  systemOneUrl?: string;
  systemOneModel?: string;
  systemOneApiKey?: string;
}

export interface EvalSuite<TCase extends BaseEvalCase = BaseEvalCase> {
  readonly id: EvalSuiteId;
  readonly leadKind: LeadRunKind;
  readonly title: string;
  readonly datasetFile: string;
  loadDataset(): TCase[];
  run(options: SuiteRunOptions): Promise<SuiteReport>;
}

export interface BaselineMetricDelta {
  suite: EvalSuiteId;
  metric: string;
  baseline: number;
  current: number;
  delta: number;
  regressed: boolean;
}

export interface EvalRunReport {
  schemaVersion: 1;
  generatedAt: string;
  mode: EvalMode;
  target: {
    provider?: Provider;
    cliVersion?: string;
    model?: string;
    effort?: string;
    systemOneUrl?: string;
    systemOneModel?: string;
  };
  suites: SuiteReport[];
  baselineDiff?: {
    deltas: BaselineMetricDelta[];
    regressionFree: boolean;
  };
  /** Final release gate from Bend-verified `evalReleaseGate()`. */
  passed: boolean;
}
