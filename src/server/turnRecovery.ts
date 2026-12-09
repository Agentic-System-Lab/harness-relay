/**
 * A member's turn that failed on its model's connection: what kind of failure it was, and whether Harness Relay
 * tries the turn again on the same model, moves it to another model (or the same model on another account of the
 * same CLI), or lets it fail. Pure: the orchestrator's `turn()` acts on it, `bend/orchestrator.bend` models
 * `recoveryStep()` and `test/bend-verify.test.ts` cross-checks the two.
 */
import type { RunErrorKind } from '../shared/types';

export type { RunErrorKind };

/**
 * The kinds tried again on the same model: the connection, the service, or a rate limit, which pass by
 * themselves; a usage limit, an unavailable model or a sign-in does not.
 */
export const RETRIED_KINDS: readonly RunErrorKind[] = ['connection', 'overloaded', 'rate-limit'];

/** The kinds a turn may move to another model or account for (`fallbackChoices()` says which). */
export const SWITCHED_KINDS: readonly RunErrorKind[] = ['connection', 'overloaded', 'rate-limit', 'usage-limit', 'model', 'auth'];

/**
 * What an error's text says it was, most specific first: a sign-in, a plan's usage limit (OpenAI's
 * `insufficient_quota` comes as a 429 but does not pass by itself), a rate limit, an unavailable model, the
 * service, then the connection. Each pattern has no nested repetition, so a long message is read in linear time.
 */
const PATTERNS: readonly (readonly [RunErrorKind, RegExp])[] = [
  [
    'auth',
    /\b401\b|unauthori[sz]ed|authentication (failed|error|required)|invalid (x-)?api[ _-]?key|api[ _-]?key (is )?(invalid|missing|not valid|expired)|incorrect api key|not (signed|logged) in|sign in again|log ?in again|please (run )?\/login|token (has )?expired|credentials? (have |has )?(expired|invalid)/i,
  ],
  [
    'usage-limit',
    /usage limit|limit reached|hit your (usage |weekly |daily )?limit|reached your (usage |weekly |daily )?limit|insufficient_quota|exceeded your current quota|quota (exceeded|exhausted)|out of credits|credit balance|upgrade your plan|weekly limit|5-hour limit|session limit reached/i,
  ],
  ['rate-limit', /\b429\b|rate[ _-]?limit|too many requests|resource[ _]exhausted/i],
  [
    'model',
    /model_not_found|(unknown|invalid|unsupported) model|model:? (\S+ )?(not found|does not exist|is not available|not supported|is not supported|has been deprecated|was retired)|no access to (the )?model|not have access to (the )?model|issue with the selected model/i,
  ],
  [
    'overloaded',
    /\b529\b|overloaded|(api error|status|status code|http|code)[ :=]+5\d\d\b|\b5\d\d (internal server error|bad gateway|service unavailable|gateway time-?out)|internal server error|service unavailable|bad gateway|gateway time-?out|temporarily unavailable|server_error/i,
  ],
  [
    'connection',
    /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ECONNABORTED|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|EPIPE|socket hang up|fetch failed|network (error|is unreachable)|connection (error|reset|refused|closed|lost|timed out|failed)|stream (disconnected|error|closed)|disconnected before|request timed out|premature close|unexpected eof|other side closed/i,
  ],
];

/**
 * The kind of a failed turn's error: the adapter's own when its CLI said (`AgentRunError.kind`), else read from
 * the error's text, else `other` (never tried again nor moved).
 */
export function classifyRunError(message: string, hint?: RunErrorKind): RunErrorKind {
  if (hint) return hint;
  const text = message.slice(0, 4000);
  for (const [kind, pattern] of PATTERNS) if (pattern.test(text)) return kind;
  return 'other';
}

/** What `turn()` does after a failed attempt. */
export type RecoveryStep = 'retry' | 'switch' | 'fail';

export interface RecoveryInput {
  kind: RunErrorKind;
  /** The turn was stopped (the user's Stop, the server shutting down): never tried again. */
  aborted: boolean;
  /** The member said something (text, a tool call) before it failed. */
  said: boolean;
  /** Its CLI session holds what it said, so another attempt carries on there rather than starting over. */
  canContinue: boolean;
  /** Retries this turn used so far, and the most it may (`ServerLimits.turnRetries`). */
  retries: number;
  retryLimit: number;
  /** Moves to another model or account this turn made so far, and the most it may (`ServerLimits.modelSwitches`). */
  switches: number;
  switchLimit: number;
  /** There is a model or account left to move to (`fallbackChoices()`). */
  hasFallback: boolean;
}

/**
 * Whether a failed attempt is tried again on the same model, moved to another, or left failed. Never after a stop;
 * never once the member said something its session cannot carry on from (it would say it twice); a retry only for a
 * kind that passes by itself, while retries are left; a move once they are used up, or at once for a kind a retry
 * cannot help, while moves are left. A move never gives retries back, so a turn makes at most
 * `1 + retryLimit + switchLimit` attempts.
 */
