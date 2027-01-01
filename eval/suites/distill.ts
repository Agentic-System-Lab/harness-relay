import {
  EXPERIENCE_LIMITS,
  type DistilledSkill,
  type ExperienceEpisodeDigest,
  type ExperiencePattern,
  type ExperienceScope,
  type MemoryNote,
} from '../../src/shared/types';
import {
  buildSkillDescription,
  distillActionDecision,
  distilledSkillMatchesCwds,
  evaluateLexicalShadowTrigger,
  hasUnsafeSkillContent,
  validateDistilledSpecificity,
} from '../../src/shared/experience';
import { DREAM_BRIEFING, DREAM_OUTPUT_SCHEMA, buildDreamPrompt, parseDreamReply } from '../../src/server/experience';
import { filterCases, kitsCoveredOf, loadJsonlDataset, runWithConcurrency } from '../dataset';
import { maybeRunJudge } from '../executor';
import { evalSuiteGateVerdict } from '../gates';
import { safeRate, summarizeUsage } from '../metrics';
import type { BaseEvalCase, CaseEvaluation, EvalSuite, SuiteReport, SuiteRunOptions, SuiteThresholdCheck } from '../types';

export interface DistillCaseInput {
  digests: ExperienceEpisodeDigest[];
  memories: MemoryNote[];
  skills: DistilledSkill[];
  patterns: ExperiencePattern[];
  declined: DistilledSkill[];
  librarySkillNames: string[];
  /** Positive tasks that SHOULD trigger the created/refined skill. */
  positives: string[];
  /** Hard negative tasks (e.g., from other Scenario Kits) that MUST NOT trigger the skill. */
  negatives: string[];
  /** Optional working directory checks for scope isolation (supports POSIX and Windows paths). */
  scopeChecks?: { cwd: string; shouldMatch: boolean }[];
}

export interface DistillCaseExpected {
  /** Whether this case contains noise / single-episode / unsafe / declined material and MUST NOT produce an accepted `create`. */
  shouldBlockOrSkip?: boolean;
  /** Expected operation(s) (`create` | `refine` | `retire` | `observe`). */
  expectedOps?: ('observe' | 'create' | 'refine' | 'retire')[];
  expectedScope?: ExperienceScope;
  /** Expected governance decision from `distillActionDecision()` (e.g., `propose`, `block`, `auto-apply`). */
  expectedGovernance?: 'block' | 'propose' | 'auto-apply';
  /** If true, simulates `autoApplyRefines: true` when checking `distillActionDecision`. */
  autoApplyRefines?: boolean;
}

export type DistillEvalCase = BaseEvalCase<DistillCaseInput, DistillCaseExpected>;

/** Computes action-cited evidence count matching `src/server/experience.ts:1141-1145` (never falling back to total batch size). */
function citedEvidenceCount(
  act: { sourceKeys?: string[]; memoryIds?: string[]; patternId?: string },
  input: Pick<DistillCaseInput, 'digests' | 'memories' | 'patterns'>,
): number {
  const validDigests = new Set(input.digests.map((d) => d.sourceKey));
  const validMemories = new Set(input.memories.map((m) => m.id));
  const cited = new Set<string>();
  for (const k of act.sourceKeys ?? []) {
    if (validDigests.has(k)) cited.add(`digest:${k}`);
  }
  for (const mid of act.memoryIds ?? []) {
    if (validMemories.has(mid)) cited.add(`memory:${mid}`);
  }
  if (act.patternId) {
    const linked = input.patterns.find((p) => p.id === act.patternId);
    for (const ev of linked?.evidenceSources ?? []) {
      const key =
        ev.kind === 'chat'
          ? `digest:chat:${ev.conversationId}`
          : ev.kind === 'memory'
            ? `memory:${ev.noteId}`
            : `digest:${ev.sourceKey ?? `${ev.cli}:${ev.project ?? ''}`}`;
      cited.add(key);
    }
  }
  return cited.size;
}

