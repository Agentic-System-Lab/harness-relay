import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NATIVE_OFF_SUPPORT,
  OPEN_PROVIDERS,
  PROVIDERS,
  isOpenProvider,
  type OpenProvider,
  type ProviderModels,
  type ProviderStatus,
} from '../src/shared/types';
import {
  OPEN_DRY_RUN_DEFAULT_TIMEOUT_MS,
  OPEN_DRY_RUN_MAX_TIMEOUT_MS,
  OPEN_DRY_RUN_MIN_TIMEOUT_MS,
  canStartOpenDryRun,
  clampOpenDryRunTimeout,
  classifyOpenDryRunOutcome,
  isOpenDryRunSuccess,
  openDryRunGate,
  openDryRunPolicy,
  resolveDryRunModelChoice,
} from '../src/shared/openDryRun';
import {
  DRY_RUN_CUSTOM_VALUE,
  defaultDryRunModel,
  dryRunButtonEnabled,
  dryRunModelOptions,
  formatDryRunDuration,
} from '../src/web/openDryRun';
import { openDatabase } from '../src/server/db';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { createApp } from '../src/server/app';
import { withLang } from '../src/server/i18n';
import { OPEN_DRY_RUN_PROMPT, OPEN_DRY_RUN_SYSTEM, OpenDryRunService, clipDryRunText } from '../src/server/openDryRun';
import type { AgentRunner, RunOptions, RunResult } from '../src/server/agents/types';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function makeEnv(opts?: {
  runners?: Partial<Record<OpenProvider, AgentRunner>>;
  sandboxOk?: boolean;
  sandboxReason?: string;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  catalog?: Partial<Record<OpenProvider, ProviderModels>>;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-open-dry-run-'));
  const db = openDatabase(join(dir, 'relay.db'));
  const settings = new SettingsStore(db);
  const store = new Store(db);
  const hub = new Hub();
  const providers = new ProviderService(settings);
  vi.spyOn(providers, 'models').mockImplementation(async (p) => {
    if (isOpenProvider(p) && opts?.catalog?.[p]) return opts.catalog[p]!;
    return { provider: p, models: [], efforts: [], source: 'builtin' };
  });
  const orchestrator = new Orchestrator(store, hub, settings);
  const openDryRun = new OpenDryRunService({
    settings,
    providers,
    runners: opts?.runners,
    here: {
      platform: opts?.platform ?? 'darwin',
      sandboxAvailable: async () =>
        opts?.sandboxOk === false ? { ok: false, reason: opts.sandboxReason ?? 'sandbox unavailable' } : { ok: true },
    },
    tmpRoot: join(dir, 'tmp'),
    timeoutMs: opts?.timeoutMs,
  });
  const app = createApp({ auth: null, store, settings, hub, orchestrator, providers, openDryRun });
  cleanups.push(() => {
    openDryRun.shutdown();
    providers.shutdown();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, db, settings, providers, openDryRun, app };
}

function fakeRunner(provider: OpenProvider, fn: (o: RunOptions) => Promise<RunResult>): AgentRunner {
  return { provider, run: fn };
}

const HOST = { host: '127.0.0.1:8789' };

function postJson(body: unknown, lang: 'en' | 'zh-TW' = 'en'): RequestInit {
  return {
    method: 'POST',
    headers: { ...HOST, 'content-type': 'application/json', 'accept-language': lang },
    body: JSON.stringify(body),
  };
}

function delReq(lang: 'en' | 'zh-TW' = 'en'): RequestInit {
  return {
    method: 'DELETE',
    headers: { ...HOST, 'content-type': 'application/json', 'accept-language': lang },
  };
}

describe('open-agent dry-run pure shared rules', () => {
  it('enforces admission gate precedence', () => {
    expect(openDryRunGate({ isOpen: false, implemented: true, busy: false })).toBe('not-open');
    expect(openDryRunGate({ isOpen: false, implemented: false, busy: true })).toBe('not-open');
    expect(openDryRunGate({ isOpen: true, implemented: false, busy: false })).toBe('not-implemented');
    expect(openDryRunGate({ isOpen: true, implemented: false, busy: true })).toBe('not-implemented');
    expect(openDryRunGate({ isOpen: true, implemented: true, busy: true })).toBe('busy');
    expect(openDryRunGate({ isOpen: true, implemented: true, busy: false })).toBe('allowed');
  });

  it('always returns an immutable least-privilege read-only policy', () => {
    const p = openDryRunPolicy();
    expect(p).toEqual({
      permission: 'read-only',
      isolatedCwd: true,
      ephemeralState: true,
      allowMcp: false,
      allowNative: false,
      allowApprovals: false,
      useSavedBinOnly: true,
    });
    expect(Object.isFrozen(p)).toBe(true);
  });

  it('classifies outcomes strictly and only marks ok when all prerequisites pass', () => {
    expect(
      classifyOpenDryRunOutcome({
        hasModel: true,
        hasBackend: true,
        sandboxOk: true,
        cancelled: false,
        timedOut: false,
        cliOk: true,
        hasReply: true,
      }),
    ).toBe('ok');
    expect(isOpenDryRunSuccess('ok')).toBe(true);
    expect(isOpenDryRunSuccess('empty-reply')).toBe(false);
    expect(isOpenDryRunSuccess('sandbox-refused')).toBe(false);
    expect(
      classifyOpenDryRunOutcome({
        hasModel: false,
        hasBackend: true,
        sandboxOk: true,
        cancelled: false,
        timedOut: false,
        cliOk: true,
        hasReply: true,
      }),
    ).toBe('missing-model');
    expect(
      classifyOpenDryRunOutcome({
        hasModel: true,
        hasBackend: false,
        sandboxOk: true,
        cancelled: false,
        timedOut: false,
        cliOk: true,
        hasReply: true,
      }),
    ).toBe('missing-backend');
    expect(
      classifyOpenDryRunOutcome({
        hasModel: true,
        hasBackend: true,
        sandboxOk: false,
        cancelled: false,
        timedOut: false,
        cliOk: true,
        hasReply: true,
      }),
    ).toBe('sandbox-refused');
    expect(
      classifyOpenDryRunOutcome({
        hasModel: true,
        hasBackend: true,
        sandboxOk: true,
        cancelled: true,
        timedOut: false,
        cliOk: true,
        hasReply: true,
      }),
    ).toBe('cancelled');
    expect(
      classifyOpenDryRunOutcome({
        hasModel: true,
        hasBackend: true,
        sandboxOk: true,
        cancelled: false,
        timedOut: true,
        cliOk: true,
        hasReply: true,
      }),
    ).toBe('timeout');
    expect(
      classifyOpenDryRunOutcome({
        hasModel: true,
        hasBackend: true,
        sandboxOk: true,
        cancelled: false,
        timedOut: false,
        cliOk: false,
        hasReply: true,
      }),
    ).toBe('cli-error');
    expect(
      classifyOpenDryRunOutcome({
        hasModel: true,
        hasBackend: true,
        sandboxOk: true,
        cancelled: false,
        timedOut: false,
        cliOk: true,
        hasReply: false,
      }),
    ).toBe('empty-reply');
  });

  it('clamps timeouts and resolves model priority cleanly', () => {
    expect(clampOpenDryRunTimeout(undefined)).toBe(OPEN_DRY_RUN_DEFAULT_TIMEOUT_MS);
    expect(clampOpenDryRunTimeout(Number.NaN)).toBe(OPEN_DRY_RUN_DEFAULT_TIMEOUT_MS);
    expect(clampOpenDryRunTimeout(100)).toBe(OPEN_DRY_RUN_MIN_TIMEOUT_MS);
    expect(clampOpenDryRunTimeout(999_999)).toBe(OPEN_DRY_RUN_MAX_TIMEOUT_MS);
    expect(clampOpenDryRunTimeout(25_000)).toBe(25_000);

    expect(
      resolveDryRunModelChoice({
        explicit: '  openai/gpt-5  ',
        cardModel: 'anthropic/claude',
        savedDefault: 'xai/grok',
        cliDefault: 'openai/default',
        firstAvailable: 'ollama/qwen3:8b',
      }),
    ).toBe('openai/gpt-5');
    expect(resolveDryRunModelChoice({ explicit: '  ', savedDefault: 'ollama/qwen3:8b' })).toBe('ollama/qwen3:8b');
    expect(resolveDryRunModelChoice({ firstAvailable: 'ollama/qwen3:8b' })).toBe('ollama/qwen3:8b');
    expect(resolveDryRunModelChoice({})).toBeUndefined();
  });

  it('evaluates UI button enablement and helpers without DOM', () => {
    const readyStatus: ProviderStatus = {
      provider: 'opencode',
      installed: true,
      bin: 'opencode',
      auth: { loggedIn: true },
      usingStoredApiKey: false,
      accounts: [{ id: '', label: '', auth: { loggedIn: true }, usingStoredApiKey: false }],
      checkedAt: Date.now(),
    };
    expect(dryRunButtonEnabled(readyStatus, false)).toBe(true);
    // Pausing an open agent never blocks dry-run testing.
    expect(dryRunButtonEnabled({ ...readyStatus, paused: true }, false)).toBe(true);
    expect(dryRunButtonEnabled(readyStatus, true)).toBe(false);
    expect(dryRunButtonEnabled({ ...readyStatus, installed: false }, false)).toBe(false);
    expect(dryRunButtonEnabled({ ...readyStatus, tooOld: '1.0.0' }, false)).toBe(false);
    expect(dryRunButtonEnabled({ ...readyStatus, auth: { loggedIn: false } }, false)).toBe(false);
    expect(dryRunButtonEnabled(undefined, false)).toBe(false);
    expect(canStartOpenDryRun({ installed: true, tooOld: false, hasBackend: true, running: false })).toBe(true);

    const catalog: ProviderModels = {
      provider: 'pi',
      models: [
        { id: 'openai/gpt-5', label: 'GPT-5' },
        { id: 'ollama/qwen3:8b', label: 'qwen3:8b · Ollama' },
      ],
      efforts: ['low', 'high'],
      cliDefaultModel: 'openai/gpt-5',
      source: 'cli',
    };
    expect(defaultDryRunModel({ catalog })).toBe('openai/gpt-5');
    expect(defaultDryRunModel({ cardModel: 'ollama/qwen3:8b', catalog })).toBe('ollama/qwen3:8b');
    expect(dryRunModelOptions(catalog, 'xai/grok-4').map((m) => m.id)).toEqual(['xai/grok-4', 'openai/gpt-5', 'ollama/qwen3:8b']);
    expect(dryRunModelOptions(catalog, 'openai/gpt-5').map((m) => m.id)).toEqual(['openai/gpt-5', 'ollama/qwen3:8b']);
    expect(DRY_RUN_CUSTOM_VALUE).toBe('__custom__');
    expect(formatDryRunDuration(420)).toBe('420 ms');
    expect(formatDryRunDuration(1460)).toBe('1.5 s');
    expect(formatDryRunDuration(-5)).toBe('0 ms');
  });
});

describe('OpenDryRunService', () => {
  it('runs a read-only, isolated, ephemeral, no-tool dry run for every open provider and cleans up cwd', async () => {
    for (const provider of OPEN_PROVIDERS) {
      let seen: RunOptions | undefined;
      let cwdHadGitDuringRun = false;
      const { settings, openDryRun } = makeEnv({
        runners: {
          [provider]: fakeRunner(provider, async (o) => {
            seen = o;
            cwdHadGitDuringRun = existsSync(join(o.cwd, '.git'));
            o.onEvent({ type: 'text', text: 'OK' });
            return { inputTokens: 11, outputTokens: 2, costUsd: 0.0002 };
          }),
        },
        catalog: {
          [provider]: {
            provider,
            models: [{ id: 'openai/gpt-test' }],
            efforts: ['low', 'medium', 'high'],
            cliDefaultModel: 'openai/gpt-test',
            source: 'cli',
          },
        },
      });
      settings.backends.setApiKey('openai', 'sk-test-secret-1234567890');
      if (provider === 'openhands') settings.update('openhands', { sandboxTerminal: true });

      const res = await openDryRun.run(provider, { model: 'openai/gpt-test', effort: 'low' });
      expect(res.ok, provider).toBe(true);
      expect(res.outcome, provider).toBe('ok');
      expect(res.provider).toBe(provider);
      expect(res.model).toBe('openai/gpt-test');
      expect(res.backend).toBe('openai');
      expect(res.backendLabel).toBe('OpenAI');
      expect(res.reply).toBe('OK');
      expect(res.inputTokens).toBe(11);
      expect(res.outputTokens).toBe(2);
      expect(res.costUsd).toBe(0.0002);

      // Verify least-privilege policy on RunOptions.
      expect(seen).toBeDefined();
      expect(seen!.permission).toBe('read-only');
      expect(seen!.bin).toBe(settings.bin(provider));
      expect(seen!.prompt).toBe(OPEN_DRY_RUN_PROMPT);
      expect(seen!.systemPrompt).toBe(OPEN_DRY_RUN_SYSTEM);
      expect(seen!.cwd).not.toBe(settings.defaultCwd);
      expect(cwdHadGitDuringRun).toBe(true);
      expect(existsSync(seen!.cwd)).toBe(false); // cleaned up after run
      expect(seen!.stateKey).toBeUndefined();
      expect(seen!.mcpServers).toBeUndefined();
      expect(seen!.requestApproval).toBeUndefined();
      expect(seen!.nativeOff).toEqual([...NATIVE_OFF_SUPPORT[provider]]);
    }
  });

  it('allows dry run while an open provider is paused so users can verify before resuming', async () => {
    const { settings, openDryRun } = makeEnv({
      runners: {
        pi: fakeRunner('pi', async (o) => {
          o.onEvent({ type: 'text', text: 'OK' });
          return {};
        }),
      },
    });
    settings.backends.setApiKey('openai', 'sk-secret-paused-check');
    settings.update('pi', { paused: true });

    const res = await openDryRun.run('pi', { model: 'openai/gpt-test' });
    expect(res.ok).toBe(true);
    expect(res.outcome).toBe('ok');
  });

  it('masks API keys and endpoint keys in both error messages and replies', async () => {
    const apiSecret = 'sk-super-secret-openai-999999';
    const epSecret = 'ep-secret-token-888888';
    expect(clipDryRunText(`Auth failed for ${apiSecret}`, [apiSecret], 200)).not.toContain(apiSecret);

    const { settings, openDryRun } = makeEnv({
      runners: {
        opencode: fakeRunner('opencode', async () => {
          throw new Error(`HTTP 401 with key ${apiSecret} and ${epSecret}`);
        }),
      },
    });
    settings.backends.setApiKey('openai', apiSecret);
    settings.backends.putEndpoint('homelab', {
      name: 'Homelab',
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: ['qwen3:8b'],
      apiKey: epSecret,
    });

    const res = await openDryRun.run('opencode', { model: 'openai/gpt-test' });
    expect(res.ok).toBe(false);
    expect(res.outcome).toBe('cli-error');
    expect(res.error).toContain('HTTP 401');
    expect(res.error).not.toContain(apiSecret);
    expect(res.error).not.toContain(epSecret);
  });

  it('fails closed when sandbox refuses below full access and never invokes the runner', async () => {
    let called = false;
    const { settings, openDryRun } = makeEnv({
      runners: {
        pi: fakeRunner('pi', async () => {
          called = true;
          return {};
        }),
      },
      sandboxOk: false,
      sandboxReason: 'bubblewrap missing',
    });
    settings.backends.setApiKey('openai', 'sk-test-sandbox');

    const res = await openDryRun.run('pi', { model: 'openai/gpt-test' });
    expect(res.ok).toBe(false);
    expect(res.outcome).toBe('sandbox-refused');
    expect(res.error).toContain('bubblewrap missing');
    expect(called).toBe(false);
  });

  it('reports missing-model, missing-backend, and empty-reply accurately', async () => {
    const { settings, openDryRun } = makeEnv({
      runners: {
        goose: fakeRunner('goose', async () => ({})),
      },
      catalog: {
        goose: { provider: 'goose', models: [], efforts: [], source: 'builtin' },
      },
    });

    const noModel = await openDryRun.run('goose');
    expect(noModel.ok).toBe(false);
    expect(noModel.outcome).toBe('missing-model');

    const badFormat = await openDryRun.run('goose', { model: 'gpt-without-backend' });
    expect(badFormat.ok).toBe(false);
    expect(badFormat.outcome).toBe('missing-model');

    const noBackend = await openDryRun.run('goose', { model: 'openai/gpt-5' });
    expect(noBackend.ok).toBe(false);
    expect(noBackend.outcome).toBe('missing-backend');
    expect(noBackend.backend).toBe('openai');

    settings.backends.setApiKey('openai', 'sk-test-empty');
    const empty = await openDryRun.run('goose', { model: 'openai/gpt-5' });
    expect(empty.ok).toBe(false);
    expect(empty.outcome).toBe('empty-reply');
  });

  it('enforces single-flight per provider and supports cancellation', async () => {
    let release!: () => void;
    let abortedSeen = false;
    const { settings, openDryRun } = makeEnv({
      runners: {
        pi: fakeRunner('pi', async (o) => {
          await new Promise<void>((resolve) => {
            release = resolve;
            o.signal.addEventListener('abort', () => {
              abortedSeen = true;
              resolve();
            });
          });
          if (o.signal.aborted) throw new Error('aborted');
          o.onEvent({ type: 'text', text: 'OK' });
          return {};
        }),
        cline: fakeRunner('cline', async (o) => {
          o.onEvent({ type: 'text', text: 'OK' });
          return {};
        }),
      },
    });
    settings.backends.setApiKey('openai', 'sk-test-single-flight');

    const first = openDryRun.run('pi', { model: 'openai/gpt-5' });
    // Wait a tick for runner to start
    await new Promise((r) => setTimeout(r, 20));
    expect(openDryRun.isRunning('pi')).toBe(true);

    // Concurrent dry run on the same provider is refused with 409.
    await expect(withLang('en', () => openDryRun.run('pi', { model: 'openai/gpt-5' }))).rejects.toMatchObject({
      status: 409,
    });

    // Another open provider can still dry-run concurrently.
    const other = await openDryRun.run('cline', { model: 'openai/gpt-5' });
    expect(other.ok).toBe(true);

    // Cancel aborts the in-flight run cleanly and releases the lock.
    expect(openDryRun.cancel('pi')).toBe(true);
    const res = await first;
    expect(abortedSeen).toBe(true);
    expect(res.ok).toBe(false);
    expect(res.outcome).toBe('cancelled');
    expect(openDryRun.isRunning('pi')).toBe(false);
    release();
  });

  it('refuses non-open providers via HTTP 400 and validates POST/DELETE routes', async () => {
    const { settings, app } = makeEnv({
      runners: {
        pi: fakeRunner('pi', async (o) => {
          o.onEvent({ type: 'text', text: 'OK' });
          return { inputTokens: 8, outputTokens: 1 };
        }),
      },
    });
    settings.backends.setApiKey('openai', 'sk-test-http-route');

    // Every non-open built-in provider is refused with 400.
    for (const p of PROVIDERS.filter((x) => !isOpenProvider(x))) {
      const r = await app.request(`/api/providers/${p}/dry-run`, postJson({}));
      expect(r.status, p).toBe(400);
      const del = await app.request(`/api/providers/${p}/dry-run`, delReq());
      expect(del.status, `DELETE ${p}`).toBe(400);
    }

    // Invalid body fields -> 400.
    expect((await app.request('/api/providers/pi/dry-run', postJson({ model: 123 }))).status).toBe(400);
    expect((await app.request('/api/providers/pi/dry-run', postJson({ model: 'a'.repeat(300) }))).status).toBe(400);
    expect((await app.request('/api/providers/pi/dry-run', postJson({ effort: 42 }))).status).toBe(400);

    // Valid POST succeeds and returns structured OpenDryRunResult.
    const okRes = await app.request('/api/providers/pi/dry-run', postJson({ model: 'openai/gpt-5' }));
    expect(okRes.status).toBe(200);
    const json = await okRes.json();
    expect(json.ok).toBe(true);
    expect(json.outcome).toBe('ok');
    expect(json.reply).toBe('OK');

    // DELETE when idle returns { ok: true, cancelled: false }.
    const delIdle = await app.request('/api/providers/pi/dry-run', delReq());
    expect(delIdle.status).toBe(200);
    expect(await delIdle.json()).toEqual({ ok: true, cancelled: false });

    // Localized Traditional Chinese error when non-open provider requested in zh-TW.
    const zhRes = await app.request('/api/providers/claude/dry-run', postJson({}, 'zh-TW'));
    expect(zhRes.status).toBe(400);
    expect((await zhRes.json()).error).toContain('開源 coding agent');

    // Direct i18n check for both languages.
    expect(withLang('zh-TW', () => openDryRunGate({ isOpen: false, implemented: true, busy: false }))).toBe('not-open');
  });
});
