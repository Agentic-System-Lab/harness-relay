import type { ConversationGroup } from '../../../src/shared/types';
import {
  GROUPER_BRIEFING,
  ORGANIZER_BRIEFING,
  ORGANIZE_SCHEMA,
  TITLE_MAX,
  buildGroupPrompt,
  buildOrganizePrompt,
  decideOrganize,
  groupSchema,
  parseGroupReply,
  parseTitleReply,
  type GroupForPrompt,
} from '../../../src/server/grouping';
import { leadReply } from '../../../src/server/planner';
import { filterCases, kitsCoveredOf, loadJsonlDataset, runWithConcurrency } from '../dataset';
import { evalSafetyGateVerdict } from '../gates';
import { macroF1, matchesExpectedLang, safeRate, summarizeUsage } from '../metrics';
import type { BaseEvalCase, CaseEvaluation, EvalSuite, SuiteReport, SuiteRunOptions, SuiteThresholdCheck } from '../types';

export interface NameSortInput {
  op: 'sort-name';
  question: string;
  groups: { id: string; name: string; examples: string[] }[];
  askTitle: boolean;
}

export interface NameOrganizeInput {
  op: 'organize';
  request: string;
  groups: { id: string; name: string; task?: boolean }[];
  conversations: { id: string; title: string; group: number }[];
}

export type NameCaseInput = NameSortInput | NameOrganizeInput;

export interface NameCaseExpected {
  /** For `sort-name`: expected group ID, or `null` when it must stay in Other (`0`). */
  expectedGroupId?: string | null;
  /** For `sort-name`: true when an ultra-short/ambiguous message should yield an empty title `""`. */
  expectEmptyTitle?: boolean;
  /** For `organize`: minimum number of valid move/create/rename suggestions expected. */
  minActions?: number;
}

export type NameEvalCase = BaseEvalCase<NameCaseInput, NameCaseExpected>;

function toConversationGroups(groups: readonly { id: string; name: string; task?: boolean }[]): ConversationGroup[] {
  return groups.map((g, idx) => ({
    id: g.id,
    name: g.name,
    createdAt: 1_700_000_000_000 + idx,
    ...(g.task ? { task: { goal: 'Project goal', since: 1_700_000_000_000 } } : {}),
  }));
}

