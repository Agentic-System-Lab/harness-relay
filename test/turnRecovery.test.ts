import { describe, expect, it } from 'vitest';
import {
  COOLDOWN_MS,
  RETRIED_KINDS,
  SWITCHED_KINDS,
  assignmentKey,
  classifyRunError,
  codexErrorKind,
  effectiveAssignment,
  fallbackChoices,
  freshSessionRetry,
  modelMaker,
  movableAccounts,
  billedSignIn,
  recoveryStep,
  resumesAfterRestart,
  retryDelayMs,
  type RecoveryInput,
  type RunErrorKind,
} from '../src/server/turnRecovery';

describe('classifyRunError', () => {
  it('tells the kinds apart from what the CLIs say', () => {
    const cases: [string, RunErrorKind][] = [
      // Claude Code
      ['API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 'overloaded'],
      ['API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}', 'overloaded'],
      ['API Error: Request timed out.', 'connection'],
      ['API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}', 'rate-limit'],
      ['Claude AI usage limit reached|1764000000', 'usage-limit'],
      ["You've hit your limit · resets 3pm (Asia/Taipei)", 'usage-limit'],
      ['Invalid API key · Please run /login', 'auth'],
      ['OAuth token has expired. Please obtain a new token or refresh your existing token.', 'auth'],
      ['API Error: 404 model: claude-x-9 not found', 'model'],
      ["There's an issue with the selected model (claude-x-9). It may not exist or you may not have access to it.", 'model'],
      // Codex and OpenAI
      ['stream disconnected before completion: error sending request for url', 'connection'],
      ['exceeded retry limit, last status: 429 Too Many Requests', 'rate-limit'],
      ['You exceeded your current quota, please check your plan and billing details. (insufficient_quota, 429)', 'usage-limit'],
      ['The model `gpt-9` does not exist or you do not have access to it.', 'model'],
      ['unexpected status 502 Bad Gateway', 'overloaded'],
      ['Service Unavailable', 'overloaded'],
      // Gemini, open agents, Node
      ['429 RESOURCE_EXHAUSTED: Resource has been exhausted (e.g. check quota).', 'rate-limit'],
      ['Cannot connect to API: ConnectionRefused', 'other'],
      ['request to https://api.example.com failed, reason: connect ECONNREFUSED 127.0.0.1:443', 'connection'],
      ['read ECONNRESET', 'connection'],
      ['fetch failed', 'connection'],
      ['socket hang up', 'connection'],
      // Harness Relay's own: never tried again
      ['Timed out', 'other'],
      ['the CLI exited with code 1', 'other'],
      ['max_tokens: 500 is too many', 'other'],
      ['', 'other'],
    ];
    for (const [message, kind] of cases) expect(classifyRunError(message), message).toBe(kind);
  });

  it("reads a plan's limit only in a plan's words, and a status only as a status", () => {
    const cases: [string, RunErrorKind][] = [
      // OpenAI's transient rate limit, not a plan's: tried again.
      ['Rate limit reached for gpt-4o in organization org-x on tokens per min (TPM): Limit 30000, Used 30000.', 'rate-limit'],
      ['You have reached your usage limit for this week.', 'usage-limit'],
      ['usage_limit_reached', 'usage-limit'],
      // Limits that are no plan's, which no retry or move helps.
      ['Context limit reached', 'other'],
      ['max output tokens limit reached', 'other'],
      ['Spending limit reached', 'other'],
      // A stack trace's lines, a path, a version: no status.
      ['TypeError: cannot read x\n    at run (/usr/lib/node_modules/cli/cli.js:429:17)', 'other'],
      ['Error: boom\n    at index.js:401:3', 'other'],
      ['failed with cli 1.529.0', 'other'],
      ['wrote /tmp/run-401/out.txt', 'other'],
      ['request id req_429abc failed', 'other'],
      // Statuses as the CLIs write them.
      ['status 429.', 'rate-limit'],
      ['HTTP 401: Unauthorized', 'auth'],
      ['401 Incorrect API key provided', 'auth'],
      ['Error: 503 Service Unavailable', 'overloaded'],
      // A JSON field's own status, compact or not; never another field's number.
      ['{"error":{"code":429,"message":"slow down"}}', 'rate-limit'],
      ['{"status": 529, "error": "busy"}', 'overloaded'],
      ['{"statusCode":401}', 'auth'],
      ['{"line":429,"file":"cli.js"}', 'other'],
    ];
    for (const [message, kind] of cases) expect(classifyRunError(message), message).toBe(kind);
  });

  it("takes the CLI's own kind first", () => {
    expect(classifyRunError('Timed out', 'connection')).toBe('connection');
    expect(classifyRunError('API Error: 529 overloaded', 'usage-limit')).toBe('usage-limit');
  });

  it('reads a long message in linear time', () => {
    const long = `${'model '.repeat(20_000)}x`;
    const started = performance.now();
    for (const kind of [undefined]) classifyRunError(long + ' api_key'.repeat(5_000), kind);
    classifyRunError('connection '.repeat(50_000));
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('codexErrorKind', () => {
  it("maps codex's codexErrorInfo, a name or an object keyed by one", () => {
    expect(codexErrorKind('usageLimitExceeded')).toBe('usage-limit');
    expect(codexErrorKind({ httpConnectionFailed: {} })).toBe('connection');
    expect(codexErrorKind({ httpConnectionFailed: { httpStatusCode: null } })).toBe('connection');
    // A status says what it was: a 401 is no connection to try again, a 404 leaves the text to tell.
    expect(codexErrorKind({ httpConnectionFailed: { httpStatusCode: 502 } })).toBe('overloaded');
    expect(codexErrorKind({ responseStreamConnectionFailed: { httpStatusCode: 401 } })).toBe('auth');
    expect(codexErrorKind({ responseTooManyFailedAttempts: { httpStatusCode: 429 } })).toBe('rate-limit');
    expect(codexErrorKind({ httpConnectionFailed: { httpStatusCode: 404 } })).toBeUndefined();
    expect(codexErrorKind('rateLimitExceeded')).toBe('rate-limit');
    expect(codexErrorKind('modelNotFound')).toBe('model');
    expect(codexErrorKind('responseStreamDisconnected')).toBe('connection');
    expect(codexErrorKind('internalServerError')).toBe('overloaded');
    expect(codexErrorKind('unauthorized')).toBe('auth');
    expect(codexErrorKind('contextWindowExceeded')).toBeUndefined();
    expect(codexErrorKind(undefined)).toBeUndefined();
    expect(codexErrorKind(42)).toBeUndefined();
  });
});

const base: RecoveryInput = {
  kind: 'connection',
  aborted: false,
  said: false,
  canContinue: true,
  retries: 0,
  retryLimit: 2,
  switches: 0,
  switchLimit: 2,
  hasFallback: true,
};

describe('recoveryStep', () => {
  it('retries a kind that passes by itself, then moves, then fails', () => {
    for (const kind of RETRIED_KINDS) {
      expect(recoveryStep({ ...base, kind })).toBe('retry');
      expect(recoveryStep({ ...base, kind, retries: 2 })).toBe('switch');
      expect(recoveryStep({ ...base, kind, retries: 2, switches: 2 })).toBe('fail');
      expect(recoveryStep({ ...base, kind, retries: 2, hasFallback: false })).toBe('fail');
    }
  });

  it('moves at once for a kind a retry cannot help, and never retries it', () => {
    for (const kind of ['usage-limit', 'model', 'auth'] as const) {
      expect(recoveryStep({ ...base, kind })).toBe('switch');
      expect(recoveryStep({ ...base, kind, hasFallback: false })).toBe('fail');
    }
  });

  it('never after a stop, never for an error of no known kind, never where what was said would be said twice', () => {
    expect(recoveryStep({ ...base, aborted: true })).toBe('fail');
    expect(recoveryStep({ ...base, kind: 'other' })).toBe('fail');
    expect(recoveryStep({ ...base, said: true, canContinue: false })).toBe('fail');
    expect(recoveryStep({ ...base, said: true, canContinue: true })).toBe('retry');
  });

  it('with both limits at 0 lets every failure fail', () => {
    for (const kind of SWITCHED_KINDS) expect(recoveryStep({ ...base, kind, retryLimit: 0, switchLimit: 0 })).toBe('fail');
  });

  it('makes at most 1 + retries + switches attempts, a move never giving a retry back', () => {
    for (const kind of SWITCHED_KINDS)
      for (let retryLimit = 0; retryLimit <= 5; retryLimit++)
        for (let switchLimit = 0; switchLimit <= 5; switchLimit++) {
          let retries = 0;
          let switches = 0;
          let attempts = 1;
          for (;;) {
            const step = recoveryStep({ ...base, kind, retries, retryLimit, switches, switchLimit });
            if (step === 'fail') break;
            if (step === 'retry') retries++;
            else switches++;
            attempts++;
            expect(attempts).toBeLessThanOrEqual(1 + retryLimit + switchLimit);
          }
        }
  });
});

describe('retryDelayMs', () => {
  it('waits longer each time, at most 2 minutes', () => {
    expect([1, 2, 3, 4, 5, 9].map(retryDelayMs)).toEqual([10_000, 30_000, 90_000, 120_000, 120_000, 120_000]);
    expect(retryDelayMs(0)).toBe(10_000);
  });
});

describe('fallbackChoices', () => {
  const catalog = { ids: ['fable', 'opus', 'sonnet', 'haiku'], defaultModel: 'sonnet' };
  const choose = (kind: RunErrorKind, over: Partial<Parameters<typeof fallbackChoices>[0]> = {}) =>
    fallbackChoices({
      provider: 'claude',
      kind,
      current: { account: '', model: 'opus' },
      accounts: ['', 'work'],
      models: (a) => (a === '' ? catalog : undefined),
      placeOf: () => '',
      passedOver: new Set(),
      ...over,
    });

  it("tries the account's other models first (its default, then as listed), then the same model elsewhere", () => {
    expect(choose('overloaded')).toEqual([
      { account: '', model: 'sonnet' },
      { account: '', model: 'fable' },
      { account: '', model: 'haiku' },
      { account: 'work', model: 'opus' },
    ]);
    expect(choose('model')[0]).toEqual({ account: '', model: 'sonnet' });
  });

  it('tries the same model on another account first for a limit, and only that for a sign-in', () => {
    expect(choose('usage-limit')[0]).toEqual({ account: 'work', model: 'opus' });
    expect(choose('rate-limit')[0]).toEqual({ account: 'work', model: 'opus' });
    expect(choose('auth')).toEqual([{ account: 'work', model: 'opus' }]);
  });

  it('never for an error of no known kind, never back to what was tried, never elsewhere than where it ran', () => {
    expect(choose('other')).toEqual([]);
    const tried = new Set([
      assignmentKey('claude', { account: '', model: 'sonnet' }),
      assignmentKey('claude', { account: 'work', model: 'opus' }),
    ]);
    expect(choose('overloaded', { passedOver: tried })).toEqual([
      { account: '', model: 'fable' },
      { account: '', model: 'haiku' },
    ]);
    // A model of the user's own model connection never moves (each request is paid for, and another account changes
    // nothing there), and one of the CLI's own service never moves to a connection.
    const places: Record<string, string> = { 'lab/qwen': 'lab', 'lab/llama': 'lab', 'other/x': 'other' };
    const endpoint = { ids: ['lab/qwen', 'lab/llama', 'other/x', 'sonnet'], defaultModel: 'sonnet' };
    expect(
      choose('overloaded', { current: { account: '', model: 'lab/qwen' }, models: () => endpoint, placeOf: (m) => places[m ?? ''] ?? '' }),
    ).toEqual([]);
    expect(
      choose('usage-limit', { current: { account: '', model: 'lab/qwen' }, models: () => endpoint, placeOf: (m) => places[m ?? ''] ?? '' }),
    ).toEqual([]);
    expect(choose('overloaded', { models: () => endpoint, placeOf: (m) => places[m ?? ''] ?? '' })).toEqual([
      { account: '', model: 'sonnet' },
      { account: 'work', model: 'opus' },
    ]);
  });

  it("works without the account's models or other accounts, and moves between models only where it can tell what costs what", () => {
    expect(choose('overloaded', { accounts: [''], models: () => undefined })).toEqual([]);
    // A member on a default its catalog does not name: never another model (it could be the one that ran), but the
    // same default on another account.
    expect(choose('overloaded', { current: { account: '' }, models: () => ({ ids: ['opus', 'haiku'] }) })).toEqual([
      { account: 'work', model: undefined },
    ]);
    // An account billed by use (not among those a turn may move to): no other model, which may cost more; a move to a
    // plan's account still.
    expect(choose('overloaded', { accounts: ['work'] })).toEqual([{ account: 'work', model: 'opus' }]);
    expect(choose('overloaded', { current: { account: 'key', model: 'opus' }, accounts: ['', 'work'] })).toEqual([
      { account: '', model: 'opus' },
      { account: 'work', model: 'opus' },
    ]);
    // Accounts that cannot be told: nowhere.
    expect(choose('overloaded', { accounts: [] })).toEqual([]);
  });

  it('never moves a member left on the default to that same model under its name', () => {
    // The default ran: sonnet, named, is what failed.
    expect(effectiveAssignment({ account: '' }, catalog)).toEqual({ account: '', model: 'sonnet' });
    expect(effectiveAssignment({ account: '', model: 'opus' }, catalog)).toEqual({ account: '', model: 'opus' });
    expect(effectiveAssignment({ account: '' }, undefined)).toEqual({ account: '' });
    expect(choose('overloaded', { current: { account: '' } })).toEqual([
      { account: '', model: 'fable' },
      { account: '', model: 'opus' },
      { account: '', model: 'haiku' },
      { account: 'work', model: 'sonnet' },
    ]);
    expect(choose('usage-limit', { current: { account: '' } })[0]).toEqual({ account: 'work', model: 'sonnet' });
  });

  it("keeps to the failed model's maker on a CLI that runs several makers' models", () => {
    const copilot = { ids: ['claude-sonnet-4.5', 'gpt-5', 'gemini-2.5-pro', 'auto', 'claude-haiku-4.5'], defaultModel: 'gpt-5' };
    const on = (model: string) =>
      choose('overloaded', { provider: 'copilot', current: { account: '', model }, accounts: [''], models: () => copilot });
    expect(on('claude-sonnet-4.5')).toEqual([{ account: '', model: 'claude-haiku-4.5' }]);
    expect(on('gpt-5')).toEqual([]);
    // A model that names no maker never moves to another model there: any might be another maker's, billed otherwise.
    expect(on('auto')).toEqual([]);
    // On a CLI of one maker, a model that does not say it moves within that CLI's models.
    expect(choose('overloaded', { current: { account: '', model: 'best' }, accounts: [''] }).map((a) => a.model)).toEqual([
      'sonnet',
      'fable',
      'opus',
      'haiku',
    ]);
    expect(
      [
        'opus',
        'claude-opus-4-1',
        'gpt-5.1-codex',
        'o3',
        'gemini-3-pro',
        'grok-4',
        'muse-1',
        'lab/llama-3',
        'auto',
        'default',
        undefined,
      ].map(modelMaker),
    ).toEqual(['anthropic', 'anthropic', 'openai', 'openai', 'google', 'xai', 'meta', 'meta', undefined, undefined, undefined]);
  });
});

describe('movableAccounts', () => {
  it('moves only to accounts not known to be signed out, never to one on an API key billed by use', () => {
    const account = (id: string, loggedIn: boolean | null, usingStoredApiKey = false, method?: string) => ({
      id,
      auth: { loggedIn, ...(method ? { method } : {}) },
      usingStoredApiKey,
    });
    expect(
      movableAccounts(
        [
          account('', true),
          account('work', null),
          account('out', false),
          account('key', true, true),
          account('env', true),
          account('keyOut', false, true),
          // Codex signed in with a key through Settings (`codex login --with-api-key`), Claude Code on one.
          account('codexKey', true, false, 'an API key - sk-proj-***'),
          account('claudeKey', true, false, 'api_key'),
          account('chatgpt', true, false, 'ChatGPT'),
        ],
        (id) => id === 'env',
      ),
    ).toEqual(['', 'work', 'chatgpt']);
    expect(['an API key - sk-***', 'api_key', 'apiKey', 'console', 'ChatGPT', 'claude.ai', undefined].map(billedSignIn)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe('freshSessionRetry', () => {
  it('starts a fresh session once a turn, for an error of no known kind on a resumed session, before anything was said', () => {
    expect(freshSessionRetry('other', true, false, false)).toBe(true);
    expect(freshSessionRetry('other', true, false, true)).toBe(false);
    expect(freshSessionRetry('other', true, true, false)).toBe(false);
    expect(freshSessionRetry('other', false, false, false)).toBe(false);
    for (const kind of SWITCHED_KINDS) expect(freshSessionRetry(kind, true, false, false)).toBe(false);
  });

  it('starts a fresh session for a kind retried once a retry of it in the resumed session failed too', () => {
    for (const kind of RETRIED_KINDS) {
      expect(freshSessionRetry(kind, true, false, false, true)).toBe(true);
      expect(freshSessionRetry(kind, true, false, true, true)).toBe(false);
      expect(freshSessionRetry(kind, true, true, false, true)).toBe(false);
      expect(freshSessionRetry(kind, false, false, false, true)).toBe(false);
    }
    for (const kind of SWITCHED_KINDS.filter((k) => !RETRIED_KINDS.includes(k)))
      expect(freshSessionRetry(kind, true, false, false, true)).toBe(false);
  });
});

describe('resumesAfterRestart', () => {
  it('carries a run on while restarts are left', () => {
    expect(resumesAfterRestart(0, 2)).toBe(true);
    expect(resumesAfterRestart(1, 2)).toBe(true);
    expect(resumesAfterRestart(2, 2)).toBe(false);
    expect(resumesAfterRestart(0, 0)).toBe(false);
  });

  it('passes a model over for ten minutes', () => {
    expect(COOLDOWN_MS).toBe(600_000);
  });
});
