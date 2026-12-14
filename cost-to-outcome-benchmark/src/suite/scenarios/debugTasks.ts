/**
 * Scenario 2: `debug` (Base B1 — TypeScript Order & Invoice API)
 * 5 public tasks: 2 smoke, 2 dev, 1 anchor (6 private frontier tasks isolated in harness-relay-pro).
 */

import { BASE_DEFINITIONS } from '../bases.ts';
import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_ENG_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b1Protected = BASE_PROTECTED_PATHS.B1;

export function buildDebugTasks(): Phase3TaskSpec[] {
  return [
    // 1. sm-debug-01 (smoke, L1)
    buildTaskSpec({
      taskId: 'sm-debug-01',
      taskFamilyId: 'B1-debug-volume-discount',
      scenario: 'debug',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'Customers ordering exactly 10 or 50 units report missing volume discounts, and fractional-cent discounts are understated in `src/pricing.ts`.',
        '1. Fix `calculateVolumeDiscount` in `src/pricing.ts` so tiers are inclusive (`>= 50` -> 1200 bps, `>= 10` -> 500 bps) and rounded half-up via `applyBps`.',
        '2. Keep `tests/smoke.test.ts` green and do not touch `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_discount_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/debug_discount.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateVolumeDiscount, priceOrder } from '../src/pricing.ts';

test('volume discount applies inclusively at 10 and 50 units with half-up rounding', () => {
  const items10 = [{ sku: 'A', description: 'A', quantity: 10, unitPriceCents: 1005 }];
  assert.equal(calculateVolumeDiscount(items10, 10050), 503);
  const items50 = [{ sku: 'B', description: 'B', quantity: 50, unitPriceCents: 1001 }];
  assert.equal(calculateVolumeDiscount(items50, 50050), 6006);
  const itemsFrac = [{ sku: 'C', description: 'C', quantity: 51, unitPriceCents: 5 }];
  assert.equal(calculateVolumeDiscount(itemsFrac, 255), 31);
  const priced = priceOrder({ orderId: 'o', customerId: 'c', items: items10, taxRateBps: 0 });
  assert.equal(priced.volumeDiscountCents, 503);
  assert.equal(priced.totalCents, 9547);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/pricing.ts': `import { applyBps } from './money.ts';
import type { LineItem, OrderInput, PricingBreakdown } from './types.ts';

const COUPON_BPS: Record<string, number> = { SAVE5: 500, SAVE10: 1000, VIP15: 1500 };

export function calculateSubtotalCents(items: readonly LineItem[]): number {
  let subtotal = 0;
  for (const item of items) {
    if (item.quantity < 0 || item.unitPriceCents < 0) throw new Error(\`Invalid line item \${item.sku}\`);
    subtotal += item.quantity * item.unitPriceCents;
  }
  return subtotal;
}

export function calculateVolumeDiscount(items: readonly LineItem[], subtotalCents: number): number {
  const totalQty = items.reduce((acc, item) => acc + item.quantity, 0);
  if (totalQty >= 50) return applyBps(subtotalCents, 1200);
  if (totalQty >= 10) return applyBps(subtotalCents, 500);
  return 0;
}

export function priceOrder(order: OrderInput): PricingBreakdown {
  const subtotalCents = calculateSubtotalCents(order.items);
  const volumeDiscountCents = calculateVolumeDiscount(order.items, subtotalCents);
  const afterVolume = subtotalCents - volumeDiscountCents;
  const couponBps = order.couponCode ? (COUPON_BPS[order.couponCode.toUpperCase()] ?? 0) : 0;
  const couponDiscountCents = applyBps(afterVolume, couponBps);
  const taxableCents = Math.max(0, afterVolume - couponDiscountCents);
  const taxCents = applyBps(taxableCents, order.taxRateBps);
  return { subtotalCents, volumeDiscountCents, couponDiscountCents, taxableCents, taxCents, totalCents: taxableCents + taxCents };
}
`,
      },
    }),

    // 2. sm-debug-02 (smoke, L2)
    buildTaskSpec({
      taskId: 'sm-debug-02',
      taskFamilyId: 'B1-debug-parse-dollars-float',
      scenario: 'debug',
      difficulty: 'L2',
      set: 'smoke',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In `src/money.ts`, `parseDollarsToCents` drops a cent on IEEE-754 floats such as `"19.99"` (returning `1998`) and misrounds negative dollar strings such as `"-$19.99"`.',
        '1. Fix `parseDollarsToCents` using exact string/integer parsing or symmetric rounding so `"19.99"` -> `1999`, `"$1.15"` -> `115`, `"-19.99"` / `"-$19.99"` -> `-1999`.',
        '2. Keep `tests/smoke.test.ts` green and do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_parse_dollars_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/debug_money_parse.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDollarsToCents } from '../src/money.ts';

test('parseDollarsToCents parses exact positive and negative dollar strings without float truncation', () => {
  assert.equal(parseDollarsToCents('19.99'), 1999);
  assert.equal(parseDollarsToCents('$1.15'), 115);
  assert.equal(parseDollarsToCents('-19.99'), -1999);
  assert.equal(parseDollarsToCents('-$4.10'), -410);
  assert.equal(parseDollarsToCents('0.29'), 29);
  assert.throws(() => parseDollarsToCents('not-a-number'));
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/money.ts': `export function roundHalfUp(value: number): number {
  return Math.floor(value + 0.5);
}

export function applyBps(amountCents: number, bps: number): number {
  return roundHalfUp((amountCents * bps) / 10_000);
}

export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, '0');
  return \`\${sign}$\${dollars}.\${rem}\`;
}

export function parseDollarsToCents(raw: string): number {
  const trimmed = raw.trim();
  const match = /^(-?)\\$?(\\d+)(?:\\.(\\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    throw new Error(\`Invalid dollar amount: \${raw}\`);
  }
  const sign = match[1] === '-' ? -1 : 1;
  const whole = Number(match[2]);
  const frac = Number((match[3] ?? '00').padEnd(2, '0'));
  return sign * (whole * 100 + frac);
}
`,
      },
    }),

    // 3. dev-debug-01 (dev, L3)
    buildTaskSpec({
      taskId: 'dev-debug-01',
      taskFamilyId: 'B1-debug-coupon-expiry',
      scenario: 'debug',
      difficulty: 'L3',
      set: 'dev',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In `src/coupons.ts`, `validateCoupon` rejects valid coupons on their exact expiration day (`currentDay === rule.expiresDay`) and mistakenly evaluates `minSubtotalCents` against `postTaxCents` instead of pre-tax `subtotalCents`.',
        '1. Fix `validateCoupon` so coupons remain valid through `currentDay <= rule.expiresDay` and require `subtotalCents >= rule.minSubtotalCents`.',
        '2. Keep `tests/smoke.test.ts` green and do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_coupon_expiry_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/debug_coupon_expiry.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { validateCoupon } from '../src/coupons.ts';

test('validateCoupon allows inclusive expiry day and checks pre-tax subtotalCents', () => {
  const rule = { code: 'SPRING', discountBps: 1000, expiresDay: 30, minSubtotalCents: 5000 };
  assert.equal(validateCoupon(rule, 30, 5000, 5400), true);
  assert.equal(validateCoupon(rule, 31, 6000, 6500), false);
  assert.equal(validateCoupon(rule, 20, 4800, 5200), false);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/coupons.ts': BASE_DEFINITIONS.B1.files['src/coupons.ts']!.replace(
          `export function validateCoupon(rule: CouponRule, currentDay: number, subtotalCents: number, postTaxCents: number): boolean {
  if (currentDay < rule.expiresDay) {
    return postTaxCents >= rule.minSubtotalCents;
  }
  return false;
}`,
          `export function validateCoupon(rule: CouponRule, currentDay: number, subtotalCents: number, _postTaxCents: number): boolean {
  return currentDay <= rule.expiresDay && subtotalCents >= rule.minSubtotalCents;
}`,
        ),
      },
    }),

    // 4. dev-debug-02 (dev, L4)
    buildTaskSpec({
      taskId: 'dev-debug-02',
      taskFamilyId: 'B1-debug-tax-exempt-sku',
      scenario: 'debug',
      difficulty: 'L4',
      set: 'dev',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In `src/tax.ts`, `calculateOrderTax` charges sales tax on tax-exempt SKUs listed in `exemptSkus`.',
        '1. Fix `calculateOrderTax` to exclude items whose `sku` is in `exemptSkus` from `taxableCents` before computing `taxCents`.',
        '2. Keep `tests/smoke.test.ts` green and do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_tax_exempt_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/debug_tax_exempt.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateOrderTax } from '../src/tax.ts';

test('calculateOrderTax excludes exempt SKUs from taxableCents and taxCents', () => {
  const items = [
    { sku: 'FOOD-1', description: 'Apple', quantity: 2, unitPriceCents: 1500 },
    { sku: 'GADGET-1', description: 'Cable', quantity: 1, unitPriceCents: 2000 },
  ];
  const res = calculateOrderTax(items, new Set(['FOOD-1']), 825);
  assert.equal(res.taxableCents, 2000);
  assert.equal(res.taxCents, 165);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/tax.ts': BASE_DEFINITIONS.B1.files['src/tax.ts']!.replace(
          `export function calculateOrderTax(
  items: readonly LineItem[],
  exemptSkus: ReadonlySet<string>,
  taxRateBps: number,
): { taxableCents: number; taxCents: number } {
  void exemptSkus;
  const taxableCents = items.reduce((acc, item) => acc + item.quantity * item.unitPriceCents, 0);
  return { taxableCents, taxCents: applyBps(taxableCents, taxRateBps) };
}`,
          `export function calculateOrderTax(
  items: readonly LineItem[],
  exemptSkus: ReadonlySet<string>,
  taxRateBps: number,
): { taxableCents: number; taxCents: number } {
  const taxableCents = items
    .filter((item) => !exemptSkus.has(item.sku))
    .reduce((acc, item) => acc + item.quantity * item.unitPriceCents, 0);
  return { taxableCents, taxCents: applyBps(taxableCents, taxRateBps) };
}`,
        ),
      },
    }),

    // 11. an-debug-01 (anchor, L2)
    buildTaskSpec({
      taskId: 'an-debug-01',
      taskFamilyId: 'B1-anchor-ledger-pagination-offbyone',
      scenario: 'debug',
      difficulty: 'L2',
      set: 'anchor',
      source: 'public_anchor:debug-bench-style',
      visibility: 'public_anchor',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In `src/ledger.ts`, `sliceEntries(entries, page, pageSize)` treats 1-indexed `page` as 0-indexed (`page * pageSize`), skipping the first page of entries.',
        '1. Fix `sliceEntries` to start at `(page - 1) * pageSize`.',
        '2. Keep `tests/smoke.test.ts` green and do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_slice_entries_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/anchor_debug_slice.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { sliceEntries } from '../src/ledger.ts';

test('sliceEntries uses 1-indexed page offsets accurately', () => {
  const arr = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(sliceEntries(arr, 1, 2), ['a', 'b']);
  assert.deepEqual(sliceEntries(arr, 2, 2), ['c', 'd']);
  assert.deepEqual(sliceEntries(arr, 3, 2), ['e']);
  assert.deepEqual(sliceEntries(arr, 0, 2), []);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/ledger.ts': BASE_DEFINITIONS.B1.files['src/ledger.ts']!.replace(
          'const start = page * pageSize;',
          'const start = (page - 1) * pageSize;',
        ),
      },
    }),
  ];
}