export function recoveryStep(i: RecoveryInput): RecoveryStep {
  if (i.aborted) return 'fail';
  if (i.said && !i.canContinue) return 'fail';
  if (RETRIED_KINDS.includes(i.kind) && i.retries < i.retryLimit) return 'retry';
  if (SWITCHED_KINDS.includes(i.kind) && i.hasFallback && i.switches < i.switchLimit) return 'switch';
  return 'fail';
}

/** The waits before each retry: 10 s, 30 s, then 90 s and at most 2 minutes. */
export const RETRY_DELAYS_MS: readonly number[] = [10_000, 30_000, 90_000, 120_000];

/** How long before retry `n` (1 for the first). */
export function retryDelayMs(n: number): number {
  return RETRY_DELAYS_MS[Math.min(Math.max(n, 1), RETRY_DELAYS_MS.length) - 1]!;
}

/** How long a model (on an account) that a turn gave up on is passed over by the next turns: 10 minutes. */
export const COOLDOWN_MS = 10 * 60_000;

/** A member's model on one of its CLI's accounts ('' the default account; no model: the CLI's default). */
export interface Assignment {
  account: string;
  model?: string;
}

/** One account's models, as its CLI runs them. */
export interface AccountModels {
  /** The model ids, in the order the CLI lists them. */
  ids: readonly string[];
  /** What runs when a member leaves its model on the default. */
  defaultModel?: string;
}

export function assignmentKey(provider: string, a: Assignment): string {
  return JSON.stringify([provider, a.account, a.model ?? '']);
}

/**
 * Where a turn may move when its model keeps failing, in order: never to another CLI, never to a model that runs
 * somewhere else than the one that failed (`placeOf`: the user's own endpoint, an open agent's backend, or the CLI's
 * own service), never to one tried this turn or passed over now (`passedOver`). A sign-in problem moves to the same
 * model on another account only; a plan's limit tries the same model on another account first, then the account's
 * other models; an unavailable model, the service or the connection tries the account's other models first (its
 * default, then as its CLI lists them), then the same model on another account.
 */
export function fallbackChoices(input: {
  provider: string;
  kind: RunErrorKind;
  /** What failed: the account and the model that ran (the effective one). */
  current: Assignment;
  /** The CLI's accounts that may run it, the default one ('') included, in Settings' order. */
  accounts: readonly string[];
  models: (account: string) => AccountModels | undefined;
  placeOf: (model: string | undefined) => string;
  passedOver: ReadonlySet<string>;
}): Assignment[] {
  const { provider, kind, current, accounts, models, placeOf, passedOver } = input;
  if (!SWITCHED_KINDS.includes(kind)) return [];
  const place = placeOf(current.model);
  const ok = (a: Assignment) => !passedOver.has(assignmentKey(provider, a)) && placeOf(a.model) === place;
  const otherAccounts: Assignment[] = accounts.filter((id) => id !== current.account).map((account) => ({ account, model: current.model }));
  const own = models(current.account);
  const otherModels: Assignment[] = [...new Set([own?.defaultModel, ...(own?.ids ?? [])])]
    .filter((id): id is string => Boolean(id) && id !== current.model)
    .map((model) => ({ account: current.account, model }));
  const order =
    kind === 'auth'
      ? otherAccounts
      : kind === 'usage-limit' || kind === 'rate-limit'
        ? [...otherAccounts, ...otherModels]
        : [...otherModels, ...otherAccounts];
  const seen = new Set<string>();
  return order.filter((a) => {
    const key = assignmentKey(provider, a);
    if (seen.has(key) || key === assignmentKey(provider, current) || !ok(a)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The kind Codex's app-server gave its failed turn (`turn.error.codexErrorInfo`, a name or an object keyed by
 * one), when it is one a retry or a move can help with.
 */
export function codexErrorKind(info: unknown): RunErrorKind | undefined {
  const name = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : undefined;
  switch (name) {
    case 'usageLimitExceeded':
      return 'usage-limit';
    case 'httpConnectionFailed':
    case 'responseStreamConnectionFailed':
    case 'responseStreamDisconnected':
    case 'responseTooManyFailedAttempts':
      return 'connection';
    case 'internalServerError':
    case 'serverOverloaded':
      return 'overloaded';
    case 'unauthorized':
      return 'auth';
    default:
      return undefined;
  }
}

/**
 * Whether a failed attempt is tried once more in a fresh session, with the whole chat: for an error of no known kind
 * (a session the CLI no longer has, say) on a session it resumed, only when the member said nothing yet, and once a
 * turn (`bend/orchestrator.bend`'s `fresh_session_retry`).
 */
export function freshSessionRetry(kind: RunErrorKind, resumedSession: boolean, said: boolean, already: boolean): boolean {
  return kind === 'other' && resumedSession && !said && !already;
}

/** Whether a run cut off when Harness Relay stopped carries on by itself: while restarts are left. */
export function resumesAfterRestart(resumes: number, limit: number): boolean {
  return resumes < limit;
}