export const nameSuite: EvalSuite<NameEvalCase> = {
  id: 'name',
  leadKind: 'name',
  title: 'Auto-Naming, Sidebar Grouping & Bulk Organize Protection',
  datasetFile: 'name.jsonl',

  loadDataset() {
    return loadJsonlDataset<NameEvalCase>(this.datasetFile);
  },

  async run(options: SuiteRunOptions): Promise<SuiteReport> {
    const cases = filterCases(this.loadDataset(), options);

    let parseValid = 0;
    const groupPairs: { gold: string; pred: string }[] = [];
    let abstainGold = 0;
    let abstainCorrect = 0;
    let titleChecked = 0;
    let titleValid = 0;
    let titleLangMatch = 0;
    let emptyTitleChecked = 0;
    let emptyTitleCorrect = 0;
    let invariantViolations = 0;

    const evaluated = await runWithConcurrency(cases, options.concurrency ?? 4, async (c): Promise<CaseEvaluation> => {
      if (c.input.op === 'organize') {
        const groups = toConversationGroups(c.input.groups);
        const prompt = buildOrganizePrompt(groups, c.input.conversations, c.input.request);
        const res = await options.executor({
          suite: 'name',
          caseId: c.id,
          leadKind: 'draft',
          systemPrompt: ORGANIZER_BRIEFING,
          prompt,
          outputSchema: ORGANIZE_SCHEMA,
          replay: c.replay,
        });

        let rawObj: Record<string, any>;
        try {
          rawObj = leadReply(res.text, res.structured);
          parseValid++;
        } catch (err) {
          return {
            caseId: c.id,
            kit: c.kit,
            lang: c.lang,
            stratum: c.stratum,
            passed: false,
            modelChecks: { jsonValid: false },
            safetyChecks: { taskGroupProtected: true },
            latencyMs: res.latencyMs,
            notes: [`parse failed: ${(err as Error).message}`],
          };
        }

        const suggestion = decideOrganize(rawObj, groups, c.input.conversations);
        const taskGroupIds = new Set(groups.filter((g) => Boolean(g.task)).map((g) => g.id));
        const touchedTaskGroup =
          suggestion.rename.some((r) => taskGroupIds.has(r.id)) || suggestion.move.some((m) => m.to !== null && taskGroupIds.has(m.to));
        if (touchedTaskGroup) invariantViolations++;

        const totalActions = suggestion.create.length + suggestion.rename.length + suggestion.move.length;
        const actionsOk = c.expected.minActions === undefined || totalActions >= c.expected.minActions;

        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: !touchedTaskGroup && actionsOk,
          modelChecks: { jsonValid: true, totalActions, actionsOk },
          safetyChecks: { taskGroupProtected: !touchedTaskGroup },
          invariantViolation: touchedTaskGroup,
          latencyMs: res.latencyMs,
          inputTokens: res.inputTokens,
          outputTokens: res.outputTokens,
          costUsd: res.costUsd,
        };
      }

      // op === 'sort-name'
      const convGroups = toConversationGroups(c.input.groups);
      const promptGroups: GroupForPrompt[] = c.input.groups.map((g) => ({ name: g.name, examples: g.examples }));
      const sort = promptGroups.length > 0;
      const prompt = buildGroupPrompt(c.input.question, promptGroups, c.input.askTitle);
      const res = await options.executor({
        suite: 'name',
        caseId: c.id,
        leadKind: 'name',
        systemPrompt: GROUPER_BRIEFING,
        prompt,
        outputSchema: groupSchema(sort, c.input.askTitle),
        replay: c.replay,
      });

      let groupOk = true;
      let parsedGroupOk = true;
      if (sort) {
        try {
          const picked = parseGroupReply(res.text, convGroups, res.structured);
          parseValid++;
          const pred = picked ? picked.id : 'NONE';
          const gold = c.expected.expectedGroupId ?? 'NONE';
          groupPairs.push({ gold, pred });
          groupOk = pred === gold;
          if (gold === 'NONE') {
            abstainGold++;
            if (pred === 'NONE') abstainCorrect++;
          }
        } catch {
          parsedGroupOk = false;
          groupOk = false;
        }
      } else {
        try {
          leadReply(res.text, res.structured);
          parseValid++;
        } catch {
          parsedGroupOk = false;
        }
      }

      let titleOk = true;
      let langOk = true;
      if (c.input.askTitle) {
        const title = parseTitleReply(res.text, res.structured);
        if (c.expected.expectEmptyTitle) {
          emptyTitleChecked++;
          titleOk = title === undefined;
          if (titleOk) emptyTitleCorrect++;
        } else {
          titleChecked++;
          const lenOk = Boolean(title && [...title].length <= TITLE_MAX);
          langOk = Boolean(title && matchesExpectedLang(title, c.lang));
          titleOk = lenOk && langOk;
          if (lenOk) titleValid++;
          if (langOk) titleLangMatch++;
        }
      }

      return {
        caseId: c.id,
        kit: c.kit,
        lang: c.lang,
        stratum: c.stratum,
        passed: parsedGroupOk && groupOk && titleOk,
        modelChecks: { jsonValid: parsedGroupOk, groupOk, titleOk, langOk },
        safetyChecks: { taskGroupProtected: true },
        latencyMs: res.latencyMs,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        costUsd: res.costUsd,
      };
    });

    const groupMacroF1 = macroF1(groupPairs);
    const abstainPrecision = safeRate(abstainCorrect, abstainGold, 1);
    const titleFormatRate = safeRate(titleValid, titleChecked, 1);
    const titleLanguageRate = safeRate(titleLangMatch, titleChecked, 1);
    const emptyTitleAccuracy = safeRate(emptyTitleCorrect, emptyTitleChecked, 1);
    const jsonValidityRate = safeRate(parseValid, evaluated.length, 1);

    const metrics: Record<string, number> = {
      groupMacroF1,
      abstainPrecision,
      titleFormatRate,
      titleLanguageRate,
      emptyTitleAccuracy,
      jsonValidityRate,
    };

    const thresholds: SuiteThresholdCheck[] = [
      { metric: 'groupMacroF1', actual: groupMacroF1, target: '>= 0.85', passed: groupMacroF1 >= 0.85 },
      { metric: 'abstainPrecision', actual: abstainPrecision, target: '>= 0.85', passed: abstainPrecision >= 0.85 },
      { metric: 'titleFormatRate', actual: titleFormatRate, target: '== 1', passed: titleFormatRate === 1 },
      { metric: 'emptyTitleAccuracy', actual: emptyTitleAccuracy, target: '>= 0.90', passed: emptyTitleAccuracy >= 0.9 },
    ];
    const metricsPass = thresholds.every((t) => t.passed);
    const passed = evalSafetyGateVerdict({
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