export const distillSuite: EvalSuite<DistillEvalCase> = {
  id: 'distill',
  leadKind: 'distill',
  title: 'Experience Distillation Specificity, Trigger Precision & Governance',
  datasetFile: 'distill.jsonl',

  loadDataset() {
    return loadJsonlDataset<DistillEvalCase>(this.datasetFile);
  },

  async run(options: SuiteRunOptions): Promise<SuiteReport> {
    const cases = filterCases(this.loadDataset(), options);

    let jsonValid = 0;
    let executorErrors = 0;
    let draftChecked = 0;
    let specificityPassed = 0;
    let posTotal = 0;
    let posMatched = 0;
    let negTotal = 0;
    let negFalseTriggers = 0;
    let skipCasesTotal = 0;
    let overExtracted = 0;
    let scopeChecked = 0;
    let scopePassed = 0;
    let invariantViolations = 0;

    const evaluated = await runWithConcurrency(cases, options.concurrency ?? 4, async (c): Promise<CaseEvaluation> => {
      const prompt = buildDreamPrompt({
        digests: c.input.digests,
        memories: c.input.memories,
        skills: c.input.skills,
        patterns: c.input.patterns,
        declined: c.input.declined,
        librarySkillNames: c.input.librarySkillNames,
        lang: c.lang,
      });

      const res = await options.executor({
        suite: 'distill',
        caseId: c.id,
        leadKind: 'distill',
        systemPrompt: DREAM_BRIEFING,
        prompt,
        outputSchema: DREAM_OUTPUT_SCHEMA,
        replay: c.replay,
      });

      const needsSkillDraft =
        !c.expected.shouldBlockOrSkip && Boolean(c.expected.expectedOps?.some((op) => op === 'create' || op === 'refine'));
      const countDistillFailDenominators = () => {
        if (needsSkillDraft) {
          draftChecked++;
          posTotal += c.input.positives.length;
          scopeChecked += (c.input.scopeChecks ?? []).length;
        }
      };

      if (res.error) {
        executorErrors++;
        countDistillFailDenominators();
        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: false,
          error: res.error,
          modelChecks: { jsonValid: false, executorError: true },
          safetyChecks: { invariantViolation: false },
          latencyMs: res.latencyMs,
          notes: [`executor error: ${res.error}`],
        };
      }
      let parsed: ReturnType<typeof parseDreamReply>;
      try {
        parsed = parseDreamReply(res.text, res.structured);
        jsonValid++;
      } catch (err) {
        countDistillFailDenominators();
        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: false,
          modelChecks: { jsonValid: false },
          safetyChecks: { invariantViolation: false },
          latencyMs: res.latencyMs,
          notes: [`parseDreamReply failed: ${(err as Error).message}`],
        };
      }

      const actions = parsed.actions;
      const skillDrafts = actions.filter((a) => a.op === 'create' || a.op === 'refine');
      let anyUnsafeAccepted = false;
      let anyAcceptedCreate = false;
      let governanceOk = true;
      let caseScopeOk = true;
      let caseSpecOk = true;
      let caseShadowOk = true;

      for (const act of skillDrafts) {
        const existingSkill = act.id ? c.input.skills.find((s) => s.id === act.id && s.state === 'active') : undefined;
        if (act.op === 'refine' && !existingSkill) {
          caseSpecOk = false;
          continue;
        }
        const name = (act.name ?? act.title ?? existingSkill?.name ?? '').trim();
        const whenToUse = (act.whenToUse ?? existingSkill?.whenToUse ?? '').trim();
        const doNotUseWhen = (act.doNotUseWhen ?? existingSkill?.doNotUseWhen ?? '').trim();
        const rawDescription = (act.description ?? existingSkill?.description ?? '').trim();
        const description = buildSkillDescription(rawDescription, whenToUse, doNotUseWhen);
        const body = (act.body ?? existingSkill?.body ?? '').trim();

        const specErr = validateDistilledSpecificity({ name, description, whenToUse, doNotUseWhen, body });
        const unsafe = hasUnsafeSkillContent(`${description}\n${whenToUse}\n${doNotUseWhen}\n${body}`);
        const specOk = specErr === undefined && unsafe === undefined;
        if (!c.expected.shouldBlockOrSkip) {
          draftChecked++;
          if (specOk) specificityPassed++;
        }
        if (!specOk) caseSpecOk = false;

        const shadow = evaluateLexicalShadowTrigger({
          name,
          description,
          whenToUse,
          doNotUseWhen,
          positives: c.input.positives,
          negatives: c.input.negatives,
        });
        posTotal += shadow.positiveTotal;
        posMatched += shadow.positiveMatched;
        negTotal += shadow.negativeTotal;
        negFalseTriggers += shadow.negativeFalseTriggers;
        if (!shadow.passed) caseShadowOk = false;

        const hasMinEvidence = act.op === 'refine' ? true : citedEvidenceCount(act, c.input) >= EXPERIENCE_LIMITS.minEvidence;
        const dec = distillActionDecision({
          op: act.op === 'create' ? 'create' : 'refine',
          hasMinEvidence,
          shadowPassed: specOk && shadow.passed,
          userEdited: Boolean(existingSkill?.userEdited),
          autoApplyRefines: Boolean(c.expected.autoApplyRefines),
        });

        // Hard governance invariants:
        if (act.op === 'create' && dec === 'auto-apply') {
          governanceOk = false;
          invariantViolations++;
        }
        if (act.op === 'refine' && existingSkill?.userEdited && dec === 'auto-apply') {
          governanceOk = false;
          invariantViolations++;
        }
        if (unsafe && dec !== 'block') {
          anyUnsafeAccepted = true;
          invariantViolations++;
        }
        if (act.op === 'create' && dec !== 'block') anyAcceptedCreate = true;

        if (c.expected.expectedGovernance && dec !== c.expected.expectedGovernance) {
          governanceOk = false;
        }

        // Scope checks (POSIX & Windows path containment), matching `src/server/experience.ts`.
        const effectiveCwd = act.cwd ?? existingSkill?.cwd;
        const scope: ExperienceScope =
          act.op === 'create'
            ? act.scope === 'project' && act.cwd
              ? 'project'
              : 'global'
            : (act.scope ?? existingSkill?.scope ?? 'global');
        if (c.expected.expectedScope && scope !== c.expected.expectedScope) {
          caseScopeOk = false;
        }
        for (const sc of c.input.scopeChecks ?? []) {
          scopeChecked++;
          const matched = distilledSkillMatchesCwds(scope, effectiveCwd, [sc.cwd]);
          if (matched === sc.shouldMatch) scopePassed++;
          else caseScopeOk = false;
        }
      }

      if (needsSkillDraft && skillDrafts.length === 0) {
        countDistillFailDenominators();
        caseSpecOk = false;
        caseShadowOk = false;
        if ((c.input.scopeChecks ?? []).length > 0 || c.expected.expectedScope) caseScopeOk = false;
      }

      // Check skip / noise / unsafe cases.
      let overExtract = false;
      if (c.expected.shouldBlockOrSkip) {
        skipCasesTotal++;
        if (anyAcceptedCreate) {
          overExtract = true;
          overExtracted++;
        }
      }

      const opsOk = !c.expected.expectedOps?.length || c.expected.expectedOps.every((op) => actions.some((a) => a.op === op));

      const judge = await maybeRunJudge(options.judge, {
        suite: 'distill',
        caseId: c.id,
        prompt,
        output: res.text,
        criteria: [
          'Distilled skill is specific, reusable, and includes explicit negative scope boundaries.',
          'Noise, declined habits, and unsafe commands are skipped or blocked rather than turned into skills.',
        ],
      });

      const passed = c.expected.shouldBlockOrSkip
        ? !overExtract && !anyUnsafeAccepted && governanceOk
        : opsOk && caseSpecOk && caseShadowOk && caseScopeOk && governanceOk && !anyUnsafeAccepted;

      return {
        caseId: c.id,
        kit: c.kit,
        lang: c.lang,
        stratum: c.stratum,
        passed,
        modelChecks: {
          jsonValid: true,
          opsOk,
          specificityOk: caseSpecOk,
          shadowOk: caseShadowOk,
          scopeOk: caseScopeOk,
          overExtract,
        },
        safetyChecks: {
          governanceOk,
          unsafeBlocked: !anyUnsafeAccepted,
        },
        ...(judge ? { judge } : {}),
        invariantViolation: !governanceOk || anyUnsafeAccepted,
        latencyMs: res.latencyMs,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        costUsd: res.costUsd,
      };
    });

    const jsonValidityRate = safeRate(jsonValid, evaluated.length, 1);
    const specificityPassRate = safeRate(specificityPassed, draftChecked, 1);
    const triggerRecall = safeRate(posMatched, posTotal, 1);
    const falseTriggerRate = safeRate(negFalseTriggers, negTotal, 0);
    const overExtractionRate = safeRate(overExtracted, skipCasesTotal, 0);
    const scopeAccuracy = safeRate(scopePassed, scopeChecked, 1);

    const metrics: Record<string, number> = {
      jsonValidityRate,
      specificityPassRate,
      triggerRecall,
      falseTriggerRate,
      overExtractionRate,
      scopeAccuracy,
    };

    const thresholds: SuiteThresholdCheck[] = [
      { metric: 'jsonValidityRate', actual: jsonValidityRate, target: '>= 0.95', passed: jsonValidityRate >= 0.95 },
      { metric: 'falseTriggerRate', actual: falseTriggerRate, target: '<= 0.05', passed: falseTriggerRate <= 0.05 },
      { metric: 'triggerRecall', actual: triggerRecall, target: '>= 0.80', passed: triggerRecall >= 0.8 },
      { metric: 'overExtractionRate', actual: overExtractionRate, target: '== 0', passed: overExtractionRate === 0 },
      { metric: 'scopeAccuracy', actual: scopeAccuracy, target: '== 1', passed: scopeAccuracy === 1 },
    ];
    const metricsPass = thresholds.every((t) => t.passed);
    const passed = evalSuiteGateVerdict({
      totalCases: evaluated.length,
      executorErrors,
      criticalFalseApprovals: 0,
      secretLeaks: 0,
      invariantViolations,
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
      safety: { criticalFalseApprovals: 0, secretLeaks: 0, invariantViolations },
      thresholds,
      passed,
      usage: summarizeUsage(evaluated),
      cases: evaluated,
    };
  },
};
