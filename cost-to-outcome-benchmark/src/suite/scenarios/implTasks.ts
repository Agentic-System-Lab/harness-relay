/**
 * Scenario 1: `impl` (Base B1 — TypeScript Order & Invoice API)
 * 5 public tasks: 2 smoke, 2 dev, 1 anchor (6 private frontier tasks isolated in harness-relay-pro).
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

    // 2. sm-impl-02 (smoke, L2)
    buildTaskSpec({
      taskId: 'sm-impl-02',
      taskFamilyId: 'B1-impl-customer-filter',
      scenario: 'impl',
      difficulty: 'L2',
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

    // 4. dev-impl-02 (dev, L4)
    buildTaskSpec({
      taskId: 'dev-impl-02',
      taskFamilyId: 'B1-impl-tiered-shipping',
      scenario: 'impl',
      difficulty: 'L4',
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
