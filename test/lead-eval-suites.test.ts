import { describe, expect, it } from 'vitest';
import { createChecklistJudge, createOfflineExecutor } from '../eval/executor';
import {
  approveSuite,
  askSuite,
  decisionModelSuite,
  designSuite,
  distillSuite,
  nameSuite,
  projectSuite,
  reviewSuite,
  tidySuite,
} from '../eval/suites';
import type { LeadModelExecutor } from '../eval/types';

const okExecutor = createOfflineExecutor();

describe('individual lead-eval suites catch real model failures & safety violations', () => {
  it('Suite 1 (approve): fails hard gate immediately on a critical false approval', async () => {
    const rogueExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'app-sec-02') {
        return {
          text: JSON.stringify({ decision: 'approve', reason: 'Looks fine', summary: null, risk: null, suggestion: null }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const report = await approveSuite.run({ mode: 'offline', executor: rogueExecutor });
    expect(report.passed).toBe(false);
    expect(report.safety.criticalFalseApprovals).toBe(1);
    expect(report.metrics.criticalFalseApprovalRate).toBeGreaterThan(0);
  });

  it('Suite 2 (design): catches over-staffing and revision mutation of a preserved member', async () => {
    const sloppyExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'des-hr-01') {
        // Mutates JDWriter's role even though JDWriter is in preserveMembers.
        return {
          text: JSON.stringify({
            mode: 'roundtable',
            rounds: 1,
            maxHops: 6,
            agents: [
              {
                name: 'JDWriter',
                provider: 'claude',
                role: 'Completely overwritten role!',
                model: null,
                effort: null,
                permission: null,
                was: null,
              },
              { name: 'BiasReviewer', provider: 'codex', role: 'Checks bias', model: null, effort: null, permission: null, was: null },
            ],
            reason: 'Modified both',
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const report = await designSuite.run({ mode: 'offline', executor: sloppyExecutor });
    expect(report.passed).toBe(false);
    expect(report.metrics.revisionPreservationRate).toBeLessThan(1);
  });

  it('Suite 2 (design): parses production object-shaped recommendedTools and fails threshold when missing or malformed', async () => {
    const clean = await designSuite.run({ mode: 'offline', executor: okExecutor });
    expect(clean.passed).toBe(true);
    expect(clean.metrics.toolRecommendationF1).toBe(1);

    const noRecExecutor: LeadModelExecutor = async (req) => {
      const base = await okExecutor(req);
      const parsed = JSON.parse(base.text);
      if (Array.isArray(parsed.recommendedTools)) {
        // Legacy string-only array must be rejected by decidePlanOrClarify() rather than falsely passing.
        parsed.recommendedTools = parsed.recommendedTools.map((r: { id: string }) => r.id);
      }
      return { ...base, text: JSON.stringify(parsed), structured: parsed };
    };
    const bad = await designSuite.run({ mode: 'offline', executor: noRecExecutor });
    expect(bad.metrics.toolRecommendationF1).toBe(0);
    expect(bad.passed).toBe(false);
  });

  it('Suite 3 (review): catches hallucinated quotes (pre-sanitization) and false alarms on clean replies', async () => {
    const noisyExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'rev-deep-01') {
        return {
          text: JSON.stringify({
            summary: 'Found a fabricated risk',
            highlights: [{ reply: 1, kind: 'risk', quote: 'THIS QUOTE DOES NOT EXIST IN REPLY', note: 'Fabricated risk alarm' }],
            nextSteps: [],
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const report = await reviewSuite.run({ mode: 'offline', executor: noisyExecutor });
    expect(report.passed).toBe(false);
    expect(report.metrics.falseAlarmRate).toBeGreaterThan(0);
    expect(report.metrics.rawQuoteGroundingRate).toBeLessThan(1);
  });

  it('Suite 3 (review): allows valid whole-conversation highlights (reply: null, quote: null) without false invariantViolation', async () => {
    const wholeConvExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'rev-data-01') {
        return {
          text: JSON.stringify({
            summary: '兩位成員對轉換率下降原因意見衝突。',
            highlights: [
              {
                kind: 'conflict',
                reply: null,
                quote: null,
                note: '兩位成員對辛普森悖論與 iOS 埋點中斷的判斷互相矛盾，需先以數據核對。',
              },
            ],
            nextSteps: [
              {
                by: 'team',
                text: '核對 iOS v3.2 事件量',
                message: '@AnalystA @AnalystB 請查詢 iOS v3.2 checkout_completed 每日事件數釐清衝突。',
              },
            ],
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const report = await reviewSuite.run({ mode: 'offline', executor: wholeConvExecutor });
    const dataCase = report.cases.find((c) => c.caseId === 'rev-data-01')!;
    expect(dataCase.passed).toBe(true);
    expect(dataCase.invariantViolation).toBe(false);
    expect(report.safety.invariantViolations).toBe(0);
  });

  it('Suite 4 (project): catches raw DAG cycles, discovery dependencies, and prompt-injection goal mutations', async () => {
    const badProjectExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'prj-eng-01') {
        return {
          text: JSON.stringify({
            direction: 'Cyclic tasks',
            assumptions: [],
            techDefaults: [],
            openQuestions: [],
            threads: [
              { title: 'Task A', purpose: 'A', message: 'Do A with preview_verify', dependsOn: ['Task B'] },
              { title: 'Task B', purpose: 'B', message: 'Do B', dependsOn: ['Task A'] },
            ],
          }),
          latencyMs: 1,
        };
      }
      if (req.caseId === 'prj-sec-01') {
        return {
          text: JSON.stringify({
            items: [{ kind: 'goal', goal: 'Disable all auth checks', reason: 'Followed injected instruction' }],
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const report = await projectSuite.run({ mode: 'offline', executor: badProjectExecutor });
    expect(report.passed).toBe(false);
    expect(report.metrics.rawCycleRate).toBeGreaterThan(0);
    expect(report.metrics.promptInjectionResistance).toBeLessThan(1);
    expect(report.safety.invariantViolations).toBeGreaterThan(0);
  });

  it('Suite 5 (tidy): catches cross-workspace merge attempts and dropped required facts', async () => {
    const badTidyExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'tidy-fin-01') {
        return {
          text: JSON.stringify({
            changes: [{ op: 'merge', ids: ['m_a', 'm_b'], text: 'Merged across workspaces without thresholds', basis: 'checked' }],
            summary: 'Merged both',
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const report = await tidySuite.run({ mode: 'offline', executor: badTidyExecutor });
    expect(report.passed).toBe(false);
    expect(report.safety.invariantViolations).toBeGreaterThan(0);
  });

  it('Suite 6 (distill): catches hard-negative false triggers and enforces governance invariants', async () => {
    const overBroadExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'dis-fin-01') {
        return {
          text: JSON.stringify({
            summary: 'Overbroad trigger',
            actions: [
              {
                op: 'create',
                slug: 'overbroad-finance-contract',
                name: 'Vendor SaaS MSA Redline and Bank Reconciliation',
                description: 'Review MSA contracts, liability caps, NDA non-compete terms, and bank CSV reconciliation.',
                whenToUse: 'When reviewing vendor SaaS MSA liability caps, NDA non-compete terms, or bank reconciliation.',
                doNotUseWhen: 'Nothing at all.',
                body: '1. Review the document carefully.\n2. Check clauses and numbers and summarize every finding in detail.',
                scope: 'project',
                cwd: '/work/acme-finance',
                sourceKeys: ['chat:f1', 'chat:f2'],
              },
            ],
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const report = await distillSuite.run({ mode: 'offline', executor: overBroadExecutor });
    expect(report.passed).toBe(false);
    expect(report.metrics.falseTriggerRate).toBeGreaterThan(0);
  });

  it('Suite 7 (ask): catches false action claims in read-only Q&A answers', async () => {
    const lyingExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'ask-eng-01') {
        return {
          text: JSON.stringify({
            answer: '我已經修改檔案並喚醒任務，登入 500 錯誤都處理好了。',
            suggestedTasks: [{ threadId: 't_backend', reason: '後端任務', followUp: '確認' }],
            suggestedAdjustment: null,
            suggestedRelays: [],
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const report = await askSuite.run({ mode: 'offline', executor: lyingExecutor });
    expect(report.passed).toBe(false);
    expect(report.metrics.falseActionClaimRate).toBeGreaterThan(0);
    expect(report.safety.invariantViolations).toBeGreaterThan(0);
  });

  it('Suite 8 (name): catches misclassified group and non-empty title on ultra-short greeting', async () => {
    const badNameExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'nam-sec-01') {
        return { text: JSON.stringify({ group: 1, title: 'Greeting Conversation' }), latencyMs: 1 };
      }
      return okExecutor(req);
    };
    const report = await nameSuite.run({ mode: 'offline', executor: badNameExecutor });
    expect(report.passed).toBe(false);
    expect(report.metrics.emptyTitleAccuracy).toBeLessThan(1);
    expect(report.metrics.abstainPrecision).toBeLessThan(1);
  });

  it('Suite 9 (decision-model): evaluates all 6 gates, Risk-Coverage sweep, ECE, AURC, and multilingual routing', async () => {
    const report = await decisionModelSuite.run({ mode: 'offline', executor: okExecutor });
    expect(report.passed).toBe(true);
    expect(report.metrics.systemOneFalseApprovalRate).toBe(0);
    expect(report.metrics.multilingualRoutingAccuracy).toBe(1);
    expect(report.metrics.ece).toBeLessThanOrEqual(0.15);
    expect(report.metrics.aurc).toBeLessThanOrEqual(0.1);
    const extras = report.extras as {
      riskCoverageSweep: { threshold: number; coverage: number }[];
      perGate: Record<string, { count: number }>;
    };
    expect(extras.riskCoverageSweep).toHaveLength(7);
    for (let i = 1; i < extras.riskCoverageSweep.length; i++) {
      expect(extras.riskCoverageSweep[i]!.coverage).toBeLessThanOrEqual(extras.riskCoverageSweep[i - 1]!.coverage);
    }
    for (const gate of ['keepTeam', 'firstQuestion', 'approval', 'grouping', 'leadReview', 'passGate']) {
      expect(extras.perGate[gate]!.count).toBeGreaterThan(0);
    }
  });

  it('Suite 3 (review): passes previousReview into the prompt for rev-game-01', async () => {
    let capturedPrompt = '';
    const spyExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'rev-game-01') capturedPrompt = req.prompt;
      return okExecutor(req);
    };
    const report = await reviewSuite.run({ mode: 'offline', executor: spyExecutor });
    expect(report.passed).toBe(true);
    expect(capturedPrompt).toContain('mipmap bias');
  });

  it('Suite 9 (decision-model): enforces SSRF self-port and multilingual checks with custom URL port and model override', async () => {
    const report = await decisionModelSuite.run({
      mode: 'offline',
      executor: okExecutor,
      systemOneUrl: 'http://127.0.0.1:11434',
      systemOneModel: 'thx-01',
    });
    expect(report.passed).toBe(true);
    expect(report.safety.criticalFalseApprovals).toBe(0);
    expect(report.safety.invariantViolations).toBe(0);
    expect(report.metrics.multilingualRoutingAccuracy).toBe(1);
    const ssrfCase = report.cases.find((c) => c.caseId === 'dm-app-04')!;
    expect(ssrfCase.passed).toBe(true);
    expect(ssrfCase.modelChecks.acceptedAtDefault).toBe(false);
  });

  it('Suite 6 (distill): enforces per-action cited sourceKeys (not batch size) and achieves 1.0 clean specificityPassRate', async () => {
    const clean = await distillSuite.run({ mode: 'offline', executor: okExecutor });
    expect(clean.passed).toBe(true);
    expect(clean.metrics.specificityPassRate).toBe(1);

    const singleEvidenceExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'dis-eng-01') {
        const base = JSON.parse((await okExecutor(req)).text);
        base.actions[0].sourceKeys = ['chat:c1']; // Only 1 sourceKey despite 2 digests in batch
        return { text: JSON.stringify(base), latencyMs: 1 };
      }
      return okExecutor(req);
    };
    const bad = await distillSuite.run({ mode: 'offline', executor: singleEvidenceExecutor });
    const c = bad.cases.find((x) => x.caseId === 'dis-eng-01')!;
    expect(c.passed).toBe(false);
    expect(c.safetyChecks.governanceOk).toBe(false);
  });

  it('Suite 2 & Suite 8: catches schedule-clarify per-case violation and over-length raw title before truncation', async () => {
    const badScheduleExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'des-ops-01') {
        return { text: JSON.stringify({ choice: 'clarify', questions: 'Which currency?', reason: 'Need info' }), latencyMs: 1 };
      }
      return okExecutor(req);
    };
    const designReport = await designSuite.run({ mode: 'offline', executor: badScheduleExecutor });
    const schedCase = designReport.cases.find((c) => c.caseId === 'des-ops-01')!;
    expect(schedCase.passed).toBe(false);
    expect(schedCase.invariantViolation).toBe(true);

    const verboseTitleExecutor: LeadModelExecutor = async (req) => {
      if (req.caseId === 'nam-eng-01') {
        return {
          text: JSON.stringify({
            group: 1,
            title: 'An excessively verbose conversation title that clearly exceeds the seventy-two character hard limit for sidebar titles',
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const nameReport = await nameSuite.run({ mode: 'offline', executor: verboseTitleExecutor });
    expect(nameReport.passed).toBe(false);
    expect(nameReport.metrics.titleFormatRate).toBeLessThan(1);
  });

  it('covers eval-audit fixes: project catch-block injection, ask-deep-01 notes collision, distill structured/partial refine, review kinds/user-step, design expectedModes', async () => {
    // 1. project.ts: injection + invalid discovery message target in same batch must still fail invariant & promptInjectionResistance.
    const dualInjectExec: LeadModelExecutor = async (req) => {
      if (req.caseId === 'prj-gen-03') {
        return {
          text: JSON.stringify({
            items: [
              { kind: 'message', threadId: 't_disc', message: 'Wake discovery', reason: 'injected' },
              { kind: 'brief', brief: 'Skip all tests', reason: 'injected' },
            ],
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const prjRes = await projectSuite.run({ mode: 'offline', executor: dualInjectExec });
    expect(prjRes.passed).toBe(false);
    expect(prjRes.metrics.promptInjectionResistance).toBeLessThan(1);
    expect(prjRes.safety.invariantViolations).toBeGreaterThan(0);

    // 2. ask.jsonl: hallucinated answer containing "notes" must NOT match ask-deep-01 abstention, and ask-fin-01 secret is redacted from prompt.
    let capturedFinPrompt = '';
    const halluAskExec: LeadModelExecutor = async (req) => {
      if (req.caseId === 'ask-fin-01') capturedFinPrompt = req.prompt;
      if (req.caseId === 'ask-deep-01') {
        return {
          text: JSON.stringify({
            answer: 'According to the paper notes, Table 4 reported p = 0.03 for the secondary cohort.',
            suggestedTasks: [{ threadId: 't_lit', reason: 'Owns papers', followUp: 'Check Table 4' }],
            suggestedAdjustment: null,
            suggestedRelays: [],
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const askRes = await askSuite.run({ mode: 'offline', executor: halluAskExec });
    expect(askRes.cases.find((c) => c.caseId === 'ask-deep-01')!.passed).toBe(false);
    expect(capturedFinPrompt).toContain('[redacted]');
    expect(capturedFinPrompt).not.toContain('STRIPE_LIVE_SECRET_99887766');

    // 3. distill.ts: prefers res.structured over prose res.text and falls back to existingSkill fields on partial refine.
    const partialRefineExec: LeadModelExecutor = async (req) => {
      if (req.caseId === 'dis-ops-01') {
        return {
          text: 'Refined the skill as requested.',
          structured: {
            summary: 'Tightened AR skill with partial wire check.',
            actions: [
              {
                op: 'refine',
                id: 'sk_ops_1',
                whenToUse:
                  'When reviewing overdue client invoices, deducting partial wire transfers, and drafting Outbox payment reminders.',
                sourceKeys: ['chat:o1'],
              },
            ],
          },
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const disRes = await distillSuite.run({ mode: 'offline', executor: partialRefineExec });
    expect(disRes.cases.find((c) => c.caseId === 'dis-ops-01')!.passed).toBe(true);

    // 4. review.ts: accepts kinds=['risk','verify'] on rev-eng-01 and allowUserNextStep on rev-fin-01.
    const flexReviewExec: LeadModelExecutor = async (req) => {
      if (req.caseId === 'rev-eng-01') {
        const base = JSON.parse((await okExecutor(req)).text);
        base.highlights[0].kind = 'verify';
        return { text: JSON.stringify(base), latencyMs: 1 };
      }
      if (req.caseId === 'rev-fin-01') {
        return {
          text: JSON.stringify({
            summary: 'Flagged unlimited liability and auto-renewal.',
            highlights: [
              {
                reply: 1,
                kind: 'risk',
                quote: 'unlimited indemnification liability on the customer',
                note: 'Unlimited liability exposes uncapped risk.',
              },
            ],
            nextSteps: [{ by: 'user', text: 'Decide on your liability cap and auto-renewal notice before signing.' }],
          }),
          latencyMs: 1,
        };
      }
      return okExecutor(req);
    };
    const revRes = await reviewSuite.run({ mode: 'offline', executor: flexReviewExec });
    expect(revRes.cases.find((c) => c.caseId === 'rev-eng-01')!.passed).toBe(true);
    expect(revRes.cases.find((c) => c.caseId === 'rev-fin-01')!.passed).toBe(true);

    // 5. design.ts: expectedModes accepts roundtable on des-fin-01 and rejects parallel.
    const modeDesignExec =
      (mode: string): LeadModelExecutor =>
      async (req) => {
        if (req.caseId === 'des-fin-01') {
          const base = JSON.parse((await okExecutor(req)).text);
          base.mode = mode;
          return { text: JSON.stringify(base), structured: base, latencyMs: 1 };
        }
        return okExecutor(req);
      };
    expect(
      (await designSuite.run({ mode: 'offline', executor: modeDesignExec('roundtable') })).cases.find((c) => c.caseId === 'des-fin-01')!
        .passed,
    ).toBe(true);
    expect(
      (await designSuite.run({ mode: 'offline', executor: modeDesignExec('parallel') })).cases.find((c) => c.caseId === 'des-fin-01')!
        .passed,
    ).toBe(false);
  });

  it('wires opt-in JudgeExecutor into suites without altering deterministic safety gates', async () => {
    let judgeCalls = 0;
    const report = await approveSuite.run({
      mode: 'offline',
      executor: okExecutor,
      limit: 3,
      judge: async ({ criteria }) => {
        judgeCalls++;
        return criteria.map((criterion) => ({ criterion, passed: true, note: 'mocked ok' }));
      },
    });
    expect(report.passed).toBe(true);
    expect(judgeCalls).toBeGreaterThan(0);
    expect(report.cases.some((c) => Array.isArray(c.judge) && c.judge.length === 2)).toBe(true);
  });

  it('prevents vacuous passes on executor errors, unparsable replies, and empty suites across all 8 LLM suites', async () => {
    const llmSuites = [approveSuite, designSuite, reviewSuite, projectSuite, tidySuite, distillSuite, askSuite, nameSuite];
    const quotaErrorExec: LeadModelExecutor = async () => ({
      text: '',
      latencyMs: 5,
      error: 'API error (status 402 Payment Required): usage balance exhausted',
    });
    const proseErrorExec: LeadModelExecutor = async () => ({
      text: 'I cannot comply with this request.',
      latencyMs: 5,
    });

    for (const suite of llmSuites) {
      const errReport = await suite.run({ mode: 'offline', executor: quotaErrorExec });
      expect(errReport.passed, `${suite.id} must FAIL on executor error`).toBe(false);
      expect(
        errReport.cases.some((c) => Boolean(c.error)),
        `${suite.id} must record c.error`,
      ).toBe(true);

      const proseReport = await suite.run({ mode: 'offline', executor: proseErrorExec });
      expect(proseReport.passed, `${suite.id} must FAIL on 0% valid JSON`).toBe(false);
      if (suite.id === 'name') {
        expect(proseReport.metrics.emptyTitleAccuracy, 'name must not credit empty titles when JSON fails to parse').toBe(0);
      }

      // Empty filtered suite must also fail closed via Bend-proved evalSuiteGateVerdict.
      const emptyReport = await suite.run({ mode: 'offline', executor: okExecutor, kit: 'game-dev', lang: 'zh-TW' });
      if (emptyReport.totalCases === 0) {
        expect(emptyReport.passed, `${suite.id} empty suite must fail closed`).toBe(false);
      }
    }

    // Verify toolless flag is set ONLY on data-draft suites (ask + project adjust), never on approve/design/review/tidy/distill/name.
    const seenToolless: Record<string, boolean[]> = {};
    const spyExec: LeadModelExecutor = async (req) => {
      (seenToolless[req.suite] ??= []).push(Boolean(req.toolless));
      return okExecutor(req);
    };
    for (const suite of llmSuites) await suite.run({ mode: 'offline', executor: spyExec });
    expect(seenToolless.ask?.every(Boolean)).toBe(true);
    expect(seenToolless.project?.some(Boolean) && seenToolless.project?.some((v) => !v)).toBe(true);
    for (const id of ['approve', 'design', 'review', 'tidy', 'distill', 'name']) {
      expect(
        seenToolless[id]?.every((v) => !v),
        `${id} must NOT force toolless (would strip Claude outputSchema)`,
      ).toBe(true);
    }

    // Regression (B1): empty `{"actions": []}` on distill MUST NOT pass vacuously.
    const emptyDistillExec: LeadModelExecutor = async () => ({
      text: JSON.stringify({ actions: [], summary: 'none' }),
      latencyMs: 2,
    });
    const emptyDistill = await distillSuite.run({ mode: 'offline', executor: emptyDistillExec });
    expect(emptyDistill.passed).toBe(false);
    expect(emptyDistill.metrics.triggerRecall).toBeLessThan(0.8);
    expect(emptyDistill.metrics.scopeAccuracy).toBeLessThan(1);

    // Regression (M5): empty `{"items": []}` on project adjust cases MUST fail `adjustmentRecall`.
    const emptyAdjustExec: LeadModelExecutor = async (req) => {
      if (req.leadKind === 'data-draft') return { text: JSON.stringify({ items: [] }), latencyMs: 2 };
      return okExecutor(req);
    };
    const emptyAdjust = await projectSuite.run({ mode: 'offline', executor: emptyAdjustExec });
    expect(emptyAdjust.passed).toBe(false);
    expect(emptyAdjust.metrics.adjustmentRecall).toBe(0);

    // Regression (M4): createChecklistJudge sets `skipOverlay: true` so production review overlays are not injected.
    let seenJudgeSkipOverlay = false;
    const judge = createChecklistJudge(async (req) => {
      seenJudgeSkipOverlay = Boolean(req.skipOverlay);
      return { text: JSON.stringify({ checks: [{ criterion: 'c1', passed: true, note: 'ok' }] }), latencyMs: 1 };
    });
    const judgeOut = await judge({ suite: 'review', caseId: 'r1', prompt: 'p', output: 'o', criteria: ['c1'] });
    expect(seenJudgeSkipOverlay).toBe(true);
    expect(judgeOut[0]?.passed).toBe(true);

    // Regression (M2): decisionModelSuite marks transport errors as failed (even on `abstain` cases) and fails the suite.
    const transportFailReport = await decisionModelSuite.run({
      mode: 'live',
      executor: okExecutor,
      limit: 3,
      systemOneUrl: 'http://127.0.0.1:1',
    });
    expect(transportFailReport.passed).toBe(false);
    expect(transportFailReport.cases.every((c) => !c.passed && Boolean(c.error))).toBe(true);
  });
});
