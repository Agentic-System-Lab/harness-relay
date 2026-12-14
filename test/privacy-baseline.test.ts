/*
 * Baseline L3 checker, digest-bound approval, and minimal append-only privacy ledger tests
 * (SPLIT §5.6, §6.1, §8.3, §10; HYB §3.5).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkBaseline, evaluateCloudSend, isValidLuhn, isValidTwNationalId, isValidTwTaxId } from '../src/server/privacy/baseline';
import { approvalDigest, issueApproval, verifyApproval } from '../src/server/privacy/approval';
import { PrivacyLedger, isValidLedgerEntry } from '../src/server/privacy/ledger';
import { KINDS, readsLinearly } from './linearTime';
import { stuck } from './timeouts';

const tmpDir = mkdtempSync(join(tmpdir(), 'relay-privacy-baseline-'));
afterAll(() => rmSync(tmpDir, { recursive: true, force: true }));

describe('Taiwan National ID & New ARC validator', () => {
  it('accepts valid National IDs and New ARC numbers and rejects invalid checksums', () => {
    expect(isValidTwNationalId('A123456789')).toBe(true);
    expect(isValidTwNationalId('F131104093')).toBe(true);
    // New ARC format (2nd digit 8 or 9)
    expect(isValidTwNationalId('A800000014')).toBe(true);
    expect(isValidTwNationalId('A900000016')).toBe(true);

    // Invalid checksum / wrong gender digit / wrong length
    expect(isValidTwNationalId('A123456788')).toBe(false);
    expect(isValidTwNationalId('A323456789')).toBe(false);
    expect(isValidTwNationalId('a123456789')).toBe(false);
    expect(isValidTwNationalId('A12345678')).toBe(false);
    expect(isValidTwNationalId('A1234567890')).toBe(false);
  });
});

describe('Taiwan Business Tax ID (統一編號) validator', () => {
  it('supports legacy mod-10, 7th-digit-7, and MOF 2023 mod-5 rules and rejects invalid IDs', () => {
    // TSMC (mod 10 === 0)
    expect(isValidTwTaxId('22099131')).toBe(true);
    // 7th digit = 7, sum = 30 (mod 10 === 0)
    expect(isValidTwTaxId('10458575')).toBe(true);
    // 7th digit = 7, sum = 29, (sum + 1) % 10 === 0
    expect(isValidTwTaxId('10458574')).toBe(true);
    // MOF 2023 mod-5 rule: sum = 25 (25 % 5 === 0, 25 % 10 === 5)
    expect(isValidTwTaxId('10458570')).toBe(true);

    // Invalid checksums & all zeros
    expect(isValidTwTaxId('22099132')).toBe(false);
    expect(isValidTwTaxId('00000000')).toBe(false);
    expect(isValidTwTaxId('1234567')).toBe(false);
    expect(isValidTwTaxId('123456789')).toBe(false);
    expect(isValidTwTaxId('2209913a')).toBe(false);
  });
});

describe('Luhn payment card validator', () => {
  it('accepts valid 13-19 digit Luhn numbers and rejects invalid ones', () => {
    expect(isValidLuhn('4111111111111111')).toBe(true);
    expect(isValidLuhn('378282246310005')).toBe(true); // 15-digit Amex
    expect(isValidLuhn('4111111111111112')).toBe(false);
    expect(isValidLuhn('0000000000000000')).toBe(false);
    expect(isValidLuhn('123456789012')).toBe(false); // 12 digits too short
  });
});

describe('checkBaseline deterministic L3 checker', () => {
  it('allows clean public questions without false positives', () => {
    const clean = [
      'What are standard software license penalty clauses in Taiwan?',
      'Commit hash d30ae15e89abcdef0123456789abcdef01234567 and UUID 550e8400-e29b-41d4-a716-446655440000.',
      'Date 20261214 and order number 22099131 without any tax label.',
      'See https://example.com/docs/guides/GettingStartedV2Handler for details.',
    ];
    for (const text of clean) {
      expect(checkBaseline(text), text).toEqual({ verdict: 'pass', categories: [] });
    }
  });

  it('detects credentials, Taiwan National IDs, contextual Tax IDs, and payment cards without leaking raw values', () => {
    const fakeSecret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456';
    const fakeGhp = 'ghp_1234567890abcdefghijklmnopQRSTUV';
    const fakeAws = 'AKIAIOSFODNN7EXAMPLE';
    const fakeJwt = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const fakePem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----';
    const fakePgp = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBG...\n-----END PGP PRIVATE KEY BLOCK-----';
    const fakeEntropy = 'token=aB3dE6fG9hI2jK5lM8nO1pQ4rS7tU0vW';
    const fakeTwId = 'A123456789';
    const fakeArc = 'A800000014';
    const fakeTax = '22099131';
    const fakeCard = '4111-1111-1111-1111';

    const cases: readonly [string, string, string][] = [
      ['Anthropic key', `use ${fakeSecret}`, 'credential'],
      ['Anthropic key in URL path (H-6)', `https://api.example.com/${fakeSecret}`, 'credential'],
      ['Slash-prefixed OpenAI key (H-6)', 'foo/sk-1234567890abcdefghijklmno', 'credential'],
      ['URL-embedded JWT (H-6)', `https://api.example.com/v1/${fakeJwt.replace('Bearer ', '')}`, 'credential'],
      ['URL-embedded high-entropy token (H-6)', 'https://api.example.com/v1/aB3dE6fG9hI2jK5lM8nO1pQ4rS7tU0vW', 'credential'],
      ['GitHub token', `token: ${fakeGhp}`, 'credential'],
      ['AWS key', `AWS_ACCESS_KEY_ID=${fakeAws}`, 'credential'],
      ['Bearer JWT', `Authorization: ${fakeJwt}`, 'credential'],
      ['PEM private key', fakePem, 'credential'],
      ['PGP private key block (H-6)', fakePgp, 'credential'],
      ['high-entropy secret', fakeEntropy, 'credential'],
      ['Taiwan National ID', `客戶身分證 ${fakeTwId}`, 'national-id'],
      ['Lowercase Taiwan National ID (H-6)', '客戶身分證 a123456789', 'national-id'],
      ['Taiwan New ARC', `ARC: ${fakeArc}`, 'national-id'],
      ['Taiwan Tax ID (zh)', `公司統編：${fakeTax}`, 'tax-id'],
      ['Taiwan Tax ID (en)', `Tax ID: ${fakeTax}`, 'tax-id'],
      ['Payment card with dashes', `card ${fakeCard}`, 'payment-card'],
      ['Payment card with spaces', 'card 4111 1111 1111 1111', 'payment-card'],
    ];

    for (const [label, text, expectedCategory] of cases) {
      const res = checkBaseline(text);
      expect(res.verdict, label).toBe('deny');
      expect(res.categories, label).toContain(expectedCategory);
      // Zero raw matched value leakage anywhere in the serialized verdict!
      const serialized = JSON.stringify(res);
      expect(serialized, label).not.toContain(fakeSecret);
      expect(serialized, label).not.toContain(fakeGhp);
      expect(serialized, label).not.toContain(fakeAws);
      expect(serialized, label).not.toContain(fakeTwId);
      expect(serialized, label).not.toContain(fakeArc);
      expect(serialized, label).not.toContain(fakeTax);
      expect(serialized, label).not.toContain('4111');
      expect(Object.keys(res).sort()).toEqual(['categories', 'verdict']);
    }
  });

  it('reports multiple categories when multiple L3 classes are present', () => {
    const res = checkBaseline('身分證 A123456789 統編 22099131 卡號 4111 1111 1111 1111 key ghp_1234567890abcdefghijklmnopQRSTUV');
    expect(res.verdict).toBe('deny');
    expect(res.categories).toEqual(['credential', 'national-id', 'tax-id', 'payment-card']);
  });

  it(
    'runs in linear time on large hostile inputs without backtracking',
    () => {
      readsLinearly('checkBaseline', (t) => checkBaseline(t), KINDS.reply);
    },
    stuck(60_000),
  );

  it('gates cloud sends fail-closed via evaluateCloudSend', () => {
    const pass = { verdict: 'pass' as const, categories: [] as const };
    const deny = { verdict: 'deny' as const, categories: ['credential' as const] };
    expect(evaluateCloudSend({ capabilityReady: true, baseline: pass, checkerVerdict: { verdict: 'pass' } })).toEqual({
      allowed: true,
      categories: [],
    });
    expect(evaluateCloudSend({ capabilityReady: false, baseline: pass, checkerVerdict: { verdict: 'pass' } }).allowed).toBe(false);
    expect(evaluateCloudSend({ capabilityReady: true, baseline: deny, checkerVerdict: { verdict: 'pass' } }).allowed).toBe(false);
    expect(
      evaluateCloudSend({
        capabilityReady: true,
        baseline: pass,
        checkerVerdict: { verdict: 'deny', categories: ['vault-entity'] },
      }).allowed,
    ).toBe(false);
    expect(evaluateCloudSend({ capabilityReady: true, baseline: pass, checkerVerdict: 'error' }).allowed).toBe(false);
    expect(evaluateCloudSend({ capabilityReady: true, baseline: pass, checkerVerdict: undefined }).allowed).toBe(false);

    // H-6: malformed checkerVerdict.categories never throws and never leaks untrusted raw strings
    expect(
      evaluateCloudSend({
        capabilityReady: true,
        baseline: pass,
        checkerVerdict: { verdict: 'deny', categories: 'RAW-SECRET-LEAK' as unknown as [] },
      }),
    ).toEqual({ allowed: false, categories: ['checker-error'] });
    expect(
      evaluateCloudSend({
        capabilityReady: true,
        baseline: pass,
        checkerVerdict: { verdict: 'deny', categories: ['RAW-SECRET-VALUE', 'vault-entity', 'another-raw'] as unknown as [] },
      }),
    ).toEqual({ allowed: false, categories: ['vault-entity'] });
    expect(
      evaluateCloudSend({
        capabilityReady: true,
        baseline: pass,
        checkerVerdict: { verdict: 'deny', categories: ['only-untrusted-string'] as unknown as [] },
      }),
    ).toEqual({ allowed: false, categories: ['checker-error'] });

    // PGP public key block must NOT trigger false positive
    expect(checkBaseline('-----BEGIN PGP PUBLIC KEY BLOCK-----\nabcdef\n-----END PGP PUBLIC KEY BLOCK-----')).toEqual({
      verdict: 'pass',
      categories: [],
    });
  });
});

describe('digest-bound approval (src/server/privacy/approval.ts)', () => {
  it('binds approval to exact (payload, destination, mode) and rejects tampering or expiry', () => {
    const binding = { payload: 'Redacted summary for cloud advisor', destination: 'cloud-workspace-1', mode: 'M3' };
    const approval = issueApproval(binding, { now: 10_000, ttlMs: 60_000, id: 'apr-1' });

    expect(approval.digest).toBe(approvalDigest(binding));
    expect(JSON.stringify(approval)).not.toContain(binding.payload);
    expect(verifyApproval(approval, binding, 10_000)).toEqual({ ok: true });
    expect(verifyApproval(approval, binding, 69_999)).toEqual({ ok: true });

    // Expiry & before-issued clock rollback
    expect(verifyApproval(approval, binding, 70_000)).toEqual({ ok: false, reason: 'expired' });
    expect(verifyApproval(approval, binding, 9_999)).toEqual({ ok: false, reason: 'expired' });

    // Wrong destination, wrong mode, tampered payload (1 byte changed)
    expect(verifyApproval(approval, { ...binding, destination: 'cloud-workspace-2' }, 20_000)).toEqual({
      ok: false,
      reason: 'destination-mismatch',
    });
    expect(verifyApproval(approval, { ...binding, mode: 'M2' }, 20_000)).toEqual({
      ok: false,
      reason: 'mode-mismatch',
    });
    expect(verifyApproval(approval, { ...binding, payload: `${binding.payload}!` }, 20_000)).toEqual({
      ok: false,
      reason: 'digest-mismatch',
    });

    // Domain separation prevents boundary ambiguity across mode/destination/payload
    const d1 = approvalDigest({ mode: 'M3', destination: 'ab', payload: 'c' });
    const d2 = approvalDigest({ mode: 'M3', destination: 'a', payload: 'bc' });
    expect(d1).not.toBe(d2);
  });
});

describe('minimal append-only privacy ledger (src/server/privacy/ledger.ts)', () => {
  it('records only metadata + HMAC-SHA256, verifies payload integrity, and rejects raw payload fields', () => {
    const filePath = join(tmpDir, 'ledger.jsonl');
    const ledger = new PrivacyLedger({ hmacKey: '0123456789abcdef0123456789abcdef', filePath });
    const secretPayload = 'Sensitive candidate text that must never appear on disk';

    const entry = ledger.record({
      channel: 'cloud-bridge',
      decision: 'deny',
      payload: secretPayload,
      categories: ['national-id', 'national-id'],
      at: 1_700_000_000_000,
    });

    expect(entry.channel).toBe('cloud-bridge');
    expect(entry.decision).toBe('deny');
    expect(entry.bytes).toBe(Buffer.byteLength(secretPayload, 'utf8'));
    expect(entry.categories).toEqual(['national-id']);
    expect(entry.payloadHmac).toMatch(/^[0-9a-f]{64}$/);
    expect(ledger.verifyPayload(entry, secretPayload)).toBe(true);
    expect(ledger.verifyPayload(entry, `${secretPayload}.`)).toBe(false);

    // Raw file on disk never contains the payload
    const rawDisk = readFileSync(filePath, 'utf8');
    expect(rawDisk).not.toContain(secretPayload);
    expect(ledger.entries()).toEqual([entry]);

    // Rejects disallowed raw fields on record()
    expect(() =>
      ledger.record({
        channel: 'cloud-bridge',
        decision: 'allow',
        payload: 'ok',
        rawText: 'leak',
      } as unknown as Parameters<PrivacyLedger['record']>[0]),
    ).toThrow(/disallowed field/);

    // Rejects raw payload fields in persisted JSONL lines
    expect(isValidLedgerEntry({ ...entry, payload: secretPayload })).toBe(false);
    const badPath = join(tmpDir, 'bad-ledger.jsonl');
    writeFileSync(badPath, `${JSON.stringify({ ...entry, text: secretPayload })}\n`, 'utf8');
    const badLedger = new PrivacyLedger({ hmacKey: '0123456789abcdef0123456789abcdef', filePath: badPath });
    expect(() => badLedger.entries()).toThrow(/minimal schema/);
  });
});
