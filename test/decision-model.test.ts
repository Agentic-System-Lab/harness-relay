import { describe, expect, it } from 'vitest';
import type { DecisionModelSettings, DecisionUsage } from '../src/shared/types';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import {
  askDecision,
  decideApproval,
  decideFirstQuestionSolo,
  decideGroup,
  decideKeepTeam,
  decideLeadReviewNeeded,
  decideRoundContinue,
  normalizeAnswer,
  resolveSystemOneModel,
  selectFirstQuestionExamples,
  testDecisionEndpoint,
  type DecisionDeps,
} from '../src/server/decisionModel';
import { parseOllayaListOutput, recommendedDecisionPreset, selectOllayaAsset } from '../src/server/decisionSetup';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import type { SecretStore } from '../src/server/secrets';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { validLabs } from '../src/server/validate';
import { decisionChanged, decisionDraft, decisionFormFrom } from '../src/web/labs';

function memoryKeyring(): SecretStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    storage: 'encrypted',
    map,
    get: (k) => map.get(k) ?? null,
    set: (k, v) => void map.set(k, v),
    delete: (k) => void map.delete(k),
  };
}

function mockDeps(
  handler: (url: URL, init: { method?: string; headers?: Record<string, string>; body?: string }) => { status: number; body: unknown },
  extra?: Partial<DecisionDeps>,
): DecisionDeps {
  return {
    send: async (url, req) => {
      const res = handler(url, { method: req.method, headers: req.headers, body: req.body });
      return new Response(typeof res.body === 'string' ? res.body : JSON.stringify(res.body), {
        status: res.status,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    net: { lookup: async () => ['127.0.0.1'] },
    relayPorts: () => [8787],
    own: () => ['127.0.0.1'],
    ...extra,
  };
}

describe('decisionModel', () => {
  it('normalizes choice, yes_no, score, and abstain answers strictly', () => {
    const choiceQ = { type: 'choice' as const, instructions: 'pick', criteria: { keep: 'k', redesign: 'r' } };
    expect(normalizeAnswer(choiceQ, { choice: 'keep', probability: 0.92 })).toEqual({
      value: 'keep',
      confidence: 0.92,
      abstain: false,
    });
    // ollaya reports margin (p1-p2) in `confidence` and calibrated probability in `probabilities[choice]`
    expect(
      normalizeAnswer(choiceQ, {
        choice: 'keep',
        confidence: 0.72,
        probabilities: { keep: 0.86, redesign: 0.14 },
      }),
    ).toEqual({
      value: 'keep',
      confidence: 0.86,
      abstain: false,
    });
    expect(resolveSystemOneModel('laya', 'New conversation first message:\n說個笑話')).toBe('laya:multilingual');
    expect(resolveSystemOneModel('laya', 'New conversation first message:\nTell me a joke')).toBe('laya');
    expect(resolveSystemOneModel('winnow:e4b', '說個笑話')).toBe('winnow:e4b');
    expect(normalizeAnswer(choiceQ, { choice: 'unknown', probability: 0.99 })).toBeUndefined();
    expect(normalizeAnswer(choiceQ, { choice: 'keep', probability: 0.9, abstain: true })).toEqual({
      value: '',
      confidence: 0.9,
      abstain: true,
    });

    const ynQ = { type: 'yes_no' as const, instructions: 'safe?' };
    expect(normalizeAnswer(ynQ, { answer: 'yes', confidence: 0.88 })).toEqual({
      value: true,
      confidence: 0.88,
      abstain: false,
    });
    expect(normalizeAnswer(ynQ, { answer: 'no', confidence: 0.91 })).toEqual({
      value: false,
      confidence: 0.91,
      abstain: false,
    });

    const scoreQ = { type: 'score' as const, instructions: 'risk', min: 0, max: 10 };
    expect(normalizeAnswer(scoreQ, { value: 3, confidence: 0.8 })).toEqual({
      value: 3,
      confidence: 0.8,
      abstain: false,
    });
    expect(normalizeAnswer(scoreQ, { value: 15, confidence: 0.8 })).toBeUndefined();
    expect(normalizeAnswer(scoreQ, { value: '', confidence: 0.9 })).toBeUndefined();
    expect(normalizeAnswer(scoreQ, { value: '   ', confidence: 0.9 })).toBeUndefined();
    expect(normalizeAnswer(scoreQ, { value: false, confidence: 0.9 })).toBeUndefined();
    expect(normalizeAnswer(scoreQ, { value: true, confidence: 0.9 })).toBeUndefined();
  });

  it('calls SystemOne /v1/systemone with optional Bearer token, tests connectivity, and refuses own relay port', async () => {
    let seenUrl = '';
    let seenAuth = '';
    const deps = mockDeps((url, init) => {
      seenUrl = url.href;
      seenAuth = init.headers?.Authorization ?? '';
      return {
        status: 200,
        body: {
          answers: {
            team_action: { choice: 'keep', probability: 0.93, abstain: false },
            ping: { choice: 'yes', probability: 0.95, abstain: false },
          },
        },
      };
    });
    const cfg: DecisionModelSettings = {
      backend: 'systemone',
      presetId: 'laya-multilingual',
      url: 'http://127.0.0.1:8000',
      apiKey: 'secret-token',
      systemoneModel: 'convaiinnovations/laya-multilingual',
      minConfidence: 0.85,
    };
    const res = await decideKeepTeam(
      cfg,
      {
        question: 'Can you add a unit test for that function?',
        agents: [{ name: 'Claude', provider: 'claude', role: 'TypeScript engineer' }],
        mode: 'relay',
      },
      undefined,
      deps,
    );
    expect(res).toBe('keep');
    expect(seenUrl).toBe('http://127.0.0.1:8000/v1/systemone');
    expect(seenAuth).toBe('Bearer secret-token');

    const probe = await testDecisionEndpoint(cfg, undefined, deps);
    expect(probe.ok).toBe(true);

    // SSRF guard: pointing at Harness Relay's own port fails closed
    const ownPortCfg: DecisionModelSettings = { backend: 'systemone', url: 'http://127.0.0.1:8787' };
    const blocked = await askDecision(ownPortCfg, 'test', { q: { type: 'yes_no', instructions: '?' } }, undefined, deps);
    expect(blocked).toBeUndefined();
  });

  it('fails closed on low confidence or abstain for Keep-Team and Approve-for-me', async () => {
    const cfg: DecisionModelSettings = { backend: 'systemone', url: 'http://127.0.0.1:8000', minConfidence: 0.85 };
    const lowConf = mockDeps(() => ({
      status: 200,
      body: { answers: { team_action: { choice: 'keep', probability: 0.72, abstain: false } } },
    }));
    expect(
      await decideKeepTeam(
        cfg,
        { question: 'hi', agents: [{ name: 'A', provider: 'claude', role: 'dev' }], mode: 'relay' },
        undefined,
        lowConf,
      ),
    ).toBeUndefined();

    // Approve-for-me requires BOTH action === 'approve' AND safe === true above threshold
    const approveOnlyAction = mockDeps(() => ({
      status: 200,
      body: {
        answers: {
          action: { choice: 'approve', confidence: 0.95, abstain: false },
          safe: { value: false, confidence: 0.9, abstain: false },
        },
      },
    }));
    expect(
      await decideApproval(
        cfg,
        {
          request: { kind: 'command', command: 'rm -rf /tmp/foo', detail: 'rm -rf /tmp/foo' },
          messages: [],
          agent: { name: 'Claude', provider: 'claude' },
          permission: 'edit',
          cwds: ['/repo'],
        },
        undefined,
        approveOnlyAction,
      ),
    ).toBeUndefined();

    const approveBoth = mockDeps(() => ({
      status: 200,
      body: {
        answers: {
          action: { choice: 'approve', confidence: 0.96, abstain: false },
          safe: { value: true, confidence: 0.94, abstain: false },
        },
      },
    }));
    const verdict = await decideApproval(
      cfg,
      {
        request: { kind: 'command', command: 'npm test', detail: 'npm test' },
        messages: [],
        agent: { name: 'Claude', provider: 'claude' },
        permission: 'edit',
        cwds: ['/repo'],
      },
      undefined,
      approveBoth,
    );
    expect(verdict?.approve).toBe(true);

    // Requests outside the sandbox always escalate without trusting the decision model
    let outsideCalled = false;
    const outsideDeps = mockDeps(() => {
      outsideCalled = true;
      return {
        status: 200,
        body: {
          answers: {
            action: { choice: 'approve', confidence: 0.99, abstain: false },
            safe: { value: true, confidence: 0.99, abstain: false },
          },
        },
      };
    });
    expect(
      await decideApproval(
        cfg,
        {
          request: { kind: 'command', command: 'cat /etc/hosts', detail: 'cat /etc/hosts', outsideSandbox: true },
          messages: [],
          agent: { name: 'Claude', provider: 'claude' },
          permission: 'edit',
          cwds: ['/repo'],
        },
        undefined,
        outsideDeps,
      ),
    ).toBeUndefined();
    expect(outsideCalled).toBe(false);
  });

  it('classifies sidebar groups via SystemOne and leaves titles to the lead agent', async () => {
    const s1Cfg: DecisionModelSettings = { backend: 'systemone', url: 'http://127.0.0.1:8000' };
    const s1Deps = mockDeps(() => ({
      status: 200,
      body: { answers: { group: { choice: 'g1', confidence: 0.91, abstain: false } } },
    }));
    const s1Out = await decideGroup(
      s1Cfg,
      {
        question: 'Fix the flaky Playwright test',
        groups: [
          { id: 'grp-docs', name: 'Docs', examples: ['Update README'] },
          { id: 'grp-qa', name: 'QA', examples: ['Fix e2e spec'] },
        ],
      },
      undefined,
      s1Deps,
    );
    expect(s1Out).toEqual({ handledGroup: true, groupId: 'grp-qa' });
  });

  it('never skips Lead Review when files changed or checks failed, and never skips round 1', async () => {
    const cfg: DecisionModelSettings = { backend: 'systemone', url: 'http://127.0.0.1:8000' };
    const skipDeps = mockDeps(() => ({
      status: 200,
      body: {
        answers: {
          needs_review: { value: false, confidence: 0.97, abstain: false },
          discussion: { choice: 'converged', confidence: 0.96, abstain: false },
        },
      },
    }));

    expect(
      await decideLeadReviewNeeded(
        cfg,
        { replies: [{ author: 'Claude', text: 'Edited file', changedFiles: ['src/a.ts'] }], hasFailedChecks: false },
        undefined,
        skipDeps,
      ),
    ).toBe('review');

    expect(
      await decideLeadReviewNeeded(
        cfg,
        { replies: [{ author: 'Claude', text: '2 + 2 = 4', changedFiles: [] }], hasFailedChecks: true },
        undefined,
        skipDeps,
      ),
    ).toBe('review');

    expect(
      await decideLeadReviewNeeded(
        cfg,
        { replies: [{ author: 'Claude', text: '2 + 2 = 4', changedFiles: [] }], hasFailedChecks: false },
        undefined,
        skipDeps,
      ),
    ).toBe('skip');

    expect(
      await decideRoundContinue(
        cfg,
        {
          question: 'Explain closures',
          round: 1,
          rounds: 3,
          agents: [{ name: 'A', role: 'dev' }],
          lastRoundReplies: [{ name: 'A', text: 'Done' }],
        },
        undefined,
        skipDeps,
      ),
    ).toBeUndefined();

    expect(
      await decideRoundContinue(
        cfg,
        {
          question: 'Explain closures',
          round: 2,
          rounds: 3,
          agents: [{ name: 'A', role: 'dev' }],
          lastRoundReplies: [{ name: 'A', text: 'Done' }],
        },
        undefined,
        skipDeps,
      ),
    ).toBe('stop');
  });

  it('validates Labs decision settings and UI draft helpers', () => {
    const validated = validLabs(
      {
        mode: 'off',
        decision: {
          backend: 'systemone',
          presetId: 'laya-multilingual',
          url: 'http://127.0.0.1:8000/',
          minConfidence: 0.9,
          gates: { keepTeam: true, approval: false },
        },
      },
      [],
    );
    expect(validated.decision).toEqual({
      backend: 'systemone',
      presetId: 'laya-multilingual',
      url: 'http://127.0.0.1:8000',
      minConfidence: 0.9,
      gates: { keepTeam: true, approval: false },
    });

    const form = decisionFormFrom(validated.decision);
    const draft = decisionDraft(form);
    expect(draft.problem).toBeUndefined();
    expect(decisionChanged(validated.decision, draft.settings!)).toBe(false);

    const changedForm = { ...form, minConfidence: 0.8 };
    const draft2 = decisionDraft(changedForm);
    expect(decisionChanged(validated.decision, draft2.settings!)).toBe(true);
  });

  it('handles HTTP errors, malformed JSON, pre-aborted signals, /v1/systemone suffix, and per-gate toggles', async () => {
    const cfg: DecisionModelSettings = {
      backend: 'systemone',
      url: 'http://127.0.0.1:8000/v1/systemone',
      gates: { keepTeam: false },
    };
    let called = false;
    const spyDeps = mockDeps((url) => {
      called = true;
      return { status: 200, body: { url: url.href, answers: { q: { value: true, confidence: 0.95, abstain: false } } } };
    });
    expect(
      await decideKeepTeam(
        cfg,
        { question: 'follow up', agents: [{ name: 'A', provider: 'claude', role: 'dev' }], mode: 'relay' },
        undefined,
        spyDeps,
      ),
    ).toBeUndefined();
    expect(called).toBe(false);

    let seenHref = '';
    const okDeps = mockDeps((url) => {
      seenHref = url.href;
      return { status: 200, body: { answers: { q: { value: true, confidence: 0.95, abstain: false } } } };
    });
    const ok = await askDecision(cfg, 's', { q: { type: 'yes_no', instructions: '?' } }, undefined, okDeps);
    expect(ok?.answers.q?.value).toBe(true);
    expect(seenHref).toBe('http://127.0.0.1:8000/v1/systemone');

    const errDeps = mockDeps(() => ({ status: 500, body: 'boom' }));
    expect(await askDecision(cfg, 's', { q: { type: 'yes_no', instructions: '?' } }, undefined, errDeps)).toBeUndefined();
    const badJsonDeps = mockDeps(() => ({ status: 200, body: 'not-json' }));
    expect(await askDecision(cfg, 's', { q: { type: 'yes_no', instructions: '?' } }, undefined, badJsonDeps)).toBeUndefined();

    const ac = new AbortController();
    ac.abort();
    expect(await askDecision(cfg, 's', { q: { type: 'yes_no', instructions: '?' } }, ac.signal, okDeps)).toBeUndefined();
  });

  it('stores SystemOne apiKey in keyring, clears on cross-origin change, masks in /api/labs, and validates setup presetId', async () => {
    const db = openDatabase(':memory:');
    const keyring = memoryKeyring();
    const settings = new SettingsStore(db, keyring);
    const store = new Store(db);
    const hub = new Hub();
    const orchestrator = new Orchestrator(store, hub, settings);
    const providers = new ProviderService(settings);
    const app = createApp({ store, hub, orchestrator, providers, settings, auth: null, labsUnavailable: async () => undefined });

    const jsonHeaders = {
      'Content-Type': 'application/json',
      host: '127.0.0.1:8787',
      origin: 'http://127.0.0.1:8787',
    };

    const put1 = await app.request('/api/labs', {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify({
        decision: {
          backend: 'systemone',
          presetId: 'laya-multilingual',
          url: 'http://127.0.0.1:8000',
          apiKey: 'sk-laya-123456',
          minConfidence: 0.88,
        },
      }),
    });
    expect(put1.status).toBe(200);
    const body1 = (await put1.json()) as { decision?: Record<string, unknown> };
    expect(body1.decision?.apiKey).toBeUndefined();
    expect(typeof body1.decision?.apiKeyMasked).toBe('string');
    expect(keyring.get('labs:decision:apiKey')).toBe('sk-laya-123456');
    const rawRow = db.prepare("SELECT value FROM app_settings WHERE key = 'labs'").get() as { value: string } | undefined;
    expect(rawRow?.value).not.toContain('sk-laya-123456');
    expect(settings.labs({ runCode: true, rlmModel: undefined }).source).toBe('env');

    // Same origin preserves saved key
    const put2 = await app.request('/api/labs', {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify({
        decision: { backend: 'systemone', presetId: 'laya-multilingual', url: 'http://127.0.0.1:8000', minConfidence: 0.9 },
      }),
    });
    expect(put2.status).toBe(200);
    expect(settings.decisionModel()?.apiKey).toBe('sk-laya-123456');

    // Changing origin clears saved key
    const put3 = await app.request('/api/labs', {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify({
        decision: { backend: 'systemone', presetId: 'custom', url: 'http://127.0.0.1:9000', minConfidence: 0.9 },
      }),
    });
    expect(put3.status).toBe(200);
    expect(settings.decisionModel()?.apiKey).toBeUndefined();
    expect(keyring.get('labs:decision:apiKey')).toBeNull();

    // Validation rejects removed `connection` backend, bad confidence, and unknown setup presetId
    const badBackend = await app.request('/api/labs', {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify({ decision: { backend: 'connection', model: 'anthropic/claude-haiku-5-5' } }),
    });
    expect(badBackend.status).toBe(400);

    const badConf = await app.request('/api/labs', {
      method: 'PUT',
      headers: jsonHeaders,
      body: JSON.stringify({ decision: { backend: 'systemone', url: 'http://127.0.0.1:9000', minConfidence: 0.4 } }),
    });
    expect(badConf.status).toBe(400);

    const badPreset = await app.request('/api/labs/decision/setup', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ presetId: 'nonexistent' }),
    });
    expect(badPreset.status).toBe(400);

    db.close();
  });

  it('selects BM25-similar + recent history examples and fast-paths simple first questions', async () => {
    const candidates = [
      { question: 'Refactor the authentication middleware and add OAuth PKCE', teamSummary: '2-agent relay (Coder, Reviewer)' },
      { question: 'Translate this paragraph to English', teamSummary: 'solo (Claude)' },
      { question: 'Debug SQLite lock contention in store.ts', teamSummary: '2-agent relay (Claude, Codex)' },
      { question: 'Translate the release notes into Japanese', teamSummary: 'solo (Claude)' },
      { question: 'Audit sandbox escape vectors on Linux', teamSummary: '3-agent parallel (Claude, Codex, Grok)' },
      { question: 'Explain how TypeScript satisfies works', teamSummary: 'solo (Claude)' },
    ];
    const picked = selectFirstQuestionExamples('Translate this email into English', candidates, 5);
    expect(picked).toHaveLength(5);
    // Both translation examples should be ranked at the front by BM25
    expect(picked[0]!.question).toContain('Translate');
    expect(picked[1]!.question).toContain('Translate');

    let seenState = '';
    const deps = mockDeps((_url, init) => {
      const body = JSON.parse(init.body ?? '{}') as { state: string };
      seenState = body.state;
      return {
        status: 200,
        body: { answers: { first_team: { choice: 'lead_alone', probability: 0.92, abstain: false } } },
      };
    });
    const cfg: DecisionModelSettings = { backend: 'systemone', url: 'http://127.0.0.1:8000', minConfidence: 0.85 };
    const decision = await decideFirstQuestionSolo(
      cfg,
      { question: 'Translate this email into English', examples: picked },
      undefined,
      deps,
    );
    expect(decision).toBe('lead_alone');
    expect(seenState).toContain('Past chats and chosen teams:');
    expect(seenState).toContain('solo (Claude)');
  });

  it('selects the right standalone ollaya base + GPU addon assets across macOS, Linux, and Windows', () => {
    expect(selectOllayaAsset('darwin', 'arm64', 'none')).toEqual({
      base: { filename: 'ollaya-darwin-arm64.tgz', archive: 'tgz' },
      addon: { filename: 'ollaya-darwin-arm64-mlx.tgz', archive: 'tgz' },
      gpuLabel: 'Apple Silicon (Metal/MLX)',
    });
    expect(selectOllayaAsset('win32', 'x64', 'none')).toEqual({
      base: { filename: 'ollaya-windows-amd64.zip', archive: 'zip' },
      gpuLabel: 'Vulkan GPU / CPU',
    });
    expect(selectOllayaAsset('win32', 'x64', 'nvidia')).toEqual({
      base: { filename: 'ollaya-windows-amd64.zip', archive: 'zip' },
      addon: { filename: 'ollaya-windows-amd64-cuda.zip', archive: 'zip' },
      gpuLabel: 'NVIDIA CUDA',
    });
    expect(selectOllayaAsset('linux', 'x64', 'none')).toEqual({
      base: { filename: 'ollaya-linux-amd64.tar.zst', archive: 'tar.zst' },
      gpuLabel: 'CPU',
    });
    expect(selectOllayaAsset('linux', 'x64', 'nvidia')).toEqual({
      base: { filename: 'ollaya-linux-amd64.tar.zst', archive: 'tar.zst' },
      addon: { filename: 'ollaya-linux-amd64-cuda.tar.zst', archive: 'tar.zst' },
      gpuLabel: 'NVIDIA CUDA',
    });
    expect(selectOllayaAsset('linux', 'x64', 'rocm')).toEqual({
      base: { filename: 'ollaya-linux-amd64.tar.zst', archive: 'tar.zst' },
      addon: { filename: 'ollaya-linux-amd64-rocm.tar.zst', archive: 'tar.zst' },
      gpuLabel: 'AMD ROCm',
    });
    expect(selectOllayaAsset('linux', 'arm64', 'nvidia')).toEqual({
      base: { filename: 'ollaya-linux-arm64.tar.zst', archive: 'tar.zst' },
      addon: { filename: 'ollaya-linux-arm64-cuda.tar.zst', archive: 'tar.zst' },
      gpuLabel: 'NVIDIA CUDA',
    });
    expect(recommendedDecisionPreset(true)).toBe('winnow-e4b');
    expect(recommendedDecisionPreset(false)).toBe('laya-auto');

    expect(
      parseOllayaListOutput(
        'NAME                ID             SIZE     MODIFIED\nlaya:latest         89aa53ce17e1   11 KB    2 minutes ago\nlaya:multilingual   2840506e1f97   683 MB   2 minutes ago\n',
      ),
    ).toEqual([
      { name: 'laya:latest', size: '11 KB' },
      { name: 'laya:multilingual', size: '683 MB' },
    ]);
  });

  it('emits decision usage traces with probability, threshold, outcome, abstain, and no-response details across gates', async () => {
    const cfg: DecisionModelSettings = { backend: 'systemone', url: 'http://127.0.0.1:8000', minConfidence: 0.85 };
    const traces: DecisionUsage[] = [];
    const record = (t: DecisionUsage) => traces.push(t);

    await decideFirstQuestionSolo(
      cfg,
      { question: 'Tell a joke' },
      undefined,
      mockDeps(() => ({ status: 200, body: { answers: { first_team: { choice: 'lead_alone', probability: 0.72, abstain: false } } } })),
      record,
    );
    await decideFirstQuestionSolo(
      cfg,
      { question: 'Tell a joke' },
      undefined,
      mockDeps(() => ({ status: 200, body: { answers: { first_team: { choice: 'lead_alone', probability: 0.92, abstain: false } } } })),
      record,
    );
    await decideKeepTeam(
      cfg,
      { question: 'Add tests', agents: [{ name: 'A', provider: 'claude', role: 'dev' }], mode: 'relay' },
      undefined,
      mockDeps(() => ({ status: 200, body: { answers: { team_action: { choice: 'keep', probability: 0.4, abstain: true } } } })),
      record,
    );
    await decideApproval(
      cfg,
      {
        request: { kind: 'command', command: 'npm test', detail: 'npm test' },
        messages: [],
        agent: { name: 'A', provider: 'claude' },
        permission: 'edit',
        cwds: ['/repo'],
      },
      undefined,
      mockDeps(() => ({
        status: 200,
        body: {
          answers: {
            action: { choice: 'approve', confidence: 0.96, abstain: false },
            safe: { value: true, confidence: 0.91, abstain: false },
          },
        },
      })),
      record,
    );
    await decideApproval(
      cfg,
      {
        request: { kind: 'command', command: 'rm -rf tmp', detail: 'rm -rf tmp' },
        messages: [],
        agent: { name: 'A', provider: 'claude' },
        permission: 'edit',
        cwds: ['/repo'],
      },
      undefined,
      mockDeps(() => ({
        status: 200,
        body: {
          answers: {
            action: { choice: 'approve', confidence: 0.95, abstain: false },
            safe: { value: false, confidence: 0.9, abstain: false },
          },
        },
      })),
      record,
    );
    await decideRoundContinue(
      cfg,
      { question: 'q', round: 2, rounds: 3, agents: [{ name: 'A', role: 'dev' }], lastRoundReplies: [{ name: 'A', text: 'ok' }] },
      undefined,
      mockDeps(() => ({ status: 500, body: 'boom' })),
      record,
    );
    await decideLeadReviewNeeded(
      cfg,
      { replies: [{ author: 'A', text: 'Simple answer', changedFiles: [] }], hasFailedChecks: false },
      undefined,
      mockDeps(() => ({ status: 200, body: { answers: { needs_review: { value: false, confidence: 0.94, abstain: false } } } })),
      record,
    );

    // Caller-aborted requests do not emit a trace.
    const ac = new AbortController();
    ac.abort();
    await decideKeepTeam(
      cfg,
      { question: 'Add tests', agents: [{ name: 'A', provider: 'claude', role: 'dev' }], mode: 'relay' },
      ac.signal,
      mockDeps(() => ({ status: 200, body: { answers: { team_action: { choice: 'keep', probability: 0.95 } } } })),
      record,
    );

    expect(traces).toEqual([
      { kind: 'decision', gate: 'firstQuestion', probability: 0.72, threshold: 0.85, passed: false },
      { kind: 'decision', gate: 'firstQuestion', probability: 0.92, threshold: 0.85, passed: true, outcome: 'lead_alone' },
      { kind: 'decision', gate: 'keepTeam', probability: 0.4, threshold: 0.85, passed: false, abstain: true },
      { kind: 'decision', gate: 'approval', probability: 0.91, threshold: 0.85, passed: true, outcome: 'approve' },
      { kind: 'decision', gate: 'approval', probability: 0.9, threshold: 0.85, passed: true, outcome: 'escalate' },
      { kind: 'decision', gate: 'passGate', round: 2, threshold: 0.85, passed: false },
      { kind: 'decision', gate: 'leadReview', probability: 0.94, threshold: 0.85, passed: true, outcome: 'skip' },
    ]);
  });

  it('covers approval partial/miss/abstain paths, passGate outcomes, zero confidence, and non-emission on disabled/short-circuit gates', async () => {
    const cfg: DecisionModelSettings = { backend: 'systemone', url: 'http://127.0.0.1:8000', minConfidence: 0.85 };
    const traces: DecisionUsage[] = [];
    const record = (t: DecisionUsage) => traces.push(t);
    const approvalInput = {
      request: { kind: 'command' as const, command: 'npm test', detail: 'npm test' },
      messages: [],
      agent: { name: 'A', provider: 'claude' as const },
      permission: 'edit' as const,
      cwds: ['/repo'],
    };

    // approval: one below threshold -> missed with the lower confidence
    await decideApproval(
      cfg,
      approvalInput,
      undefined,
      mockDeps(() => ({
        status: 200,
        body: {
          answers: {
            action: { choice: 'approve', confidence: 0.78, abstain: false },
            safe: { value: true, confidence: 0.95, abstain: false },
          },
        },
      })),
      record,
    );
    // approval: action escalate + safe true (both confident) -> passed escalate with action confidence
    await decideApproval(
      cfg,
      approvalInput,
      undefined,
      mockDeps(() => ({
        status: 200,
        body: {
          answers: {
            action: { choice: 'escalate', confidence: 0.92, abstain: false },
            safe: { value: true, confidence: 0.88, abstain: false },
          },
        },
      })),
      record,
    );
    // approval: both escalate/unsafe -> min confidence
    await decideApproval(
      cfg,
      approvalInput,
      undefined,
      mockDeps(() => ({
        status: 200,
        body: {
          answers: {
            action: { choice: 'escalate', confidence: 0.93, abstain: false },
            safe: { value: false, confidence: 0.89, abstain: false },
          },
        },
      })),
      record,
    );
    // approval: safe abstained without probability (0) -> missed + abstain, omits probability
    await decideApproval(
      cfg,
      approvalInput,
      undefined,
      mockDeps(() => ({
        status: 200,
        body: {
          answers: {
            action: { choice: 'approve', confidence: 0.95, abstain: false },
            safe: { abstain: true },
          },
        },
      })),
      record,
    );
    // approval: missing safe answer -> missed without probability
    await decideApproval(
      cfg,
      approvalInput,
      undefined,
      mockDeps(() => ({
        status: 200,
        body: { answers: { action: { choice: 'approve', confidence: 0.95, abstain: false } } },
      })),
      record,
    );
    // singleAnswer: abstain with 0 confidence omits probability; non-abstain with 0 confidence keeps 0
    await decideFirstQuestionSolo(
      cfg,
      { question: 'Hello' },
      undefined,
      mockDeps(() => ({ status: 200, body: { answers: { first_team: { abstain: true } } } })),
      record,
    );
    await decideFirstQuestionSolo(
      cfg,
      { question: 'Hello' },
      undefined,
      mockDeps(() => ({ status: 200, body: { answers: { first_team: { choice: 'lead_alone', probability: 0, abstain: false } } } })),
      record,
    );
    // passGate: confident stop and continue, preserving round number
    await decideRoundContinue(
      cfg,
      { question: 'q', round: 2, rounds: 4, agents: [{ name: 'A', role: 'dev' }], lastRoundReplies: [{ name: 'A', text: 'ok' }] },
      undefined,
      mockDeps(() => ({ status: 200, body: { answers: { discussion: { choice: 'converged', probability: 0.96 } } } })),
      record,
    );
    await decideRoundContinue(
      cfg,
      { question: 'q', round: 3, rounds: 4, agents: [{ name: 'A', role: 'dev' }], lastRoundReplies: [{ name: 'A', text: 'ok' }] },
      undefined,
      mockDeps(() => ({ status: 200, body: { answers: { discussion: { choice: 'continue', probability: 0.88 } } } })),
      record,
    );

    // Non-emission cases: backend off, disabled gate, outsideSandbox, changedFiles, hasFailedChecks, round < 2
    const spyDeps = mockDeps(() => ({
      status: 200,
      body: { answers: { first_team: { choice: 'lead_alone', probability: 0.95 } } },
    }));
    await decideFirstQuestionSolo({ backend: 'off' }, { question: 'Hi' }, undefined, spyDeps, record);
    await decideFirstQuestionSolo({ ...cfg, gates: { firstQuestion: false } }, { question: 'Hi' }, undefined, spyDeps, record);
    await decideApproval(
      cfg,
      { ...approvalInput, request: { ...approvalInput.request, outsideSandbox: true } },
      undefined,
      spyDeps,
      record,
    );
    await decideLeadReviewNeeded(
      cfg,
      { replies: [{ author: 'A', text: 'edited', changedFiles: ['a.ts'] }], hasFailedChecks: false },
      undefined,
      spyDeps,
      record,
    );
    await decideLeadReviewNeeded(
      cfg,
      { replies: [{ author: 'A', text: 'ok', changedFiles: [] }], hasFailedChecks: true },
      undefined,
      spyDeps,
      record,
    );
    await decideRoundContinue(
      cfg,
      { question: 'q', round: 1, rounds: 3, agents: [{ name: 'A', role: 'dev' }], lastRoundReplies: [{ name: 'A', text: 'ok' }] },
      undefined,
      spyDeps,
      record,
    );

    expect(traces).toEqual([
      { kind: 'decision', gate: 'approval', probability: 0.78, threshold: 0.85, passed: false },
      { kind: 'decision', gate: 'approval', probability: 0.92, threshold: 0.85, passed: true, outcome: 'escalate' },
      { kind: 'decision', gate: 'approval', probability: 0.89, threshold: 0.85, passed: true, outcome: 'escalate' },
      { kind: 'decision', gate: 'approval', threshold: 0.85, passed: false, abstain: true },
      { kind: 'decision', gate: 'approval', threshold: 0.85, passed: false },
      { kind: 'decision', gate: 'firstQuestion', threshold: 0.85, passed: false, abstain: true },
      { kind: 'decision', gate: 'firstQuestion', probability: 0, threshold: 0.85, passed: false },
      { kind: 'decision', gate: 'passGate', round: 2, probability: 0.96, threshold: 0.85, passed: true, outcome: 'stop' },
      { kind: 'decision', gate: 'passGate', round: 3, probability: 0.88, threshold: 0.85, passed: true, outcome: 'continue' },
    ]);
  });
});
