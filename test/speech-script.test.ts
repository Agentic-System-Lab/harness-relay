import { describe, expect, it } from 'vitest';
import {
  assignCloudVoice,
  assignKokoroSpeakerId,
  assignQwenTtsVoice,
  normalizeZhTwTermsForSpeech,
  buildOralBriefingContext,
  buildRoundDigestScript,
  containsLikelySecret,
  createStreamSpeechCursor,
  detectTextLang,
  extractMessageSpeech,
  extractStreamingMessageDelta,
  extractStreamingTextDelta,
  markdownToSpoken,
  messageHasSpeakableReply,
  scrubSecretsForSpeech,
  formatSpeakerIntro,
  KOKORO_EN_SPEAKER_IDS,
  normalizeForKokoro,
  splitIntoSpeechChunks,
  ttsBriefingRoute,
  ttsChunkLimits,
  ttsCloudMaySend,
  ttsInstallGate,
  ttsInstallMayPublish,
  ttsLocalExecRoute,
  ttsLocalFailureKind,
  ttsMayAutoPlay,
  ttsMayStreamPlay,
  ttsPlaybackOnCapture,
  ttsSegmentSpoken,
  ttsSelectLocalBackend,
  ttsWarmupShouldRun,
} from '../src/shared/speechScript';
import type { ChatMessage } from '../src/shared/types';

describe('speechScript — Markdown to spoken prose', () => {
  it('rewrites code blocks, mermaid diagrams, diffs, tables, math, URLs, and deep paths cleanly', () => {
    const md = [
      '## 總結',
      '我已經修復了錯誤，詳見 [文件](https://example.com/docs/guide) 或 https://github.com/org/repo/pull/42 。',
      '檔案位於 `/home/user/workspace/src/server/tts.ts`。',
      '```ts',
      'const a = 1;',
      'const b = 2;',
      '```',
      '```mermaid',
      'graph TD; A-->B;',
      '```',
      '| 名稱 | 狀態 |',
      '| --- | --- |',
      '| API | 完成 |',
      '| UI | 完成 |',
      '$$E = mc^2$$',
    ].join('\n');

    const spoken = markdownToSpoken(md, 'zh-TW');
    expect(spoken).toContain('總結。');
    expect(spoken).toContain('文件');
    expect(spoken).toContain('github.com');
    expect(spoken).not.toContain('/pull/42');
    expect(spoken).toContain('tts.ts');
    expect(spoken).not.toContain('/home/user/workspace');
    expect(spoken).toContain('TypeScript 程式碼，共 2 行');
    expect(spoken).not.toContain('const a = 1');
    expect(spoken).toContain('流程圖');
    expect(spoken).toContain('2 欄、2 列的表格');
    expect(spoken).toContain('數學式');
  });

  it('produces English spoken summaries for code blocks and tables', () => {
    const md = [
      'Done updating the API.',
      '```python',
      'def run():',
      '    return 42',
      '```',
      '| Col A | Col B | Col C |',
      '| --- | --- | --- |',
      '| 1 | 2 | 3 |',
    ].join('\n');

    const spoken = markdownToSpoken(md, 'en');
    expect(spoken).toContain('Done updating the API.');
    expect(spoken).toContain('Python code block of 2 lines');
    expect(spoken).toContain('table with 3 columns and 1 rows');
  });

  it('strips internal relay XML blocks and scrubs secret-like tokens', () => {
    const fakeOpenAiKey = `sk-proj-${'a1b2c3d4e5f6g7h8i9j0k1l2m3n4'}`;
    const fakeGithubPat = `ghp_${'1234567890abcdef1234567890'}`;
    const md = [
      'Please enter your token below.',
      `<secret name="API_KEY" reason="needed">${fakeOpenAiKey}</secret>`,
      `Leaked token: ${fakeGithubPat}`,
    ].join('\n');

    expect(containsLikelySecret(md)).toBe(true);
    const spoken = markdownToSpoken(md, 'en');
    expect(spoken).not.toContain(fakeOpenAiKey);
    expect(spoken).not.toContain(fakeGithubPat);
    expect(spoken).toContain('(redacted secret)');
    expect(containsLikelySecret(spoken)).toBe(false);
    expect(scrubSecretsForSpeech(fakeOpenAiKey, 'zh-TW')).toBe('（已隱藏機密內容）');
  });
});

