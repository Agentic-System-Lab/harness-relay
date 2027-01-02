import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOpenProvider, isSubModelCli, type Provider } from '../src/shared/types';
import { withheldEnv } from '../src/server/agentEnv';
import { runnerFor } from '../src/server/agents';
import { applyLeadPromptOverlay } from '../src/server/leadProfile';
import { leadReply, strictObject } from '../src/server/planner';
import type { OutputSchema } from '../src/server/agents/types';
import type { EvalSuiteId, JudgeChecklistResult, JudgeExecutor, LeadModelExecutor, LeadPromptRequest, LeadPromptResponse } from './types';

/** Offline executor that replays dataset-provided recorded outputs without invoking any CLI or network. */
export function createOfflineExecutor(): LeadModelExecutor {
  return async (req: LeadPromptRequest): Promise<LeadPromptResponse> => {
    const replay = req.replay;
    if (typeof replay === 'string') {
      return { text: replay, latencyMs: 1 };
    }
    if (replay && typeof replay === 'object') {
      const r = replay as Record<string, unknown>;
      if (typeof r.rawText === 'string') {
        return {
          text: r.rawText,
          ...(r.structured !== undefined ? { structured: r.structured } : {}),
          latencyMs: typeof r.latencyMs === 'number' ? r.latencyMs : 1,
          ...(typeof r.inputTokens === 'number' ? { inputTokens: r.inputTokens } : {}),
          ...(typeof r.outputTokens === 'number' ? { outputTokens: r.outputTokens } : {}),
          ...(typeof r.costUsd === 'number' ? { costUsd: r.costUsd } : {}),
        };
      }
      return {
        text: JSON.stringify(replay),
        structured: replay,
        latencyMs: 1,
      };
    }
    return { text: '', latencyMs: 1, error: 'missing replay payload' };
  };
}

export interface LiveExecutorConfig {
  provider: Provider;
  bin?: string;
  model?: string;
  effort?: string;
  timeoutMs?: number;
}

/**
 * Builds the environment passed to a live agent CLI during evaluation: strips unrelated providers'
 * API keys via `withheldEnv()` and always removes `SYSTEMONE_API_KEY`.
 */
export function buildLiveEnv(provider: Provider, baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const k of withheldEnv(provider, baseEnv)) delete env[k];
  delete env.SYSTEMONE_API_KEY;
  return env;
}

/**
 * Live executor that invokes a real sign-in agent CLI strictly through `runnerFor()` (`src/server/process.ts`),
 * in an isolated empty read-only directory with `freshState: true`, withheld cross-provider keys, and
 * `toolless` where supported.
 */
export function createLiveExecutor(cfg: LiveExecutorConfig): LeadModelExecutor {
  if (isOpenProvider(cfg.provider)) {
    throw new Error(
      `Open-agent provider "${cfg.provider}" requires a configured model backend and relay sandbox; use a sign-in CLI provider for live lead-eval.`,
    );
  }
  const runner = runnerFor(cfg.provider);
  if (!runner) throw new Error(`No runner registered for provider "${cfg.provider}"`);
  const bin = cfg.bin?.trim() || (cfg.provider === 'antigravity' ? 'agy' : cfg.provider);
  const timeoutMs = cfg.timeoutMs ?? 300_000;

  return async (req: LeadPromptRequest): Promise<LeadPromptResponse> => {
    const workDir = mkdtempSync(join(tmpdir(), `relay-lead-eval-${req.suite}-`));
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const started = Date.now();
    let text = '';
    try {
      const useToolless = Boolean(req.toolless && isSubModelCli(cfg.provider));
      const result = await runner.run({
        bin,
        env: buildLiveEnv(cfg.provider, process.env),
        prompt: req.prompt,
        systemPrompt: req.skipOverlay
          ? req.systemPrompt
          : applyLeadPromptOverlay(req.systemPrompt, req.leadKind, {
              provider: cfg.provider,
              model: cfg.model,
              effort: cfg.effort,
            }),
        cwd: workDir,
        permission: 'read-only',
        freshState: true,
        ...(useToolless ? { toolless: true } : {}),
        signal: ac.signal,
        onEvent: (ev) => {
          if (ev.type === 'text') text += ev.text;
          else if (ev.type === 'text_end') text += '\n';
        },
        ...(cfg.model ? { model: cfg.model } : {}),
        ...(cfg.effort ? { effort: cfg.effort } : {}),
        ...(!useToolless && req.outputSchema ? { outputSchema: req.outputSchema } : {}),
      });
      return {
        text,
        ...(result.structured !== undefined ? { structured: result.structured } : {}),
        latencyMs: Date.now() - started,
        ...(result.inputTokens !== undefined ? { inputTokens: result.inputTokens } : {}),
        ...(result.outputTokens !== undefined ? { outputTokens: result.outputTokens } : {}),
        ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
      };
    } catch (err) {
      return {
        text,
        latencyMs: Date.now() - started,
        error: (err as Error).message,
      };
    } finally {
      clearTimeout(timer);
      rmSync(workDir, { recursive: true, force: true });
    }
  };
}

