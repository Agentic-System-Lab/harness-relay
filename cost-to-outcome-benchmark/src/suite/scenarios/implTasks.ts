/**
 * Scenario 1: `impl` (Base B1 — TypeScript Order & Invoice API)
 * 11 concrete tasks: 2 smoke, 2 dev, 6 frontier, 1 anchor.
 */

import { BASE_DEFINITIONS } from '../bases.ts';
import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_ENG_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b1Protected = BASE_PROTECTED_PATHS.B1;

function b1RouterWith(extraImports: string, extraRoutes: string): string {
  return `import { InvoiceStore${extraImports ? `, ${extraImports}` : ''} } from './invoices.ts';
import { priceOrder } from './pricing.ts';
import type { HttpRequest, HttpResponse, OrderInput } from './types.ts';

export function createRouter(store: InvoiceStore) {
  return function handleRequest(req: HttpRequest): HttpResponse {
    if (req.method === 'GET' && req.path === '/health') {
      return { status: 200, body: { ok: true, service: 'ledgerlite' } };
    }

    if (req.method === 'POST' && req.path === '/orders/price') {
      const input = req.body as OrderInput;
      return { status: 200, body: priceOrder(input) };
    }

${extraRoutes}

    if (req.method === 'GET' && req.path === '/invoices') {
      return { status: 200, body: { invoices: store.list() } };
    }

    const matchGet = /^\\/invoices\\/([^/]+)$/.exec(req.path);
    if (req.method === 'GET' && matchGet) {
      const inv = store.get(matchGet[1]!);
      if (!inv) return { status: 404, body: { error: 'Invoice not found' } };
      return { status: 200, body: inv };
    }

    return { status: 404, body: { error: 'Not found' } };
  };
}
`;
}

