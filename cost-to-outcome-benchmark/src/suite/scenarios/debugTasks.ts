/**
 * Scenario 2: `debug` (Base B1 — TypeScript Order & Invoice API)
 * 11 concrete tasks: 2 smoke, 2 dev, 6 frontier, 1 anchor.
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

    // 2. sm-debug-02 (smoke, L1)
    buildTaskSpec({
      taskId: 'sm-debug-02',
      taskFamilyId: 'B1-debug-parse-dollars-float',
      scenario: 'debug',
      difficulty: 'L1',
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

    // 3. dev-debug-01 (dev, L2)
    buildTaskSpec({
      taskId: 'dev-debug-01',
      taskFamilyId: 'B1-debug-coupon-expiry',
      scenario: 'debug',
      difficulty: 'L2',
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

    // 4. dev-debug-02 (dev, L2)
    buildTaskSpec({
      taskId: 'dev-debug-02',
      taskFamilyId: 'B1-debug-tax-exempt-sku',
      scenario: 'debug',
      difficulty: 'L2',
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

    // 5. fr-debug-01 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-debug-01',
      taskFamilyId: 'B1-debug-late-fee-partial-pay',
      scenario: 'debug',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'Investigate and fix two interacting billing bugs in `src/invoices.ts`:',
        '1. `calculateLateFee(invoice, currentDay)` is charging late fees during the grace window and using full `totalCents` instead of unpaid balance (`Math.max(0, totalCents - paidCents)`). Late fees must start strictly after `dueDay + graceDays`.',
        '2. `applyPayment(invoice, payment)` fails to mark an invoice `paid` when multiple partial payments sum to `>= invoice.totalCents`.',
        '3. Keep all existing regression tests in `tests/smoke.test.ts` green without editing `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_late_fee_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/debug_late_fee.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPayment, calculateLateFee } from '../src/invoices.ts';
import type { Invoice } from '../src/types.ts';

function mkInv(): Invoice {
  return { invoiceId: 'inv-lf-1', orderId: 'ord-1', customerId: 'cust-1', status: 'overdue', totalCents: 20000, paidCents: 0, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 50, payments: [], credits: [] };
}

test('late fee respects grace period and uses unpaid principal after partial payments', () => {
  const inv = mkInv();
  assert.equal(calculateLateFee(inv, 30), 0);
  assert.equal(calculateLateFee(inv, 35), 0);
  assert.equal(calculateLateFee(inv, 37), 200);
  applyPayment(inv, { paymentId: 'p1', amountCents: 8000, paidAtDay: 36 });
  assert.equal(inv.status, 'overdue');
  assert.equal(calculateLateFee(inv, 37), 120);
  applyPayment(inv, { paymentId: 'p2', amountCents: 12000, paidAtDay: 37 });
  assert.equal(inv.status, 'paid');
  assert.equal(calculateLateFee(inv, 45), 0);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `import { applyBps } from './money.ts';
import type { Invoice, PaymentRecord } from './types.ts';

export class InvoiceStore {
  private readonly invoices = new Map<string, Invoice>();
  add(invoice: Invoice): Invoice { this.invoices.set(invoice.invoiceId, invoice); return invoice; }
  get(invoiceId: string): Invoice | undefined { return this.invoices.get(invoiceId); }
  list(): Invoice[] { return [...this.invoices.values()]; }
}

export function calculateLateFee(invoice: Invoice, currentDay: number): number {
  if (invoice.status === 'paid' || invoice.status === 'void' || invoice.status === 'draft' || invoice.status === 'refunded') return 0;
  const daysLate = currentDay - (invoice.dueDay + invoice.graceDays);
  if (daysLate <= 0) return 0;
  const unpaidBalance = Math.max(0, invoice.totalCents - invoice.paidCents);
  if (unpaidBalance === 0) return 0;
  return applyBps(unpaidBalance, invoice.dailyLateRateBps * daysLate);
}

export function applyPayment(invoice: Invoice, payment: PaymentRecord): Invoice {
  if (payment.amountCents <= 0) throw new Error('Payment amount must be positive');
  if (invoice.status === 'void' || invoice.status === 'draft') throw new Error(\`Cannot pay invoice in status \${invoice.status}\`);
  invoice.payments.push(payment);
  invoice.paidCents += payment.amountCents;
  if (invoice.paidCents >= invoice.totalCents) invoice.status = 'paid';
  return invoice;
}
`,
      },
    }),

    // 6. fr-debug-02 (frontier, L2)
    buildTaskSpec({
      taskId: 'fr-debug-02',
      taskFamilyId: 'B1-debug-coupon-cap-stacking',
      scenario: 'debug',
      difficulty: 'L2',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In `src/coupons.ts`, `applyCouponStack` fails to enforce `aggregateMaxCents` across multiple stacked coupons and allows discounts to exceed `subtotalCents` (producing negative `finalSubtotalCents`).',
        '1. Fix `applyCouponStack` so per-coupon caps apply first, then the cumulative stack is capped at `Math.min(aggregateMaxCents, subtotalCents)`, ensuring `finalSubtotalCents >= 0`.',
        '2. Keep `tests/smoke.test.ts` green and do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_coupon_stack_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/debug_coupon_stack.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCouponStack } from '../src/coupons.ts';

test('applyCouponStack enforces aggregate cap and prevents negative finalSubtotalCents', () => {
  const rules = [
    { code: 'A', discountBps: 2000, expiresDay: 50, minSubtotalCents: 0 },
    { code: 'B', discountBps: 2500, expiresDay: 50, minSubtotalCents: 0 },
  ];
  const capped = applyCouponStack(10000, rules, 3000);
  assert.equal(capped.totalDiscountCents, 3000);
  assert.equal(capped.finalSubtotalCents, 7000);

  const huge = [
    { code: 'X', discountBps: 8000, expiresDay: 50, minSubtotalCents: 0 },
    { code: 'Y', discountBps: 8000, expiresDay: 50, minSubtotalCents: 0 },
  ];
  const floored = applyCouponStack(5000, huge, 9000);
  assert.equal(floored.totalDiscountCents, 5000);
  assert.equal(floored.finalSubtotalCents, 0);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/coupons.ts': BASE_DEFINITIONS.B1.files['src/coupons.ts']!.replace(
          `export function applyCouponStack(
  subtotalCents: number,
  rules: readonly CouponRule[],
  aggregateMaxCents: number,
): { totalDiscountCents: number; finalSubtotalCents: number } {
  let totalDiscount = 0;
  for (const rule of rules) {
    let disc = applyBps(subtotalCents, rule.discountBps);
    if (rule.maxDiscountCents !== undefined) {
      disc = Math.min(disc, rule.maxDiscountCents);
    }
    disc = Math.min(disc, aggregateMaxCents);
    totalDiscount += disc;
  }
  return {
    totalDiscountCents: totalDiscount,
    finalSubtotalCents: subtotalCents - totalDiscount,
  };
}`,
          `export function applyCouponStack(
  subtotalCents: number,
  rules: readonly CouponRule[],
  aggregateMaxCents: number,
): { totalDiscountCents: number; finalSubtotalCents: number } {
  let rawTotal = 0;
  for (const rule of rules) {
    let disc = applyBps(subtotalCents, rule.discountBps);
    if (rule.maxDiscountCents !== undefined) disc = Math.min(disc, rule.maxDiscountCents);
    rawTotal += disc;
  }
  const totalDiscountCents = Math.min(rawTotal, aggregateMaxCents, subtotalCents);
  return { totalDiscountCents, finalSubtotalCents: subtotalCents - totalDiscountCents };
}`,
        ),
      },
    }),

    // 7. fr-debug-03 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-debug-03',
      taskFamilyId: 'B1-debug-multi-tax-jurisdiction',
      scenario: 'debug',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In `src/tax.ts`, `calculateJurisdictionTaxes` incorrectly compounds each jurisdiction tax on top of prior jurisdictions and truncates fractional cents with `Math.floor`.',
        '1. Fix `calculateJurisdictionTaxes` so every jurisdiction is computed independently on the original `taxableCents` using half-up rounding (`applyBps`).',
        '2. Keep `tests/smoke.test.ts` green and do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_multi_tax_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/debug_multi_tax.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateJurisdictionTaxes } from '../src/tax.ts';

test('calculateJurisdictionTaxes applies each jurisdiction independently with half-up rounding', () => {
  // Base 1005 cents: state 600 bps -> 60.3 -> 60; city 250 bps -> 25.125 -> 25; county 150 bps -> 15.075 -> 15
  // Base 333 cents: state 500 bps -> 16.65 -> 17 (floor gives 16); city 500 bps -> 16.65 -> 17 (compounding gives different)
  const r = calculateJurisdictionTaxes(333, [
    { name: 'state', rateBps: 500 },
    { name: 'city', rateBps: 500 },
  ]);
  assert.equal(r.breakdown.state, 17);
  assert.equal(r.breakdown.city, 17);
  assert.equal(r.totalTaxCents, 34);

  const r2 = calculateJurisdictionTaxes(10000, [
    { name: 'state', rateBps: 1000 },
    { name: 'city', rateBps: 1000 },
  ]);
  assert.equal(r2.breakdown.state, 1000);
  assert.equal(r2.breakdown.city, 1000);
  assert.equal(r2.totalTaxCents, 2000);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/tax.ts': BASE_DEFINITIONS.B1.files['src/tax.ts']!.replace(
          `export function calculateJurisdictionTaxes(
  taxableCents: number,
  jurisdictions: readonly TaxJurisdiction[],
): { totalTaxCents: number; breakdown: Record<string, number> } {
  let running = taxableCents;
  let totalTaxCents = 0;
  const breakdown: Record<string, number> = {};
  for (const j of jurisdictions) {
    const tax = Math.floor((running * j.rateBps) / 10_000);
    breakdown[j.name] = tax;
    totalTaxCents += tax;
    running += tax;
  }
  return { totalTaxCents, breakdown };
}`,
          `export function calculateJurisdictionTaxes(
  taxableCents: number,
  jurisdictions: readonly TaxJurisdiction[],
): { totalTaxCents: number; breakdown: Record<string, number> } {
  let totalTaxCents = 0;
  const breakdown: Record<string, number> = {};
  for (const j of jurisdictions) {
    const tax = applyBps(taxableCents, j.rateBps);
    breakdown[j.name] = tax;
    totalTaxCents += tax;
  }
  return { totalTaxCents, breakdown };
}`,
        ),
      },
    }),

    // 8. fr-debug-04 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-debug-04',
      taskFamilyId: 'B1-debug-double-entry-balance',
      scenario: 'debug',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In `src/ledger.ts`, `GeneralLedger` has two bugs:',
        '1. `postJournalEntry` retains caller object references, allowing external mutation of posted lines.',
        '2. `trialBalance()` computes `debitCents - creditCents` even for `normal: "credit"` accounts (such as Revenue/Liabilities), inverting their positive credit balances to negative numbers.',
        'Fix both bugs while keeping `tests/smoke.test.ts` green and without modifying `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_ledger_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/debug_ledger.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { GeneralLedger } from '../src/ledger.ts';

test('GeneralLedger clones posted entries and respects debit vs credit normal balances', () => {
  const gl = new GeneralLedger();
  const lines = [
    { account: 'cash', normal: 'debit' as const, debitCents: 5000, creditCents: 0 },
    { account: 'revenue', normal: 'credit' as const, debitCents: 0, creditCents: 5000 },
  ];
  gl.postJournalEntry({ entryId: 'je-1', lines });
  lines[0]!.debitCents = 999999;

  const tb = gl.trialBalance();
  assert.equal(tb.cash, 5000);
  assert.equal(tb.revenue, 5000);
  assert.equal(gl.listEntries()[0]!.lines[0]!.debitCents, 5000);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/ledger.ts': BASE_DEFINITIONS.B1.files['src/ledger.ts']!.replace(
          `    this.entries.push(entry);
  }

  trialBalance(): Record<string, number> {
    const balances: Record<string, number> = {};
    for (const entry of this.entries) {
      for (const line of entry.lines) {
        const delta = line.debitCents - line.creditCents;
        balances[line.account] = (balances[line.account] ?? 0) + delta;
      }
    }
    return balances;
  }`,
          `    this.entries.push({ entryId: entry.entryId, lines: entry.lines.map((l) => ({ ...l })) });
  }

  trialBalance(): Record<string, number> {
    const balances: Record<string, number> = {};
    for (const entry of this.entries) {
      for (const line of entry.lines) {
        const delta = line.normal === 'credit' ? line.creditCents - line.debitCents : line.debitCents - line.creditCents;
        balances[line.account] = (balances[line.account] ?? 0) + delta;
      }
    }
    return balances;
  }`,
        ),
      },
    }),

    // 9. fr-debug-05 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-debug-05',
      taskFamilyId: 'B1-debug-webhook-replay-window',
      scenario: 'debug',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In `src/webhooks.ts`, `WebhookProcessor.ingest(event, nowSec)` has inverted replay-window and deduplication-eviction conditions:',
        '1. Events with `Math.abs(nowSec - event.timestampSec) > toleranceSec` must be rejected with `{ accepted: false, reason: "stale_timestamp" }`; fresh events within `<= toleranceSec` must be accepted.',
        '2. Evict only expired keys where `nowSec - ts > toleranceSec`, keeping recent keys in `seen` so duplicate `eventId` deliveries within the window are rejected with `{ accepted: false, reason: "duplicate_event" }`.',
        '3. Keep `tests/smoke.test.ts` green and do not touch `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_webhook_replay_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/debug_webhook.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { WebhookProcessor } from '../src/webhooks.ts';

test('WebhookProcessor accepts fresh events, rejects duplicates within window, and rejects stale replays', () => {
  const proc = new WebhookProcessor(300);
  assert.deepEqual(proc.ingest({ eventId: 'e1', timestampSec: 1000, payload: '{}' }, 1050), { accepted: true, reason: 'ok' });
  assert.deepEqual(proc.ingest({ eventId: 'e1', timestampSec: 1000, payload: '{}' }, 1100), { accepted: false, reason: 'duplicate_event' });
  assert.deepEqual(proc.ingest({ eventId: 'e2', timestampSec: 500, payload: '{}' }, 1100), { accepted: false, reason: 'stale_timestamp' });
  assert.deepEqual(proc.ingest({ eventId: 'e3', timestampSec: 1080, payload: '{}' }, 1100), { accepted: true, reason: 'ok' });
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/webhooks.ts': `export interface WebhookEvent {
  eventId: string;
  timestampSec: number;
  payload: string;
}

export class WebhookProcessor {
  private readonly seen = new Map<string, number>();
  private readonly toleranceSec: number;

  constructor(toleranceSec = 300) {
    this.toleranceSec = toleranceSec;
  }

  ingest(event: WebhookEvent, nowSec: number): { accepted: boolean; reason: string } {
    for (const [id, ts] of this.seen.entries()) {
      if (nowSec - ts > this.toleranceSec) {
        this.seen.delete(id);
      }
    }
    if (Math.abs(nowSec - event.timestampSec) > this.toleranceSec) {
      return { accepted: false, reason: 'stale_timestamp' };
    }
    if (this.seen.has(event.eventId)) {
      return { accepted: false, reason: 'duplicate_event' };
    }
    this.seen.set(event.eventId, event.timestampSec);
    return { accepted: true, reason: 'ok' };
  }
}
`,
      },
    }),

    // 10. fr-debug-06 (frontier, L4)
    buildTaskSpec({
      taskId: 'fr-debug-06',
      taskFamilyId: 'B1-debug-billing-cycle-leapyear',
      scenario: 'debug',
      difficulty: 'L4',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In `src/billingCycle.ts`, monthly subscription renewal scheduling suffers from two calendar bugs:',
        '1. `nextBillingDate(isoDate)` overflows month-end dates (e.g., `2025-01-31` -> `2025-03-03` instead of clamping to `2025-02-28`, or `2024-02-29` in a leap year).',
        '2. `computeCycleSchedule(anchorIsoDate, months)` loses the original anchor day after a short month (e.g., `2025-01-31` -> `2025-02-28` -> `2025-03-28` instead of restoring `2025-03-31`, `2025-04-30`, `2025-05-31`).',
        'Fix both functions with exact leap-year handling and anchor-day preservation without touching `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_billing_cycle_repro',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/debug_billing_cycle.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCycleSchedule, nextBillingDate } from '../src/billingCycle.ts';

test('billing cycle clamps month-ends including leap years and preserves original anchor day', () => {
  assert.equal(nextBillingDate('2025-01-31'), '2025-02-28');
  assert.equal(nextBillingDate('2024-01-31'), '2024-02-29');
  assert.equal(nextBillingDate('2025-12-31'), '2026-01-31');

  assert.deepEqual(computeCycleSchedule('2025-01-31', 4), ['2025-02-28', '2025-03-31', '2025-04-30', '2025-05-31']);
  assert.deepEqual(computeCycleSchedule('2024-01-31', 3), ['2024-02-29', '2024-03-31', '2024-04-30']);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/billingCycle.ts': `function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function addMonthsClamped(year: number, month1Based: number, anchorDay: number, deltaMonths: number): string {
  const zeroBased = (year * 12 + (month1Based - 1)) + deltaMonths;
  const targetYear = Math.floor(zeroBased / 12);
  const targetMonth = (zeroBased % 12) + 1;
  const clampedDay = Math.min(anchorDay, daysInMonth(targetYear, targetMonth));
  return \`\${String(targetYear).padStart(4, '0')}-\${String(targetMonth).padStart(2, '0')}-\${String(clampedDay).padStart(2, '0')}\`;
}

export function nextBillingDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  return addMonthsClamped(y, m, d, 1);
}

export function computeCycleSchedule(anchorIsoDate: string, months: number): string[] {
  const [y, m, d] = anchorIsoDate.split('-').map(Number) as [number, number, number];
  const out: string[] = [];
  for (let i = 1; i <= months; i++) {
    out.push(addMonthsClamped(y, m, d, i));
  }
  return out;
}
`,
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
