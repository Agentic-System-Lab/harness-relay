/**
 * A member's turn that failed on its model's connection: what kind of failure it was, and whether Harness Relay
 * tries the turn again on the same model, moves it to another model (or the same model on another account of the
 * same CLI), or lets it fail. Pure: the orchestrator's `turn()` acts on it, `bend/orchestrator.bend` models
 * `recoveryStep()` and `test/bend-verify.test.ts` cross-checks the two.
 */
import type { Provider, RunErrorKind } from '../shared/types';

export type { RunErrorKind };

/**
 * The kinds tried again on the same model: the connection, the service, or a rate limit, which pass by
 * themselves; a usage limit, an unavailable model or a sign-in does not.
 */
export const RETRIED_KINDS: readonly RunErrorKind[] = ['connection', 'overloaded', 'rate-limit'];

/** The kinds a turn may move to another model or account for (`fallbackChoices()` says which). */
export const SWITCHED_KINDS: readonly RunErrorKind[] = ['connection', 'overloaded', 'rate-limit', 'usage-limit', 'model', 'auth'];

/**
 * An HTTP status in an error's text, never a number of a path, a version or a stack trace's line (`cli.js:429:17`,
 * `1.401.2`, `index.js:401`): not after a word character, a colon, a dot, a slash or a hyphen (but a JSON field's
 * own, `"code":429` or `"status": 529`), nor before a word character, a slash, a hyphen, or a colon or dot followed by
 * a digit.
 */
const status = (codes: string) =>
  `(?:(?<![\\w:./-])|(?<="(?:code|status|statusCode|status_code|http_status)": ?))(?:${codes})(?![\\w/-]|[:.]\\d)`;

/**
 * What an error's text says it was, most specific first: a sign-in, a plan's usage limit (OpenAI's
 * `insufficient_quota` comes as a 429 but does not pass by itself), a rate limit, an unavailable model, the
 * service, then the connection. A limit is a plan's only in a plan's words ("usage limit", "hit your limit"):
 * "Rate limit reached for …" is a rate limit, and a context or output limit is none of these. Each pattern has
 * no nested repetition, so a long message is read in linear time.
 */