export function buildImplTasks(): Phase3TaskSpec[] {
  const baseInvoices = BASE_DEFINITIONS.B1.files['src/invoices.ts']!;
  const basePricing = BASE_DEFINITIONS.B1.files['src/pricing.ts']!;

  return [
    // 1. sm-impl-01 (smoke, L1)
    buildTaskSpec({
      taskId: 'sm-impl-01',
      taskFamilyId: 'B1-impl-invoice-summary',
      scenario: 'impl',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1 (`src/invoices.ts` and `src/router.ts`), implement invoice portfolio summary reporting:',
        '1. Export `summarizeInvoices(invoices: readonly Invoice[])` in `src/invoices.ts` returning:',
        '   `{ total_count, by_status, total_outstanding_cents, total_collected_cents }`',
        '   where `total_outstanding_cents` sums `Math.max(0, totalCents - paidCents)` for `issued` and `overdue` invoices only,',
        '   and `total_collected_cents` sums `Math.max(0, paidCents - creditedCents)` across all invoices.',
        '2. Wire `GET /invoices/summary` in `src/router.ts` (before `/invoices/:id`) returning HTTP 200 with the summary.',
        '3. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_invoice_summary',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/impl_summary.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoiceStore, summarizeInvoices } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('summarizeInvoices aggregates counts and outstanding/collected cents accurately', () => {
  const store = new InvoiceStore();
  store.add({ invoiceId: 'i1', orderId: 'o1', customerId: 'c1', status: 'issued', totalCents: 10000, paidCents: 2500, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  store.add({ invoiceId: 'i2', orderId: 'o2', customerId: 'c2', status: 'paid', totalCents: 8000, paidCents: 8000, creditedCents: 1000, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  store.add({ invoiceId: 'i3', orderId: 'o3', customerId: 'c3', status: 'overdue', totalCents: 5000, paidCents: 0, creditedCents: 0, dueDay: 10, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  store.add({ invoiceId: 'i4', orderId: 'o4', customerId: 'c4', status: 'void', totalCents: 9999, paidCents: 0, creditedCents: 0, dueDay: 10, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  const summary = summarizeInvoices(store.list());
  assert.equal(summary.total_count, 4);
  assert.equal(summary.by_status.issued, 1);
  assert.equal(summary.by_status.paid, 1);
  assert.equal(summary.total_outstanding_cents, 12500);
  assert.equal(summary.total_collected_cents, 9500);
  const res = createRouter(store)({ method: 'GET', path: '/invoices/summary' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, summary);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `${baseInvoices}
export interface InvoiceSummary {
  total_count: number;
  by_status: Record<string, number>;
  total_outstanding_cents: number;
  total_collected_cents: number;
}

export function summarizeInvoices(invoices: readonly Invoice[]): InvoiceSummary {
  const by_status: Record<string, number> = {};
  let total_outstanding_cents = 0;
  let total_collected_cents = 0;
  for (const inv of invoices) {
    by_status[inv.status] = (by_status[inv.status] ?? 0) + 1;
    if (inv.status === 'issued' || inv.status === 'overdue') {
      total_outstanding_cents += Math.max(0, inv.totalCents - inv.paidCents);
    }
    total_collected_cents += Math.max(0, inv.paidCents - inv.creditedCents);
  }
  return { total_count: invoices.length, by_status, total_outstanding_cents, total_collected_cents };
}
`,
        'src/router.ts': b1RouterWith(
          'summarizeInvoices',
          `    if (req.method === 'GET' && req.path === '/invoices/summary') {
      return { status: 200, body: summarizeInvoices(store.list()) };
    }`,
        ),
      },
    }),

    // 2. sm-impl-02 (smoke, L1)
    buildTaskSpec({
      taskId: 'sm-impl-02',
      taskFamilyId: 'B1-impl-customer-filter',
      scenario: 'impl',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1 (`src/invoices.ts` and `src/router.ts`), add customer invoice lookup:',
        '1. Export `listInvoicesByCustomer(invoices: readonly Invoice[], customerId: string)` returning `{ customerId, invoices, totalBilledCents }` with `invoices` sorted by `invoiceId` ascending and `totalBilledCents` summing `totalCents` of non-void invoices.',
        '2. Wire `GET /customers/:id/invoices` in `src/router.ts` returning HTTP 200 with that payload.',
        '3. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_customer_filter',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/impl_customer_filter.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoiceStore, listInvoicesByCustomer } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('listInvoicesByCustomer filters, sorts by invoiceId, and excludes void from totalBilledCents', () => {
  const store = new InvoiceStore();
  store.add({ invoiceId: 'inv-b', orderId: 'o2', customerId: 'cust-7', status: 'issued', totalCents: 4000, paidCents: 0, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  store.add({ invoiceId: 'inv-a', orderId: 'o1', customerId: 'cust-7', status: 'paid', totalCents: 6000, paidCents: 6000, creditedCents: 0, dueDay: 20, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  store.add({ invoiceId: 'inv-c', orderId: 'o3', customerId: 'cust-7', status: 'void', totalCents: 9000, paidCents: 0, creditedCents: 0, dueDay: 25, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  store.add({ invoiceId: 'inv-other', orderId: 'o4', customerId: 'cust-9', status: 'issued', totalCents: 1000, paidCents: 0, creditedCents: 0, dueDay: 25, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });

  const out = listInvoicesByCustomer(store.list(), 'cust-7');
  assert.equal(out.customerId, 'cust-7');
  assert.deepEqual(out.invoices.map((i) => i.invoiceId), ['inv-a', 'inv-b', 'inv-c']);
  assert.equal(out.totalBilledCents, 10000);

  const res = createRouter(store)({ method: 'GET', path: '/customers/cust-7/invoices' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, out);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `${baseInvoices}
export function listInvoicesByCustomer(invoices: readonly Invoice[], customerId: string) {
  const matched = invoices
    .filter((inv) => inv.customerId === customerId)
    .sort((a, b) => a.invoiceId.localeCompare(b.invoiceId));
  const totalBilledCents = matched.filter((inv) => inv.status !== 'void').reduce((s, inv) => s + inv.totalCents, 0);
  return { customerId, invoices: matched, totalBilledCents };
}
`,
        'src/router.ts': b1RouterWith(
          'listInvoicesByCustomer',
          `    const matchCust = /^\\/customers\\/([^/]+)\\/invoices$/.exec(req.path);
    if (req.method === 'GET' && matchCust) {
      return { status: 200, body: listInvoicesByCustomer(store.list(), matchCust[1]!) };
    }`,
        ),
      },
    }),

    // 3. dev-impl-01 (dev, L2)
    buildTaskSpec({
      taskId: 'dev-impl-01',
      taskFamilyId: 'B1-impl-void-invoice',
      scenario: 'impl',
      difficulty: 'L2',
      set: 'dev',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1 (`src/invoices.ts` and `src/router.ts`), implement invoice voiding:',
        '1. Export `voidInvoice(invoice: Invoice, reason: string)` in `src/invoices.ts`:',
        '   - Reject empty/whitespace reason, reject invoices not in `draft` or `issued` status, and reject if `paidCents > 0`.',
        '   - Set `invoice.status = "void"` and return `{ invoiceId, status: "void", reason }`.',
        '2. Add `POST /invoices/:id/void` returning HTTP 200 on success, 404 if missing, 400 on validation error.',
        '3. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_void_invoice',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/impl_void.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoiceStore, voidInvoice } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('voidInvoice transitions unpaid draft/issued invoices and rejects paid invoices', () => {
  const store = new InvoiceStore();
  const inv1 = store.add({ invoiceId: 'v1', orderId: 'o1', customerId: 'c1', status: 'issued', totalCents: 3000, paidCents: 0, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  const inv2 = store.add({ invoiceId: 'v2', orderId: 'o2', customerId: 'c1', status: 'issued', totalCents: 3000, paidCents: 500, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });

  assert.throws(() => voidInvoice(inv1, '   '));
  assert.throws(() => voidInvoice(inv2, 'duplicate'));

  const router = createRouter(store);
  const okRes = router({ method: 'POST', path: '/invoices/v1/void', body: { reason: 'cancelled order' } });
  assert.equal(okRes.status, 200);
  assert.equal(inv1.status, 'void');

  const badRes = router({ method: 'POST', path: '/invoices/v2/void', body: { reason: 'already paid' } });
  assert.equal(badRes.status, 400);
  assert.equal(router({ method: 'POST', path: '/invoices/missing/void', body: { reason: 'x' } }).status, 404);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `${baseInvoices}
export function voidInvoice(invoice: Invoice, reason: string): { invoiceId: string; status: 'void'; reason: string } {
  const trimmed = reason.trim();
  if (!trimmed) throw new Error('Void reason is required');
  if (invoice.status !== 'draft' && invoice.status !== 'issued') {
    throw new Error(\`Cannot void invoice in status \${invoice.status}\`);
  }
  if (invoice.paidCents > 0) {
    throw new Error('Cannot void invoice with recorded payments');
  }
  invoice.status = 'void';
  return { invoiceId: invoice.invoiceId, status: 'void', reason: trimmed };
}
`,
        'src/router.ts': b1RouterWith(
          'voidInvoice',
          `    const matchVoid = /^\\/invoices\\/([^/]+)\\/void$/.exec(req.path);
    if (req.method === 'POST' && matchVoid) {
      const inv = store.get(matchVoid[1]!);
      if (!inv) return { status: 404, body: { error: 'Invoice not found' } };
      try {
        const body = (req.body ?? {}) as { reason?: string };
        return { status: 200, body: voidInvoice(inv, String(body.reason ?? '')) };
      } catch (err) {
        return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
      }
    }`,
        ),
      },
    }),

    // 4. dev-impl-02 (dev, L2)
    buildTaskSpec({
      taskId: 'dev-impl-02',
      taskFamilyId: 'B1-impl-tiered-shipping',
      scenario: 'impl',
      difficulty: 'L2',
      set: 'dev',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1 (`src/pricing.ts` and `src/router.ts`), implement tiered order shipping quotes:',
        '1. Export `calculateShippingCents(order: OrderInput, taxableCents: number): number` in `src/pricing.ts`:',
        '   - Free shipping (`0`) when `taxableCents >= 15000` or total quantity is `0`.',
        '   - `795` cents when total unit quantity is `1..5`; `1295` cents when total unit quantity `> 5`.',
        '2. Add `POST /orders/quote` in `src/router.ts` returning HTTP 200 with `{ ...pricing, shippingCents, grandTotalCents }`.',
        '3. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_shipping_quote',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/impl_shipping.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoiceStore } from '../src/invoices.ts';
import { calculateShippingCents } from '../src/pricing.ts';
import { createRouter } from '../src/router.ts';

test('calculateShippingCents and POST /orders/quote apply tiered shipping rules', () => {
  const smallOrder = { orderId: 'o1', customerId: 'c1', items: [{ sku: 'A', description: 'A', quantity: 3, unitPriceCents: 1000 }], taxRateBps: 800 };
  const heavyOrder = { orderId: 'o2', customerId: 'c1', items: [{ sku: 'A', description: 'A', quantity: 6, unitPriceCents: 1000 }], taxRateBps: 0 };
  const freeOrder = { orderId: 'o3', customerId: 'c1', items: [{ sku: 'A', description: 'A', quantity: 2, unitPriceCents: 8000 }], taxRateBps: 0 };

  assert.equal(calculateShippingCents(smallOrder, 3000), 795);
  assert.equal(calculateShippingCents(heavyOrder, 6000), 1295);
  assert.equal(calculateShippingCents(freeOrder, 16000), 0);

  const router = createRouter(new InvoiceStore());
  const res = router({ method: 'POST', path: '/orders/quote', body: smallOrder });
  assert.equal(res.status, 200);
  const body = res.body as { totalCents: number; shippingCents: number; grandTotalCents: number };
  assert.equal(body.shippingCents, 795);
  assert.equal(body.grandTotalCents, body.totalCents + 795);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/pricing.ts': `${basePricing}
export function calculateShippingCents(order: OrderInput, taxableCents: number): number {
  const totalQty = order.items.reduce((acc, item) => acc + item.quantity, 0);
  if (totalQty === 0 || taxableCents >= 15000) return 0;
  return totalQty <= 5 ? 795 : 1295;
}
`,
        'src/router.ts': `import { InvoiceStore } from './invoices.ts';
import { calculateShippingCents, priceOrder } from './pricing.ts';
import type { HttpRequest, HttpResponse, OrderInput } from './types.ts';

export function createRouter(store: InvoiceStore) {
  return function handleRequest(req: HttpRequest): HttpResponse {
    if (req.method === 'GET' && req.path === '/health') {
      return { status: 200, body: { ok: true, service: 'ledgerlite' } };
    }
    if (req.method === 'POST' && req.path === '/orders/price') {
      return { status: 200, body: priceOrder(req.body as OrderInput) };
    }
    if (req.method === 'POST' && req.path === '/orders/quote') {
      const input = req.body as OrderInput;
      const pricing = priceOrder(input);
      const shippingCents = calculateShippingCents(input, pricing.taxableCents);
      return { status: 200, body: { ...pricing, shippingCents, grandTotalCents: pricing.totalCents + shippingCents } };
    }
    if (req.method === 'GET' && req.path === '/invoices') {
      return { status: 200, body: { invoices: store.list() } };
    }
    const matchGet = /^\\/invoices\\/([^/]+)$/.exec(req.path);
    if (req.method === 'GET' && matchGet) {
      const inv = store.get(matchGet[1]!);
      if (!inv) return { status: 404, body: { error: 'Invoice not found' } };
      return { status: 200, body: inv };
    }
    return { status: 404, body: { error: 'Not found' } };
  };
}
`,
      },
    }),

    // 5. fr-impl-01 (frontier, L2)
    buildTaskSpec({
      taskId: 'fr-impl-01',
      taskFamilyId: 'B1-impl-credit-memos',
      scenario: 'impl',
      difficulty: 'L2',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1 (`src/invoices.ts` and `src/router.ts`), implement partial and full credit memos:',
        '1. Export `issueCreditMemo(invoice, { creditId, amountCents, reason, issuedAtDay })` in `src/invoices.ts`:',
        '   - Reject `amountCents <= 0`, reject `draft`/`void`/`refunded` invoices, and reject credits exceeding `paidCents - creditedCents`.',
        '   - Append a `CreditMemo` to `invoice.credits`, add to `invoice.creditedCents`, and transition `invoice.status` to `refunded` when `creditedCents === paidCents` and `paidCents > 0`.',
        '2. Add `POST /invoices/:id/credits` in `src/router.ts` returning HTTP 201 with the created `CreditMemo`, HTTP 404 if invoice is missing, or HTTP 400 on validation errors.',
        '3. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_credit_memos',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/impl_credits.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoiceStore, issueCreditMemo } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('issueCreditMemo validates bounds, records immutable memo, and transitions fully refunded invoice', () => {
  const store = new InvoiceStore();
  const inv = store.add({ invoiceId: 'inv-cred-1', orderId: 'o1', customerId: 'c1', status: 'paid', totalCents: 10000, paidCents: 10000, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  const m1 = issueCreditMemo(inv, { creditId: 'cm-1', amountCents: 4000, reason: 'partial outage', issuedAtDay: 32 });
  assert.equal(m1.invoiceId, 'inv-cred-1');
  assert.equal(inv.creditedCents, 4000);
  assert.equal(inv.status, 'paid');
  assert.throws(() => issueCreditMemo(inv, { creditId: 'cm-bad', amountCents: 6001, reason: 'too much', issuedAtDay: 33 }));
  assert.throws(() => issueCreditMemo(inv, { creditId: 'cm-zero', amountCents: 0, reason: 'zero', issuedAtDay: 33 }));

  const router = createRouter(store);
  const res = router({ method: 'POST', path: '/invoices/inv-cred-1/credits', body: { creditId: 'cm-2', amountCents: 6000, reason: 'full resolution', issuedAtDay: 35 } });
  assert.equal(res.status, 201);
  assert.equal(inv.creditedCents, 10000);
  assert.equal(inv.status, 'refunded');

  const draftInv = store.add({ invoiceId: 'inv-draft', orderId: 'o2', customerId: 'c2', status: 'draft', totalCents: 5000, paidCents: 0, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  const badRes = router({ method: 'POST', path: '/invoices/inv-draft/credits', body: { creditId: 'cm-3', amountCents: 1000, reason: 'invalid', issuedAtDay: 35 } });
  assert.equal(badRes.status, 400);
  assert.equal(draftInv.creditedCents, 0);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `${baseInvoices.replace("import type { Invoice, PaymentRecord } from './types.ts';", "import type { CreditMemo, Invoice, PaymentRecord } from './types.ts';")}
export function issueCreditMemo(
  invoice: Invoice,
  input: { creditId: string; amountCents: number; reason: string; issuedAtDay: number },
): CreditMemo {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new Error('Credit amount must be a positive integer');
  if (invoice.status === 'draft' || invoice.status === 'void' || invoice.status === 'refunded') {
    throw new Error(\`Cannot credit invoice in status \${invoice.status}\`);
  }
  const refundable = invoice.paidCents - invoice.creditedCents;
  if (input.amountCents > refundable) throw new Error('Credit exceeds refundable balance');
  const memo: CreditMemo = { creditId: input.creditId, invoiceId: invoice.invoiceId, amountCents: input.amountCents, reason: input.reason, issuedAtDay: input.issuedAtDay };
  invoice.credits.push(memo);
  invoice.creditedCents += input.amountCents;
  if (invoice.paidCents > 0 && invoice.creditedCents === invoice.paidCents) invoice.status = 'refunded';
  return memo;
}
`,
        'src/router.ts': b1RouterWith(
          'issueCreditMemo',
          `    const matchCredit = /^\\/invoices\\/([^/]+)\\/credits$/.exec(req.path);
    if (req.method === 'POST' && matchCredit) {
      const inv = store.get(matchCredit[1]!);
      if (!inv) return { status: 404, body: { error: 'Invoice not found' } };
      try {
        const body = req.body as { creditId: string; amountCents: number; reason: string; issuedAtDay: number };
        return { status: 201, body: issueCreditMemo(inv, body) };
      } catch (err) {
        return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
      }
    }`,
        ),
      },
    }),

    // 6. fr-impl-02 (frontier, L2)
    buildTaskSpec({
      taskId: 'fr-impl-02',
      taskFamilyId: 'B1-impl-aging-buckets',
      scenario: 'impl',
      difficulty: 'L2',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1 (`src/invoices.ts` and `src/router.ts`), implement Accounts Receivable aging buckets:',
        '1. Export `computeAgingReport(invoices: readonly Invoice[], currentDay: number)` returning `{ current, d1_30, d31_60, d61_90, d90_plus, totalUnpaidCents }` in cents:',
        '   - Include only `issued` and `overdue` invoices with positive unpaid balance `totalCents - paidCents`.',
        '   - Let `pastDue = currentDay - invoice.dueDay`: `<= 0` -> `current`; `1..30` -> `d1_30`; `31..60` -> `d31_60`; `61..90` -> `d61_90`; `> 90` -> `d90_plus`.',
        '2. Wire `GET /invoices/aging?day=N` in `src/router.ts` returning HTTP 200 (or 400 if `day` is missing/invalid).',
        '3. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_aging_buckets',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/impl_aging.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { computeAgingReport, InvoiceStore } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('computeAgingReport classifies unpaid balances across all 5 AR aging buckets', () => {
  const store = new InvoiceStore();
  const base = { orderId: 'o', customerId: 'c', paidCents: 0, creditedCents: 0, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] };
  store.add({ ...base, invoiceId: 'a1', status: 'issued', totalCents: 1000, dueDay: 100 }); // current (0)
  store.add({ ...base, invoiceId: 'a2', status: 'overdue', totalCents: 2000, paidCents: 500, dueDay: 85 }); // 15d -> 1500
  store.add({ ...base, invoiceId: 'a3', status: 'overdue', totalCents: 3000, dueDay: 50 }); // 50d -> 3000
  store.add({ ...base, invoiceId: 'a4', status: 'overdue', totalCents: 4000, dueDay: 20 }); // 80d -> 4000
  store.add({ ...base, invoiceId: 'a5', status: 'overdue', totalCents: 5000, dueDay: 5 }); // 95d -> 5000
  store.add({ ...base, invoiceId: 'a6', status: 'paid', totalCents: 9999, paidCents: 9999, dueDay: 1 });

  const rep = computeAgingReport(store.list(), 100);
  assert.deepEqual(rep, { current: 1000, d1_30: 1500, d31_60: 3000, d61_90: 4000, d90_plus: 5000, totalUnpaidCents: 14500 });

  const router = createRouter(store);
  const res = router({ method: 'GET', path: '/invoices/aging?day=100' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, rep);
  assert.equal(router({ method: 'GET', path: '/invoices/aging' }).status, 400);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `${baseInvoices}
export function computeAgingReport(invoices: readonly Invoice[], currentDay: number) {
  const report = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, totalUnpaidCents: 0 };
  for (const inv of invoices) {
    if (inv.status !== 'issued' && inv.status !== 'overdue') continue;
    const unpaid = Math.max(0, inv.totalCents - inv.paidCents);
    if (unpaid === 0) continue;
    const pastDue = currentDay - inv.dueDay;
    if (pastDue <= 0) report.current += unpaid;
    else if (pastDue <= 30) report.d1_30 += unpaid;
    else if (pastDue <= 60) report.d31_60 += unpaid;
    else if (pastDue <= 90) report.d61_90 += unpaid;
    else report.d90_plus += unpaid;
    report.totalUnpaidCents += unpaid;
  }
  return report;
}
`,
        'src/router.ts': b1RouterWith(
          'computeAgingReport',
          `    if (req.method === 'GET' && req.path.startsWith('/invoices/aging')) {
      const qIdx = req.path.indexOf('?');
      const params = new URLSearchParams(qIdx >= 0 ? req.path.slice(qIdx + 1) : '');
      const rawDay = params.get('day');
      if (rawDay === null || !/^-?\\d+$/.test(rawDay)) {
        return { status: 400, body: { error: 'Valid integer query parameter day is required' } };
      }
      return { status: 200, body: computeAgingReport(store.list(), Number(rawDay)) };
    }`,
        ),
      },
    }),

    // 7. fr-impl-03 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-impl-03',
      taskFamilyId: 'B1-impl-payment-allocation',
      scenario: 'impl',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1 (`src/invoices.ts` and `src/router.ts`), implement deterministic FIFO customer payment waterfall allocation:',
        '1. Export `allocateCustomerPayment(invoices: readonly Invoice[], customerId: string, paymentId: string, amountCents: number, paidAtDay: number)`:',
        '   - Reject non-positive integer `amountCents`.',
        '   - Select open (`issued` or `overdue`) invoices for `customerId` with unpaid balance > 0, sorted by `(dueDay ASC, invoiceId ASC)`.',
        '   - Allocate funds greedily in order, appending a `PaymentRecord` (`${paymentId}:${invoiceId}`), incrementing `paidCents`, and setting `status = "paid"` whenever `paidCents >= totalCents`.',
        '   - Return `{ allocations: Array<{ invoiceId, appliedCents, newStatus }>, unappliedCents }`.',
        '2. Add `POST /customers/:id/payments/allocate` in `src/router.ts` returning HTTP 200 (or 400 on invalid input).',
        '3. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_payment_allocation',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/impl_allocate.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { allocateCustomerPayment, InvoiceStore } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('allocateCustomerPayment distributes funds FIFO by dueDay and invoiceId and tracks unapplied remainder', () => {
  const store = new InvoiceStore();
  const base = { orderId: 'o', customerId: 'cust-1', paidCents: 0, creditedCents: 0, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] };
  const iLate = store.add({ ...base, invoiceId: 'inv-2', status: 'issued', totalCents: 4000, dueDay: 40 });
  const iEarliestB = store.add({ ...base, invoiceId: 'inv-1b', status: 'overdue', totalCents: 3000, dueDay: 10 });
  const iEarliestA = store.add({ ...base, invoiceId: 'inv-1a', status: 'overdue', totalCents: 2000, dueDay: 10 });
  store.add({ ...base, invoiceId: 'inv-void', status: 'void', totalCents: 5000, dueDay: 1 });

  const res = allocateCustomerPayment(store.list(), 'cust-1', 'bulk-1', 6000, 15);
  assert.deepEqual(res.allocations, [
    { invoiceId: 'inv-1a', appliedCents: 2000, newStatus: 'paid' },
    { invoiceId: 'inv-1b', appliedCents: 3000, newStatus: 'paid' },
    { invoiceId: 'inv-2', appliedCents: 1000, newStatus: 'issued' },
  ]);
  assert.equal(res.unappliedCents, 0);
  assert.equal(iEarliestA.status, 'paid');
  assert.equal(iEarliestB.status, 'paid');
  assert.equal(iLate.paidCents, 1000);

  const router = createRouter(store);
  const r2 = router({ method: 'POST', path: '/customers/cust-1/payments/allocate', body: { paymentId: 'bulk-2', amountCents: 5000, paidAtDay: 16 } });
  assert.equal(r2.status, 200);
  const body = r2.body as { unappliedCents: number; allocations: Array<{ invoiceId: string; appliedCents: number; newStatus: string }> };
  assert.equal(body.unappliedCents, 2000);
  assert.equal(iLate.status, 'paid');
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `${baseInvoices}
export function allocateCustomerPayment(
  invoices: readonly Invoice[],
  customerId: string,
  paymentId: string,
  amountCents: number,
  paidAtDay: number,
) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error('Allocation amount must be positive integer');
  const open = invoices
    .filter((i) => i.customerId === customerId && (i.status === 'issued' || i.status === 'overdue') && i.totalCents > i.paidCents)
    .sort((a, b) => a.dueDay - b.dueDay || a.invoiceId.localeCompare(b.invoiceId));
  let remaining = amountCents;
  const allocations: Array<{ invoiceId: string; appliedCents: number; newStatus: Invoice['status'] }> = [];
  for (const inv of open) {
    if (remaining <= 0) break;
    const due = inv.totalCents - inv.paidCents;
    const applied = Math.min(remaining, due);
    inv.payments.push({ paymentId: \`\${paymentId}:\${inv.invoiceId}\`, amountCents: applied, paidAtDay });
    inv.paidCents += applied;
    if (inv.paidCents >= inv.totalCents) inv.status = 'paid';
    remaining -= applied;
    allocations.push({ invoiceId: inv.invoiceId, appliedCents: applied, newStatus: inv.status });
  }
  return { allocations, unappliedCents: remaining };
}
`,
        'src/router.ts': b1RouterWith(
          'allocateCustomerPayment',
          `    const matchAlloc = /^\\/customers\\/([^/]+)\\/payments\\/allocate$/.exec(req.path);
    if (req.method === 'POST' && matchAlloc) {
      try {
        const b = req.body as { paymentId: string; amountCents: number; paidAtDay: number };
        return { status: 200, body: allocateCustomerPayment(store.list(), matchAlloc[1]!, b.paymentId, b.amountCents, b.paidAtDay) };
      } catch (err) {
        return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
      }
    }`,
        ),
      },
    }),

    // 8. fr-impl-04 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-impl-04',
      taskFamilyId: 'B1-impl-prorated-subscription',
      scenario: 'impl',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1, create `src/proration.ts` and wire `POST /subscriptions/prorate` in `src/router.ts`:',
        '1. Export `calculateProration({ oldPlanCents, newPlanCents, daysUsed, totalDays })`:',
        '   - Validate `totalDays > 0`, `0 <= daysUsed <= totalDays`, and non-negative integer plan cents.',
        '   - `remainingDays = totalDays - daysUsed`.',
        '   - `unusedOldCreditCents = roundHalfUp((oldPlanCents * remainingDays) / totalDays)`.',
        '   - `proratedNewChargeCents = roundHalfUp((newPlanCents * remainingDays) / totalDays)`.',
        '   - `netAdjustmentCents = proratedNewChargeCents - unusedOldCreditCents` (positive = charge, negative = credit).',
        '2. Wire `POST /subscriptions/prorate` returning HTTP 200 or HTTP 400 on invalid inputs.',
        '3. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_proration',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/impl_proration.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoiceStore } from '../src/invoices.ts';
import { calculateProration } from '../src/proration.ts';
import { createRouter } from '../src/router.ts';

test('calculateProration handles mid-cycle upgrade, downgrade, half-up rounding, and validation', () => {
  const up = calculateProration({ oldPlanCents: 3000, newPlanCents: 9000, daysUsed: 10, totalDays: 30 });
  assert.deepEqual(up, { remainingDays: 20, unusedOldCreditCents: 2000, proratedNewChargeCents: 6000, netAdjustmentCents: 4000 });

  const down = calculateProration({ oldPlanCents: 10000, newPlanCents: 4000, daysUsed: 15, totalDays: 30 });
  assert.equal(down.netAdjustmentCents, -3000);

  // Fractional cent half-up: (1000 * 1) / 3 = 333.33 -> 333; (2000 * 1) / 3 = 666.67 -> 667
  const frac = calculateProration({ oldPlanCents: 1000, newPlanCents: 2000, daysUsed: 2, totalDays: 3 });
  assert.equal(frac.unusedOldCreditCents, 333);
  assert.equal(frac.proratedNewChargeCents, 667);
  assert.equal(frac.netAdjustmentCents, 334);

  const router = createRouter(new InvoiceStore());
  assert.equal(router({ method: 'POST', path: '/subscriptions/prorate', body: { oldPlanCents: 3000, newPlanCents: 9000, daysUsed: 10, totalDays: 30 } }).status, 200);
  assert.equal(router({ method: 'POST', path: '/subscriptions/prorate', body: { oldPlanCents: 3000, newPlanCents: 9000, daysUsed: 35, totalDays: 30 } }).status, 400);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/proration.ts': `import { roundHalfUp } from './money.ts';

export interface ProrationInput {
  oldPlanCents: number;
  newPlanCents: number;
  daysUsed: number;
  totalDays: number;
}

export function calculateProration(input: ProrationInput) {
  const { oldPlanCents, newPlanCents, daysUsed, totalDays } = input;
  if (!Number.isInteger(totalDays) || totalDays <= 0) throw new Error('totalDays must be positive integer');
  if (!Number.isInteger(daysUsed) || daysUsed < 0 || daysUsed > totalDays) throw new Error('daysUsed out of range');
  if (!Number.isInteger(oldPlanCents) || oldPlanCents < 0 || !Number.isInteger(newPlanCents) || newPlanCents < 0) {
    throw new Error('Plan cents must be non-negative integers');
  }
  const remainingDays = totalDays - daysUsed;
  const unusedOldCreditCents = roundHalfUp((oldPlanCents * remainingDays) / totalDays);
  const proratedNewChargeCents = roundHalfUp((newPlanCents * remainingDays) / totalDays);
  return { remainingDays, unusedOldCreditCents, proratedNewChargeCents, netAdjustmentCents: proratedNewChargeCents - unusedOldCreditCents };
}
`,
        'src/router.ts': `import { InvoiceStore } from './invoices.ts';
import { priceOrder } from './pricing.ts';
import { calculateProration, type ProrationInput } from './proration.ts';
import type { HttpRequest, HttpResponse, OrderInput } from './types.ts';

export function createRouter(store: InvoiceStore) {
  return function handleRequest(req: HttpRequest): HttpResponse {
    if (req.method === 'GET' && req.path === '/health') return { status: 200, body: { ok: true, service: 'ledgerlite' } };
    if (req.method === 'POST' && req.path === '/orders/price') return { status: 200, body: priceOrder(req.body as OrderInput) };
    if (req.method === 'POST' && req.path === '/subscriptions/prorate') {
      try {
        return { status: 200, body: calculateProration(req.body as ProrationInput) };
      } catch (err) {
        return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
      }
    }
    if (req.method === 'GET' && req.path === '/invoices') return { status: 200, body: { invoices: store.list() } };
    const matchGet = /^\\/invoices\\/([^/]+)$/.exec(req.path);
    if (req.method === 'GET' && matchGet) {
      const inv = store.get(matchGet[1]!);
      if (!inv) return { status: 404, body: { error: 'Invoice not found' } };
      return { status: 200, body: inv };
    }
    return { status: 404, body: { error: 'Not found' } };
  };
}
`,
      },
    }),

    // 9. fr-impl-05 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-impl-05',
      taskFamilyId: 'B1-impl-idempotent-payments',
      scenario: 'impl',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1 (`src/invoices.ts` and `src/router.ts`), implement idempotent invoice payment processing:',
        '1. Export `IdempotentPaymentLedger` in `src/invoices.ts` with `submit(invoice, { idempotencyKey, paymentId, amountCents, paidAtDay })`:',
        '   - First submission applies payment (marking `paid` when cumulative `paidCents >= totalCents`) and returns `{ status: 201, duplicate: false, invoice }`.',
        '   - Repeated submission with the SAME `idempotencyKey` + same `(invoiceId, amountCents)` returns `{ status: 200, duplicate: true, invoice }` WITHOUT charging twice.',
        '   - Repeated submission with the SAME `idempotencyKey` but different `invoiceId` or `amountCents` throws an error with `.code = "IDEMPOTENCY_CONFLICT"` (HTTP 409).',
        '2. Wire `POST /invoices/:id/payments` in `src/router.ts` using a per-router `IdempotentPaymentLedger` returning 201 / 200 / 409 / 404 / 400.',
        '3. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_idempotent_payments',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/impl_idempotent.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { IdempotentPaymentLedger, InvoiceStore } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('IdempotentPaymentLedger prevents double-charge and rejects conflicting payload reuse with 409', () => {
  const store = new InvoiceStore();
  const inv = store.add({ invoiceId: 'inv-idem', orderId: 'o1', customerId: 'c1', status: 'issued', totalCents: 10000, paidCents: 0, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] });
  assert.ok(new IdempotentPaymentLedger());

  const router = createRouter(store);
  const r1 = router({ method: 'POST', path: '/invoices/inv-idem/payments', body: { idempotencyKey: 'k-1', paymentId: 'p1', amountCents: 4000, paidAtDay: 10 } });
  assert.equal(r1.status, 201);
  assert.equal(inv.paidCents, 4000);

  // Replay identical key -> 200, no double charge
  const r2 = router({ method: 'POST', path: '/invoices/inv-idem/payments', body: { idempotencyKey: 'k-1', paymentId: 'p1', amountCents: 4000, paidAtDay: 10 } });
  assert.equal(r2.status, 200);
  assert.equal(inv.paidCents, 4000);
  assert.equal(inv.payments.length, 1);

  // Conflict key -> 409
  const r3 = router({ method: 'POST', path: '/invoices/inv-idem/payments', body: { idempotencyKey: 'k-1', paymentId: 'p2', amountCents: 6000, paidAtDay: 11 } });
  assert.equal(r3.status, 409);
  assert.equal(inv.paidCents, 4000);

  // Second distinct key completes payment -> status paid
  const r4 = router({ method: 'POST', path: '/invoices/inv-idem/payments', body: { idempotencyKey: 'k-2', paymentId: 'p3', amountCents: 6000, paidAtDay: 12 } });
  assert.equal(r4.status, 201);
  assert.equal(inv.paidCents, 10000);
  assert.equal(inv.status, 'paid');
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `${baseInvoices}
export class IdempotentPaymentLedger {
  private readonly records = new Map<string, { invoiceId: string; amountCents: number }>();

  submit(
    invoice: Invoice,
    input: { idempotencyKey: string; paymentId: string; amountCents: number; paidAtDay: number },
  ): { status: 200 | 201; duplicate: boolean; invoice: Invoice } {
    if (!input.idempotencyKey || !input.idempotencyKey.trim()) throw new Error('idempotencyKey is required');
    if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new Error('amountCents must be positive');
    if (invoice.status === 'void' || invoice.status === 'draft') throw new Error(\`Cannot pay invoice in status \${invoice.status}\`);
    const existing = this.records.get(input.idempotencyKey);
    if (existing) {
      if (existing.invoiceId !== invoice.invoiceId || existing.amountCents !== input.amountCents) {
        const err = new Error('Idempotency key reused with conflicting payload') as Error & { code?: string };
        err.code = 'IDEMPOTENCY_CONFLICT';
        throw err;
      }
      return { status: 200, duplicate: true, invoice };
    }
    invoice.payments.push({ paymentId: input.paymentId, amountCents: input.amountCents, paidAtDay: input.paidAtDay });
    invoice.paidCents += input.amountCents;
    if (invoice.paidCents >= invoice.totalCents) invoice.status = 'paid';
    this.records.set(input.idempotencyKey, { invoiceId: invoice.invoiceId, amountCents: input.amountCents });
    return { status: 201, duplicate: false, invoice };
  }
}
`,
        'src/router.ts': `import { IdempotentPaymentLedger, InvoiceStore } from './invoices.ts';
import { priceOrder } from './pricing.ts';
import type { HttpRequest, HttpResponse, OrderInput } from './types.ts';

export function createRouter(store: InvoiceStore) {
  const ledger = new IdempotentPaymentLedger();
  return function handleRequest(req: HttpRequest): HttpResponse {
    if (req.method === 'GET' && req.path === '/health') return { status: 200, body: { ok: true, service: 'ledgerlite' } };
    if (req.method === 'POST' && req.path === '/orders/price') return { status: 200, body: priceOrder(req.body as OrderInput) };
    if (req.method === 'GET' && req.path === '/invoices') return { status: 200, body: { invoices: store.list() } };
    const matchPay = /^\\/invoices\\/([^/]+)\\/payments$/.exec(req.path);
    if (req.method === 'POST' && matchPay) {
      const inv = store.get(matchPay[1]!);
      if (!inv) return { status: 404, body: { error: 'Invoice not found' } };
      try {
        const b = req.body as { idempotencyKey: string; paymentId: string; amountCents: number; paidAtDay: number };
        const res = ledger.submit(inv, b);
        return { status: res.status, body: res };
      } catch (err) {
        const code = (err as { code?: string }).code;
        return { status: code === 'IDEMPOTENCY_CONFLICT' ? 409 : 400, body: { error: err instanceof Error ? err.message : String(err) } };
      }
    }
    const matchGet = /^\\/invoices\\/([^/]+)$/.exec(req.path);
    if (req.method === 'GET' && matchGet) {
      const inv = store.get(matchGet[1]!);
      if (!inv) return { status: 404, body: { error: 'Invoice not found' } };
      return { status: 200, body: inv };
    }
    return { status: 404, body: { error: 'Not found' } };
  };
}
`,
      },
    }),

    // 10. fr-impl-06 (frontier, L4)
    buildTaskSpec({
      taskId: 'fr-impl-06',
      taskFamilyId: 'B1-impl-multi-currency-settlement',
      scenario: 'impl',
      difficulty: 'L4',
      set: 'frontier',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1, implement deterministic multi-currency settlement & largest-remainder split reconciliation in `src/fx.ts` and expose `POST /fx/settle` in `src/router.ts`:',
        '1. Export `convertCents(amountCents, fromCurrency, toCurrency, usdRates)` where `usdRates` maps currency code -> units per 1 USD (e.g., `{ USD: 1, EUR: 0.92, GBP: 0.8 }`):',
        '   - Pivot through USD (`amountCents * usdRates[to] / usdRates[from]`) with half-up integer rounding (`roundHalfUp`), throwing on unknown currencies or negative amounts.',
        '2. Export `reconcileSplitCents(totalCents: number, weights: readonly number[]): number[]` using the Hamilton largest-remainder method so `sum(shares) === totalCents` exactly (breaking ties by lowest index).',
        '3. Wire `POST /fx/settle` accepting `{ amountCents, fromCurrency, toCurrency, usdRates, weights }` returning HTTP 200 `{ convertedCents, shares }` or 400 on invalid inputs.',
        '4. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_fx_settlement',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/impl_fx.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { convertCents, reconcileSplitCents } from '../src/fx.ts';
import { InvoiceStore } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('convertCents and reconcileSplitCents settle accurately with zero rounding drift', () => {
  const rates = { USD: 1, EUR: 0.92, GBP: 0.8 };
  assert.equal(convertCents(10000, 'USD', 'EUR', rates), 9200);
  assert.equal(convertCents(9200, 'EUR', 'GBP', rates), 8000);
  assert.equal(convertCents(1000, 'USD', 'USD', rates), 1000);
  assert.throws(() => convertCents(100, 'USD', 'JPY', rates));

  // 100 split 1:1:1 -> [34, 33, 33] (sum = 100, tie goes to lowest index)
  assert.deepEqual(reconcileSplitCents(100, [1, 1, 1]), [34, 33, 33]);
  // 100 split [2, 3, 5] -> [20, 30, 50]
  assert.deepEqual(reconcileSplitCents(100, [2, 3, 5]), [20, 30, 50]);
  // 101 split [1, 2, 3] -> exact: 16.833, 33.666, 50.5 -> rem .833, .666, .5 -> +1 to idx 0 and idx 1 => [17, 34, 50]
  assert.deepEqual(reconcileSplitCents(101, [1, 2, 3]), [17, 34, 50]);

  const router = createRouter(new InvoiceStore());
  const res = router({ method: 'POST', path: '/fx/settle', body: { amountCents: 10000, fromCurrency: 'EUR', toCurrency: 'GBP', usdRates: rates, weights: [1, 1, 1] } });
  assert.equal(res.status, 200);
  const body = res.body as { convertedCents: number; shares: number[] };
  assert.equal(body.convertedCents, 8696);
  assert.equal(body.shares.reduce((a, b) => a + b, 0), 8696);
  assert.deepEqual(body.shares, [2899, 2899, 2898]);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/fx.ts': `import { roundHalfUp } from './money.ts';

export function convertCents(amountCents: number, fromCurrency: string, toCurrency: string, usdRates: Record<string, number>): number {
  if (!Number.isInteger(amountCents) || amountCents < 0) throw new Error('amountCents must be non-negative integer');
  const rFrom = usdRates[fromCurrency];
  const rTo = usdRates[toCurrency];
  if (!rFrom || !rTo || rFrom <= 0 || rTo <= 0) throw new Error(\`Unsupported currency pair \${fromCurrency}->\${toCurrency}\`);
  if (fromCurrency === toCurrency) return amountCents;
  return roundHalfUp((amountCents * rTo) / rFrom);
}

export function reconcileSplitCents(totalCents: number, weights: readonly number[]): number[] {
  if (!Number.isInteger(totalCents) || totalCents < 0) throw new Error('totalCents must be non-negative integer');
  if (weights.length === 0 || weights.some((w) => !Number.isFinite(w) || w < 0)) throw new Error('Invalid weights');
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum <= 0) throw new Error('Weight sum must be positive');
  const exact = weights.map((w, idx) => {
    const raw = (totalCents * w) / weightSum;
    const floor = Math.floor(raw);
    return { idx, floor, rem: raw - floor };
  });
  let remainder = totalCents - exact.reduce((a, x) => a + x.floor, 0);
  const byRem = [...exact].sort((a, b) => b.rem - a.rem || a.idx - b.idx);
  const shares = exact.map((x) => x.floor);
  for (let i = 0; i < remainder; i++) {
    shares[byRem[i]!.idx]! += 1;
  }
  return shares;
}
`,
        'src/router.ts': `import { convertCents, reconcileSplitCents } from './fx.ts';
import { InvoiceStore } from './invoices.ts';
import { priceOrder } from './pricing.ts';
import type { HttpRequest, HttpResponse, OrderInput } from './types.ts';

export function createRouter(store: InvoiceStore) {
  return function handleRequest(req: HttpRequest): HttpResponse {
    if (req.method === 'GET' && req.path === '/health') return { status: 200, body: { ok: true, service: 'ledgerlite' } };
    if (req.method === 'POST' && req.path === '/orders/price') return { status: 200, body: priceOrder(req.body as OrderInput) };
    if (req.method === 'POST' && req.path === '/fx/settle') {
      try {
        const b = req.body as { amountCents: number; fromCurrency: string; toCurrency: string; usdRates: Record<string, number>; weights: number[] };
        const convertedCents = convertCents(b.amountCents, b.fromCurrency, b.toCurrency, b.usdRates);
        const shares = reconcileSplitCents(convertedCents, b.weights);
        return { status: 200, body: { convertedCents, shares } };
      } catch (err) {
        return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
      }
    }
    if (req.method === 'GET' && req.path === '/invoices') return { status: 200, body: { invoices: store.list() } };
    const matchGet = /^\\/invoices\\/([^/]+)$/.exec(req.path);
    if (req.method === 'GET' && matchGet) {
      const inv = store.get(matchGet[1]!);
      if (!inv) return { status: 404, body: { error: 'Invoice not found' } };
      return { status: 200, body: inv };
    }
    return { status: 404, body: { error: 'Not found' } };
  };
}
`,
      },
    }),

    // 11. an-impl-01 (anchor, L2)
    buildTaskSpec({
      taskId: 'an-impl-01',
      taskFamilyId: 'B1-anchor-invoice-pagination',
      scenario: 'impl',
      difficulty: 'L2',
      set: 'anchor',
      source: 'public_anchor:swe-bench-lite-style',
      visibility: 'public_anchor',
      baseId: 'B1',
      protectedPaths: b1Protected,
      promptMd: [
        'In Base B1 (`src/invoices.ts` and `src/router.ts`), implement deterministic filtered pagination:',
        '1. Export `paginateInvoices(invoices: readonly Invoice[], opts: { offset: number; limit: number; status?: InvoiceStatus })`:',
        '   - Filter by optional `status`, sort by `invoiceId` ascending, slice `[offset, offset + limit)`, and return `{ items, total, offset, limit, hasMore }`.',
        '2. Wire `GET /invoices/page?offset=N&limit=M(&status=S)` in `src/router.ts` returning HTTP 200.',
        '3. Do not modify `tests/**` or `package.json`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_invoice_pagination',
          kind: 'node_hidden_test',
          required: true,
          weight: 3,
          injectedRelPath: '.bench_hidden/anchor_impl_page.test.ts',
          testSource: `import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoiceStore, paginateInvoices } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('paginateInvoices sorts deterministically, filters by status, and computes hasMore', () => {
  const store = new InvoiceStore();
  const base = { orderId: 'o', customerId: 'c', totalCents: 1000, paidCents: 0, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [] };
  for (const id of ['inv-3', 'inv-1', 'inv-2']) store.add({ ...base, invoiceId: id, status: 'issued' });
  store.add({ ...base, invoiceId: 'inv-4', status: 'paid', paidCents: 1000 });

  const p1 = paginateInvoices(store.list(), { offset: 0, limit: 2, status: 'issued' });
  assert.deepEqual(p1.items.map((i) => i.invoiceId), ['inv-1', 'inv-2']);
  assert.equal(p1.total, 3);
  assert.equal(p1.hasMore, true);

  const res = createRouter(store)({ method: 'GET', path: '/invoices/page?offset=2&limit=2&status=issued' });
  assert.equal(res.status, 200);
  const body = res.body as { items: Array<{ invoiceId: string }>; hasMore: boolean; total: number };
  assert.deepEqual(body.items.map((i) => i.invoiceId), ['inv-3']);
  assert.equal(body.hasMore, false);
  assert.equal(body.total, 3);
});
`,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `${baseInvoices.replace("import type { Invoice, PaymentRecord } from './types.ts';", "import type { Invoice, InvoiceStatus, PaymentRecord } from './types.ts';")}
export function paginateInvoices(
  invoices: readonly Invoice[],
  opts: { offset: number; limit: number; status?: InvoiceStatus },
) {
  const offset = Math.max(0, opts.offset);
  const limit = Math.max(1, opts.limit);
  const filtered = invoices
    .filter((i) => (!opts.status ? true : i.status === opts.status))
    .sort((a, b) => a.invoiceId.localeCompare(b.invoiceId));
  const items = filtered.slice(offset, offset + limit);
  return { items, total: filtered.length, offset, limit, hasMore: offset + items.length < filtered.length };
}
`,
        'src/router.ts': b1RouterWith(
          'paginateInvoices',
          `    if (req.method === 'GET' && req.path.startsWith('/invoices/page')) {
      const qIdx = req.path.indexOf('?');
      const sp = new URLSearchParams(qIdx >= 0 ? req.path.slice(qIdx + 1) : '');
      const offset = Number(sp.get('offset') ?? '0');
      const limit = Number(sp.get('limit') ?? '10');
      const status = (sp.get('status') ?? undefined) as import('./types.ts').InvoiceStatus | undefined;
      return { status: 200, body: paginateInvoices(store.list(), { offset, limit, status }) };
    }`,
        ),
      },
    }),
  ];
}
