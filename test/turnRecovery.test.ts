import { describe, expect, it } from 'vitest';
import {
  COOLDOWN_MS,
  RETRIED_KINDS,
  SWITCHED_KINDS,
  assignmentKey,
  classifyRunError,
  codexErrorKind,
  fallbackChoices,
  freshSessionRetry,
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
    expect(codexErrorKind({ httpConnectionFailed: { httpStatusCode: 502 } })).toBe('connection');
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
    // A model of the user's own endpoint stays on it, and one of the CLI's own service never moves to an endpoint.
    const places: Record<string, string> = { 'lab/qwen': 'lab', 'lab/llama': 'lab', 'other/x': 'other' };
    const endpoint = { ids: ['lab/qwen', 'lab/llama', 'other/x', 'sonnet'], defaultModel: 'sonnet' };
    expect(
      choose('overloaded', { current: { account: '', model: 'lab/qwen' }, models: () => endpoint, placeOf: (m) => places[m ?? ''] ?? '' }),
    ).toEqual([
      { account: '', model: 'lab/llama' },
      { account: 'work', model: 'lab/qwen' },
    ]);
    expect(choose('overloaded', { models: () => endpoint, placeOf: (m) => places[m ?? ''] ?? '' })).toEqual([
      { account: '', model: 'sonnet' },
      { account: 'work', model: 'opus' },
    ]);
  });

  it("works without the account's models or other accounts", () => {
    expect(choose('overloaded', { accounts: [''], models: () => undefined })).toEqual([]);
    expect(choose('overloaded', { current: { account: '' } })[0]).toEqual({ account: '', model: 'sonnet' });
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