describe('speechScript — chunking, language detection, and speaker mapping', () => {
  it('splits long text on sentence boundaries within maxChars', () => {
    const text = '第一句話在這裡結束。第二句話也在這裡結束！第三句話稍微長一點，包含了一些說明與細節，用來確認切段邏輯正常運作？最後一句。';
    const chunks = splitIntoSpeechChunks(text, 45);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(45);
    }
    expect(chunks.join('')).toContain('最後一句。');
  });

  it('supports progressive chunk ramp sizing and language-aware limits for local vs browser modes', () => {
    const zhLong =
      '這是由 Claude Code 扮演的角色，架構師。\n\n第一句說明今天進度與測試結果，第二句補充風險評估與下一步計畫，第三句整理團隊待決事項與發佈時間表，第四句補充效能指標與後續追蹤重點。第五句結尾。';
    const localLimits = ttsChunkLimits('local', zhLong, 'zh-TW');
    expect(localLimits).toEqual({ maxChars: 72, firstMaxChars: 42, ramp: [42, 26, 36, 50, 72] });
    const chunks = splitIntoSpeechChunks(zhLong, localLimits.maxChars, localLimits.firstMaxChars, localLimits.ramp);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(chunks[0]!.length).toBeLessThanOrEqual(42);
    // Chunk 1 stays compact (<=26 chars) so it finishes synthesizing before the short speaker intro finishes playing.
    expect(chunks[1]!.length).toBeLessThanOrEqual(26);
    expect(chunks[2]!.length).toBeLessThanOrEqual(36);
    for (let i = 3; i < chunks.length; i++) {
      expect(chunks[i]!.length).toBeLessThanOrEqual(72);
    }
    expect(ttsChunkLimits('browser', zhLong, 'zh-TW')).toEqual({ maxChars: 240, firstMaxChars: 240, ramp: [240] });
    expect(ttsChunkLimits('local', 'This is an English paragraph for local synthesis.', 'en')).toEqual({
      maxChars: 180,
      firstMaxChars: 96,
      ramp: [96, 68, 96, 136, 180],
    });
  });

  it('normalizes Traditional Chinese brackets, percentages, ranges, and OOV symbols for Kokoro', () => {
    const zh = normalizeForKokoro('測試「語音合成」進度 50%（約 10～20 秒），由 @claude & @codex 完成—很穩。', 'zh-TW');
    expect(zh).not.toContain('「');
    expect(zh).not.toContain('」');
    expect(zh).not.toContain('%');
    expect(zh).not.toContain('（');
    expect(zh).not.toContain('@');
    expect(zh).toContain('“語音合成”');
    expect(zh).toContain('百分之50');
    expect(zh).toContain('10到20');
    expect(zh).toContain('claude和codex');

    const en = normalizeForKokoro('Progress is 99.5% (10~20s) by @alice & @bob — done!', 'en');
    expect(en).not.toContain('%');
    expect(en).not.toContain('@');
    expect(en).toContain('99.5 percent');
    expect(en).toContain('10 to 20');
    expect(en).toContain('alice and bob');

    // Edge cases: empty string, all-OOV symbols, standalone `%`, spaced `/`, and email addresses.
    expect(normalizeForKokoro('', 'zh-TW')).toBe('');
    expect(normalizeForKokoro('### +++ ===', 'en')).toBe('');
    expect(normalizeForKokoro('成長率 % 測試', 'zh-TW')).toContain('百分比');
    expect(normalizeForKokoro('growth % test', 'en')).toContain('percent');
    expect(normalizeForKokoro('alpha / beta', 'en')).toBe('alpha beta');
    expect(normalizeForKokoro('Contact user@example.com or @claude', 'en')).toBe('Contact user@example.com or claude');
  });

  it('detects Chinese vs English text', () => {
    expect(detectTextLang('這是一段繁體中文的測試回覆內容。', 'en')).toBe('zh-TW');
    expect(detectTextLang('This is an English response about tests.', 'zh-TW')).toBe('en');
    expect(detectTextLang('OK', 'zh-TW')).toBe('zh-TW');
  });

  it('assigns distinct voices deterministically across team members', () => {
    const roster = ['a1', 'a2', 'a3'];
    const v1 = assignCloudVoice('a1', roster, 'nova', true);
    const v2 = assignCloudVoice('a2', roster, 'nova', true);
    const v3 = assignCloudVoice('a3', roster, 'nova', true);
    expect(new Set([v1, v2, v3]).size).toBe(3);
    expect(assignCloudVoice('a2', roster, 'nova', false)).toBe('nova');

    const k1 = assignKokoroSpeakerId('a1', roster, 'zh-TW', true);
    const k2 = assignKokoroSpeakerId('a2', roster, 'zh-TW', true);
    expect(k1).not.toBe(k2);
    expect(assignKokoroSpeakerId('a2', roster, 'zh-TW', false)).toBe(k1);

    const m1 = assignQwenTtsVoice('a1', roster, 'zh-TW', true);
    const m2 = assignQwenTtsVoice('a2', roster, 'zh-TW', true);
    expect(['Vivian', 'Serena', 'Uncle_Fu', 'Ryan', 'Aiden']).toContain(m1);
    expect(m1).not.toBe(m2);
    expect(['Ryan', 'Aiden', 'Vivian', 'Serena', 'Uncle_Fu']).toContain(assignQwenTtsVoice('a1', roster, 'en', true));

    expect(normalizeZhTwTermsForSpeech('默認將數據存入數據庫，通過服務器接口加載配置文件與環境變量。')).toBe(
      '預設將資料存入資料庫，通過伺服器介面載入設定檔與環境變數。',
    );
    // Preserves ambiguous words like 文件 / 項目 untouched.
    expect(normalizeZhTwTermsForSpeech('請確認待決項目與說明文件。')).toBe('請確認待決項目與說明文件。');
  });
});

