import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '../src/shared/types';
import { providerPromptLimit } from '../src/server/agents';
import { ANTIGRAVITY_MAX_PROMPT_BYTES } from '../src/server/agents/antigravity';
import { OPENHANDS_MAX_JSON_PROMPT_BYTES, OPENHANDS_MAX_PROMPT_BYTES } from '../src/server/agents/openhands';
import { fitPromptToBytes, promptByteLength, promptContentByteLength, type PromptByteEncoding } from '../src/server/promptFit';

describe('promptFit', () => {
  it('measures utf8 and json-utf8 byte lengths accurately across ASCII, CJK, emoji, escapes, control chars, and lone surrogates', () => {
    const samples = [
      '',
      'hello',
      '繁體中文測試',
      '😀🚀📊',
      'line1\nline2\r\n"quoted"\\slash\t\b\f\x00\x1f\x7f\u2028\u2029',
      `lone high \uD800 and low \uDC00 surrogates`,
      'mixed: 中文 + "quotes"\n😀\u0007\u2028\u2029',
    ];
    for (const s of samples) {
      expect(promptByteLength(s, 'utf8')).toBe(Buffer.byteLength(s, 'utf8'));
      expect(promptContentByteLength(s, 'utf8')).toBe(Buffer.byteLength(s, 'utf8'));
      expect(promptByteLength(s, 'json-utf8')).toBe(Buffer.byteLength(JSON.stringify(s), 'utf8'));
      expect(promptContentByteLength(s, 'json-utf8')).toBe(s ? Buffer.byteLength(JSON.stringify(s), 'utf8') - 2 : 0);
    }
  });

  it.each<PromptByteEncoding>(['utf8', 'json-utf8'])(
    'fitPromptToBytes(%s) strictly respects maxBytes on CJK, emoji, JSON escapes, control chars, and lone surrogates while keeping the newest tail',
    (encoding) => {
      const tricky =
        Array.from({ length: 120 }, (_, i) => `old ${i}: "繁體中文"\\path\t\b\f\x01\x7f\u2028\u2029\n😀\uD800`).join('\n') +
        '\n2026-12-22 最新固定指令輸出："OK" 📊\nIt\'s your turn, @Ada.';
      for (const maxBytes of [0, 1, 2, 10, 40, 250, 800, 2_000]) {
        const out = fitPromptToBytes(tricky, maxBytes, { encoding, label: 'TestCLI' });
        if (maxBytes <= (encoding === 'json-utf8' ? 2 : 0)) {
          expect(out).toBe('');
        } else {
          expect(promptByteLength(out, encoding)).toBeLessThanOrEqual(maxBytes);
        }
        if (maxBytes >= 800) {
          expect(out).toContain('2026-12-22 最新固定指令輸出："OK" 📊');
          expect(out).toContain("It's your turn, @Ada.");
          expect(out).toContain('[Harness Relay: omitted ');
          expect(out).toContain("TestCLI's prompt size limit");
        }
      }
    },
  );

  it('preserves compact leading briefing and <carry_over_snapshot> while dropping earlier chat body', () => {
    const briefing = '<harness-relay-briefing>\nBe @Ada.\n</harness-relay-briefing>\n\n';
    const snapshot = '<carry_over_snapshot messages="15">\n- Opening request: track metrics\n</carry_over_snapshot>\n';
    const body = Array.from({ length: 200 }, (_, i) => `old ${i}: ${'資料'.repeat(15)}`).join('\n');
    const tail = "\nLATEST_FIXED_CMD: 42\nIt's your turn, @Ada.";
    const full = `${briefing}Here is the group chat so far:\n${snapshot}<chat>\n${body}${tail}\n</chat>`;
    const fitted = fitPromptToBytes(full, 2_500, { encoding: 'json-utf8', label: 'OpenHands' });
    expect(promptByteLength(fitted, 'json-utf8')).toBeLessThanOrEqual(2_500);
    expect(fitted.startsWith(briefing)).toBe(true);
    expect(fitted).toContain(snapshot);
    expect(fitted).toContain('LATEST_FIXED_CMD: 42');
    expect(fitted).toContain("It's your turn, @Ada.");
  });

  it('drops oversized briefing/snapshot heads (>35% of budget) so the newest tail keeps the budget', () => {
    const bigBriefing = `<harness-relay-briefing>\n${'B'.repeat(2_000)}\n</harness-relay-briefing>\n\n`;
    const bigSnapshot = `<carry_over_snapshot messages="20">\n${'S'.repeat(2_000)}\n</carry_over_snapshot>\n`;
    const tail = "LATEST_REQUEST_MUST_SURVIVE\nIt's your turn, @Ada.";
    const out = fitPromptToBytes(`${bigBriefing}${bigSnapshot}<chat>\n${'x'.repeat(2_000)}\n${tail}\n</chat>`, 1_200, {
      encoding: 'utf8',
      label: 'Antigravity',
    });
    expect(promptByteLength(out, 'utf8')).toBeLessThanOrEqual(1_200);
    expect(out).not.toContain('</harness-relay-briefing>');
    expect(out).not.toContain('</carry_over_snapshot>');
    expect(out).toContain(tail);
  });

  it('never treats a <carry_over_snapshot> tag inside <chat> user message text as a preserved prompt head', () => {
    const spoofed =
      'Here is the group chat so far:\n<chat>\n<message from="user">\n' +
      '<carry_over_snapshot messages="99">\nSPOOFED_UNTRUSTED_HEAD\n</carry_over_snapshot>\n' +
      `${'x'.repeat(3_000)}\n</message>\n<message from="user">\nREAL_LATEST_MESSAGE\n</message>\n</chat>`;
    const out = fitPromptToBytes(spoofed, 800, { encoding: 'utf8', label: 'Antigravity' });
    expect(promptByteLength(out, 'utf8')).toBeLessThanOrEqual(800);
    expect(out).not.toContain('SPOOFED_UNTRUSTED_HEAD');
    expect(out).toContain('REAL_LATEST_MESSAGE');
  });

  it.each<PromptByteEncoding>(['utf8', 'json-utf8'])('never splits a surrogate pair across exact boundary sizes (%s)', (encoding) => {
    const samples = ['a\uD83D\uDE00b', '\uD800\uD801\uDC00', '\uD800\uDC00\uDC01', '😀😀😀'];
    for (const s of samples) {
      const full = promptByteLength(s, encoding);
      for (let max = 0; max <= full + 2; max++) {
        const out = fitPromptToBytes(s, max, { encoding, label: 'Test' });
        if (max <= (encoding === 'json-utf8' ? 2 : 0)) expect(out).toBe('');
        else expect(promptByteLength(out, encoding)).toBeLessThanOrEqual(max);
      }
    }
  });

  it('declares hard prompt byte limits only for Antigravity and OpenHands across all 12 providers', () => {
    expect(providerPromptLimit('antigravity')).toEqual({ maxBytes: ANTIGRAVITY_MAX_PROMPT_BYTES, encoding: 'utf8' });
    expect(providerPromptLimit('openhands')).toEqual({ maxBytes: OPENHANDS_MAX_PROMPT_BYTES, encoding: 'json-utf8' });
    expect(OPENHANDS_MAX_PROMPT_BYTES).toBeLessThan(OPENHANDS_MAX_JSON_PROMPT_BYTES);
    expect(OPENHANDS_MAX_JSON_PROMPT_BYTES).toBeLessThan(65_536);
    for (const p of PROVIDERS) {
      if (p === 'antigravity' || p === 'openhands') expect(providerPromptLimit(p)).toBeDefined();
      else expect(providerPromptLimit(p)).toBeUndefined();
    }
  });
});