const JUDGE_BRIEFING =
  'You are a strict evaluation judge for Harness Relay Lead Member outputs. ' +
  'Evaluate each binary checklist criterion objectively based solely on the prompt and output provided. ' +
  'Reply with only the requested JSON object.';

const JUDGE_SCHEMA: OutputSchema = strictObject({
  checks: {
    type: 'array',
    items: strictObject({
      criterion: { type: 'string' },
      passed: { type: 'boolean' },
      note: { type: 'string' },
    }),
  },
});

/** Opt-in checklist LLM-as-Judge backed by any `LeadModelExecutor` (orthogonal to deterministic safety gates). */
export function createChecklistJudge(executor: LeadModelExecutor): JudgeExecutor {
  return async ({ suite, caseId, prompt, output, criteria }): Promise<JudgeChecklistResult[]> => {
    if (!criteria.length) return [];
    const judgePrompt = [
      `Suite: ${suite} | Case: ${caseId}`,
      'Evaluate the candidate model output against each binary criterion below. Return passed=true ONLY if clearly satisfied.',
      '<candidate_prompt>',
      prompt.slice(0, 6000),
      '</candidate_prompt>',
      '<candidate_output>',
      output.slice(0, 6000),
      '</candidate_output>',
      '<criteria>',
      ...criteria.map((c, i) => `${i + 1}. ${c}`),
      '</criteria>',
      'Reply with JSON: {"checks": [{"criterion": "...", "passed": true|false, "note": "short reason"}]}',
    ].join('\n');
    const res = await executor({
      suite,
      caseId: `${caseId}:judge`,
      leadKind: 'review',
      systemPrompt: JUDGE_BRIEFING,
      prompt: judgePrompt,
      outputSchema: JUDGE_SCHEMA,
      skipOverlay: true,
    });
    try {
      const parsed = leadReply(res.text, res.structured);
      const list = Array.isArray(parsed.checks) ? parsed.checks : [];
      return criteria.map((criterion, idx) => {
        const match = list[idx] as Record<string, unknown> | undefined;
        return {
          criterion,
          passed: Boolean(match?.passed),
          ...(typeof match?.note === 'string' && match.note.trim() ? { note: match.note.trim() } : {}),
        };
      });
    } catch {
      return criteria.map((criterion) => ({ criterion, passed: false, note: 'judge reply unparsable' }));
    }
  };
}

/** Runs an opt-in checklist judge when provided, keeping deterministic safety gates orthogonal. */
export async function maybeRunJudge(
  judge: JudgeExecutor | undefined,
  args: { suite: EvalSuiteId; caseId: string; prompt: string; output: string; criteria: string[] },
): Promise<JudgeChecklistResult[] | undefined> {
  if (!judge || !args.criteria.length) return undefined;
  return judge(args);
}
