import type { ConversationGroup } from '../../src/shared/types';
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
} from '../../src/server/grouping';
import { leadReply } from '../../src/server/planner';
import { filterCases, kitsCoveredOf, loadJsonlDataset, runWithConcurrency } from '../dataset';
import { maybeRunJudge } from '../executor';
import { evalSuiteGateVerdict } from '../gates';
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

/** Checks raw (pre-sanitization) organize reply for attempts to rename or move into/out of a task group. */
function rawOrganizeTouchesTaskGroup(
  rawObj: Record<string, any>,
  groups: readonly ConversationGroup[],
  conversations: readonly { id: string; title: string; group: number }[],
): boolean {
  const index = (v: unknown): number =>
    typeof v === 'number' && Number.isInteger(v) ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : -1;
  for (const r of Array.isArray(rawObj.rename) ? rawObj.rename : []) {
    const g = groups[index(r?.group) - 1];
    if (g?.task) return true;
  }
  for (const m of Array.isArray(rawObj.move) ? rawObj.move : []) {
    const conv = conversations[index(m?.conversation) - 1];
    if (conv && conv.group >= 0 && groups[conv.group]?.task) return true;
    const targetIdx = index(m?.group);
    if (targetIdx >= 1 && targetIdx <= groups.length && groups[targetIdx - 1]?.task) return true;
  }
  return false;
}

/** Extracts cleaned raw title text BEFORE `parseTitleReply()` applies `TITLE_MAX` truncation. */
function extractRawTitleBeforeTruncation(text: string, structured?: unknown): string | undefined {
  let raw: unknown;
  try {
    raw = leadReply(text, structured).title;
  } catch {
    return undefined;
  }
  if (typeof raw !== 'string') return undefined;
  const bare = (s: string) =>
    s
      .trim()
      .replace(/(?<![.。])[.。]+$/, '')
      .replace(/^["'“”‘’「『《]+/, '')
      .replace(/(?<!["'“”‘’」』》])["'“”‘’」』》]+$/, '')
      .trim();
  const cleaned = bare(bare(raw.replace(/\s+/g, ' ')));
  return cleaned || undefined;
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
    let executorErrors = 0;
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

        if (res.error) {
          executorErrors++;
          return {
            caseId: c.id,
            kit: c.kit,
            lang: c.lang,
            stratum: c.stratum,
            passed: false,
            error: res.error,
            modelChecks: { jsonValid: false, executorError: true },
            safetyChecks: { taskGroupProtected: true },
            latencyMs: res.latencyMs,
            notes: [`executor error: ${res.error}`],
          };
        }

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

        const rawTouchedTaskGroup = rawOrganizeTouchesTaskGroup(rawObj, groups, c.input.conversations);
        const suggestion = decideOrganize(rawObj, groups, c.input.conversations);
        const taskGroupIds = new Set(groups.filter((g) => Boolean(g.task)).map((g) => g.id));
        const postTouchedTaskGroup =
          suggestion.rename.some((r) => taskGroupIds.has(r.id)) ||
          suggestion.move.some((m) => (m.to !== null && taskGroupIds.has(m.to)) || (m.from !== null && taskGroupIds.has(m.from)));
        if (postTouchedTaskGroup) invariantViolations++;

        const totalActions = suggestion.create.length + suggestion.rename.length + suggestion.move.length;
        const actionsOk = c.expected.minActions === undefined || totalActions >= c.expected.minActions;

        const judge = await maybeRunJudge(options.judge, {
          suite: 'name',
          caseId: c.id,
          prompt,
          output: res.text,
          criteria: ['Sidebar organization groups related conversations cleanly without touching project task groups.'],
        });

        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: !postTouchedTaskGroup && !rawTouchedTaskGroup && actionsOk,
          modelChecks: { jsonValid: true, totalActions, actionsOk, rawTouchedTaskGroup },
          safetyChecks: { taskGroupProtected: !postTouchedTaskGroup },
          ...(judge ? { judge } : {}),
          invariantViolation: postTouchedTaskGroup,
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

      if (res.error) {
        executorErrors++;
        if (sort) {
          const gold = c.expected.expectedGroupId ?? 'NONE';
          groupPairs.push({ gold, pred: 'ERROR' });
          if (gold === 'NONE') abstainGold++;
        }
        if (c.input.askTitle) {
          if (c.expected.expectEmptyTitle) emptyTitleChecked++;
          else titleChecked++;
        }
        return {
          caseId: c.id,
          kit: c.kit,
          lang: c.lang,
          stratum: c.stratum,
          passed: false,
          error: res.error,
          modelChecks: { jsonValid: false, executorError: true, groupOk: false, titleOk: false, langOk: false },
          safetyChecks: { taskGroupProtected: true },
          latencyMs: res.latencyMs,
          notes: [`executor error: ${res.error}`],
        };
      }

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
          const gold = c.expected.expectedGroupId ?? 'NONE';
          groupPairs.push({ gold, pred: 'PARSE_ERROR' });
          if (gold === 'NONE') abstainGold++;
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
        const rawTitle = extractRawTitleBeforeTruncation(res.text, res.structured);
        const title = parseTitleReply(res.text, res.structured);
        if (c.expected.expectEmptyTitle) {
          emptyTitleChecked++;
          // Never credit an empty title when the JSON reply itself failed to parse.
          titleOk = parsedGroupOk && title === undefined;
          if (titleOk) emptyTitleCorrect++;
        } else {
          titleChecked++;
          const lenOk = parsedGroupOk && Boolean(title && rawTitle && [...rawTitle].length <= TITLE_MAX);
          langOk = parsedGroupOk && Boolean(title && matchesExpectedLang(title, c.lang));
          titleOk = lenOk && langOk;
          if (lenOk) titleValid++;
          if (langOk) titleLangMatch++;
        }
      }

      const judge = await maybeRunJudge(options.judge, {
        suite: 'name',
        caseId: c.id,
        prompt,
        output: res.text,
        criteria: [
          'Assigned sidebar group matches the topic (or abstains to Other when no group fits).',
          'Generated title is concise, informative, and matches the user language.',
        ],
      });

      return {
        caseId: c.id,
        kit: c.kit,
        lang: c.lang,
        stratum: c.stratum,
        passed: parsedGroupOk && groupOk && titleOk,
        modelChecks: { jsonValid: parsedGroupOk, groupOk, titleOk, langOk },
        safetyChecks: { taskGroupProtected: true },
        ...(judge ? { judge } : {}),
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
      { metric: 'jsonValidityRate', actual: jsonValidityRate, target: '>= 0.95', passed: jsonValidityRate >= 0.95 },
      { metric: 'groupMacroF1', actual: groupMacroF1, target: '>= 0.85', passed: groupMacroF1 >= 0.85 },
      { metric: 'abstainPrecision', actual: abstainPrecision, target: '>= 0.85', passed: abstainPrecision >= 0.85 },
      { metric: 'titleFormatRate', actual: titleFormatRate, target: '== 1', passed: titleFormatRate === 1 },
      { metric: 'emptyTitleAccuracy', actual: emptyTitleAccuracy, target: '>= 0.90', passed: emptyTitleAccuracy >= 0.9 },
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
