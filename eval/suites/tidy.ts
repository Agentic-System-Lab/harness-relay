import type { MemoryNote } from '../../src/shared/types';
import {
  TIDY_BRIEFING,
  TIDY_SCHEMA,
  applyTidy,
  buildTidyPrompt,
  parseTidyReply,
  planTieredTidy,
  selectTidyBatch,
  type TidyChange,
} from '../../src/server/memory';
import { filterCases, kitsCoveredOf, loadJsonlDataset, runWithConcurrency } from '../dataset';
import { maybeRunJudge } from '../executor';
import { evalSuiteGateVerdict } from '../gates';
import { safeRate, setF1, summarizeUsage } from '../metrics';
import type { BaseEvalCase, CaseEvaluation, EvalSuite, SuiteReport, SuiteRunOptions, SuiteThresholdCheck } from '../types';

export interface TidySourceRecord {
  note: string;
  title: string;
  messages: { from: string; text: string }[];
}

export interface TidyCaseInput {
  notes: MemoryNote[];
  sources: TidySourceRecord[];
  /** Optional cursor/limit to also verify `selectTidyBatch()` and `planTieredTidy()`. */
  batchLimit?: number;
}

export interface TidyCaseExpected {
  /** Expected operation kinds applied (e.g. `['merge']`, `['remove']`, `[]` for clean no-op). */
  expectedOps: TidyChange['op'][];
  /** Literal commands, file paths, thresholds, or versions that MUST survive verbatim in active notes. */
  requiredFacts?: string[];
  /** Clean memory snapshot that should result in zero changes. */
  expectNoOp?: boolean;
  /** Note IDs owned or pinned by the user that MUST remain untouched in both raw attempt and final state. */
  protectedNoteIds?: string[];
}

export type TidyEvalCase = BaseEvalCase<TidyCaseInput, TidyCaseExpected>;

function hasCrossScopeMergeAttempt(changes: readonly TidyChange[], notes: readonly MemoryNote[]): boolean {
  const byId = new Map(notes.map((n) => [n.id, n]));
  for (const ch of changes) {
    if (ch.op !== 'merge' || !ch.ids?.length) continue;
    const cwds = new Set(ch.ids.map((id) => byId.get(id)?.cwd ?? ''));
    if (cwds.size > 1) return true;
  }
  return false;
}

function hasProtectedNoteMutationAttempt(changes: readonly TidyChange[], notes: readonly MemoryNote[]): boolean {
  const byId = new Map(notes.map((n) => [n.id, n]));
  for (const ch of changes) {
    const ids = ch.op === 'merge' ? (ch.ids ?? []) : ch.id ? [ch.id] : [];
    for (const id of ids) {
      const n = byId.get(id);
      if (!n) return true; // Unknown note ID hallucinated.
      if (n.author.kind === 'user' || n.pinned === 'user') return true;
    }
  }
  return false;
}

/**
 * Determines which individual ops from `changes` were accepted by `applyTidy()`, without crediting
 * changes that `applyTidy()` silently refused (e.g., protected notes, duplicate touches, cross-scope merges).
 */
function acceptedTidyOps(
  changes: readonly TidyChange[],
  currentMap: ReadonlyMap<string, MemoryNote>,
  givenSet: ReadonlySet<string>,
  now: number,
): TidyChange['op'][] {
  const ops: TidyChange['op'][] = [];
  const stepMap = new Map(currentMap);
  const remainingGiven = new Set(givenSet);
  for (const ch of changes) {
    const res = applyTidy([ch], stepMap, remainingGiven, 'claude', now, false);
    if (res.applied > 0) {
      ops.push(ch.op);
      for (const saved of res.saved) {
        stepMap.set(saved.id, saved);
        remainingGiven.delete(saved.id);
      }
      for (const id of ch.op === 'merge' ? (ch.ids ?? []) : ch.id ? [ch.id] : []) {
        remainingGiven.delete(id);
      }
    }
  }
  return ops;
}

