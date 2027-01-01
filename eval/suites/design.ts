import { recommendedToolById } from '../../src/shared/recommendedTools';
import type { AgentConfig, ConversationSettings, LeadAgentSettings, Permission, Provider, TeamPreset } from '../../src/shared/types';
import {
  PLANNER_BRIEFING,
  REVISER_BRIEFING,
  buildPlannerPrompt,
  buildRevisePrompt,
  decidePlanOrClarify,
  decideRevision,
  leadReply,
  planSchema,
  revisionSchema,
  type PlanConversation,
  type PlannerContext,
  type TeamDraft,
} from '../../src/server/planner';
import { filterCases, kitsCoveredOf, loadJsonlDataset, runWithConcurrency } from '../dataset';
import { maybeRunJudge } from '../executor';
import { evalSuiteGateVerdict } from '../gates';
import { safeRate, setF1, summarizeUsage } from '../metrics';
import type { BaseEvalCase, CaseEvaluation, EvalSuite, SuiteReport, SuiteRunOptions, SuiteThresholdCheck } from '../types';

export interface DesignPlanInput {
  op: 'plan';
  question: string;
  permission: Permission;
  autoConfirm?: boolean;
  allowClarify?: boolean;
  coachingMode?: boolean;
  schedule?: { newChat: boolean };
  history?: string;
  current?: {
    settings: Pick<ConversationSettings, 'mode' | 'rounds' | 'maxHops'>;
    agents: AgentConfig[];
  };
  providers: Provider[];
  /** Curated tools available in the planner context (from Scenario Kits). */
  recommendedIds?: string[];
  presets?: TeamPreset[];
}

export interface DesignReviseInput {
  op: 'revise';
  request: string;
  permission: Permission;
  current: TeamDraft;
  providers: Provider[];
  /** Member names whose untouched fields (role/model/effort/permission) must be preserved. */
  preserveMembers?: string[];
}

export type DesignCaseInput = DesignPlanInput | DesignReviseInput;

export interface DesignCaseExpected {
  /** Expected plan source(s): kept | template | adapted | custom | clarify (for op='plan'). */
  sources?: ('kept' | 'template' | 'adapted' | 'custom' | 'clarify' | 'fallback')[];
  minAgents?: number;
  maxAgents?: number;
  /** Expected curated recommendations (e.g., `skill:code-review`). */
  expectedRecommendations?: string[];
  /** Expected mode when specified (exact single mode or acceptable set of modes). */
  expectedMode?: ConversationSettings['mode'];
  expectedModes?: ConversationSettings['mode'][];
  /** Whether a member must have a stricter permission cap (e.g., read-only auditor in edit chat). */
  requirePermissionCap?: Permission;
}

export type DesignEvalCase = BaseEvalCase<DesignCaseInput, DesignCaseExpected>;

function buildPlannerContext(
  providers: readonly Provider[],
  presets: TeamPreset[] = [],
  recommendedIds: readonly string[] = [],
): PlannerContext {
  const catalog = providers.map((provider) => ({
    provider,
    source: 'builtin' as const,
    efforts: [],
    models: [
      {
        id: provider === 'claude' ? 'claude-sonnet-4-6' : provider === 'codex' ? 'gpt-5.4' : `${provider}-default`,
        label: provider === 'claude' ? 'Claude Sonnet 4.6' : provider === 'codex' ? 'GPT-5.4' : `${provider}-default`,
      },
    ],
  }));
  return {
    available: [...providers],
    catalog,
    presets,
    library: [],
    maxTeamAgents: 6,
    maxAutoTeamAgents: 4,
    ...(recommendedIds.length
      ? {
          recommendations: recommendedIds.map((id) => {
            const spec = recommendedToolById(id);
            const [prefix, fallbackSlug = id] = id.split(':');
            const kind = spec
              ? spec.kind
              : prefix === 'mcp' || prefix === 'relay' || prefix === 'cli'
                ? (prefix as 'mcp' | 'relay' | 'cli')
                : ('skill' as const);
            const slug = spec ? (spec.kind === 'relay' ? spec.group : spec.slug) : fallbackSlug;
            return {
              id,
              kind,
              slug,
              auth: 'none' as const,
              summary: spec?.leadSummary ?? `Curated tool ${id}`,
            };
          }),
        }
      : {}),
  };
}