describe('speechScript — message layering & oral briefing context', () => {
  const sampleMsg: ChatMessage = {
    id: 'm1',
    author: { kind: 'agent', agentId: 'a1' },
    agentName: 'Claude',
    provider: 'claude',
    createdAt: 1000,
    status: 'done',
    parts: [
      { type: 'thinking', text: 'Let me inspect the repository first.' },
      { type: 'text', text: 'Working on it now.' },
      { type: 'tool', id: 't1', name: 'Read', status: 'done' },
      { type: 'text', text: 'All tests pass and the feature is ready.' },
      { type: 'approval', id: 'ap1', kind: 'command', tool: 'Shell', status: 'pending' },
      { type: 'secrets', id: 'sec1', folder: '/repo', asks: [{ name: 'OPENAI_API_KEY', label: 'OpenAI Key', status: 'waiting' }] },
    ],
    changes: [
      { root: '/repo', base: 'abc', head: 'def', isolated: false, files: [{ path: 'src/a.ts', status: 'M', added: 5, deleted: 1 }] },
    ],
  };

  it('speaks only conclusion + non-secret action cards in focus depth, and includes detail in full depth', () => {
    const focusUtterances = extractMessageSpeech(sampleMsg, { lang: 'en', depth: 'focus' });
    const focusCombined = focusUtterances.map((u) => u.text).join('\n');
    expect(focusCombined).toContain('All tests pass');
    expect(focusCombined).toContain('modified 1 file');
    expect(focusCombined).toContain('requesting permission');
    expect(focusCombined).not.toContain('Working on it now');
    expect(focusCombined).not.toContain('inspect the repository');
    expect(focusCombined).not.toContain('OPENAI_API_KEY');

    const fullUtterances = extractMessageSpeech(sampleMsg, { lang: 'en', depth: 'full' });
    const fullCombined = fullUtterances.map((u) => u.text).join('\n');
    expect(fullCombined).toContain('Working on it now');
    expect(fullCombined).toContain('Ran Read');
    expect(fullCombined).not.toContain('inspect the repository');
    expect(fullCombined).not.toContain('OPENAI_API_KEY');
  });

  it('scrubs truncated PEM keys, unclosed <secret> tags, URL passwords, and xai/glpat/npm/Basic tokens, and prevents nested HTML tag reconstruction', () => {
    const truncatedPem = 'Before -----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890';
    expect(containsLikelySecret(truncatedPem)).toBe(true);
    expect(scrubSecretsForSpeech(truncatedPem, 'en')).toBe('Before (redacted secret)');

    const unclosedSecret = 'Hello <secret name="TOKEN">super-secret-value';
    expect(containsLikelySecret(unclosedSecret)).toBe(true);
    expect(scrubSecretsForSpeech(unclosedSecret, 'en')).toBe('Hello ');

    const tokens =
      'xai-123456789012345678901234 glpat-abcdefghij1234567890 npm_12345678901234567890123456789012 Basic dXNlcjpwYXNzMTIzNDU2Nzg5MA== https://alice:superpass@db.example.com/app';
    expect(containsLikelySecret(tokens)).toBe(true);
    const scrubbed = scrubSecretsForSpeech(tokens, 'en');
    expect(scrubbed).not.toContain('xai-1234');
    expect(scrubbed).not.toContain('glpat-abcd');
    expect(scrubbed).not.toContain('npm_1234');
    expect(scrubbed).not.toContain('dXNlcjpwYXNz');
    expect(scrubbed).not.toContain('superpass');

    const nestedHtml = markdownToSpoken('<sc<script>ript>alert(1)</script><p>Hello</p><p>World</p>', 'en');
    expect(nestedHtml).not.toContain('<script>');
    expect(nestedHtml).toContain('Hello World');
  });

  it('treats [PASS]-only messages as non-speakable', () => {
    const passMsg: ChatMessage = {
      id: 'm2',
      author: { kind: 'agent', agentId: 'a2' },
      agentName: 'Codex',
      createdAt: 1001,
      status: 'done',
      passed: true,
      parts: [{ type: 'text', text: '[PASS]' }],
    };
    expect(messageHasSpeakableReply(passMsg, 'en', 'focus')).toBe(false);
  });

  it('builds round digest and scrubbed oral briefing context', () => {
    const digest = buildRoundDigestScript({
      lang: 'zh-TW',
      needs: ['@Claude 正在等你決定'],
      reviewSummary: '整體實作正確，沒有發現阻斷風險。',
      memberLines: [
        { name: 'Claude', text: '已完成後端 API。' },
        { name: 'Codex', text: '已完成前端介面。' },
      ],
    });
    expect(digest).toContain('1 件事需要你處理');
    expect(digest).toContain('首席成員審閱摘要');
    expect(digest).toContain('Claude 說');
    expect(digest).toContain('Codex 說');

    const userMsg: ChatMessage = {
      id: 'u1',
      author: { kind: 'user' },
      createdAt: 900,
      status: 'done',
      parts: [{ type: 'text', text: 'Ship voice output' }],
    };
    const ctx = buildOralBriefingContext([userMsg, sampleMsg], 'en');
    expect(ctx.hasContent).toBe(true);
    expect(ctx.secretsScrubbed).toBe(true);
    expect(ctx.promptContext).toContain('All tests pass');
    expect(ctx.promptContext).not.toContain('OPENAI_API_KEY');
    expect(ctx.fallbackScript).toContain('All tests pass');
    expect(ctx.fallbackScript).not.toContain('played by Claude Code');

    // Repeated single-line `-----BEGIN ` before `PRIVATE KEY-----` must stay strictly linear O(N).
    const hostileNoMatch = `${'-----BEGIN '.repeat(5000)}xPRIVATE KEY-----`;
    expect(containsLikelySecret(hostileNoMatch)).toBe(false);
    expect(scrubSecretsForSpeech(hostileNoMatch, 'en')).toBe(hostileNoMatch);

    const hostileTrailingPem = `${'-----BEGIN '.repeat(5000)}PRIVATE KEY-----`;
    expect(containsLikelySecret(hostileTrailingPem)).toBe(true);
    expect(scrubSecretsForSpeech(hostileTrailingPem, 'en')).toBe(`${'-----BEGIN '.repeat(4999)}(redacted secret)`);
  });

  it('enforces formally verified safety gates', () => {
    expect(ttsSegmentSpoken('secret-act', 'full')).toBe(false);
    expect(ttsSegmentSpoken('detail', 'focus')).toBe(false);
    expect(ttsSegmentSpoken('detail', 'full')).toBe(true);
    expect(
      ttsCloudMaySend({ mode: 'cloud', backendReady: true, hasText: true, withinLimit: true, hasSecret: true, fromSecretCard: false }),
    ).toBe(false);
    expect(ttsInstallGate({ provided: true, busy: false, supported: true })).toBe('refuse-provided');
    expect(ttsInstallMayPublish({ downloadOk: true, sha256Ok: false, extractOk: true, probeOk: true, notCancelled: true })).toBe(false);
    expect(ttsMayAutoPlay({ autoRead: true, fromAgent: true, finished: true, notPassOnly: true, hasText: true, captureActive: true })).toBe(
      false,
    );
    expect(ttsPlaybackOnCapture(true, true)).toBe('pause');
    expect(ttsBriefingRoute({ hasContent: true, modelReady: true, secretsScrubbed: false })).toBe('digest');
    expect(
      ttsWarmupShouldRun({ mode: 'local', localReady: true, installing: false, alreadyWarming: false, warmFresh: false, force: false }),
    ).toBe(true);
    expect(
      ttsWarmupShouldRun({ mode: 'local', localReady: true, installing: false, alreadyWarming: false, warmFresh: true, force: false }),
    ).toBe(false);
    expect(
      ttsWarmupShouldRun({ mode: 'local', localReady: true, installing: false, alreadyWarming: false, warmFresh: true, force: true }),
    ).toBe(true);
    expect(
      ttsWarmupShouldRun({ mode: 'browser', localReady: true, installing: false, alreadyWarming: false, warmFresh: false, force: true }),
    ).toBe(false);
    expect(ttsLocalExecRoute({ relayEngine: true, hasLib: true, hasPython: true, workerHealthy: true })).toBe('worker');
    expect(ttsLocalExecRoute({ relayEngine: false, hasLib: true, hasPython: true, workerHealthy: true })).toBe('cli');
    expect(ttsLocalExecRoute({ relayEngine: true, hasLib: true, hasPython: true, workerHealthy: false })).toBe('cli');
    expect(ttsLocalFailureKind({ aborted: false, timedOut: true, exitOk: false, hasOutput: false })).toBe('timeout');
    expect(ttsLocalFailureKind({ aborted: true, timedOut: true, exitOk: false, hasOutput: false })).toBe('cancelled');
    expect(ttsLocalFailureKind({ aborted: false, timedOut: false, exitOk: true, hasOutput: true })).toBe('ok');
    expect(ttsLocalFailureKind({ aborted: false, timedOut: false, exitOk: true, hasOutput: false })).toBe('failed');
    expect(
      ttsSelectLocalBackend({
        pref: 'auto',
        isAppleSilicon: true,
        hasLinuxCuda: false,
        mlxInstalled: true,
        cudaInstalled: false,
        cpuInstalled: true,
        hasMlxPython: true,
      }),
    ).toBe('mlx-metal');
    expect(
      ttsSelectLocalBackend({
        pref: 'sherpa-cpu',
        isAppleSilicon: true,
        hasLinuxCuda: false,
        mlxInstalled: true,
        cudaInstalled: false,
        cpuInstalled: true,
        hasMlxPython: true,
      }),
    ).toBe('sherpa-cpu');
    expect(
      ttsSelectLocalBackend({
        pref: 'mlx-metal',
        isAppleSilicon: false,
        hasLinuxCuda: true,
        mlxInstalled: true,
        cudaInstalled: true,
        cpuInstalled: true,
        hasMlxPython: true,
      }),
    ).toBe('sherpa-cpu');
  });

  it('formats speaker and role introductions cleanly in zh-TW and en and uses valid Kokoro v1.1 English speaker IDs', () => {
    expect(formatSpeakerIntro({ speakerName: '諧音冷梗手', provider: 'claude', lang: 'zh-TW' })).toBe(
      '這是由 Anthropic Claude Code 扮演的角色，諧音冷梗手。',
    );
    expect(formatSpeakerIntro({ speakerName: 'Anthropic Claude Code', provider: 'claude', lang: 'zh-TW' })).toBe(
      '這是 Anthropic Claude Code。',
    );
    expect(formatSpeakerIntro({ speakerName: 'Claude', provider: 'claude', lang: 'zh-TW' })).toBe('這是 Anthropic Claude Code。');
    expect(formatSpeakerIntro({ speakerName: 'PunMaster', provider: 'claude', lang: 'en' })).toBe(
      'This is PunMaster, played by Anthropic Claude Code.',
    );
    expect(formatSpeakerIntro({ speakerName: 'Anthropic Claude Code', provider: 'claude', lang: 'en' })).toBe(
      'This is Anthropic Claude Code.',
    );
    expect(formatSpeakerIntro({ speakerName: 'Claude', provider: 'claude', lang: 'en' })).toBe('This is Anthropic Claude Code.');

    const zhUtterances = extractMessageSpeech(
      {
        id: 'm-zh',
        author: { kind: 'agent', agentId: 'a1' },
        agentName: '諧音冷梗手',
        provider: 'claude',
        status: 'done',
        parts: [
          { type: 'thinking', text: "I'm working out two jokes in English." },
          { type: 'text', text: '今天剛好是聖誕節，我先寫兩則笑話。' },
        ],
      },
      { lang: 'zh-TW', depth: 'full' },
    );
    expect(zhUtterances).toHaveLength(1);
    expect(zhUtterances[0]!.text).toContain('這是由 Anthropic Claude Code 扮演的角色，諧音冷梗手。');
    expect(zhUtterances[0]!.text).toContain('今天剛好是聖誕節');
    expect(zhUtterances[0]!.text).not.toContain('working out two jokes');

    // Official kokoro-multi-lang-v1_1 English speakers are 0..2 (af_maple, af_sol, bf_vale).
    expect([...KOKORO_EN_SPEAKER_IDS]).toEqual([0, 1, 2]);
  });

  it('extracts incremental streaming sentences safely without splitting code fences, decimals, or [PASS] prefixes', () => {
    expect(ttsMayStreamPlay({ streamRead: true, fromAgent: true, hasText: true, captureActive: false })).toBe(true);
    expect(ttsMayStreamPlay({ streamRead: false, fromAgent: true, hasText: true, captureActive: false })).toBe(false);
    expect(ttsMayStreamPlay({ streamRead: true, fromAgent: true, hasText: true, captureActive: true })).toBe(false);

    // Holds back partial `[PASS]` prefix and stays empty on flush.
    expect(extractStreamingTextDelta('[PA', 0, { lang: 'zh-TW' })).toEqual({ text: '', nextOffset: 0 });
    expect(extractStreamingTextDelta('[PASS]', 0, { lang: 'zh-TW', flush: true })).toEqual({ text: '', nextOffset: 6 });

    // Emits completed CJK sentence immediately while holding incomplete second sentence.
    const d1 = extractStreamingTextDelta('我已經檢查完設定檔案。接著開始修改', 0, { lang: 'zh-TW' });
    expect(d1.text).toBe('我已經檢查完設定檔案。');
    expect(d1.nextOffset).toBe('我已經檢查完設定檔案。'.length);

    // Holds back unclosed fenced code block until closing fence line arrives.
    const withOpenFence = '我已經檢查完設定檔案。接著開始修改。\n```ts\nconst x = 1;\n';
    const d2 = extractStreamingTextDelta(withOpenFence, d1.nextOffset, { lang: 'zh-TW' });
    expect(d2.text).toBe('接著開始修改。');
    expect(withOpenFence.slice(d2.nextOffset)).toContain('```ts');

    const withClosedFence = `${withOpenFence}\`\`\`\n修改完成後測試全部通過。`;
    const d3 = extractStreamingTextDelta(withClosedFence, d2.nextOffset, { lang: 'zh-TW' });
    expect(d3.text).toContain('程式碼');
    expect(d3.text).toContain('修改完成後測試全部通過。');
    expect(d3.text).not.toContain('const x = 1');

    // Does not split on English decimal numbers like v1.2 or 3.14, but splits sentences ending in a digit.
    const enPartial = 'Version 1.2 improved throughput by 3.14x in our test';
    expect(extractStreamingTextDelta(enPartial, 0, { lang: 'en' })).toEqual({ text: '', nextOffset: 0 });
    const enDone = `${enPartial} suite. Next sentence`;
    const enDelta = extractStreamingTextDelta(enDone, 0, { lang: 'en' });
    expect(enDelta.text).toBe('Version 1.2 improved throughput by 3.14x in our test suite.');

    const digitEnd = extractStreamingTextDelta('We shipped the release in 2026. Now testing next', 0, { lang: 'en' });
    expect(digitEnd.text).toBe('We shipped the release in 2026.');

    // Inline triple backticks are NOT misread as an unclosed code fence.
    const inlineTicks = extractStreamingTextDelta('```foo``` 這個函式已經修好了。後續待辦', 0, { lang: 'zh-TW' });
    expect(inlineTicks.text).toContain('已經修好了。');

    // Unclosed Relay XML control blocks (<secret>, <command>, <ui>) MUST NOT advance past their opening tag and leak interior lines.
    const secretChunk1 = '準備送出設定。\n<secret name="API_KEY">\n第一句機密說明。\n';
    const secD1 = extractStreamingTextDelta(secretChunk1, 0, { lang: 'zh-TW' });
    expect(secD1.text).toBe('準備送出設定。');
    expect(secretChunk1.slice(secD1.nextOffset)).toContain('<secret');

    const secretChunk2 = `${secretChunk1}第二句機密說明。\n</secret>\n已完成處理。`;
    const secD2 = extractStreamingTextDelta(secretChunk2, secD1.nextOffset, { lang: 'zh-TW' });
    expect(secD2.text).not.toContain('第一句機密說明');
    expect(secD2.text).not.toContain('第二句機密說明');
    expect(secD2.text).toContain('已完成處理。');

    // Unclosed PEM private key with an internal blank line MUST NOT leak subsequent key lines.
    const pemChunk1 = '憑證已更新。\n-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG\n\n';
    const pemD1 = extractStreamingTextDelta(pemChunk1, 0, { lang: 'zh-TW' });
    expect(pemD1.text).toBe('憑證已更新。');
    expect(pemChunk1.slice(pemD1.nextOffset)).toContain('-----BEGIN PRIVATE KEY-----');

    const pemChunk2 = `${pemChunk1}SUPERSECRETKEYBODYLINE\n-----END PRIVATE KEY-----\n完成部署。`;
    const pemD2 = extractStreamingTextDelta(pemChunk2, pemD1.nextOffset, { lang: 'zh-TW' });
    expect(pemD2.text).not.toContain('SUPERSECRETKEYBODYLINE');
    expect(pemD2.text).toContain('完成部署。');

    // Respects focus vs full depth during streaming message extraction (never speaks thinking or real secret cards).
    const focusCursor = createStreamSpeechCursor();
    const fullCursor = createStreamSpeechCursor();
    const streamingMsg: ChatMessage = {
      id: 'm-stream',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Claude',
      provider: 'claude',
      createdAt: 1,
      status: 'streaming',
      parts: [
        { type: 'thinking', text: 'Internal reasoning should never be spoken.' },
        { type: 'text', text: '第一步已完成。正在檢查' },
        { type: 'tool', id: 't1', name: 'read_file', status: 'done' },
        {
          type: 'secrets',
          id: 's1',
          folder: '/repo',
          asks: [{ name: 'API_KEY', label: 'API Key', status: 'waiting' }],
        },
      ],
    };
    const focusSegs = extractStreamingMessageDelta(streamingMsg, focusCursor, { lang: 'zh-TW', depth: 'focus' });
    expect(focusSegs.join(' ')).toContain('第一步已完成。');
    expect(focusSegs.join(' ')).not.toContain('Internal reasoning');
    expect(focusSegs.join(' ')).not.toContain('API_KEY');
    expect(focusSegs.join(' ')).not.toContain('read_file');

    const fullSegs = extractStreamingMessageDelta(streamingMsg, fullCursor, { lang: 'zh-TW', depth: 'full' });
    expect(fullSegs.join(' ')).toContain('第一步已完成。');
    expect(fullSegs.join(' ')).toContain('read_file');
    expect(fullSegs.join(' ')).not.toContain('Internal reasoning');
    expect(fullSegs.join(' ')).not.toContain('API_KEY');

    // Flushing when status becomes 'done' emits remaining tail once and never duplicates.
    const doneMsg: ChatMessage = {
      ...streamingMsg,
      status: 'done',
      parts: [...streamingMsg.parts, { type: 'text', text: '全部修好了，測試也通過。' }],
    };
    const tailFocus = extractStreamingMessageDelta(doneMsg, focusCursor, { lang: 'zh-TW', depth: 'focus', finished: true });
    expect(tailFocus.join(' ')).toContain('全部修好了');
    expect(extractStreamingMessageDelta(doneMsg, focusCursor, { lang: 'zh-TW', depth: 'focus', finished: true })).toEqual([]);
  });
});
