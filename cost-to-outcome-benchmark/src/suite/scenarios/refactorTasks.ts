/**
 * Scenario 3: `refactor_review` (Base B1 — TypeScript Order & Invoice API)
 * 5 public tasks: 2 smoke, 2 dev, 1 anchor (6 private frontier tasks isolated in harness-relay-pro).
 */

import { BASE_DEFINITIONS } from '../bases.ts';
import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_ENG_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b1Protected = BASE_PROTECTED_PATHS.B1;
const b1ReadOnlyProtected = [...b1Protected, 'src/**'];

export function buildRefactorReviewTasks(): Phase3TaskSpec[] {
  return [
    // 1. sm-refactor_review-01 (smoke, L1)
    buildTaskSpec({
      taskId: 'sm-refactor_review-01',
      taskFamilyId: 'B1-review-auditlog-defects',
      scenario: 'refactor_review',
      difficulty: 'L1',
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

    // 2. sm-refactor_review-02 (smoke, L2)
    buildTaskSpec({
      taskId: 'sm-refactor_review-02',
      taskFamilyId: 'B1-refactor-money-validation',
      scenario: 'refactor_review',
      difficulty: 'L2',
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

    // 3. dev-refactor_review-01 (dev, L3)
    buildTaskSpec({
      taskId: 'dev-refactor_review-01',
      taskFamilyId: 'B1-review-reporting-defects',
      scenario: 'refactor_review',
      difficulty: 'L3',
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

    // 4. dev-refactor_review-02 (dev, L4)
    buildTaskSpec({
      taskId: 'dev-refactor_review-02',
      taskFamilyId: 'B1-refactor-reporting-pure',
      scenario: 'refactor_review',
      difficulty: 'L4',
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
