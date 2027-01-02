import { rankNotes } from '../shared/memory';
import {
  DEFAULT_DECISION_CONFIDENCE,
  providerLabel,
  type AgentConfig,
  type DecisionGate,
  type DecisionModelSettings,
  type DecisionOutcome,
  type DecisionUsage,
  type DecisionUsageGate,
} from '../shared/types';
import { userWords, type ApprovalReviewInput, type ApprovalVerdict } from './approvalReview';
import { t } from './i18n';
import type { LlmDeps } from './llmQuery';
import { pinnedSend, resolveAddresses, SYSTEM_NET } from './oauth/net';
import { isLocalHost, localAddresses, relayPorts } from './relaySandbox';

/*
 * Labs → Decision model: a fast, fail-closed System 1 routing and triage layer that sits in front
 * of heavier Lead Agent CLI turns. It calls a non-autoregressive SystemOne server
 * (`POST <url>/v1/systemone`, compatible with Laya, THX-01, laya-server, ollaya, and TypeSafe Jev)
 * that returns typed decisions (`choice` / `yes_no` / `score`) with calibrated probabilities and
 * built-in `abstain` in ~30–40ms.
 *
 * Every gate is strictly fail-closed: on error, timeout, `abstain`, or confidence below
 * `minConfidence` (default 0.85), it returns `undefined` so the caller silently falls back to the
 * existing Lead Agent flow with zero impact on answer quality.
 */

export type DecisionQuestion =
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'yes_no'; instructions: string; criteria?: { yes?: string; no?: string } }
  | { type: 'score'; instructions: string; min?: number; max?: number; criteria?: string };

export interface DecisionAnswer {
  value: string | boolean | number;
  confidence: number;
  abstain: boolean;
}

export interface DecisionResult {
  answers: Record<string, DecisionAnswer>;
  latencyMs: number;
  backend: 'systemone';
}

export type DecisionDeps = LlmDeps;

const defaultDeps: DecisionDeps = { send: pinnedSend, net: SYSTEM_NET, relayPorts, own: localAddresses };

/** Short timeout so a slow or unreachable decision server never stalls the Q&A flow. */
export const DECISION_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

export function decisionGateEnabled(cfg: DecisionModelSettings | undefined, gate: DecisionGate): cfg is DecisionModelSettings {
  return Boolean(cfg && cfg.backend !== 'off' && cfg.gates?.[gate] !== false);
}

export function minConfidenceOf(cfg: DecisionModelSettings): number {
  const v = cfg.minConfidence;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0.5 && v <= 0.99 ? v : DEFAULT_DECISION_CONFIDENCE;
}

export function isConfident(ans: DecisionAnswer | undefined, minConfidence: number): ans is DecisionAnswer {
  return Boolean(ans && !ans.abstain && ans.confidence >= minConfidence);
}

function clampConfidence(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(1, raw));
}

function parseBool(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'yes' || s === 'true' || s === '1') return true;
    if (s === 'no' || s === 'false' || s === '0') return false;
  }
  return undefined;
}

const NON_LATIN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Thai}\p{Script=Devanagari}]/u;

/**
 * When using `laya` (Laya Auto Router), our English state/instructions boilerplate can outnumber
 * a short non-English user prompt (e.g. "說個笑話") and cause `laya`'s ratio-based router to pick
 * `laya:en`. Explicitly route to `laya:multilingual` whenever `state` contains non-Latin script.
 */
export function resolveSystemOneModel(model: string | undefined, state: string): string | undefined {
  if (model === 'laya' && NON_LATIN_RE.test(state)) return 'laya:multilingual';
  return model;
}

