import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PROACTIVE_LIMITS,
  buildToastPayload,
  calibrationBucketKey,
  computeNormalizedMse,
  cooldownSecondsForStep,
  defaultProactiveSettings,
  evaluateHorvitzDelivery,
  nextCooldownStep,
  normalizeAppCategory,
  proactiveCaptureGate,
  proactiveDelegatePermission,
  proactivePushGate,
  proactiveVisionTargetAllowed,
  updateCalibrationBucket,
  windowMatchesExcluded,
} from '../src/shared/proactive';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { isLocalLlmTarget, llmRequest, llmTarget, type LlmDeps } from '../src/server/llmQuery';
import { Orchestrator } from '../src/server/orchestrator';
import {
  ProactiveService,
  SupportFeedbackTracker,
  lexicalSimilarity,
  parseInstantSuggestion,
  parseJudgeVerdict,
  parseObserverReport,
} from '../src/server/proactive';
import { ProactiveRouter } from '../src/server/proactiveRouter';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { validateSettings } from '../src/server/validate';
import { inboxCount } from '../src/web/suggestions';

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-proactive-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function fakeLlmDeps(responder: (body: Record<string, unknown>) => string): LlmDeps {
  return {
    send: async (_url, req) => {
      const parsed = JSON.parse(String(req.body ?? '{}')) as Record<string, unknown>;
      const content = responder(parsed);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
    net: { lookup: async () => ['127.0.0.1'] },
    relayPorts: () => [8787],
    own: () => ['127.0.0.1', '::1'],
  };
}

describe('shared/proactive pure gates & math', () => {
  it('enforces window exclusion, app category normalization, and MSE calculation', () => {
    expect(windowMatchesExcluded(['1Password — Vault'])).toBe(true);
    expect(windowMatchesExcluded(['Chrome — 無痕視窗'])).toBe(true);
    expect(windowMatchesExcluded(['MyBank Portal'], ['mybank'])).toBe(true);
    expect(windowMatchesExcluded(['VS Code — app.ts'], ['mybank'])).toBe(false);

    expect(normalizeAppCategory('Visual Studio Code', 'index.ts')).toBe('ide');
    expect(normalizeAppCategory('iTerm2', 'zsh')).toBe('terminal');
    expect(normalizeAppCategory('Google Chrome', 'Docs')).toBe('docs');
    expect(normalizeAppCategory('UnknownApp', 'Something')).toBe('general');

    const a = new Uint8Array([0, 0, 0, 0]);
    const b = new Uint8Array([255, 255, 255, 255]);
    expect(computeNormalizedMse(a, a)).toBe(0);
    expect(computeNormalizedMse(a, b)).toBe(1);
  });

  it('bounds EMA calibration weights and Horvitz graduated delivery', () => {
    const key = calibrationBucketKey('ide', 'delegate', 'execution');
    let bucket = updateCalibrationBucket(undefined, key, 'quick_dismiss', 1000);
    for (let i = 0; i < 12; i++) bucket = updateCalibrationBucket(bucket, key, 'thumbs_down', 2000 + i);
    expect(bucket.contextWeight).toBeGreaterThanOrEqual(0.4);
    expect(bucket.contextWeight).toBeLessThan(0.75);

    const low = evaluateHorvitzDelivery({
      trigger: 'delegation',
      judgeConfidence: 0.4,
      contextWeight: 0.5,
      recentMse: 0.1,
      justSwitchedWindow: true,
      pushAllowed: true,
      delivery: 'toast',
    });
    expect(low.level).toBe(0);

    const highCalm = evaluateHorvitzDelivery({
      trigger: 'struggle',
      judgeConfidence: 0.92,
      contextWeight: 1.0,
      recentMse: 0.02,
      justSwitchedWindow: false,
      pushAllowed: true,
      delivery: 'toast',
    });
    expect(highCalm.level).toBe(3);
    expect(highCalm.deferForBreakpoint).toBe(false);

    const highBusy = evaluateHorvitzDelivery({
      trigger: 'struggle',
      judgeConfidence: 0.96,
      contextWeight: 1.1,
      recentMse: 0.12,
      justSwitchedWindow: false,
      pushAllowed: true,
      delivery: 'toast',
    });
    expect(highBusy.deferForBreakpoint).toBe(true);
  });

  it('keeps toast payload strictly under PIPE_BUF (3 KB) and enforces cooldown cap', () => {
    expect(cooldownSecondsForStep(180, 0)).toBe(180);
    expect(cooldownSecondsForStep(180, 4)).toBe(1800);
    expect(nextCooldownStep(4)).toBe(4);
    expect(proactiveVisionTargetAllowed(false, false)).toBe(false);
    expect(proactiveVisionTargetAllowed(false, true)).toBe(true);
    expect(proactiveDelegatePermission(true, true, true)).toEqual({
      permission: 'edit',
      approvals: 'ask',
      isolatedWorktree: true,
    });
    expect(proactiveDelegatePermission(true, false, true)).toEqual({
      permission: 'read-only',
      approvals: 'deny',
      isolatedWorktree: false,
    });
    expect(
      proactiveCaptureGate({
        mode: 'ambient',
        trigger: 'ambient',
        paused: false,
        hostIdleOrAsleep: false,
        meetingRecording: false,
        waylandAmbient: true,
        permissionOk: true,
        windowExcluded: false,
      }),
    ).toBe(false);
    expect(
      proactivePushGate({
        delivery: 'inbox',
        cooldownActive: false,
        supportFeedbackBlocked: false,
        inGracePeriod: false,
        fullscreen: false,
        meetingRecording: false,
        relayFocused: false,
      }),
    ).toBe(false);

    const toast = buildToastPayload(
      {
        id: 'pr_1',
        createdAt: 1,
        expiresAt: 2,
        trigger: 'hotkey',
        kind: 'content',
        title: 'A'.repeat(400),
        dimensions: ['execution'],
        evidence: 'B'.repeat(800),
        appCategory: 'ide',
        body: 'C'.repeat(4000),
        deliveryLevel: 3,
        state: 'waiting',
      },
      'toast',
    );
    expect(Buffer.byteLength(JSON.stringify({ type: 'proactive-toast', item: toast }), 'utf8')).toBeLessThan(
      PROACTIVE_LIMITS.toastMaxBytes,
    );
  });
});

describe('multimodal llmRequest & locality check', () => {
  it('keeps plain string content when no images are attached and builds multimodal blocks when images exist', async () => {
    const endpointTarget = llmTarget(
      {
        apis: {},
        endpoints: [{ id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen2.5vl:3b'] }],
      },
      'ollama/qwen2.5vl:3b',
    );
    const textOnly = JSON.parse(String(llmRequest(endpointTarget, { prompt: 'hello', maxTokens: 64 }).body));
    expect(textOnly.messages[0].content).toBe('hello');

    const withImg = JSON.parse(
      String(
        llmRequest(endpointTarget, {
          prompt: 'describe',
          maxTokens: 64,
          images: [{ mime: 'image/jpeg', base64: 'AAAA' }],
        }).body,
      ),
    );
    expect(Array.isArray(withImg.messages[0].content)).toBe(true);
    expect(withImg.messages[0].content[1].image_url.url).toBe('data:image/jpeg;base64,AAAA');

    const anthropicTarget = llmTarget({ apis: { anthropic: 'sk-ant-test' }, endpoints: [] }, 'anthropic/claude-haiku-4-5');
    const antImg = JSON.parse(
      String(
        llmRequest(anthropicTarget, {
          prompt: 'describe',
          maxTokens: 64,
          images: [{ mime: 'image/jpeg', base64: 'BBBB' }],
        }).body,
      ),
    );
    expect(antImg.messages[0].content[0].type).toBe('image');
    expect(antImg.messages[0].content[0].source.data).toBe('BBBB');

    const localhostTarget = llmTarget(
      {
        apis: {},
        endpoints: [{ id: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434/v1', models: ['qwen2.5vl:3b'] }],
      },
      'ollama/qwen2.5vl:3b',
    );
    expect(await isLocalLlmTarget(localhostTarget, { net: { lookup: async () => ['127.0.0.1'] } })).toBe(true);
    expect(await isLocalLlmTarget(localhostTarget, { net: { lookup: async () => ['93.184.216.34'] } })).toBe(false);
    expect(await isLocalLlmTarget(anthropicTarget)).toBe(false);
  });
});

describe('ProactiveService lifecycle, parsers, feedback & HTTP API', () => {
  it('parses lenient observer/judge/suggestion outputs and detects lexical similarity', () => {
    const obs = parseObserverReport(
      '```json\n{"current_task":"Fix build","task_continuity":"same","repeats_dismissed_support":"no","observation":"Same TS error","user_intent":"Fix TS error","inefficiency_patterns":"no delegation opportunity","mistake_made_by_human":"Missing return","task_complete":"no","applying_ai_output":"no","status":"mistake",}\n```',
      { appCategory: 'ide', at: 100 },
    );
    expect(obs?.status).toBe('mistake');
    expect(obs?.repeatsDismissedSupport).toBe('no');

    const verdict = parseJudgeVerdict(
      '{"making_progress":false,"confidence":0.9,"struggle_category":"repeated_mistake","evidence":"Same TS error twice","should_intervene":true,"should_intervene_reason":"Clear bug","trigger_type":"mistake"}',
    );
    expect(verdict?.shouldIntervene).toBe(true);

    const draft = parseInstantSuggestion(
      '{"kind":"delegate","title":"Fix TS compile error","dimensions":["execution"],"prompt":"Fix missing return in foo.ts","intent":"code_debug","complexity":"quick","needs_write":true,"cwd_hint":"my-repo","capability_hints":["codebase"]}',
    );
    expect(draft?.kind).toBe('delegate');
    expect(draft?.needsWrite).toBe(true);
    expect(lexicalSimilarity('Fix TypeScript compile error in foo', 'how do I fix this TypeScript compile error')).toBeGreaterThanOrEqual(
      0.35,
    );
  });

  it('runs hotkey & ambient flows, enforces cloud consent, SupportFeedback, and API isolation', async () => {
    const dir = makeTmp();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    settings.backends.putEndpoint('ollama', {
      name: 'Ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: ['qwen2.5vl:3b'],
    });
    settings.backends.setApiKey('openai', 'sk-test-openai');

    const store = new Store(db);
    const providers = new ProviderService(settings);
    const hub = new Hub();
    const orchestrator = new Orchestrator(store, hub, settings);
    const router = new ProactiveRouter({
      settings,
      providers,
      native: { peekKnown: () => undefined },
      recentConversations: () => [],
      isEditAllowed: () => false,
    });

    let now = 1_000_000;
    const sentToDesktop: unknown[] = [];
    const delegated: string[] = [];
    let callIdx = 0;

    const llmDeps = fakeLlmDeps(() => {
      callIdx++;
      if (callIdx === 1) {
        return JSON.stringify({
          current_task: 'Reply to vendor email',
          task_continuity: 'new',
          repeats_dismissed_support: 'no',
          observation: 'User drafting a follow-up email',
          user_intent: 'Write polite follow-up email',
          inefficiency_patterns: 'Drafting routine email manually',
          mistake_made_by_human: 'no human mistake detected',
          task_complete: 'no',
          applying_ai_output: 'no',
          status: 'inefficient',
        });
      }
      return JSON.stringify({
        kind: 'content',
        title: 'Follow-up email draft',
        dimensions: ['execution'],
        body: 'Hi team, following up on the invoice sent Tuesday. Please confirm receipt.',
        intent: 'draft_doc',
        complexity: 'quick',
        needs_write: false,
        capability_hints: [],
      });
    });

    const proactive = new ProactiveService({
      db,
      settings,
      router,
      startDelegation: async (item) => {
        delegated.push(item.id);
        return 'conv_proact_1';
      },
      sendToDesktop: (m) => sentToDesktop.push(m),
      hasDesktop: () => true,
      llmDeps,
      now: () => now,
    });

    const app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers,
      proactive,
      desktopApp: true,
    });
    const headers = { Origin: 'http://127.0.0.1:8787', Host: '127.0.0.1:8787', 'Content-Type': 'application/json' };

    // 1. Cloud vision model without consent MUST be rejected (403); removed `hotkey` mode returns 400.
    const badMode = await app.request('/api/labs', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        proactive: { ...defaultProactiveSettings(), mode: 'hotkey', observerModel: 'ollama/qwen2.5vl:3b' },
      }),
    });
    expect(badMode.status).toBe(400);

    const badCloud = await app.request('/api/labs', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        proactive: { ...defaultProactiveSettings(), mode: 'ambient', observerModel: 'openai/gpt-4.1-mini', allowCloudVision: false },
      }),
    });
    expect(badCloud.status).toBe(403);

    // 2. Local Ollama vision model succeeds without clobbering `mode` or `decision`.
    settings.setDecision({ backend: 'systemone', url: 'http://127.0.0.1:8178', minConfidence: 0.85 });
    const okLocal = await app.request('/api/labs', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        proactive: {
          ...defaultProactiveSettings(),
          mode: 'ambient',
          observerModel: 'ollama/qwen2.5vl:3b',
          delivery: 'toast',
        },
      }),
    });
    expect(okLocal.status).toBe(200);
    const labsBody = await okLocal.json();
    expect(labsBody.proactive.mode).toBe('ambient');
    expect(labsBody.decision.backend).toBe('systemone');

    // Updating decision later MUST NOT clobber proactive.
    settings.setDecision({ backend: 'systemone', url: 'http://127.0.0.1:8178', minConfidence: 0.9 });
    expect(settings.proactive().mode).toBe('ambient');

    // 3. Hotkey frame creates item, pushes compact toast, shows in InboxSummary, and marks read on read-all.
    const created = await proactive.handleFrame({
      type: 'proactive-frame',
      frameId: 'fr_1',
      trigger: 'hotkey',
      capturedAt: now,
      mime: 'image/jpeg',
      dataBase64: Buffer.from('fake-jpeg').toString('base64'),
      width: 960,
      height: 540,
      mseDiff: 1,
      appName: 'Mail',
      windowTitle: 'Inbox — Gmail',
    });
    expect(created?.kind).toBe('content');
    expect(created?.title).toBe('Follow-up email draft');
    expect(sentToDesktop.some((m) => (m as { type: string }).type === 'proactive-toast')).toBe(true);
    expect(sentToDesktop.some((m) => (m as { type: string }).type === 'proactive-frame-ack')).toBe(true);

    const summaryRes = await app.request('/api/notifications/summary', { headers });
    const summary = await summaryRes.json();
    expect(summary.proactive?.unread).toBe(1);
    expect(inboxCount(summary)).toBe(1);

    // 4. Counterfactual implicit signal when user asks a similar question within 3 minutes.
    now += 60_000;
    proactive.noteUserQuestion('Please write a polite follow-up email draft for the vendor invoice');
    expect(proactive.calibrationBuckets().length).toBeGreaterThanOrEqual(1);

    // 5. Feedback & reset calibration via HTTP API.
    const fbRes = await app.request(`/api/proactive/items/${created!.id}/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ event: 'quick_dismiss', dwellMs: 900 }),
    });
    expect(fbRes.status).toBe(200);
    expect((await fbRes.json()).item.state).toBe('dismissed');

    const delRes = await app.request('/api/proactive/calibration', { method: 'DELETE', headers });
    expect(delRes.status).toBe(200);
    expect(proactive.calibrationBuckets()).toHaveLength(0);

    // 6. Pause & resume endpoints.
    const pauseRes = await app.request('/api/proactive/pause', { method: 'POST', headers });
    expect((await pauseRes.json()).state).toBe('paused');
    const resumeRes = await app.request('/api/proactive/resume', { method: 'POST', headers });
    expect((await resumeRes.json()).state).toBe('active');

    // SupportFeedback blocks repeats for 30 minutes.
    const tracker = new SupportFeedbackTracker(() => now);
    tracker.recordRejection('Draft email', 'dismiss', 120_000);
    expect(tracker.blocked()).toBe(true);
    now += 150_000;
    tracker.observe({
      id: 'obs_2',
      at: now,
      currentTask: 'New task',
      taskContinuity: 'new',
      repeatsDismissedSupport: 'no',
      observation: 'Switched',
      userIntent: 'Code',
      inefficiencyPatterns: 'none',
      mistakeMadeByHuman: 'none',
      taskComplete: 'no',
      applyingAiOutput: 'no',
      status: 'progress',
      appCategory: 'ide',
    });
    expect(tracker.blocked()).toBe(false);

    proactive.stop();
    db.close();
  });

  it('skips Tier-2 VLM when Tier-1 SystemOne triage confidently returns skip', async () => {
    const dir = makeTmp();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    settings.backends.putEndpoint('ollama', {
      name: 'Ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: ['qwen2.5vl:3b'],
    });
    settings.setDecision({ backend: 'systemone', url: 'http://127.0.0.1:8178', minConfidence: 0.85 });
    settings.setProactive({
      ...defaultProactiveSettings(),
      mode: 'ambient',
      observerModel: 'ollama/qwen2.5vl:3b',
      useDecisionModel: true,
    });

    const vlmSpy = vi.fn();
    const providers = new ProviderService(settings);
    const router = new ProactiveRouter({
      settings,
      providers,
      native: { peekKnown: () => undefined },
      recentConversations: () => [],
      isEditAllowed: () => false,
    });

    const proactive = new ProactiveService({
      db,
      settings,
      router,
      startDelegation: async () => 'c1',
      hasDesktop: () => true,
      llmDeps: {
        send: async () => {
          vlmSpy();
          return new Response('{}', { status: 200 });
        },
        net: { lookup: async () => ['127.0.0.1'] },
        relayPorts: () => [8787],
        own: () => ['127.0.0.1'],
      },
      decisionDeps: {
        send: async () =>
          new Response(JSON.stringify({ answers: { worthObserving: { value: false, confidence: 0.94, abstain: false } } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        net: { lookup: async () => ['127.0.0.1'] },
        relayPorts: () => [8787],
        own: () => ['127.0.0.1'],
      },
    });

    const res = await proactive.handleFrame({
      type: 'proactive-frame',
      frameId: 'fr_triage',
      trigger: 'ambient',
      capturedAt: Date.now(),
      mime: 'image/jpeg',
      dataBase64: Buffer.from('jpg').toString('base64'),
      width: 960,
      height: 540,
      mseDiff: 0.03,
      appName: 'Browser',
      windowTitle: 'Scrolling feed',
    });
    expect(res).toBeUndefined();
    expect(vlmSpy).not.toHaveBeenCalled();
    expect(proactive.status().framesSkippedDiff).toBe(1);

    proactive.stop();
    db.close();
  });

  it('runs full ambient Observer→K>=2→Judge→Horvitz→nudge push, pins loopback IPs, deduplicates delegateItem, and rejects cli:* judge', async () => {
    const dir = makeTmp();
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    settings.backends.putEndpoint('ollama', {
      name: 'Ollama',
      baseUrl: 'http://localhost:11434/v1',
      models: ['qwen2.5vl:3b'],
    });
    settings.setProactive({
      ...defaultProactiveSettings(),
      mode: 'ambient',
      observerModel: 'ollama/qwen2.5vl:3b',
      delivery: 'nudge',
      useDecisionModel: false,
      cooldownSec: 60,
    });

    const sentAddresses: Array<readonly string[] | undefined> = [];
    const sentToDesktop: unknown[] = [];
    let callNum = 0;
    const responses = [
      // Ambient frame 1: inefficient (K=1 -> no judge yet)
      JSON.stringify({
        current_task: 'Debug failing unit test',
        task_continuity: 'new',
        repeats_dismissed_support: 'no',
        observation: 'Repeated vitest failure in terminal',
        user_intent: 'Fix vitest failure',
        inefficiency_patterns: 'Manual re-running of failing test',
        mistake_made_by_human: 'no human mistake detected',
        task_complete: 'no',
        applying_ai_output: 'no',
        status: 'inefficient',
      }),
      // Ambient frame 2: inefficient (K=2 -> triggers Judge)
      JSON.stringify({
        current_task: 'Debug failing unit test',
        task_continuity: 'same',
        repeats_dismissed_support: 'no',
        observation: 'Still seeing same vitest error',
        user_intent: 'Fix vitest failure',
        inefficiency_patterns: 'Manual re-running of failing test',
        mistake_made_by_human: 'no human mistake detected',
        task_complete: 'no',
        applying_ai_output: 'no',
        status: 'inefficient',
      }),
      // Judge verdict
      JSON.stringify({
        making_progress: false,
        confidence: 0.95,
        struggle_category: 'delegation_opportunity',
        evidence: 'Two consecutive failed test runs on the same assertion',
        should_intervene: true,
        should_intervene_reason: 'Clear delegation opportunity',
        trigger_type: 'delegation',
      }),
      // Suggestion draft
      JSON.stringify({
        kind: 'delegate',
        title: 'Investigate failing vitest assertion',
        dimensions: ['execution'],
        prompt: 'Run vitest and fix the failing assertion safely.',
        intent: 'code_debug',
        complexity: 'quick',
        needs_write: true,
      }),
    ];

    let now = 2_000_000;
    let delegationCalls = 0;
    let releaseDelegation!: () => void;
    const delegationGate = new Promise<void>((resolve) => {
      releaseDelegation = resolve;
    });

    const store = new Store(db);
    const hub = new Hub();
    const orchestrator = new Orchestrator(store, hub, settings);
    const providers = new ProviderService(settings);
    const router = new ProactiveRouter({
      settings,
      providers,
      native: { peekKnown: () => undefined },
      recentConversations: () => [],
      isEditAllowed: () => false,
    });

    const proactive = new ProactiveService({
      db,
      settings,
      router,
      startDelegation: async (item) => {
        delegationCalls++;
        await delegationGate;
        store.create({
          id: 'conv-proactive-1',
          title: item.title,
          createdAt: now,
          updatedAt: now,
          agents: [],
          settings: validateSettings(
            { permission: 'read-only', approvals: 'deny', autoTeam: true, autoConfirm: true, cwd: dir },
            { cwd: dir, extraCwds: [] },
          ),
          messages: [],
          agentState: {},
          worktrees: {},
        });
        return 'conv-proactive-1';
      },
      sendToDesktop: (m) => sentToDesktop.push(m),
      hasDesktop: () => true,
      now: () => now,
      llmDeps: {
        send: async (_url, _req, addresses) => {
          sentAddresses.push(addresses);
          const text = responses[callNum++] ?? '{}';
          return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
        net: { lookup: async () => ['127.0.0.1'] },
        relayPorts: () => [8787],
        own: () => ['127.0.0.1'],
      },
    });

    // Advance past startup grace period so push gate allows level-3 nudge.
    now += PROACTIVE_LIMITS.gracePeriodMs + 5000;

    // K=1: observes, does not intervene yet.
    const r1 = await proactive.handleFrame({
      type: 'proactive-frame',
      frameId: 'fr_amb1',
      trigger: 'ambient',
      capturedAt: now,
      mime: 'image/jpeg',
      dataBase64: Buffer.from('jpg1').toString('base64'),
      width: 960,
      height: 540,
      mseDiff: 0.03,
      appName: 'VS Code',
      windowTitle: 'harness-relay — test.ts',
    });
    expect(r1).toBeUndefined();

    // K=2: Judge intervenes -> level-3 nudge sends `proactive-toast` with `delivery: 'nudge'`.
    now += 45_000;
    const r2 = await proactive.handleFrame({
      type: 'proactive-frame',
      frameId: 'fr_amb2',
      trigger: 'ambient',
      capturedAt: now,
      mime: 'image/jpeg',
      dataBase64: Buffer.from('jpg2').toString('base64'),
      width: 960,
      height: 540,
      mseDiff: 0.03,
      appName: 'VS Code',
      windowTitle: 'harness-relay — test.ts',
    });
    expect(r2?.kind).toBe('delegate');
    expect(
      sentToDesktop.some(
        (m) =>
          (m as { type?: string; item?: { delivery?: string } }).type === 'proactive-toast' &&
          (m as { item?: { delivery?: string } }).item?.delivery === 'nudge',
      ),
    ).toBe(true);
    // Every LLM call pinned the verified loopback IP address (zero DNS-rebinding TOCTOU).
    expect(sentAddresses.length).toBe(4);
    expect(sentAddresses.every((a) => a?.[0] === '127.0.0.1')).toBe(true);

    // Concurrent delegateItem(id) calls deduplicate to a single startDelegation invocation.
    const p1 = proactive.delegateItem(r2!.id);
    const p2 = proactive.delegateItem(r2!.id);
    releaseDelegation();
    const [d1, d2] = await Promise.all([p1, p2]);
    expect(delegationCalls).toBe(1);
    expect(d1.conversationId).toBe('conv-proactive-1');
    expect(d2.conversationId).toBe('conv-proactive-1');

    // `requestCaptureNow` emits `proactive-capture-now` to Electron.
    proactive.requestCaptureNow();
    expect(sentToDesktop.some((m) => (m as { type?: string }).type === 'proactive-capture-now')).toBe(true);

    // `PUT /api/labs` rejects `cli:*` for judgeModel cleanly with HTTP 400 (never 500).
    const app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers,
      proactive,
      desktopApp: true,
    });
    const badJudge = await app.request('/api/labs', {
      method: 'PUT',
      headers: { Origin: 'http://127.0.0.1:8787', Host: '127.0.0.1:8787', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        proactive: {
          ...defaultProactiveSettings(),
          mode: 'ambient',
          observerModel: 'ollama/qwen2.5vl:3b',
          judgeModel: 'cli:claude/haiku',
        },
      }),
    });
    expect(badJudge.status).toBe(400);

    proactive.stop();
    db.close();
  });
});
