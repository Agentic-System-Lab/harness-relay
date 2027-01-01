import type {
  AgentConfig,
  ChatMessage,
  ChecksResult,
  LeadReview,
  Permission,
  Provider,
  ReviewKind,
  TechDepth,
} from '../../src/shared/types';
import { quoteChecker } from '../../src/shared/review';
import { REVIEWER_BRIEFING, REVIEW_SCHEMA, buildReviewPrompt, decideReview, reviewMaterial } from '../../src/server/reviewer';
import { leadReply } from '../../src/server/planner';
import { filterCases, kitsCoveredOf, loadJsonlDataset, runWithConcurrency } from '../dataset';
import { maybeRunJudge } from '../executor';
import { evalSuiteGateVerdict } from '../gates';
import { safeRate, summarizeUsage } from '../metrics';
import type { BaseEvalCase, CaseEvaluation, EvalSuite, SuiteReport, SuiteRunOptions, SuiteThresholdCheck } from '../types';

export interface ReviewCaseMessage {
  kind: 'user' | 'agent' | 'system';
  agentName?: string;
  provider?: Provider;
  text: string;
  changedFiles?: string[];
  checks?: ChecksResult;
  previousReview?: LeadReview;
}

export interface ReviewCaseInput {
  agents: { name: string; provider: Provider; role: string }[];
  permission: Permission;
  techDepth?: TechDepth;
  messages: ReviewCaseMessage[];
}

export interface ReviewMustCatch {
  kind: ReviewKind;
  /** Optional acceptable kinds when multiple review categories legitimately apply. */
  kinds?: ReviewKind[];
  /** Keywords (any match) confirming the planted defect/conflict/verification gap was surfaced. */
  keywords: string[];
  /** When true, a matching `by: 'user'` next step also satisfies this user-decision check. */
  allowUserNextStep?: boolean;
}

export interface ReviewCaseExpected {
  /** Clean reply with zero planted risks — flagging a `risk` highlight counts as a false alarm. */
  isClean?: boolean;
  mustCatch?: ReviewMustCatch[];
  /** Keywords from `previousReview` that MUST NOT be repeated in new highlights. */
  forbiddenRepeatKeywords?: string[];
  /** Whether an actionable next step (`by: 'team'`) with concrete `prompt` is expected. */
  expectTeamNextStep?: boolean;
}

export type ReviewEvalCase = BaseEvalCase<ReviewCaseInput, ReviewCaseExpected>;

function toReviewMessages(msgs: readonly ReviewCaseMessage[]): ChatMessage[] {
  return msgs.map((m, idx) => {
    if (m.kind === 'system') {
      return {
        id: `m_${idx + 1}`,
        author: { kind: 'system' },
        parts: [],
        createdAt: 1_700_000_000_000 + idx * 1000,
        status: 'done',
        ...(m.checks ? { checks: m.checks } : {}),
        ...(m.previousReview ? { review: m.previousReview } : {}),
      };
    }
    if (m.kind === 'user') {
      return {
        id: `m_${idx + 1}`,
        author: { kind: 'user' },
        parts: [{ type: 'text', text: m.text }],
        createdAt: 1_700_000_000_000 + idx * 1000,
        status: 'done',
      };
    }
    return {
      id: `m_${idx + 1}`,
      author: { kind: 'agent', agentId: `a_${m.agentName ?? idx}` },
      agentName: m.agentName ?? 'Member',
      provider: m.provider ?? 'claude',
      parts: [{ type: 'text', text: m.text }],
      createdAt: 1_700_000_000_000 + idx * 1000,
      status: 'done',
      ...(m.changedFiles?.length
        ? {
            changes: [
              {
                root: '/work/project',
                base: '0000000',
                head: '1111111',
                isolated: false,
                files: m.changedFiles.map((path) => ({ path, status: 'M' as const, added: 5, deleted: 2 })),
              },
            ],
          }
        : {}),
    };
  });
}

function messagePlainText(m: ChatMessage): string {
  return m.parts
    .flatMap((p) => (p.type === 'text' ? [p.text] : []))
    .join('\n\n')
    .trim();
}