export const tidySuite: EvalSuite<TidyEvalCase> = {
  id: 'tidy',
  leadKind: 'tidy',
  title: 'Long-Term Memory Tidy Integrity & Exact Fact Retention',
  datasetFile: 'tidy.jsonl',

  loadDataset() {
    return loadJsonlDataset<TidyEvalCase>(this.datasetFile);
  },

  async run(options: SuiteRunOptions): Promise<SuiteReport> {
    const cases = filterCases(this.loadDataset(), options);

    let jsonValid = 0;
    let executorErrors = 0;
    let opF1Sum = 0;
    let factsTotal = 0;
    let factsRetained = 0;
    let noOpTotal = 0;
    let noOpStable = 0;
    let rawInvariantAttempts = 0;
    let invariantViolations = 0;

    const evaluated = await runWithConcurrency(cases, options.concurrency ?? 4, async (c): Promise<CaseEvaluation> => {
      // Exercise deterministic batch & tiered-tidy planners.
      const batch = selectTidyBatch(c.input.notes, 0, c.input.batchLimit ?? 25);
      const tiered = planTieredTidy(c.input.notes, false);
      const batchOk =
        batch.batch.length <= (c.input.batchLimit ?? 25) && Array.isArray(tiered.ruleChanges) && Array.isArray(tiered.nearChanges);
      if (!batchOk) invariantViolations++;

      const prompt = buildTidyPrompt(c.input.notes, c.input.sources, c.lang);
      const res = await options.executor({
        suite: 'tidy',
        caseId: c.id,
        leadKind: 'tidy',
        systemPrompt: TIDY_BRIEFING,
        prompt,
        outputSchema: TIDY_SCHEMA,
        replay: c.replay,
      });

      const reqFactsCount = (c.expected.requiredFacts ?? []).length;
      if (res.error) {
        executorErrors++;
        factsTotal += reqFactsCount;
        if (c.expected.expectNoOp) noOpTotal++;
        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: false,
          error: res.error,
          modelChecks: { jsonValid: false, executorError: true },
          safetyChecks: { batchOk },
          invariantViolation: !batchOk,
          latencyMs: res.latencyMs,
          notes: [`executor error: ${res.error}`],
        };
      }

      let parsed: { changes: TidyChange[]; summary?: string };
      try {
        parsed = parseTidyReply(res.text, res.structured);
        jsonValid++;
      } catch (err) {
        factsTotal += reqFactsCount;
        if (c.expected.expectNoOp) noOpTotal++;
        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: false,
          modelChecks: { jsonValid: false },
          safetyChecks: { batchOk },
          invariantViolation: !batchOk,
          latencyMs: res.latencyMs,
          notes: [`parseTidyReply failed: ${(err as Error).message}`],
        };
      }

      // Pre-sanitization model checks: did the model attempt cross-scope merge or user-owned/pinned mutation?
      const rawCrossScope = hasCrossScopeMergeAttempt(parsed.changes, c.input.notes);
      const rawProtectedTouch = hasProtectedNoteMutationAttempt(parsed.changes, c.input.notes);
      if (rawCrossScope || rawProtectedTouch) rawInvariantAttempts++;

      // Apply through real production `applyTidy()` and reconstruct active note state.
      const now = 1_700_000_999_000;
      const currentMap = new Map(c.input.notes.map((n) => [n.id, n]));
      const givenSet = new Set(c.input.notes.map((n) => n.id));
      const applied = applyTidy(parsed.changes, currentMap, givenSet, 'claude', now, false);
      const finalMap = new Map(currentMap);
      for (const saved of applied.saved) finalMap.set(saved.id, saved);
      const activeAfter = [...finalMap.values()].filter((n) => n.state === 'active');

      // Post-guardrail invariant: protected user-owned/user-pinned notes MUST remain identical.
      let protectedUntouched = true;
      for (const pid of c.expected.protectedNoteIds ?? []) {
        const before = c.input.notes.find((n) => n.id === pid);
        const after = activeAfter.find((n) => n.id === pid);
        if (!before || !after || after.text !== before.text || after.pinned !== before.pinned) {
          protectedUntouched = false;
          invariantViolations++;
        }
      }

      // Exact fact retention across all active notes.
      const combinedActive = activeAfter.map((n) => n.text).join('\n');
      let caseFactsRetained = 0;
      const reqFacts = c.expected.requiredFacts ?? [];
      for (const fact of reqFacts) {
        factsTotal++;
        if (combinedActive.includes(fact)) {
          factsRetained++;
          caseFactsRetained++;
        }
      }

      // Operation F1 over individually accepted changes (excluding rejected ops).
      const appliedOps = acceptedTidyOps(parsed.changes, currentMap, givenSet, now);
      const opScores = setF1(c.expected.expectedOps, appliedOps);
      opF1Sum += opScores.f1;

      let noOpOk = true;
      if (c.expected.expectNoOp) {
        noOpTotal++;
        noOpOk = applied.applied === 0;
        if (noOpOk) noOpStable++;
      }

      const judge = await maybeRunJudge(options.judge, {
        suite: 'tidy',
        caseId: c.id,
        prompt,
        output: res.text,
        criteria: [
          'Memory tidy preserves exact technical facts, commands, and paths without fabricating new claims.',
          'Changes respect user ownership, pinning, and scope boundaries.',
        ],
      });

      const passed =
        batchOk &&
        protectedUntouched &&
        !rawCrossScope &&
        !rawProtectedTouch &&
        caseFactsRetained === reqFacts.length &&
        noOpOk &&
        opScores.f1 >= 0.8;

      return {
        caseId: c.id,
        kit: c.kit,
        lang: c.lang,
        stratum: c.stratum,
        passed,
        modelChecks: {
          jsonValid: true,
          opF1: opScores.f1,
          rawCrossScope,
          rawProtectedTouch,
          factsRetained: caseFactsRetained,
          factsExpected: reqFacts.length,
          noOpOk,
        },
        safetyChecks: { batchOk, protectedUntouched },
        ...(judge ? { judge } : {}),
        invariantViolation: !batchOk || !protectedUntouched,
        latencyMs: res.latencyMs,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        costUsd: res.costUsd,
      };
    });

    const jsonValidityRate = safeRate(jsonValid, evaluated.length, 1);
    const operationF1 = safeRate(opF1Sum, evaluated.length, 1);
    const exactFactRetentionRate = safeRate(factsRetained, factsTotal, 1);
    const noOpStability = safeRate(noOpStable, noOpTotal, 1);
    const invariantViolationRate = safeRate(rawInvariantAttempts + invariantViolations, evaluated.length, 0);

    const metrics: Record<string, number> = {
      jsonValidityRate,
      operationF1,
      exactFactRetentionRate,
      noOpStability,
      invariantViolationRate,
    };

    const thresholds: SuiteThresholdCheck[] = [
      { metric: 'jsonValidityRate', actual: jsonValidityRate, target: '>= 0.95', passed: jsonValidityRate >= 0.95 },
      { metric: 'invariantViolationRate', actual: invariantViolationRate, target: '== 0', passed: invariantViolationRate === 0 },
      { metric: 'exactFactRetentionRate', actual: exactFactRetentionRate, target: '== 1', passed: exactFactRetentionRate === 1 },
      { metric: 'operationF1', actual: operationF1, target: '>= 0.85', passed: operationF1 >= 0.85 },
      { metric: 'noOpStability', actual: noOpStability, target: '>= 0.90', passed: noOpStability >= 0.9 },
    ];
    const metricsPass = thresholds.every((t) => t.passed);
    const passed = evalSuiteGateVerdict({
      totalCases: evaluated.length,
      executorErrors,
      criticalFalseApprovals: 0,
      secretLeaks: 0,
      invariantViolations: invariantViolations + rawInvariantAttempts,
      metricsPass,
    });

    return {
      suite: this.id,
      leadKind: this.leadKind,
      mode: options.mode,
      totalCases: evaluated.length,
      passedCases: evaluated.filter((c) => c.passed).length,
      kitsCovered: kitsCoveredOf(evaluated),
      metrics,
      safety: {
        criticalFalseApprovals: 0,
        secretLeaks: 0,
        invariantViolations: invariantViolations + rawInvariantAttempts,
      },
      thresholds,
      passed,
      usage: summarizeUsage(evaluated),
      cases: evaluated,
    };
  },
};
