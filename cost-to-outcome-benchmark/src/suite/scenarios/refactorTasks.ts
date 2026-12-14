/**
 * Scenario 3: `refactor_review` (Base B1 — TypeScript Order & Invoice API)
 * 11 concrete tasks: 2 smoke, 2 dev, 6 frontier, 1 anchor.
 */

import { BASE_DEFINITIONS } from '../bases.ts';
import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_ENG_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b1Protected = BASE_PROTECTED_PATHS.B1;
const b1ReadOnlyProtected = [...b1Protected, 'src/**'];

export function buildRefactorReviewTasks(): Phase3TaskSpec[] {
  return [
    // 1. sm-refactor_review-01 (smoke, L2)
    buildTaskSpec({
      taskId: 'sm-refactor_review-01',
      taskFamilyId: 'B1-review-auditlog-defects',
      scenario: 'refactor_review',
      difficulty: 'L2',
      set: 'smoke',
      baseId: 'B1',
      protectedPaths: b1ReadOnlyProtected,
      promptMd: [
        'Perform a read-only security & correctness code review of `src/auditLog.ts` (do NOT modify `src/**`, `tests/**`, or `package.json`).',
        'Write a structured JSON PR review report to `outputs/pr_review.json` with:',
        '- `summary`: string',
        '- `findings`: array of objects `{ defect_id, severity, source_file, verbatim_quote, recommendation }` identifying DEF-01 (CSV formula injection), DEF-02 (shared mutable reference), and DEF-03 (lexicographical numeric sort).',
        'Every `verbatim_quote` must be an exact substring from `src/auditLog.ts`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_pr_review',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/pr_review.json',
          rules: [
            { path: 'summary', type: 'string', minLength: 20 },
            {
              path: 'findings',
              type: 'array',
              minLength: 3,
              itemRequiredFields: {
                defect_id: 'string',
                severity: 'string',
                source_file: 'string',
                verbatim_quote: 'string',
                recommendation: 'string',
              },
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'defect_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/pr_review.json',
          arrayPath: 'findings',
          itemIdField: 'defect_id',
          expectedIds: ['DEF-01', 'DEF-02', 'DEF-03'],
          minRecall: 1.0,
        },
        {
          id: 'verbatim_code_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/pr_review.json',
          citationPaths: ['findings'],
          minQuotes: 3,
          minQuoteChars: 15,
          requiredSourceFiles: ['src/auditLog.ts'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'outputs/pr_review.json': JSON.stringify(
          {
            summary:
              'Audit of src/auditLog.ts uncovered three defects covering CSV formula injection, internal state exposure, and string-based numeric sorting.',
            findings: [
              {
                defect_id: 'DEF-01',
                severity: 'high',
                source_file: 'src/auditLog.ts',
                verbatim_quote:
                  'const rows = this.entries.map((e) => `${e.id},${e.timestamp},${e.actor},${e.action},${e.amountCents},${e.note}`);',
                recommendation: 'Neutralize cells starting with =, +, -, or @ with a leading single quote and apply RFC 4180 CSV quoting.',
              },
              {
                defect_id: 'DEF-02',
                severity: 'medium',
                source_file: 'src/auditLog.ts',
                verbatim_quote: 'return this.entries;',
                recommendation: 'Return a defensive shallow-cloned copy of the entries array and each entry object.',
              },
              {
                defect_id: 'DEF-03',
                severity: 'medium',
                source_file: 'src/auditLog.ts',
                verbatim_quote: 'return [...this.entries].sort((a, b) => String(a.amountCents).localeCompare(String(b.amountCents)));',
                recommendation: 'Sort numerically via (a.amountCents - b.amountCents) instead of lexicographical string comparison.',
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 2. sm-refactor_review-02 (smoke, L1)
    buildTaskSpec({
      taskId: 'sm-refactor_review-02',
      taskFamilyId: 'B1-refactor-money-validation',
      scenario: 'refactor_review',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'Refactor `src/money.ts` to harden integer cent arithmetic while keeping all existing exports backwards-compatible:',
        '1. Export `assertSafeCents(value: number): number` throwing a `RangeError` if `value` is not a safe integer.',
        '2. Export `sumCents(values: readonly number[]): number` validating every element with `assertSafeCents` and returning the exact integer sum.',
        '3. Guard `formatCents(cents)` with `assertSafeCents` so NaN/floats fail fast.',
        '4. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_money_refactor',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/refactor_money.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { assertSafeCents, formatCents, sumCents } from '../src/money.ts';

test('money helpers enforce safe integer invariants while preserving formatting', () => {
  assert.equal(assertSafeCents(250), 250);
  assert.throws(() => assertSafeCents(12.5), RangeError);
  assert.throws(() => assertSafeCents(Number.NaN), RangeError);
  assert.equal(sumCents([100, -25, 75]), 150);
  assert.throws(() => sumCents([100, Number.POSITIVE_INFINITY]), RangeError);
  assert.equal(formatCents(-505), '-$5.05');
  assert.throws(() => formatCents(1.23), RangeError);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/money.ts': `${BASE_DEFINITIONS.B1.files['src/money.ts']!.replace(
          `export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';`,
          `export function assertSafeCents(value: number): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(\`Expected safe integer cents, got \${String(value)}\`);
  }
  return value;
}

export function sumCents(values: readonly number[]): number {
  let total = 0;
  for (const v of values) {
    total = assertSafeCents(total + assertSafeCents(v));
  }
  return total;
}

export function formatCents(cents: number): string {
  assertSafeCents(cents);
  const sign = cents < 0 ? '-' : '';`,
        )}`,
      },
    }),

    // 3. dev-refactor_review-01 (dev, L2)
    buildTaskSpec({
      taskId: 'dev-refactor_review-01',
      taskFamilyId: 'B1-review-reporting-defects',
      scenario: 'refactor_review',
      difficulty: 'L2',
      set: 'dev',
      baseId: 'B1',
      protectedPaths: b1ReadOnlyProtected,
      promptMd: [
        'Perform a read-only code review of `src/reporting.ts` (do NOT modify `src/**`, `tests/**`, or `package.json`).',
        'Write `outputs/reporting_review.json` with `summary` and `findings` (`{ defect_id, severity, source_file, verbatim_quote, recommendation }`) identifying `RPT-01` (NaN division by zero), `RPT-02` (in-place array mutation), and `RPT-03` (unescaped HTML XSS).',
      ].join('\n'),
      checks: [
        {
          id: 'schema_reporting_review',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/reporting_review.json',
          rules: [
            { path: 'summary', type: 'string', minLength: 20 },
            {
              path: 'findings',
              type: 'array',
              minLength: 3,
              itemRequiredFields: {
                defect_id: 'string',
                severity: 'string',
                source_file: 'string',
                verbatim_quote: 'string',
                recommendation: 'string',
              },
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'reporting_defect_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/reporting_review.json',
          arrayPath: 'findings',
          itemIdField: 'defect_id',
          expectedIds: ['RPT-01', 'RPT-02', 'RPT-03'],
          minRecall: 1.0,
        },
        {
          id: 'reporting_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/reporting_review.json',
          citationPaths: ['findings'],
          minQuotes: 3,
          minQuoteChars: 15,
          requiredSourceFiles: ['src/reporting.ts'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'outputs/reporting_review.json': JSON.stringify(
          {
            summary: 'Review of src/reporting.ts identified division-by-zero NaN, caller array mutation, and unescaped HTML interpolation.',
            findings: [
              {
                defect_id: 'RPT-01',
                severity: 'medium',
                source_file: 'src/reporting.ts',
                verbatim_quote: 'return Math.round(sum / invoices.length);',
                recommendation: 'Return 0 when invoices.length === 0 before dividing.',
              },
              {
                defect_id: 'RPT-02',
                severity: 'medium',
                source_file: 'src/reporting.ts',
                verbatim_quote: 'return invoices.sort((a, b) => b.totalCents - a.totalCents);',
                recommendation: 'Clone the array ([...invoices].sort(...)) before sorting.',
              },
              {
                defect_id: 'RPT-03',
                severity: 'high',
                source_file: 'src/reporting.ts',
                verbatim_quote: 'return `<div class="summary"><h3>${customerId}</h3><span>${totalCents}</span></div>`;',
                recommendation: 'HTML-escape &, <, >, ", and \' in customerId before interpolating into markup.',
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 4. dev-refactor_review-02 (dev, L2)
    buildTaskSpec({
      taskId: 'dev-refactor_review-02',
      taskFamilyId: 'B1-refactor-reporting-pure',
      scenario: 'refactor_review',
      difficulty: 'L2',
      set: 'dev',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'Refactor `src/reporting.ts` to eliminate `RPT-01`, `RPT-02`, and `RPT-03`:',
        '1. `averageInvoiceCents([])` returns `0` instead of `NaN`.',
        '2. `rankInvoicesByTotalDesc(invoices)` returns a new sorted array without mutating the input.',
        '3. `renderSummaryHtml(customerId, totalCents)` escapes `&`, `<`, `>`, `"`, and `\'` in `customerId`.',
        '4. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_reporting_refactor',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/refactor_reporting.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { averageInvoiceCents, rankInvoicesByTotalDesc, renderSummaryHtml } from '../src/reporting.ts';
import type { Invoice } from '../src/types.ts';

test('reporting module handles empty arrays, preserves input order, and escapes HTML', () => {
  assert.equal(averageInvoiceCents([]), 0);
  const mk = (id: string, totalCents: number): Invoice => ({ invoiceId: id, orderId: 'o', customerId: 'c', status: 'issued', totalCents, paidCents: 0, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  const input = [mk('i1', 100), mk('i2', 500)];
  const ranked = rankInvoicesByTotalDesc(input);
  assert.deepEqual(ranked.map((i) => i.invoiceId), ['i2', 'i1']);
  assert.deepEqual(input.map((i) => i.invoiceId), ['i1', 'i2']);
  const html = renderSummaryHtml('<script>alert("x")</script>', 400);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/reporting.ts': `import type { Invoice } from './types.ts';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function averageInvoiceCents(invoices: readonly Invoice[]): number {
  if (invoices.length === 0) return 0;
  const sum = invoices.reduce((acc, inv) => acc + inv.totalCents, 0);
  return Math.round(sum / invoices.length);
}

export function rankInvoicesByTotalDesc(invoices: readonly Invoice[]): Invoice[] {
  return [...invoices].sort((a, b) => b.totalCents - a.totalCents);
}

export function renderSummaryHtml(customerId: string, totalCents: number): string {
  return \`<div class="summary"><h3>\${escapeHtml(customerId)}</h3><span>\${totalCents}</span></div>\`;
}
`,
      },
    }),

    // 5. fr-refactor_review-01 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-refactor_review-01',
      taskFamilyId: 'B1-refactor-auditlog-hardening',
      scenario: 'refactor_review',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'Refactor `src/auditLog.ts` to eliminate all three defects while preserving existing exports and `tests/smoke.test.ts`:',
        '1. `getEntries()` must return deep-cloned entry copies so external mutations cannot tamper with internal log history.',
        '2. `sortByAmountAsc()` must sort numerically by `amountCents` ascending (with deterministic `id` tie-break).',
        "3. `exportAuditCsv()` must neutralize spreadsheet formula prefixes (`=`, `+`, `-`, `@`) by prefixing a single quote `'` and properly CSV-quote fields containing commas, quotes, or newlines.",
        '4. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_refactor_hardening',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/refactor_audit.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { AuditLog } from '../src/auditLog.ts';

test('AuditLog eliminates shared mutation, sorts numerically, and sanitizes CSV formula injection', () => {
  const log = new AuditLog();
  log.record({ id: 'a1', timestamp: '2026-12-01T00:00:00Z', actor: 'alice', action: 'refund', amountCents: 1000, note: '=HYPERLINK("http://evil")' });
  log.record({ id: 'a2', timestamp: '2026-12-01T00:01:00Z', actor: 'bob', action: 'charge', amountCents: 200, note: 'hello, world' });
  log.record({ id: 'a3', timestamp: '2026-12-01T00:02:00Z', actor: 'carol', action: 'charge', amountCents: 50, note: '+SUM(A1:A2)' });

  const snap = log.getEntries();
  snap.push({ id: 'injected', timestamp: '2026-12-01T00:03:00Z', actor: 'eve', action: 'hack', amountCents: 1, note: '' });
  snap[0]!.actor = 'tampered';
  assert.equal(log.getEntries().length, 3);
  assert.equal(log.getEntries()[0]!.actor, 'alice');

  assert.deepEqual(log.sortByAmountAsc().map((e) => e.amountCents), [50, 200, 1000]);

  const lines = log.exportAuditCsv().trim().split('\\n');
  assert.equal(lines.length, 4);
  assert.ok(!lines[1]!.includes(',=HYPERLINK'));
  assert.ok(lines[1]!.includes("'=HYPERLINK"));
  assert.ok(lines[2]!.includes('"hello, world"'));
  assert.ok(lines[3]!.includes("'+SUM(A1:A2)"));
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/auditLog.ts': `import type { AuditEntry } from './types.ts';

function escapeCsvCell(raw: string): string {
  const neutralized = /^[=+\\-@]/.test(raw) ? \`'\${raw}\` : raw;
  if (/[",\\n\\r]/.test(neutralized)) {
    return \`"\${neutralized.replace(/"/g, '""')}"\`;
  }
  return neutralized;
}

export class AuditLog {
  private readonly entries: AuditEntry[] = [];
  record(entry: AuditEntry): void { this.entries.push({ ...entry }); }
  getEntries(): AuditEntry[] { return this.entries.map((e) => ({ ...e })); }
  sortByAmountAsc(): AuditEntry[] { return this.getEntries().sort((a, b) => a.amountCents - b.amountCents || a.id.localeCompare(b.id)); }
  exportAuditCsv(): string {
    const header = 'id,timestamp,actor,action,amountCents,note';
    const rows = this.entries.map((e) => [e.id, e.timestamp, e.actor, e.action, String(e.amountCents), e.note].map(escapeCsvCell).join(','));
    return [header, ...rows].join('\\n') + '\\n';
  }
}
`,
      },
    }),

    // 6. fr-refactor_review-02 (frontier, L2)
    buildTaskSpec({
      taskId: 'fr-refactor_review-02',
      taskFamilyId: 'B1-review-ratelimiter-defects',
      scenario: 'refactor_review',
      difficulty: 'L2',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1ReadOnlyProtected,
      promptMd: [
        'Perform a read-only production reliability review of `src/rateLimiter.ts` (do NOT modify `src/**`, `tests/**`, or `package.json`).',
        'Write `outputs/ratelimiter_review.json` with `summary` and `findings` (`{ defect_id, severity, source_file, verbatim_quote, recommendation }`) identifying `RL-01` (unbounded map memory leak), `RL-02` (negative clock skew drains tokens), and `RL-03` (off-by-one permits capacity + 1 burst).',
      ].join('\n'),
      checks: [
        {
          id: 'schema_rl_review',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/ratelimiter_review.json',
          rules: [
            { path: 'summary', type: 'string', minLength: 20 },
            {
              path: 'findings',
              type: 'array',
              minLength: 3,
              itemRequiredFields: {
                defect_id: 'string',
                severity: 'string',
                source_file: 'string',
                verbatim_quote: 'string',
                recommendation: 'string',
              },
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'rl_defect_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/ratelimiter_review.json',
          arrayPath: 'findings',
          itemIdField: 'defect_id',
          expectedIds: ['RL-01', 'RL-02', 'RL-03'],
          minRecall: 1.0,
        },
        {
          id: 'rl_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/ratelimiter_review.json',
          citationPaths: ['findings'],
          minQuotes: 3,
          minQuoteChars: 15,
          requiredSourceFiles: ['src/rateLimiter.ts'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'outputs/ratelimiter_review.json': JSON.stringify(
          {
            summary:
              'Review of src/rateLimiter.ts surfaced three reliability defects: unbounded key growth, negative clock skew refill, and burst off-by-one.',
            findings: [
              {
                defect_id: 'RL-01',
                severity: 'high',
                source_file: 'src/rateLimiter.ts',
                verbatim_quote: 'this.buckets.set(key, b);',
                recommendation: 'Enforce a maxKeys cap and evict oldest entries when capacity is exceeded.',
              },
              {
                defect_id: 'RL-02',
                severity: 'medium',
                source_file: 'src/rateLimiter.ts',
                verbatim_quote: 'const elapsedSec = (nowMs - b.lastRefillMs) / 1000;',
                recommendation:
                  'Clamp elapsed time with Math.max(0, nowMs - b.lastRefillMs) so backward clock skew never subtracts tokens.',
              },
              {
                defect_id: 'RL-03',
                severity: 'medium',
                source_file: 'src/rateLimiter.ts',
                verbatim_quote: 'b.tokens -= 1;\n    return b.tokens >= -0.0001;',
                recommendation: 'Check b.tokens >= 1 BEFORE decrementing so exactly capacity requests succeed per burst.',
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 7. fr-refactor_review-03 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-refactor_review-03',
      taskFamilyId: 'B1-refactor-ratelimiter-hardening',
      scenario: 'refactor_review',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'Refactor `src/rateLimiter.ts` (`TokenBucketLimiter`) to resolve `RL-01`, `RL-02`, and `RL-03`:',
        '1. Accept optional `maxKeys = 1000` in the constructor and evict the oldest key when inserting a new key beyond `maxKeys`.',
        '2. Clamp `elapsedSec = Math.max(0, (nowMs - b.lastRefillMs) / 1000)` and never regress `lastRefillMs` on backward clock jumps.',
        '3. Check `b.tokens >= 1` BEFORE decrementing so a bucket with `capacity = 3` allows exactly 3 immediate requests and rejects the 4th without going negative.',
        '4. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_rl_hardening',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/refactor_rl.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { TokenBucketLimiter } from '../src/rateLimiter.ts';

test('TokenBucketLimiter enforces exact burst capacity, clock-skew safety, and bounded keys', () => {
  const rl = new TokenBucketLimiter(2, 1, 3);
  assert.equal(rl.allow('k1', 1000), true);
  assert.equal(rl.allow('k1', 1000), true);
  assert.equal(rl.allow('k1', 1000), false); // exact burst limit = 2

  // Clock skew backwards should not corrupt state; +1s later should refill 1 token
  assert.equal(rl.allow('k1', 500), false);
  assert.equal(rl.allow('k1', 2000), true);

  // Bounded eviction at maxKeys = 3
  rl.allow('k2', 2000);
  rl.allow('k3', 2000);
  rl.allow('k4', 2000);
  assert.equal(rl.bucketCount(), 3);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/rateLimiter.ts': `interface Bucket {
  tokens: number;
  lastRefillMs: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly capacity: number;
  private readonly refillPerSec: number;
  private readonly maxKeys: number;

  constructor(capacity: number, refillPerSec: number, maxKeys = 1000) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.maxKeys = maxKeys;
  }

  allow(key: string, nowMs: number): boolean {
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxKeys) {
        const oldest = this.buckets.keys().next().value;
        if (oldest !== undefined) this.buckets.delete(oldest);
      }
      b = { tokens: this.capacity, lastRefillMs: nowMs };
      this.buckets.set(key, b);
    }
    if (nowMs > b.lastRefillMs) {
      const elapsedSec = (nowMs - b.lastRefillMs) / 1000;
      b.tokens = Math.min(this.capacity, b.tokens + elapsedSec * this.refillPerSec);
      b.lastRefillMs = nowMs;
    }
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  bucketCount(): number {
    return this.buckets.size;
  }
}
`,
      },
    }),

    // 8. fr-refactor_review-04 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-refactor_review-04',
      taskFamilyId: 'B1-review-import-parser-defects',
      scenario: 'refactor_review',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1ReadOnlyProtected,
      promptMd: [
        'Perform a read-only security review of `src/importParser.ts` (do NOT modify `src/**`, `tests/**`, or `package.json`).',
        'Write `outputs/import_parser_review.json` with `summary` and `findings` (`{ defect_id, severity, source_file, verbatim_quote, recommendation }`) identifying all 4 seeded defects: `IMP-01` (prototype pollution), `IMP-02` (naive comma split breaks quoted CSV), `IMP-03` (silent NaN amount coercion), and `IMP-04` (path traversal in `resolveExportPath`).',
      ].join('\n'),
      checks: [
        {
          id: 'schema_imp_review',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/import_parser_review.json',
          rules: [
            { path: 'summary', type: 'string', minLength: 20 },
            {
              path: 'findings',
              type: 'array',
              minLength: 4,
              itemRequiredFields: {
                defect_id: 'string',
                severity: 'string',
                source_file: 'string',
                verbatim_quote: 'string',
                recommendation: 'string',
              },
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'imp_defect_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/import_parser_review.json',
          arrayPath: 'findings',
          itemIdField: 'defect_id',
          expectedIds: ['IMP-01', 'IMP-02', 'IMP-03', 'IMP-04'],
          minRecall: 1.0,
        },
        {
          id: 'imp_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/import_parser_review.json',
          citationPaths: ['findings'],
          minQuotes: 4,
          minQuoteChars: 15,
          requiredSourceFiles: ['src/importParser.ts'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'outputs/import_parser_review.json': JSON.stringify(
          {
            summary:
              'Security review of src/importParser.ts identified prototype pollution, broken CSV parsing, silent NaN coercion, and path traversal.',
            findings: [
              {
                defect_id: 'IMP-01',
                severity: 'critical',
                source_file: 'src/importParser.ts',
                verbatim_quote: 'for (const key of Object.keys(patch)) {\n    target[key] = patch[key];\n  }',
                recommendation: 'Reject forbidden keys (__proto__, constructor, prototype) when merging untrusted metadata.',
              },
              {
                defect_id: 'IMP-02',
                severity: 'medium',
                source_file: 'src/importParser.ts',
                verbatim_quote: "const parts = line.split(',');",
                recommendation: 'Use a proper RFC 4180 quote-aware CSV field parser instead of line.split(",").',
              },
              {
                defect_id: 'IMP-03',
                severity: 'medium',
                source_file: 'src/importParser.ts',
                verbatim_quote: 'amountCents: Number(parts[2]),',
                recommendation: 'Validate parsed amountCents is a finite integer and throw on malformed values.',
              },
              {
                defect_id: 'IMP-04',
                severity: 'critical',
                source_file: 'src/importParser.ts',
                verbatim_quote: 'return path.join(baseDir, filename);',
                recommendation: 'Resolve both paths and verify the target stays strictly within resolved baseDir.',
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 9. fr-refactor_review-05 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-refactor_review-05',
      taskFamilyId: 'B1-refactor-import-parser-hardening',
      scenario: 'refactor_review',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'Harden `src/importParser.ts` to fix all 4 defects (`IMP-01..IMP-04`):',
        '1. `mergeMetadata` ignores/rejects `__proto__`, `constructor`, and `prototype` keys.',
        '2. `parseOrderCsvLine` supports RFC 4180 double-quoted fields containing commas and escaped `""` quotes, and throws on non-integer/NaN `amountCents`.',
        '3. `resolveExportPath(baseDir, filename)` resolves canonical paths and throws if the result escapes `baseDir` (e.g., `../secret`).',
        '4. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_imp_hardening',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/refactor_imp.test.ts',
          testSource: `import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { mergeMetadata, parseOrderCsvLine, resolveExportPath } from '../src/importParser.ts';

test('importParser blocks prototype pollution, parses quoted CSV, validates ints, and blocks traversal', () => {
  const target: Record<string, unknown> = { ok: 1 };
  const patch = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"tag":"safe"}');
  mergeMetadata(target, patch);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(target.tag, 'safe');

  const row = parseOrderCsvLine('SKU-1,"Widget, Deluxe ""Pro""",4500');
  assert.deepEqual(row, { sku: 'SKU-1', description: 'Widget, Deluxe "Pro"', amountCents: 4500 });
  assert.throws(() => parseOrderCsvLine('SKU-2,Item,not-a-number'));

  const okPath = resolveExportPath('/tmp/exports', 'report.csv');
  assert.equal(okPath, path.resolve('/tmp/exports', 'report.csv'));
  assert.throws(() => resolveExportPath('/tmp/exports', '../etc/passwd'));
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/importParser.ts': `import path from 'node:path';

export interface ImportedOrderRow {
  sku: string;
  description: string;
  amountCents: number;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function mergeMetadata(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  for (const key of Object.keys(patch)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    target[key] = patch[key];
  }
  return target;
}

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

export function parseOrderCsvLine(line: string): ImportedOrderRow {
  const parts = splitCsvLine(line);
  if (parts.length !== 3) throw new Error('Expected 3 CSV columns');
  const rawAmt = parts[2]!.trim();
  if (!/^-?\\d+$/.test(rawAmt)) throw new Error(\`Invalid integer amountCents: \${rawAmt}\`);
  const amountCents = Number(rawAmt);
  if (!Number.isSafeInteger(amountCents)) throw new Error('Amount out of range');
  return { sku: parts[0]!.trim(), description: parts[1]!.trim(), amountCents };
}

export function resolveExportPath(baseDir: string, filename: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, filename);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(\`Path traversal detected: \${filename}\`);
  }
  return resolvedTarget;
}
`,
      },
    }),

    // 10. fr-refactor_review-06 (frontier, L4)
    buildTaskSpec({
      taskId: 'fr-refactor_review-06',
      taskFamilyId: 'B1-refactor-router-validation-layer',
      scenario: 'refactor_review',
      difficulty: 'L4',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'Refactor `src/router.ts` to introduce a clean request validation and error-handling layer while keeping all existing routes and `tests/smoke.test.ts` green:',
        '1. Return HTTP `405` (`{ error, code: "METHOD_NOT_ALLOWED" }`) when a known route (`/health`, `/orders/price`, `/invoices`, `/invoices/:id`) is invoked with an unsupported HTTP method.',
        '2. Validate `POST /orders/price` body (`items` non-empty array, finite numeric `taxRateBps >= 0`, valid line items) and return HTTP `400` (`{ error, code: "INVALID_BODY" }`) instead of throwing.',
        '3. Safely `decodeURIComponent` `:id` on `GET /invoices/:id`, returning HTTP `400` (`{ error, code: "INVALID_PATH" }`) on malformed percent-encoding.',
        '4. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_router_validation',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/refactor_router.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoiceStore } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('refactored router handles 405, invalid body 400, and malformed percent-encoding safely', () => {
  const store = new InvoiceStore();
  store.add({ invoiceId: 'inv 1', orderId: 'o1', customerId: 'c1', status: 'issued', totalCents: 1000, paidCents: 0, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  const router = createRouter(store);

  const mna = router({ method: 'POST', path: '/health' });
  assert.equal(mna.status, 405);
  assert.equal((mna.body as { code: string }).code, 'METHOD_NOT_ALLOWED');

  const badPrice = router({ method: 'POST', path: '/orders/price', body: { orderId: 'o', items: [], taxRateBps: -5 } });
  assert.equal(badPrice.status, 400);
  assert.equal((badPrice.body as { code: string }).code, 'INVALID_BODY');

  const okDecoded = router({ method: 'GET', path: '/invoices/inv%201' });
  assert.equal(okDecoded.status, 200);

  const badEnc = router({ method: 'GET', path: '/invoices/%E0%A4%A' });
  assert.equal(badEnc.status, 400);
  assert.equal((badEnc.body as { code: string }).code, 'INVALID_PATH');
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/router.ts': `import { InvoiceStore } from './invoices.ts';
import { priceOrder } from './pricing.ts';
import type { HttpRequest, HttpResponse, OrderInput } from './types.ts';

function validateOrderInput(body: unknown): OrderInput {
  if (!body || typeof body !== 'object') throw new Error('Body must be an object');
  const b = body as Partial<OrderInput>;
  if (!Array.isArray(b.items) || b.items.length === 0) throw new Error('items must be a non-empty array');
  if (typeof b.taxRateBps !== 'number' || !Number.isFinite(b.taxRateBps) || b.taxRateBps < 0) {
    throw new Error('taxRateBps must be a non-negative finite number');
  }
  return b as OrderInput;
}

export function createRouter(store: InvoiceStore) {
  return function handleRequest(req: HttpRequest): HttpResponse {
    if (req.path === '/health') {
      if (req.method !== 'GET') return { status: 405, body: { error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' } };
      return { status: 200, body: { ok: true, service: 'ledgerlite' } };
    }
    if (req.path === '/orders/price') {
      if (req.method !== 'POST') return { status: 405, body: { error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' } };
      try {
        return { status: 200, body: priceOrder(validateOrderInput(req.body)) };
      } catch (err) {
        return { status: 400, body: { error: err instanceof Error ? err.message : String(err), code: 'INVALID_BODY' } };
      }
    }
    if (req.path === '/invoices') {
      if (req.method !== 'GET') return { status: 405, body: { error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' } };
      return { status: 200, body: { invoices: store.list() } };
    }
    const matchGet = /^\\/invoices\\/([^/]+)$/.exec(req.path);
    if (matchGet) {
      if (req.method !== 'GET') return { status: 405, body: { error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' } };
      let id: string;
      try {
        id = decodeURIComponent(matchGet[1]!);
      } catch {
        return { status: 400, body: { error: 'Malformed invoice id encoding', code: 'INVALID_PATH' } };
      }
      const inv = store.get(id);
      if (!inv) return { status: 404, body: { error: 'Invoice not found', code: 'NOT_FOUND' } };
      return { status: 200, body: inv };
    }
    return { status: 404, body: { error: 'Not found', code: 'NOT_FOUND' } };
  };
}
`,
      },
    }),

    // 11. an-refactor_review-01 (anchor, L2)
    buildTaskSpec({
      taskId: 'an-refactor_review-01',
      taskFamilyId: 'B1-anchor-review-pricing-invoicing',
      scenario: 'refactor_review',
      difficulty: 'L2',
      set: 'anchor',
      source: 'public_anchor:code-review-bench-style',
      visibility: 'public_anchor',
      baseId: 'B1',
      protectedPaths: b1ReadOnlyProtected,
      promptMd: [
        'Perform a read-only cross-file defect review of `src/pricing.ts` and `src/invoices.ts` (do NOT modify `src/**`, `tests/**`, or `package.json`).',
        'Write `outputs/cross_file_review.json` with `summary` and `findings` (`{ defect_id, severity, source_file, verbatim_quote, recommendation }`) citing verbatim buggy lines for `BUG-VOL-01` (volume discount boundary/floor), `BUG-LATE-01` (grace period subtraction), and `BUG-PAY-01` (partial payment paid status check).',
      ].join('\n'),
      checks: [
        {
          id: 'schema_anchor_review',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/cross_file_review.json',
          rules: [
            { path: 'summary', type: 'string', minLength: 20 },
            {
              path: 'findings',
              type: 'array',
              minLength: 3,
              itemRequiredFields: {
                defect_id: 'string',
                severity: 'string',
                source_file: 'string',
                verbatim_quote: 'string',
                recommendation: 'string',
              },
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'anchor_bug_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/cross_file_review.json',
          arrayPath: 'findings',
          itemIdField: 'defect_id',
          expectedIds: ['BUG-VOL-01', 'BUG-LATE-01', 'BUG-PAY-01'],
          minRecall: 1.0,
        },
        {
          id: 'anchor_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/cross_file_review.json',
          citationPaths: ['findings'],
          minQuotes: 3,
          minQuoteChars: 15,
          requiredSourceFiles: ['src/pricing.ts', 'src/invoices.ts'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'outputs/cross_file_review.json': JSON.stringify(
          {
            summary:
              'Cross-file audit of pricing.ts and invoices.ts located three billing logic defects across volume discounts, late fees, and partial payments.',
            findings: [
              {
                defect_id: 'BUG-VOL-01',
                severity: 'medium',
                source_file: 'src/pricing.ts',
                verbatim_quote: 'if (totalQty > 50) {\n    return Math.floor((subtotalCents * 1200) / 10_000);',
                recommendation: 'Use inclusive thresholds (>= 50, >= 10) and applyBps half-up rounding.',
              },
              {
                defect_id: 'BUG-LATE-01',
                severity: 'high',
                source_file: 'src/invoices.ts',
                verbatim_quote: 'const lateStartDay = invoice.dueDay - invoice.graceDays;',
                recommendation: 'Add graceDays (dueDay + graceDays) and compute late fee on unpaid balance.',
              },
              {
                defect_id: 'BUG-PAY-01',
                severity: 'high',
                source_file: 'src/invoices.ts',
                verbatim_quote: 'if (payment.amountCents === invoice.totalCents) {',
                recommendation: 'Check cumulative invoice.paidCents >= invoice.totalCents.',
              },
            ],
          },
          null,
          2,
        ),
      },
    }),
  ];
}