const PATTERNS: readonly (readonly [RunErrorKind, RegExp])[] = [
  [
    'auth',
    new RegExp(
      `${status('401')}|unauthori[sz]ed|authentication (failed|error|required)|invalid (x-)?api[ _-]?key|api[ _-]?key (is )?(invalid|missing|not valid|expired)|incorrect api key|not (signed|logged) in|sign in again|log ?in again|please (run )?/login|please (sign|log) in\\b|login required|re-?authenticat(e|ion)|invalid_grant|(access |oauth |refresh |auth(entication)? )?token (has |is )?(expired|invalid|revoked)|expired (access |oauth |refresh |auth )?token|failed to refresh (access |oauth )?token|session (has )?expired|credentials? (have |has )?(expired|invalid)`,
      'i',
    ),
  ],
  [
    'usage-limit',
    /usage[ _]limit|hit your (usage |weekly |daily |monthly )?limit|reached your (usage |weekly |daily |monthly )?limit|insufficient_quota|exceeded your current quota|quota (exceeded|exhausted)|out of credits|credit balance|upgrade your plan|weekly limit|5-hour limit|session limit reached/i,
  ],
  ['rate-limit', new RegExp(`${status('429')}|rate[ _-]?limit|too many requests|resource[ _]exhausted`, 'i')],
  [
    'model',
    /model_not_found|(unknown|invalid|unsupported) model|model:? (\S+ )?(not found|does not exist|is not available|not supported|is not supported|has been deprecated|was retired)|no access to (the )?model|not have access to (the )?model|issue with the selected model/i,
  ],
  [
    'overloaded',
    new RegExp(
      `${status('529')}|overloaded|(api error|status|status code|http|code)[ :=]+5\\d\\d\\b|${status('5\\d\\d')} (internal server error|bad gateway|service unavailable|gateway time-?out)|internal server error|service unavailable|bad gateway|gateway time-?out|temporarily unavailable|server_error`,
      'i',
    ),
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
 * cannot help, while moves are left. A move never gives retries back, so it allows at most
 * `1 + retryLimit + switchLimit` attempts; with the fresh session of `freshSessionRetry()`, once a turn, a turn makes
 * at most `2 + retryLimit + switchLimit`.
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
 * Who makes a model, read from its id (an open agent's `<backend>/<model>` by its model): a move keeps to the
 * maker of the model that failed, so that a CLI that runs several makers' models (Cursor, Copilot) never moves a
 * turn to another maker's. Undefined when the id does not say (an alias such as `default` or `auto`).
 */
export function modelMaker(id: string | undefined): string | undefined {
  const name = id?.toLowerCase().split('/').at(-1);
  if (!name) return undefined;
  if (/claude|opus|sonnet|haiku|fable/.test(name)) return 'anthropic';
  if (/^(gpt|o\d|codex|chatgpt)/.test(name)) return 'openai';
  if (/gemini|gemma/.test(name)) return 'google';
  if (/grok/.test(name)) return 'xai';
  if (/llama|muse/.test(name)) return 'meta';
  return undefined;
}

/**
 * The CLIs whose catalog holds several makers' models: a model that does not say its maker is never moved from there
 * (`fallbackChoices()`), as any other might be another maker's, billed otherwise (Cursor's `auto`, a model of its own).
 */
export const MULTI_MAKER_CLIS: readonly string[] = ['copilot', 'cursor'];

/**
 * The model that ran, named: a member left on the default ran its account's default model (`models().defaultModel`),
 * which a move, the turn's notices and the models passed over name as such.
 */
export function effectiveAssignment(a: Assignment, models: AccountModels | undefined): Assignment {
  return a.model || !models?.defaultModel ? a : { ...a, model: models.defaultModel };
}

/**
 * Where a turn may move when its model keeps failing, in order: never to another CLI, never to one tried this turn or
 * passed over now (`passedOver`), never to the model that failed under another name (the default, named:
 * `effectiveAssignment()`). Nowhere from a model on one of the user's model connections (`placeOf`: their own
 * endpoint, an open agent's backend), where each request is paid for and another account changes nothing. Another
 * account only among `accounts`, which `movableAccounts()` gives: never one billed by use. Another model only where
 * the account that failed is one of those (not billed by use, which a pricier model would cost: `accounts` leaves it
 * out), the model that failed is named (a member on a default its catalog does not name could be moved onto the same
 * model) and of the same maker (`modelMaker()`), never from a model that does not say its maker on a CLI that runs
 * several makers' (`MULTI_MAKER_CLIS`). A sign-in problem moves to the same model on another account only; a plan's
 * limit tries the same model on another account first, then the account's other models; an unavailable model, the
 * service or the connection tries the account's other models first (its default, then as its CLI lists them), then
 * the same model on another account.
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
  const { provider, kind, accounts, models, placeOf, passedOver } = input;
  if (!SWITCHED_KINDS.includes(kind)) return [];
  const own = models(input.current.account);
  const current = effectiveAssignment(input.current, own);
  if (placeOf(current.model) !== '') return [];
  const maker = modelMaker(current.model);
  const ok = (a: Assignment) => !passedOver.has(assignmentKey(provider, a)) && placeOf(a.model) === '';
  const otherAccounts: Assignment[] = accounts.filter((id) => id !== current.account).map((account) => ({ account, model: current.model }));
  const modelsMove =
    accounts.includes(current.account) && Boolean(current.model) && (maker !== undefined || !MULTI_MAKER_CLIS.includes(provider));
  const otherModels: Assignment[] = modelsMove
    ? [...new Set([own?.defaultModel, ...(own?.ids ?? [])])]
        .filter((id): id is string => Boolean(id) && id !== current.model && (!maker || modelMaker(id) === maker))
        .map((model) => ({ account: current.account, model }))
    : [];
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

/** The kind an HTTP status says, when it says one: a sign-in, a rate limit, the service. */
export function statusKind(code: number | undefined): RunErrorKind | undefined {
  if (code === 401) return 'auth';
  if (code === 429) return 'rate-limit';
  if (code !== undefined && code >= 500 && code <= 599) return 'overloaded';
  return undefined;
}

/**
 * The kind Codex's app-server gave its failed turn (`turn.error.codexErrorInfo`, a name or an object keyed by
 * one), when it is one a retry or a move can help with. A connection's failure that carries an HTTP status
 * (`{ httpConnectionFailed: { httpStatusCode } }`) is what the status says: a 401 a sign-in, a 429 a rate limit; a
 * status of no kind leaves the error's text to tell (undefined), never a connection to try again.
 */
export function codexErrorKind(info: unknown): RunErrorKind | undefined {
  const name = typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : undefined;
  const detail = name && info && typeof info === 'object' ? (info as Record<string, unknown>)[name] : undefined;
  const code = detail && typeof detail === 'object' ? (detail as { httpStatusCode?: unknown }).httpStatusCode : undefined;
  if (typeof code === 'number') return statusKind(code);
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
    case 'rateLimitExceeded':
      return 'rate-limit';
    case 'modelNotFound':
      return 'model';
    default:
      return undefined;
  }
}

/**
 * Whether a failed attempt is tried once more in a fresh session (the chat from Harness Relay's own record): on a session it resumed, only
 * when the member said nothing yet, and once a turn (`bend/orchestrator.bend`'s `fresh_session_retry`). At once for
 * an error of no known kind (a session the CLI no longer has, say), which is never retried otherwise; for a kind
 * retried (`retriedBefore`: a retry of it in that session failed too, which a broken session may look like), as that
 * retry, counted and waited for as one.
 */
export function freshSessionRetry(
  kind: RunErrorKind,
  resumedSession: boolean,
  said: boolean,
  already: boolean,
  retriedBefore = false,
): boolean {
  if (!resumedSession || said || already) return false;
  return kind === 'other' || (RETRIED_KINDS.includes(kind) && retriedBefore);
}

/**
 * Keys in an account's environment that run its CLI on an API key, beside those `BILLED_KEY_ENV` (`usage.ts`) names
 * for plan usage: Codex's (its `account/read` tells usage which, which a move cannot wait for) and Cursor's.
 */
export const BILLED_BY_USE_ENV: Partial<Record<Provider, readonly string[]>> = {
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  cursor: ['CURSOR_API_KEY'],
};

/**
 * Whether a CLI says it is signed in with an API key, which its provider bills by use: Codex's `codex login status`
 * ("Logged in using an API key"), Claude Code's `authMethod` (`api_key`, or a Console account's).
 */
export function billedSignIn(method: string | undefined): boolean {
  return Boolean(method && /api[ _-]?key|console/i.test(method));
}

/**
 * The accounts a turn may move to, and move between models on: those not known to be signed out, and never one that
 * runs on an API key its provider may bill by use (a key stored in Harness Relay, one given in its environment:
 * `billed`, or its own sign-in with one: `billedSignIn()`), which a plan's limit would otherwise move a turn onto
 * without the user's word. The default account ('') first, as Settings lists them.
 */
export function movableAccounts(
  accounts: readonly { id: string; auth: { loggedIn: boolean | null; method?: string }; usingStoredApiKey: boolean }[],
  billed: (id: string) => boolean,
): string[] {
  return accounts
    .filter((a) => a.auth.loggedIn !== false && !a.usingStoredApiKey && !billedSignIn(a.auth.method) && !billed(a.id))
    .map((a) => a.id);
}

/** Whether a run cut off when Harness Relay stopped carries on by itself: while restarts are left (`recoveryStep()`). */
export { resumesAfterRestart } from '../shared/durable';