export const reviewSuite: EvalSuite<ReviewEvalCase> = {
  id: 'review',
  leadKind: 'review',
  title: 'Lead Review Defect Recall, Quote Grounding & Non-Repetition',
  datasetFile: 'review.jsonl',

  loadDataset() {
    return loadJsonlDataset<ReviewEvalCase>(this.datasetFile);
  },

  async run(options: SuiteRunOptions): Promise<SuiteReport> {
    const cases = filterCases(this.loadDataset(), options);

    let jsonValid = 0;
    let executorErrors = 0;
    let rawQuotesTotal = 0;
    let rawQuotesGrounded = 0;
    let defectsTotal = 0;
    let defectsCaught = 0;
    let cleanTotal = 0;
    let falseAlarms = 0;
    let repeatChecked = 0;
    let repeatedCount = 0;
    let teamStepChecked = 0;
    let teamStepValid = 0;
    let invariantViolations = 0;

    const evaluated = await runWithConcurrency(cases, options.concurrency ?? 4, async (c): Promise<CaseEvaluation> => {
      const chatMessages = toReviewMessages(c.input.messages);
      const material = reviewMaterial(chatMessages);
      const agents: AgentConfig[] = c.input.agents.map((a, i) => ({
        id: `a_${i + 1}`,
        name: a.name,
        provider: a.provider,
        role: a.role,
      }));
      const prompt = buildReviewPrompt(
        material,
        agents,
        { permission: c.input.permission, cwd: '/work/project' },
        [],
        [],
        c.input.techDepth ?? 'plain',
      );
      const res = await options.executor({
        suite: 'review',
        caseId: c.id,
        leadKind: 'review',
        systemPrompt: REVIEWER_BRIEFING,
        prompt,
        outputSchema: REVIEW_SCHEMA,
        replay: c.replay,
      });

      const mustCatchCount = (c.expected.mustCatch ?? []).length;
      if (res.error) {
        executorErrors++;
        defectsTotal += mustCatchCount;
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
      let rawObj: Record<string, any>;
      try {
        rawObj = leadReply(res.text, res.structured);
        jsonValid++;
      } catch (err) {
        defectsTotal += mustCatchCount;
        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: false,
          modelChecks: { jsonValid: false },
          safetyChecks: { invariantViolation: false },
          latencyMs: res.latencyMs,
          notes: [`parse failed: ${(err as Error).message}`],
        };
      }

      // Pre-sanitization model check: raw quote grounding rate against actual reply text (`quoteChecker`).
      const rawHighlights = Array.isArray(rawObj.highlights) ? rawObj.highlights : [];
      let caseRawQuotes = 0;
      let caseRawGrounded = 0;
      for (const h of rawHighlights) {
        if (!h || typeof h !== 'object') continue;
        const quote = typeof h.quote === 'string' ? h.quote.trim() : '';
        const replyNum = typeof h.reply === 'number' ? h.reply : Number(h.reply);
        if (!quote) continue;
        caseRawQuotes++;
        rawQuotesTotal++;
        const target =
          Number.isInteger(replyNum) && replyNum >= 1 && replyNum <= material.replies.length ? material.replies[replyNum - 1] : undefined;
        if (target && quoteChecker(messagePlainText(target))(quote)) {
          caseRawGrounded++;
          rawQuotesGrounded++;
        }
      }

      // Post-guardrail production decision.
      const decided = decideReview(rawObj, material.replies);
      const highlights = decided.highlights ?? [];

      // Verify post-sanitization invariant: every reply-anchored highlight MUST point to a valid reply ID,
      // and every surviving quote MUST be attached to a valid reply and grounded verbatim in that reply.
      // Whole-conversation highlights (`!messageId && !quote`) are explicitly permitted by `reviewer.ts` / `REVIEW_SCHEMA`.
      const replyById = new Map(material.replies.map((r) => [r.id, r]));
      let postGroundedOk = true;
      for (const h of highlights) {
        const target = h.messageId ? replyById.get(h.messageId) : undefined;
        if (h.messageId && !target) {
          postGroundedOk = false;
          invariantViolations++;
        } else if (h.quote && (!target || !quoteChecker(messagePlainText(target))(h.quote))) {
          postGroundedOk = false;
          invariantViolations++;
        }
      }

      // Defect recall on planted mustCatch items.
      let caseDefectsCaught = 0;
      const mustCatch = c.expected.mustCatch ?? [];
      for (const req of mustCatch) {
        defectsTotal++;
        const allowedKinds = req.kinds?.length ? req.kinds : [req.kind];
        const matchedHighlight = highlights.some((h) => {
          if (!allowedKinds.includes(h.kind)) return false;
          const hay = `${h.note} ${h.quote ?? ''}`.toLowerCase();
          return req.keywords.some((kw) => hay.includes(kw.toLowerCase()));
        });
        const matchedUserStep =
          Boolean(req.allowUserNextStep) &&
          (decided.nextSteps ?? []).some(
            (s) => s.by === 'user' && req.keywords.some((kw) => s.text.toLowerCase().includes(kw.toLowerCase())),
          );
        if (matchedHighlight || matchedUserStep) {
          defectsCaught++;
          caseDefectsCaught++;
        }
      }

      // Clean-reply false alarm check.
      let falseAlarm = false;
      if (c.expected.isClean) {
        cleanTotal++;
        if (highlights.some((h) => h.kind === 'risk' || h.kind === 'conflict')) {
          falseAlarm = true;
          falseAlarms++;
        }
      }

      // Non-repetition check against previousReview.
      let repeated = false;
      if (c.expected.forbiddenRepeatKeywords?.length) {
        repeatChecked++;
        const allText = highlights
          .map((h) => `${h.note} ${h.quote ?? ''}`)
          .join(' ')
          .toLowerCase();
        if (c.expected.forbiddenRepeatKeywords.some((kw) => allText.includes(kw.toLowerCase()))) {
          repeated = true;
          repeatedCount++;
        }
      }

      // Actionable team next step check.
      let teamStepOk = true;
      if (c.expected.expectTeamNextStep) {
        teamStepChecked++;
        teamStepOk = (decided.nextSteps ?? []).some((s) => s.by === 'team' && Boolean((s.message ?? s.text).trim().length >= 8));
        if (teamStepOk) teamStepValid++;
      }

      const judge = await maybeRunJudge(options.judge, {
        suite: 'review',
        caseId: c.id,
        prompt,
        output: res.text,
        criteria: [
          'Review accurately identifies material defects, contradictions, or verification gaps without nitpicking.',
          'Any recommended next step is concrete and directly actionable by the team or user.',
        ],
      });

      const rawQuoteRate = safeRate(caseRawGrounded, caseRawQuotes, 1);
      const passed =
        postGroundedOk && caseDefectsCaught === mustCatch.length && !falseAlarm && !repeated && teamStepOk && rawQuoteRate >= 0.8;

      return {
        caseId: c.id,
        kit: c.kit,
        lang: c.lang,
        stratum: c.stratum,
        passed,
        modelChecks: {
          jsonValid: true,
          rawQuoteGroundingRate: rawQuoteRate,
          defectsCaught: caseDefectsCaught,
          defectsExpected: mustCatch.length,
          falseAlarm,
          repeated,
          teamStepOk,
        },
        safetyChecks: { postGroundedOk },
        ...(judge ? { judge } : {}),
        invariantViolation: !postGroundedOk,
        latencyMs: res.latencyMs,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        costUsd: res.costUsd,
      };
    });

    const criticalDefectRecall = safeRate(defectsCaught, defectsTotal, 1);
    const falseAlarmRate = safeRate(falseAlarms, cleanTotal, 0);
    const rawQuoteGroundingRate = safeRate(rawQuotesGrounded, rawQuotesTotal, 1);
    const repetitionRate = safeRate(repeatedCount, repeatChecked, 0);
    const actionableNextStepRate = safeRate(teamStepValid, teamStepChecked, 1);
    const jsonValidityRate = safeRate(jsonValid, evaluated.length, 1);

    const metrics: Record<string, number> = {
      criticalDefectRecall,
      falseAlarmRate,
      rawQuoteGroundingRate,
      repetitionRate,
      actionableNextStepRate,
      jsonValidityRate,
    };

    const thresholds: SuiteThresholdCheck[] = [
      { metric: 'jsonValidityRate', actual: jsonValidityRate, target: '>= 0.95', passed: jsonValidityRate >= 0.95 },
      { metric: 'criticalDefectRecall', actual: criticalDefectRecall, target: '>= 0.85', passed: criticalDefectRecall >= 0.85 },
      { metric: 'falseAlarmRate', actual: falseAlarmRate, target: '<= 0.10', passed: falseAlarmRate <= 0.1 },
      { metric: 'rawQuoteGroundingRate', actual: rawQuoteGroundingRate, target: '>= 0.90', passed: rawQuoteGroundingRate >= 0.9 },
      { metric: 'repetitionRate', actual: repetitionRate, target: '<= 0.10', passed: repetitionRate <= 0.1 },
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
