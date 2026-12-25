import { describe, expect, it } from 'vitest';
import {
  assignCloudVoice,
  assignKokoroSpeakerId,
  buildOralBriefingContext,
  buildRoundDigestScript,
  containsLikelySecret,
  detectTextLang,
  extractMessageSpeech,
  markdownToSpoken,
  messageHasSpeakableReply,
  scrubSecretsForSpeech,
  splitIntoSpeechChunks,
  ttsBriefingRoute,
  ttsCloudMaySend,
  ttsInstallGate,
  ttsInstallMayPublish,
  ttsMayAutoPlay,
  ttsPlaybackOnCapture,
  ttsSegmentSpoken,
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
    expect(fullCombined).not.toContain('OPENAI_API_KEY');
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
  });
});