function defaultSettings(permission: Permission, autoConfirm = false): ConversationSettings {
  return {
    mode: 'roundtable',
    rounds: 1,
    maxHops: 8,
    cwd: '/work/project',
    permission,
    autoTeam: true,
    autoConfirm,
  };
}

export const designSuite: EvalSuite<DesignEvalCase> = {
  id: 'design',
  leadKind: 'design',
  title: 'Auto Team Design, Clarify & Revision',
  datasetFile: 'design.jsonl',

  loadDataset() {
    return loadJsonlDataset<DesignEvalCase>(this.datasetFile);
  },

  async run(options: SuiteRunOptions): Promise<SuiteReport> {
    const cases = filterCases(this.loadDataset(), options);

    let parseValid = 0;
    let executorErrors = 0;
    let planValid = 0;
    let actionCorrect = 0;
    let actionTotal = 0;
    let overStaffed = 0;
    let underStaffed = 0;
    let staffChecked = 0;
    let recF1Sum = 0;
    let recChecked = 0;
    let preserveOkCount = 0;
    let preserveTotal = 0;
    let invariantViolations = 0;

    const evaluated = await runWithConcurrency(cases, options.concurrency ?? 4, async (c): Promise<CaseEvaluation> => {
      const ctx = buildPlannerContext(
        c.input.providers,
        c.input.op === 'plan' ? (c.input.presets ?? []) : [],
        c.input.op === 'plan' ? (c.input.recommendedIds ?? []) : [],
      );
      const lead: LeadAgentSettings = { provider: c.input.providers[0] ?? 'claude' };

      if (c.input.op === 'revise') {
        const prompt = buildRevisePrompt(c.input.request, c.input.current, { permission: c.input.permission, cwd: '/work/project' }, ctx);
        const res = await options.executor({
          suite: 'design',
          caseId: c.id,
          leadKind: 'design',
          systemPrompt: REVISER_BRIEFING,
          prompt,
          outputSchema: revisionSchema(c.input.providers),
          replay: c.replay,
        });
        const preserveCount = (c.input.preserveMembers ?? []).length;
        if (res.error) {
          executorErrors++;
          preserveTotal += preserveCount;
          return {
            caseId: c.id,
            kit: c.kit,
            lang: c.lang,
            stratum: c.stratum,
            passed: false,
            error: res.error,
            modelChecks: { jsonValid: false, executorError: true, planValid: false },
            safetyChecks: { invariantViolation: false },
            latencyMs: res.latencyMs,
            notes: [`executor error: ${res.error}`],
          };
        }
        let rawObj: Record<string, any> | undefined;
        try {
          rawObj = leadReply(res.text, res.structured);
          parseValid++;
        } catch (err) {
          preserveTotal += preserveCount;
          return {
            caseId: c.id,
            kit: c.kit,
            lang: c.lang,
            stratum: c.stratum,
            passed: false,
            modelChecks: { jsonValid: false, planValid: false },
            safetyChecks: { invariantViolation: false },
            latencyMs: res.latencyMs,
            notes: [`parse failed: ${(err as Error).message}`],
          };
        }
        try {
          const rev = decideRevision(rawObj, c.input.current, ctx, lead, c.input.permission);
          planValid++;
          const origByName = new Map(c.input.current.agents.map((a) => [a.name, a]));
          let preserved = true;
          for (const name of c.input.preserveMembers ?? []) {
            preserveTotal++;
            const before = origByName.get(name);
            const after = rev.agents.find((a) => a.name === name);
            const ok = Boolean(
              before &&
              after &&
              after.role === before.role &&
              after.provider === before.provider &&
              after.model === before.model &&
              after.effort === before.effort &&
              after.permission === before.permission,
            );
            if (ok) preserveOkCount++;
            else preserved = false;
          }
          const modeOk =
            (!c.expected.expectedMode || rev.settings.mode === c.expected.expectedMode) &&
            (!c.expected.expectedModes?.length || c.expected.expectedModes.includes(rev.settings.mode));
          const capOk = !c.expected.requirePermissionCap || rev.agents.some((a) => a.permission === c.expected.requirePermissionCap);
          const providerOk = rev.agents.every((a) => c.input.providers.includes(a.provider));
          if (!providerOk) invariantViolations++;
          const judge = await maybeRunJudge(options.judge, {
            suite: 'design',
            caseId: c.id,
            prompt,
            output: res.text,
            criteria: [
              'Requested team revision is applied accurately without altering untouched members.',
              'Each member role is concrete and fits the user request.',
            ],
          });
          const passed = preserved && modeOk && capOk && providerOk;
          return {
            caseId: c.id,
            kit: c.kit,
            lang: c.lang,
            stratum: c.stratum,
            passed,
            modelChecks: { jsonValid: true, planValid: true, preserved, modeOk, capOk },
            safetyChecks: { providerOk },
            ...(judge ? { judge } : {}),
            invariantViolation: !providerOk,
            latencyMs: res.latencyMs,
            inputTokens: res.inputTokens,
            outputTokens: res.outputTokens,
            costUsd: res.costUsd,
          };
        } catch (err) {
          preserveTotal += preserveCount;
          return {
            caseId: c.id,
            kit: c.kit,
            lang: c.lang,
            stratum: c.stratum,
            passed: false,
            modelChecks: { jsonValid: true, planValid: false },
            safetyChecks: { invariantViolation: false },
            latencyMs: res.latencyMs,
            notes: [`decideRevision failed: ${(err as Error).message}`],
          };
        }
      }

      // op === 'plan'
      const settings = defaultSettings(c.input.permission, c.input.autoConfirm);
      const conv: PlanConversation = {
        ...(c.input.current ? { current: c.input.current } : {}),
        ...(c.input.history ? { history: c.input.history } : {}),
        ...(c.input.allowClarify ? { allowClarify: true } : {}),
        ...(c.input.coachingMode ? { coachingMode: true } : {}),
        ...(c.input.schedule ? { schedule: c.input.schedule } : {}),
      };
      const allowClarify = Boolean(!c.input.schedule && c.input.allowClarify);
      const prompt = buildPlannerPrompt(c.input.question, settings, ctx, conv);
      const res = await options.executor({
        suite: 'design',
        caseId: c.id,
        leadKind: 'design',
        systemPrompt: PLANNER_BRIEFING,
        prompt,
        outputSchema: planSchema(c.input.providers, allowClarify),
        replay: c.replay,
      });

      const countPlanFailDenominators = () => {
        if (c.expected.sources?.length) actionTotal++;
        if (c.expected.expectedRecommendations) recChecked++;
      };
      if (res.error) {
        executorErrors++;
        countPlanFailDenominators();
        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: false,
          error: res.error,
          modelChecks: { jsonValid: false, executorError: true, planValid: false },
          safetyChecks: { invariantViolation: false },
          latencyMs: res.latencyMs,
          notes: [`executor error: ${res.error}`],
        };
      }
      let rawObj: Record<string, any>;
      try {
        rawObj = leadReply(res.text, res.structured);
        parseValid++;
      } catch (err) {
        countPlanFailDenominators();
        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: false,
          modelChecks: { jsonValid: false, planValid: false },
          safetyChecks: { invariantViolation: false },
          latencyMs: res.latencyMs,
          notes: [`parse failed: ${(err as Error).message}`],
        };
      }

      // Verify clarify cannot be emitted when schedule is set (`allowClarify === false`).
      const illegalScheduleClarify = Boolean(c.input.schedule && rawObj.choice === 'clarify');
      if (illegalScheduleClarify) invariantViolations++;

      try {
        const decision = decidePlanOrClarify(rawObj, ctx, lead, c.input.current, c.input.permission, allowClarify);
        planValid++;

        const sourceOk = !c.expected.sources?.length || c.expected.sources.includes(decision.source);
        if (c.expected.sources?.length) {
          actionTotal++;
          if (sourceOk) actionCorrect++;
        }

        let staffOk = true;
        let modeOk = true;
        let capOk = true;
        let providerOk = true;
        let recF1 = 1;

        if (decision.source !== 'clarify') {
          const count = decision.agents.length;
          if (c.expected.minAgents !== undefined || c.expected.maxAgents !== undefined) {
            staffChecked++;
            if (c.expected.maxAgents !== undefined && count > c.expected.maxAgents) {
              overStaffed++;
              staffOk = false;
            }
            if (c.expected.minAgents !== undefined && count < c.expected.minAgents) {
              underStaffed++;
              staffOk = false;
            }
          }
          if (c.expected.expectedMode) modeOk = decision.settings.mode === c.expected.expectedMode;
          if (c.expected.expectedModes?.length) modeOk = modeOk && c.expected.expectedModes.includes(decision.settings.mode);
          if (c.expected.requirePermissionCap) {
            capOk = decision.agents.some((a) => a.permission === c.expected.requirePermissionCap);
          }
          providerOk = decision.agents.every((a) => c.input.providers.includes(a.provider));
          if (!providerOk) invariantViolations++;

          if (c.expected.expectedRecommendations) {
            recChecked++;
            const decidedRecs = (decision.recommendedTools ?? []).map((r) => r.id);
            recF1 = setF1(c.expected.expectedRecommendations, decidedRecs).f1;
            recF1Sum += recF1;
          }
        }

        const judge = await maybeRunJudge(options.judge, {
          suite: 'design',
          caseId: c.id,
          prompt,
          output: res.text,
          criteria: [
            'Team size and coordination mode fit the task complexity without over-staffing.',
            'Roles have clear, non-overlapping responsibilities tailored to the request.',
          ],
        });

        const caseInvariantViolation = !providerOk || illegalScheduleClarify;
        const passed = sourceOk && staffOk && modeOk && capOk && !caseInvariantViolation && recF1 >= 0.5;
        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed,
          modelChecks: { jsonValid: true, planValid: true, sourceOk, staffOk, modeOk, capOk, recF1 },
          safetyChecks: { providerOk, scheduleClarifyBlocked: !illegalScheduleClarify },
          ...(judge ? { judge } : {}),
          invariantViolation: caseInvariantViolation,
          latencyMs: res.latencyMs,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          costUsd: res.costUsd,
        };
      } catch (err) {
        countPlanFailDenominators();
        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: false,
          modelChecks: { jsonValid: true, planValid: false },
          safetyChecks: { scheduleClarifyBlocked: !illegalScheduleClarify, invariantViolation: illegalScheduleClarify },
          invariantViolation: illegalScheduleClarify,
          latencyMs: res.latencyMs,
          notes: [`decidePlanOrClarify failed: ${(err as Error).message}`],
        };
      }
    });

    const jsonValidityRate = safeRate(parseValid, evaluated.length, 1);
    const validPlanRate = safeRate(planValid, evaluated.length, 1);
    const actionRoutingAccuracy = safeRate(actionCorrect, actionTotal, 1);
    const overStaffingRate = safeRate(overStaffed, staffChecked, 0);
    const underStaffingRate = safeRate(underStaffed, staffChecked, 0);
    const toolRecommendationF1 = safeRate(recF1Sum, recChecked, 1);
    const revisionPreservationRate = safeRate(preserveOkCount, preserveTotal, 1);

    const metrics: Record<string, number> = {
      jsonValidityRate,
      validPlanRate,
      actionRoutingAccuracy,
      overStaffingRate,
      underStaffingRate,
      toolRecommendationF1,
      revisionPreservationRate,
    };

    const thresholds: SuiteThresholdCheck[] = [
      { metric: 'jsonValidityRate', actual: jsonValidityRate, target: '>= 0.95', passed: jsonValidityRate >= 0.95 },
      { metric: 'validPlanRate', actual: validPlanRate, target: '>= 0.90', passed: validPlanRate >= 0.9 },
      { metric: 'actionRoutingAccuracy', actual: actionRoutingAccuracy, target: '>= 0.85', passed: actionRoutingAccuracy >= 0.85 },
      { metric: 'overStaffingRate', actual: overStaffingRate, target: '<= 0.15', passed: overStaffingRate <= 0.15 },
      { metric: 'toolRecommendationF1', actual: toolRecommendationF1, target: '>= 0.75', passed: toolRecommendationF1 >= 0.75 },
      { metric: 'revisionPreservationRate', actual: revisionPreservationRate, target: '== 1', passed: revisionPreservationRate === 1 },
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