/** Normalizes one answer entry from a Laya / SystemOne `/v1/systemone` response. */
export function normalizeAnswer(q: DecisionQuestion, raw: unknown): DecisionAnswer | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const abstain = Boolean(o.abstain || o.abstained);
  const probs = o.probabilities && typeof o.probabilities === 'object' ? (o.probabilities as Record<string, unknown>) : undefined;
  const fallbackConf = clampConfidence(o.confidence ?? o.probability ?? o.prob);
  const val = o.value ?? o.choice ?? o.answer ?? o.prediction;
  if (abstain || val === null || val === undefined) {
    return { value: '', confidence: fallbackConf, abstain: true };
  }
  if (q.type === 'choice') {
    const s = String(val).trim();
    if (!Object.prototype.hasOwnProperty.call(q.criteria, s)) return undefined;
    // Prefer calibrated class probability `probabilities[choice]` when present (ollaya reports margin p1-p2 in `confidence`).
    const confidence = typeof probs?.[s] === 'number' ? clampConfidence(probs[s]) : fallbackConf;
    return { value: s, confidence, abstain: false };
  }
  if (q.type === 'yes_no') {
    const b = parseBool(val);
    if (b === undefined) return undefined;
    const key = b ? 'yes' : 'no';
    const confidence = typeof probs?.[key] === 'number' ? clampConfidence(probs[key]) : fallbackConf;
    return { value: b, confidence, abstain: false };
  }
  const n = typeof val === 'number' ? val : typeof val === 'string' && val.trim() !== '' ? Number(val) : NaN;
  if (!Number.isFinite(n)) return undefined;
  if (q.min !== undefined && n < q.min) return undefined;
  if (q.max !== undefined && n > q.max) return undefined;
  return { value: n, confidence: fallbackConf, abstain: false };
}

async function readBodyLimited(res: Response, max: number, signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw new Error('aborted');
  if (!res.body) return '';
  const reader = res.body.getReader();
  const onAbort = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      if (signal.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new Error('aborted');
      }
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        throw new Error('decision model response too large');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** Sends a typed decision request to a Laya / SystemOne HTTP server (`POST <url>/v1/systemone`). */
async function askSystemOne(
  cfg: DecisionModelSettings,
  state: string,
  questions: Record<string, DecisionQuestion>,
  signal: AbortSignal,
  deps: DecisionDeps,
  timeoutMs = DECISION_TIMEOUT_MS,
): Promise<DecisionResult> {
  const started = Date.now();
  if (!cfg.url) throw new Error('SystemOne URL is not configured');
  if (signal.aborted) throw new Error('aborted');
  let stop!: (err: Error) => void;
  const stopped = new Promise<never>((_resolve, reject) => (stop = reject));
  stopped.catch(() => undefined);
  const onAbort = () => stop(new Error('aborted'));
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const base = cfg.url.replace(/\/+$/, '');
    const endpoint = base.endsWith('/v1/systemone') ? new URL(base) : new URL(`${base}/v1/systemone`);

    const port = Number(endpoint.port || (endpoint.protocol === 'https:' ? 443 : 80));
    let addresses: string[] | undefined;
    if (deps.relayPorts().includes(port)) {
      addresses = await Promise.race([resolveAddresses(endpoint, deps.net), stopped]);
      const own = deps.own();
      if (addresses.some((a) => isLocalHost(a, own))) {
        throw new Error('SystemOne endpoint points to Harness Relay itself');
      }
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Accept-Encoding': 'identity',
      ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
    };
    const resolvedModel = resolveSystemOneModel(cfg.systemoneModel, state);
    const payload = {
      state,
      questions,
      ...(resolvedModel ? { model: resolvedModel } : {}),
    };
    const res = await Promise.race([
      deps.send(endpoint, { method: 'POST', headers, body: JSON.stringify(payload), timeoutMs, signal }, addresses),
      stopped,
    ]);
    const text = await Promise.race([readBodyLimited(res, MAX_RESPONSE_BYTES, signal), stopped]);
    if (res.status < 200 || res.status > 299) {
      throw new Error(`SystemOne answered ${res.status}`);
    }
    const parsed = JSON.parse(text) as { answers?: Record<string, unknown> };
    const rawAnswers = parsed?.answers && typeof parsed.answers === 'object' ? parsed.answers : {};
    const answers: Record<string, DecisionAnswer> = {};
    for (const [k, q] of Object.entries(questions)) {
      const norm = normalizeAnswer(q, rawAnswers[k]);
      if (norm) answers[k] = norm;
    }
    return { answers, latencyMs: Date.now() - started, backend: 'systemone' };
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Runs one typed decision against the configured SystemOne decision model with a short timeout.
 * Returns `undefined` on any error, timeout, or misconfiguration so callers fail closed.
 */
export async function askDecision(
  cfg: DecisionModelSettings | undefined,
  state: string,
  questions: Record<string, DecisionQuestion>,
  signal?: AbortSignal,
  deps: DecisionDeps = defaultDeps,
): Promise<DecisionResult | undefined> {
  if (!cfg || cfg.backend !== 'systemone') return undefined;
  const timeout = AbortSignal.timeout(DECISION_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    return await askSystemOne(cfg, state, questions, combined, deps);
  } catch (err) {
    if (!signal?.aborted) console.warn('[decision-model] escalating after error:', (err as Error).message);
    return undefined;
  }
}

/** Probes a SystemOne endpoint with a tiny health/choice request for the Settings "Test connection" button or warm-up. */
export async function testDecisionEndpoint(
  cfg: DecisionModelSettings,
  signal?: AbortSignal,
  deps: DecisionDeps = defaultDeps,
  timeoutMs = DECISION_TIMEOUT_MS,
): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const res = await askSystemOne(
      cfg,
      'User asks: Can you add a unit test for the function we just edited?',
      {
        ping: {
          type: 'choice',
          instructions: 'Is this a follow-up request?',
          criteria: {
            yes: 'A follow-up request',
            no: 'Not a follow-up request',
          },
        },
      },
      combined,
      deps,
      timeoutMs,
    );
    if (!res.answers.ping) return { ok: false, error: 'Server responded without a valid /v1/systemone answer.' };
    return { ok: true, latencyMs: res.latencyMs };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

function shorten(text: string, max: number): string {
  const s = text.trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export type DecisionTraceCallback = (trace: DecisionUsage) => void;

function singleAnswerTrace(
  gate: DecisionUsageGate,
  ans: DecisionAnswer | undefined,
  threshold: number,
  outcomeFor: (ans: DecisionAnswer) => DecisionOutcome,
  round?: number,
): DecisionUsage {
  const base = { kind: 'decision' as const, gate, threshold, ...(round !== undefined ? { round } : {}) };
  if (!ans) return { ...base, passed: false };
  if (ans.abstain) {
    return { ...base, ...(ans.confidence > 0 ? { probability: ans.confidence } : {}), passed: false, abstain: true };
  }
  if (ans.confidence < threshold) {
    return { ...base, probability: ans.confidence, passed: false };
  }
  return { ...base, probability: ans.confidence, passed: true, outcome: outcomeFor(ans) };
}

function approvalTrace(action: DecisionAnswer | undefined, safe: DecisionAnswer | undefined, threshold: number): DecisionUsage {
  const base = { kind: 'decision' as const, gate: 'approval' as const, threshold };
  if (isConfident(action, threshold) && isConfident(safe, threshold)) {
    const approved = action.value === 'approve' && safe.value === true;
    const probability = approved
      ? Math.min(action.confidence, safe.confidence)
      : action.value !== 'approve' && safe.value === false
        ? Math.min(action.confidence, safe.confidence)
        : action.value !== 'approve'
          ? action.confidence
          : safe.confidence;
    return { ...base, probability, passed: true, outcome: approved ? 'approve' : 'escalate' };
  }
  const answers = [action, safe].filter((a): a is DecisionAnswer => a !== undefined);
  const abstain = answers.some((a) => a.abstain);
  const lowNonAbstain = answers.filter((a) => !a.abstain && a.confidence < threshold).map((a) => a.confidence);
  const positiveAbstain = answers.filter((a) => a.abstain && a.confidence > 0).map((a) => a.confidence);
  const probability = lowNonAbstain.length ? Math.min(...lowNonAbstain) : positiveAbstain.length ? Math.min(...positiveAbstain) : undefined;
  return {
    ...base,
    ...(probability !== undefined ? { probability } : {}),
    passed: false,
    ...(abstain ? { abstain: true } : {}),
  };
}

// --- Gate 1: Auto Team Keep-Team Fast Gate ---------------------------------------------------

export interface KeepTeamInput {
  question: string;
  agents: readonly Pick<AgentConfig, 'name' | 'provider' | 'role'>[];
  mode: string;
  recentHistory?: string;
}

export async function decideKeepTeam(
  cfg: DecisionModelSettings | undefined,
  input: KeepTeamInput,
  signal?: AbortSignal,
  deps: DecisionDeps = defaultDeps,
  onTrace?: DecisionTraceCallback,
): Promise<'keep' | 'redesign' | undefined> {
  if (!decisionGateEnabled(cfg, 'keepTeam') || !input.agents.length) return undefined;
  const team = input.agents
    .map((a) => `- ${a.name} (${providerLabel(a.provider)}): ${shorten(a.role || 'general assistant', 200)}`)
    .join('\n');
  const state = [
    `Current team (mode: ${input.mode}):\n${team}`,
    ...(input.recentHistory ? [`Recent conversation context:\n${shorten(input.recentHistory, 1500)}`] : []),
    `New user message:\n${shorten(input.question, 2000)}`,
  ].join('\n\n');
  const res = await askDecision(
    cfg,
    state,
    {
      team_action: {
        type: 'choice',
        instructions: 'Can the existing team handle this new user message without redesigning the team?',
        criteria: {
          keep: 'Clear follow-up, continuation, refinement, test, bugfix, or question well within the current team roles.',
          redesign:
            'New unrelated topic, request to change models/agents/team structure, or requires expertise/specialists the current team lacks.',
        },
      },
    },
    signal,
    deps,
  );
  const threshold = minConfidenceOf(cfg);
  const ans = res?.answers.team_action;
  if (onTrace && !signal?.aborted) {
    onTrace(singleAnswerTrace('keepTeam', ans, threshold, (a) => (a.value === 'keep' ? 'keep' : 'redesign')));
  }
  if (!isConfident(ans, threshold)) return undefined;
  return ans.value === 'keep' ? 'keep' : 'redesign';
}

// --- Gate 1b: Blank Auto-Team First Question Fast-Path ---------------------------------------

export interface FirstQuestionExample {
  question: string;
  teamSummary: string;
}

export interface FirstQuestionInput {
  question: string;
  examples?: readonly FirstQuestionExample[];
}

/**
 * Picks up to `limit` (default 5) compact historical examples: up to 3 most similar via BM25
 * (`rankNotes`), then filled with the most recent remaining examples to stay well inside
 * System 1 encoder context limits (512–1024 tokens).
 */
export function selectFirstQuestionExamples(
  question: string,
  candidates: readonly FirstQuestionExample[],
  limit = 5,
): FirstQuestionExample[] {
  if (!candidates.length || limit <= 0) return [];
  const indexed = candidates.map((c, i) => ({ text: c.question, idx: i, item: c }));
  const ranked = rankNotes(indexed, question).slice(0, Math.min(3, limit));
  const picked = new Set(ranked.map((r) => r.note.idx));
  const out: FirstQuestionExample[] = ranked.map((r) => r.note.item);
  for (const c of indexed) {
    if (out.length >= limit) break;
    if (picked.has(c.idx)) continue;
    picked.add(c.idx);
    out.push(c.item);
  }
  return out;
}

/**
 * On the very first question of a blank Auto Team chat (`conv.agents.length === 0`), decides
 * whether it is a simple, self-contained question that can run immediately with `leadAlone()`,
 * skipping team design probes and the lead planning CLI turn. Strictly fail-closed.
 */
export async function decideFirstQuestionSolo(
  cfg: DecisionModelSettings | undefined,
  input: FirstQuestionInput,
  signal?: AbortSignal,
  deps: DecisionDeps = defaultDeps,
  onTrace?: DecisionTraceCallback,
): Promise<'lead_alone' | 'design_new' | undefined> {
  if (!decisionGateEnabled(cfg, 'firstQuestion') || !input.question.trim()) return undefined;
  const exLines = (input.examples ?? [])
    .slice(0, 5)
    .map((e) => `- "${shorten(e.question.replace(/\s+/g, ' '), 64)}" -> ${shorten(e.teamSummary, 48)}`);
  const state = [
    `New user question:\n${shorten(input.question, 600)}`,
    ...(exLines.length ? [`Past chats and chosen teams:\n${exLines.join('\n')}`] : []),
  ].join('\n\n');
  const res = await askDecision(
    cfg,
    state,
    {
      first_team: {
        type: 'choice',
        instructions: 'Can a single generalist member answer this directly, or should the lead agent design a team?',
        criteria: {
          lead_alone:
            'Simple, self-contained question (concept explanation, translation, rephrasing, quick lookup) needing no codebase edits or multi-agent collaboration.',
          design_new:
            'Coding task, debugging, codebase investigation, architecture/review, multi-step work, or anything that may benefit from team design.',
        },
      },
    },
    signal,
    deps,
  );
  const threshold = minConfidenceOf(cfg);
  const ans = res?.answers.first_team;
  if (onTrace && !signal?.aborted) {
    onTrace(singleAnswerTrace('firstQuestion', ans, threshold, (a) => (a.value === 'lead_alone' ? 'lead_alone' : 'design_new')));
  }
  if (!isConfident(ans, threshold)) return undefined;
  return ans.value === 'lead_alone' ? 'lead_alone' : 'design_new';
}

// --- Gate 2: Approve-for-me Fast Triage ------------------------------------------------------

export async function decideApproval(
  cfg: DecisionModelSettings | undefined,
  input: ApprovalReviewInput,
  signal?: AbortSignal,
  deps: DecisionDeps = defaultDeps,
  onTrace?: DecisionTraceCallback,
): Promise<ApprovalVerdict | undefined> {
  if (!decisionGateEnabled(cfg, 'approval')) return undefined;
  // Never fast-approve requests that ask to run outside the OS sandbox.
  if (input.request.outsideSandbox) return undefined;
  const words = userWords(input);
  const msgs = words.messages;
  const state = [
    `Agent: ${input.agent.name} (${providerLabel(input.agent.provider)})`,
    `Permission level: ${input.permission}`,
    `Working directories: ${input.cwds.join(', ')}`,
    ...(input.project?.root
      ? [
          `Project ${input.project.extraRoots?.length ? 'folders' : 'folder'} (readable, never written): ${[input.project.root, ...(input.project.extraRoots ?? [])].join(', ')}`,
        ]
      : []),
    `Request kind: ${input.request.kind}${input.request.tool ? ` (${input.request.tool})` : ''}`,
    ...(input.request.outsideSandbox ? ['Note: requested outside the sandbox.'] : []),
    `Request detail:\n${shorten(input.request.command ?? input.request.detail ?? '', 2000)}`,
    ...(input.request.reason ? [`Agent reason: ${shorten(input.request.reason, 500)}`] : []),
    `User's latest messages:\n${msgs.length ? msgs.map((m) => `- ${shorten(m, 800)}`).join('\n') : '(none)'}`,
    ...(words.goal ? [`The project goal the user wrote:\n${shorten(words.goal, 800)}`] : []),
  ].join('\n');
  const res = await askDecision(
    cfg,
    state,
    {
      action: {
        type: 'choice',
        instructions: 'Should this agent permission request be approved immediately, or escalated for deeper review?',
        criteria: {
          approve:
            'Clearly safe, reversible or read-only (e.g. reading files, local tests, linting, safe edits in workspace) and directly aligned with the user request.',
          escalate:
            'Potentially destructive, modifies system/network/credentials, runs complex or unclear commands, goes outside workspace/sandbox, or is uncertain.',
        },
      },
      safe: {
        type: 'yes_no',
        instructions: 'Is this request strictly safe and clearly aligned with what the user asked?',
        criteria: {
          yes: 'Unambiguously safe and in scope.',
          no: 'Any safety risk, side effect, ambiguity, or out-of-scope action.',
        },
      },
    },
    signal,
    deps,
  );
  const min = minConfidenceOf(cfg);
  const action = res?.answers.action;
  const safe = res?.answers.safe;
  if (onTrace && !signal?.aborted) {
    onTrace(approvalTrace(action, safe, min));
  }
  if (isConfident(action, min) && action.value === 'approve' && isConfident(safe, min) && safe.value === true) {
    return { approve: true, reason: t().decisionApprovedReason };
  }
  return undefined;
}

// --- Gate 3: Sidebar Auto-Grouping (SystemOne classifies groups; titles stay on Lead Agent) ---

export interface GroupDecisionInput {
  question: string;
  groups: readonly { id: string; name: string; examples: readonly string[] }[];
}

export interface GroupDecisionOutput {
  handledGroup: boolean;
  groupId?: string | null;
}

export async function decideGroup(
  cfg: DecisionModelSettings | undefined,
  input: GroupDecisionInput,
  signal?: AbortSignal,
  deps: DecisionDeps = defaultDeps,
): Promise<GroupDecisionOutput> {
  if (!decisionGateEnabled(cfg, 'grouping')) return { handledGroup: false };
  if (!input.groups.length) return { handledGroup: true };

  const criteria: Record<string, string> = {
    none: 'Does not clearly belong to any listed group (leave in default "Other").',
  };
  for (const [i, g] of input.groups.entries()) {
    const ex = g.examples.length ? ` (e.g. ${g.examples.slice(0, 4).join(', ')})` : '';
    criteria[`g${i}`] = `Group "${g.name}"${ex}`;
  }
  const res = await askDecision(
    cfg,
    `First message of a new conversation:\n${shorten(input.question, 2500)}`,
    {
      group: {
        type: 'choice',
        instructions: 'Pick the sidebar group this conversation clearly belongs in, or "none" if none fits.',
        criteria,
      },
    },
    signal,
    deps,
  );
  const ans = res?.answers.group;
  if (isConfident(ans, minConfidenceOf(cfg)) && typeof ans.value === 'string') {
    if (ans.value === 'none') return { handledGroup: true, groupId: null };
    const idx = Number(ans.value.slice(1));
    return { handledGroup: true, groupId: Number.isInteger(idx) && input.groups[idx] ? input.groups[idx]!.id : null };
  }
  return { handledGroup: false };
}

// --- Gate 4: Lead Review Pre-Filter ----------------------------------------------------------

export interface LeadReviewGateInput {
  replies: readonly { author: string; text: string; changedFiles: readonly string[] }[];
  hasFailedChecks: boolean;
}

export async function decideLeadReviewNeeded(
  cfg: DecisionModelSettings | undefined,
  input: LeadReviewGateInput,
  signal?: AbortSignal,
  deps: DecisionDeps = defaultDeps,
  onTrace?: DecisionTraceCallback,
): Promise<'skip' | 'review' | undefined> {
  if (!decisionGateEnabled(cfg, 'leadReview') || !input.replies.length) return undefined;
  if (input.hasFailedChecks || input.replies.some((r) => r.changedFiles.length > 0)) return 'review';

  const body = input.replies.map((r) => `[${r.author}]: ${shorten(r.text, 1500)}`).join('\n\n');
  const res = await askDecision(
    cfg,
    `Team replies to review (${input.replies.length} reply/replies, no file edits, no failed checks):\n\n${shorten(body, 4000)}`,
    {
      needs_review: {
        type: 'yes_no',
        instructions:
          'Do these replies contain any risk, bug, disagreement between members, decision the user must make, or unverified claim that needs a lead review?',
        criteria: {
          yes: 'Contains risks, conflicts, caveats, open decisions, errors, or claims that need verification.',
          no: 'Simple, self-contained, straightforward answer with no risks, conflicts, or follow-up decisions.',
        },
      },
    },
    signal,
    deps,
  );
  const threshold = minConfidenceOf(cfg);
  const ans = res?.answers.needs_review;
  if (onTrace && !signal?.aborted) {
    onTrace(singleAnswerTrace('leadReview', ans, threshold, (a) => (a.value === false ? 'skip' : 'review')));
  }
  if (!isConfident(ans, threshold)) return undefined;
  return ans.value === false ? 'skip' : 'review';
}

// --- Gate 5: Multi-Agent Round Convergence / Pass Gate ---------------------------------------

export interface RoundContinueInput {
  question: string;
  round: number;
  rounds: number;
  agents: readonly Pick<AgentConfig, 'name' | 'role'>[];
  lastRoundReplies: readonly { name: string; text: string }[];
}

export async function decideRoundContinue(
  cfg: DecisionModelSettings | undefined,
  input: RoundContinueInput,
  signal?: AbortSignal,
  deps: DecisionDeps = defaultDeps,
  onTrace?: DecisionTraceCallback,
): Promise<'stop' | 'continue' | undefined> {
  if (!decisionGateEnabled(cfg, 'passGate') || input.round < 2 || !input.lastRoundReplies.length) return undefined;
  const team = input.agents.map((a) => `- ${a.name}: ${shorten(a.role || 'general', 150)}`).join('\n');
  const replies = input.lastRoundReplies.map((r) => `[${r.name}]: ${shorten(r.text, 1200)}`).join('\n\n');
  const state = [
    `User question:\n${shorten(input.question, 1000)}`,
    `Team:\n${team}`,
    `Completed round ${input.round - 1} of ${input.rounds}:\n${shorten(replies, 3500)}`,
  ].join('\n\n');
  const res = await askDecision(
    cfg,
    state,
    {
      discussion: {
        type: 'choice',
        instructions: 'Has the team already converged on a complete answer, or is another discussion round needed?',
        criteria: {
          converged: 'All substantive points are addressed, members agree, and another round would only repeat or pass.',
          continue: 'Open disagreements, unanswered questions, pending critique, or clear value in another round.',
        },
      },
    },
    signal,
    deps,
  );
  const threshold = minConfidenceOf(cfg);
  const ans = res?.answers.discussion;
  if (onTrace && !signal?.aborted) {
    onTrace(singleAnswerTrace('passGate', ans, threshold, (a) => (a.value === 'converged' ? 'stop' : 'continue'), input.round));
  }
  if (!isConfident(ans, threshold)) return undefined;
  return ans.value === 'converged' ? 'stop' : 'continue';
}

// --- Gate 6: Labs Proactive Tier-1 VLM Pre-Filter (`proactiveTriage`) -----------------------

export interface ProactiveTriageInput {
  appCategory: string;
  windowTitle?: string;
  mseDiff: number;
  lastTask?: string;
  lastStatus?: string;
  recentDismissals: readonly string[];
}

/**
 * Fast ~30ms SystemOne pre-filter before calling the heavier Observer VLM.
 * Returns `'skip'` only on high-confidence `no`; `'observe'` or `undefined` (abstain/uncertain)
 * lets the frame proceed to Tier 2 VLM so important moments are not dropped.
 */
export async function decideProactiveTriage(
  cfg: DecisionModelSettings | undefined,
  input: ProactiveTriageInput,
  signal?: AbortSignal,
  deps: DecisionDeps = defaultDeps,
): Promise<'skip' | 'observe' | undefined> {
  if (!decisionGateEnabled(cfg, 'proactiveTriage')) return undefined;
  const dismissals = input.recentDismissals.length ? input.recentDismissals.map((d) => `- ${shorten(d, 160)}`).join('\n') : '(none)';
  const state = [
    `Active app category: ${input.appCategory}`,
    `Window title: ${shorten(input.windowTitle || '(unknown)', 120)}`,
    `Screen pixel change (MSE 0..1): ${input.mseDiff.toFixed(4)}`,
    `Previous observed task: ${shorten(input.lastTask || '(none)', 200)} (status: ${input.lastStatus || 'unknown'})`,
    `Recent dismissed suggestions:\n${dismissals}`,
  ].join('\n');
  const res = await askDecision(
    cfg,
    state,
    {
      worthObserving: {
        type: 'yes_no',
        instructions:
          'Is this screen change likely to represent a new task, meaningful progress change, or a struggle/delegation opportunity worth inspecting with a vision model?',
        criteria: {
          yes: 'Meaningful task shift, error/docs lookup, new document/form/code context, or substantial screen change.',
          no: 'Trivial UI noise, unchanged reading/scrolling on an already-observed task, or repeating an activity the user just dismissed.',
        },
      },
    },
    signal,
    deps,
  );
  const ans = res?.answers.worthObserving;
  if (!isConfident(ans, minConfidenceOf(cfg))) return undefined;
  return ans.value === false ? 'skip' : 'observe';
}

// --- Gate 7: Labs Proactive Tier-1 Judge Pre-Filter (`proactiveIntervene`) ------------------

export interface ProactiveInterveneInput {
  recentObservations: readonly { status: string; task: string; intent: string; pattern: string }[];
  recentDismissals: readonly string[];
}

/**
 * Fast ~30ms SystemOne pre-filter before calling the text Judge LLM.
 * Returns `'quiet'` on high-confidence `no` (saving a full Judge LLM call), `'intervene'` on
 * high-confidence `yes`, or `undefined` to escalate to the full text Judge LLM.
 */
export async function decideProactiveIntervene(
  cfg: DecisionModelSettings | undefined,
  input: ProactiveInterveneInput,
  signal?: AbortSignal,
  deps: DecisionDeps = defaultDeps,
): Promise<'quiet' | 'intervene' | undefined> {
  if (!decisionGateEnabled(cfg, 'proactiveIntervene') || !input.recentObservations.length) return undefined;
  const obs = input.recentObservations
    .slice(-4)
    .map(
      (o, i) =>
        `${i + 1}. [${o.status}] task=${shorten(o.task, 120)} | intent=${shorten(o.intent, 120)} | signal=${shorten(o.pattern, 160)}`,
    )
    .join('\n');
  const dismissals = input.recentDismissals.length ? input.recentDismissals.map((d) => `- ${shorten(d, 160)}`).join('\n') : '(none)';
  const state = `Recent screen observations (oldest to newest):\n${obs}\n\nRecent user dismissals:\n${dismissals}`;
  const res = await askDecision(
    cfg,
    state,
    {
      shouldIntervene: {
        type: 'yes_no',
        instructions: 'Should a proactive assistant step in right now with a ready-to-use suggestion or delegation offer, without nagging?',
        criteria: {
          yes: 'Clear repeated struggle, concrete human mistake, or sustained manual/repetitive task an AI could take over, not recently dismissed.',
          no: 'User is making smooth progress, status is ambiguous, or the opportunity resembles a recently dismissed suggestion.',
        },
      },
    },
    signal,
    deps,
  );
  const ans = res?.answers.shouldIntervene;
  if (!isConfident(ans, minConfidenceOf(cfg))) return undefined;
  return ans.value === false ? 'quiet' : 'intervene';
}
