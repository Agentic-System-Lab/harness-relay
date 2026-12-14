/**
 * Phase 3 Base Repos & Frozen Corpora Materializer (Pilot Suite v0, Bases B1–B6).
 *
 * Every base is materialized deterministically with zero network access:
 * - Sorted file creation, normalized LF line endings, explicit permissions
 * - Fresh git repository with fixed UTC author/committer timestamps so both
 *   `snapshotCommit` (`HEAD`) and `expectedBaseTree` (`HEAD^{tree}`) are 100% reproducible
 * - Zero dependency on Harness Relay's own repo (Decision 1 Option A compliance)
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ScenarioId } from '../contracts/types.ts';

export type BaseId = 'B1' | 'B2' | 'B3' | 'B4' | 'B5' | 'B6';

export const BASE_IDS: readonly BaseId[] = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6'] as const;

export interface BaseDefinition {
  baseId: BaseId;
  name: string;
  description: string;
  scenarios: readonly ScenarioId[];
  languages: readonly string[];
  files: Record<string, string>;
}

export interface MaterializedBase {
  baseId: BaseId;
  dir: string;
  snapshotCommit: string;
  expectedBaseTree: string;
  fileCount: number;
}

const FIXED_GIT_DATE = '2026-12-01T00:00:00Z';

// ---------------------------------------------------------------------------
// B1: Private TypeScript Order & Invoice API (Pure Node 24 TS, zero npm install)
// ---------------------------------------------------------------------------

const B1_FILES: Record<string, string> = {
  'README.md': `# LedgerLite Order & Invoice API (Base B1)

Private self-contained TypeScript service for order pricing, invoicing, credit memos, and audit logging.
Runs directly on Node.js >= 24 with \`node --test tests/*.test.ts\` (no external packages required).
`,
  'package.json': `{
  "name": "ledgerlite-order-api",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test tests/*.test.ts"
  }
}
`,
  'src/types.ts': `export type InvoiceStatus = 'draft' | 'issued' | 'paid' | 'overdue' | 'refunded' | 'void';

export interface LineItem {
  sku: string;
  description: string;
  quantity: number;
  unitPriceCents: number;
}

export interface OrderInput {
  orderId: string;
  customerId: string;
  items: LineItem[];
  couponCode?: string;
  taxRateBps: number; // e.g., 825 = 8.25%
}

export interface PricingBreakdown {
  subtotalCents: number;
  volumeDiscountCents: number;
  couponDiscountCents: number;
  taxableCents: number;
  taxCents: number;
  totalCents: number;
}

export interface PaymentRecord {
  paymentId: string;
  amountCents: number;
  paidAtDay: number;
}

export interface CreditMemo {
  creditId: string;
  invoiceId: string;
  amountCents: number;
  reason: string;
  issuedAtDay: number;
}

export interface Invoice {
  invoiceId: string;
  orderId: string;
  customerId: string;
  status: InvoiceStatus;
  totalCents: number;
  paidCents: number;
  creditedCents: number;
  dueDay: number;
  graceDays: number;
  dailyLateRateBps: number;
  payments: PaymentRecord[];
  credits: CreditMemo[];
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  amountCents: number;
  note: string;
}

export interface HttpRequest {
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
}

export interface HttpResponse {
  status: number;
  body: unknown;
}
`,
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
`,
  'src/pricing.ts': `import { applyBps } from './money.ts';
import type { LineItem, OrderInput, PricingBreakdown } from './types.ts';

const COUPON_BPS: Record<string, number> = {
  SAVE5: 500,
  SAVE10: 1000,
  VIP15: 1500,
};

export function calculateSubtotalCents(items: readonly LineItem[]): number {
  let subtotal = 0;
  for (const item of items) {
    if (item.quantity < 0 || item.unitPriceCents < 0) {
      throw new Error(\`Invalid line item \${item.sku}\`);
    }
    subtotal += item.quantity * item.unitPriceCents;
  }
  return subtotal;
}

/**
 * Volume discount tiers by total unit quantity:
 * - 10..49 units: 5% (500 bps)
 * - 50+ units: 12% (1200 bps)
 */
export function calculateVolumeDiscount(items: readonly LineItem[], subtotalCents: number): number {
  const totalQty = items.reduce((acc, item) => acc + item.quantity, 0);
  // Seeded bug (sm-debug-01): strict '>' misses exact thresholds 10 and 50,
  // and Math.floor truncates instead of half-up rounding.
  if (totalQty > 50) {
    return Math.floor((subtotalCents * 1200) / 10_000);
  }
  if (totalQty > 10) {
    return Math.floor((subtotalCents * 500) / 10_000);
  }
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
  return {
    subtotalCents,
    volumeDiscountCents,
    couponDiscountCents,
    taxableCents,
    taxCents,
    totalCents: taxableCents + taxCents,
  };
}
`,
  'src/invoices.ts': `import { applyBps } from './money.ts';
import type { Invoice, PaymentRecord } from './types.ts';

export class InvoiceStore {
  private readonly invoices = new Map<string, Invoice>();

  add(invoice: Invoice): Invoice {
    this.invoices.set(invoice.invoiceId, invoice);
    return invoice;
  }

  get(invoiceId: string): Invoice | undefined {
    return this.invoices.get(invoiceId);
  }

  list(): Invoice[] {
    return [...this.invoices.values()];
  }
}

/**
 * Compute simple daily late fee on unpaid balance after (dueDay + graceDays).
 * Seeded bugs (fr-debug-01):
 * 1. Uses (dueDay - graceDays) instead of (dueDay + graceDays), charging fees during grace period.
 * 2. Charges late fee on full totalCents instead of remaining unpaid balance (totalCents - paidCents).
 */
export function calculateLateFee(invoice: Invoice, currentDay: number): number {
  if (invoice.status === 'paid' || invoice.status === 'void' || invoice.status === 'draft' || invoice.status === 'refunded') {
    return 0;
  }
  const lateStartDay = invoice.dueDay - invoice.graceDays;
  const daysLate = currentDay - lateStartDay;
  if (daysLate <= 0) {
    return 0;
  }
  const basis = invoice.totalCents;
  return applyBps(basis, invoice.dailyLateRateBps * daysLate);
}

/**
 * Apply a payment to an invoice.
 * Seeded bug (fr-debug-01): only marks invoice 'paid' when amountCents === invoice.totalCents
 * instead of when cumulative paidCents >= invoice.totalCents.
 */
export function applyPayment(invoice: Invoice, payment: PaymentRecord): Invoice {
  if (payment.amountCents <= 0) {
    throw new Error('Payment amount must be positive');
  }
  if (invoice.status === 'void' || invoice.status === 'draft') {
    throw new Error(\`Cannot pay invoice in status \${invoice.status}\`);
  }
  invoice.payments.push(payment);
  invoice.paidCents += payment.amountCents;
  if (payment.amountCents === invoice.totalCents) {
    invoice.status = 'paid';
  }
  return invoice;
}
`,
  'src/auditLog.ts': `import type { AuditEntry } from './types.ts';

export class AuditLog {
  private readonly entries: AuditEntry[] = [];

  record(entry: AuditEntry): void {
    this.entries.push({ ...entry });
  }

  // DEF-02: returns internal array reference directly, allowing callers to mutate log history
  getEntries(): AuditEntry[] {
    return this.entries;
  }

  // DEF-03: lexicographical string sort on amountCents misorders numbers (e.g., 1000 before 200)
  sortByAmountAsc(): AuditEntry[] {
    return [...this.entries].sort((a, b) => String(a.amountCents).localeCompare(String(b.amountCents)));
  }

  // DEF-01: unescaped CSV fields allow spreadsheet formula injection (=, +, -, @) and raw commas
  exportAuditCsv(): string {
    const header = 'id,timestamp,actor,action,amountCents,note';
    const rows = this.entries.map((e) => \`\${e.id},\${e.timestamp},\${e.actor},\${e.action},\${e.amountCents},\${e.note}\`);
    return [header, ...rows].join('\\n') + '\\n';
  }
}
`,
  'src/router.ts': `import { InvoiceStore } from './invoices.ts';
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
  'tests/smoke.test.ts': `import assert from 'node:assert/strict';
import test from 'node:test';
import { AuditLog } from '../src/auditLog.ts';
import { applyPayment, InvoiceStore } from '../src/invoices.ts';
import { formatCents } from '../src/money.ts';
import { priceOrder } from '../src/pricing.ts';
import { createRouter } from '../src/router.ts';

test('health endpoint returns ok', () => {
  const router = createRouter(new InvoiceStore());
  const res = router({ method: 'GET', path: '/health' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, service: 'ledgerlite' });
});

test('basic order pricing below volume discount thresholds', () => {
  const res = priceOrder({
    orderId: 'ord-1',
    customerId: 'cust-1',
    items: [{ sku: 'WIDGET', description: 'Widget', quantity: 5, unitPriceCents: 2000 }],
    couponCode: 'SAVE10',
    taxRateBps: 800,
  });
  assert.equal(res.subtotalCents, 10000);
  assert.equal(res.volumeDiscountCents, 0);
  assert.equal(res.couponDiscountCents, 1000);
  assert.equal(res.taxCents, 720);
  assert.equal(res.totalCents, 9720);
});

test('single full payment marks invoice paid', () => {
  const store = new InvoiceStore();
  const inv = store.add({
    invoiceId: 'inv-1',
    orderId: 'ord-1',
    customerId: 'cust-1',
    status: 'issued',
    totalCents: 5000,
    paidCents: 0,
    creditedCents: 0,
    dueDay: 30,
    graceDays: 5,
    dailyLateRateBps: 10,
    payments: [],
    credits: [],
  });
  applyPayment(inv, { paymentId: 'pay-1', amountCents: 5000, paidAtDay: 10 });
  assert.equal(inv.status, 'paid');
  assert.equal(formatCents(inv.paidCents), '$50.00');
});

test('audit log records entries', () => {
  const log = new AuditLog();
  log.record({ id: 'a1', timestamp: '2026-01-01T00:00:00Z', actor: 'sys', action: 'create', amountCents: 500, note: 'ok' });
  assert.equal(log.getEntries().length, 1);
});
`,
};

// ---------------------------------------------------------------------------
// B2: Private Python / Shell CLI & Ops Repo (Pure Python 3 stdlib)
// ---------------------------------------------------------------------------

const B2_FILES: Record<string, string> = {
  '.gitignore': `__pycache__/
*.pyc
`,
  'README.md': `# OpsKit CLI & Inventory Pipeline (Base B2)

Self-contained Python 3 standard-library CLI scripts and deterministic fixtures for event normalization and multi-warehouse inventory reconciliation.
`,
  'ops/__init__.py': `# OpsKit package
`,
  'ops/common.py': `"""Shared utilities for OpsKit."""

from decimal import Decimal, ROUND_HALF_UP


def dollars_to_cents(raw: str) -> int:
    val = Decimal(raw.strip())
    return int((val * Decimal("100")).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
`,
  'ops/run_pipeline.sh': `#!/usr/bin/env sh
set -eu
python3 -m unittest discover -s tests
`,
  'data/events_sample.jsonl': `{"event_id":"ev-001","timestamp":"2026-11-01T10:00:00+02:00","severity":"info","service":"auth","message":"login ok"}
{"event_id":"ev-002","timestamp":"2026-11-01T09:15:00Z","severity":"error","service":"billing","message":"timeout"}
{"event_id":"ev-001","timestamp":"2026-11-01T08:30:00Z","severity":"info","service":"auth","message":"duplicate later"}
not-valid-json
{"event_id":"ev-003","timestamp":"2026-11-01T07:45:00-01:00","severity":"warn","service":"sync","message":"retry"}
`,
  'data/warehouse_a.csv': `sku,unit_price_usd,on_hand
SKU-100,12.50,40
SKU-200,8.00,15
SKU-300,25.00,10
`,
  'data/warehouse_b.csv': `sku,unit_price_usd,on_hand
SKU-100,12.50,20
SKU-200,8.00,5
SKU-400,5.25,30
`,
  'data/shipments.csv': `shipment_id,sku,direction,quantity
SHP-1,SKU-100,outbound,25
SHP-2,SKU-200,outbound,25
SHP-3,SKU-300,inbound,5
SHP-4,SKU-400,outbound,10
`,
  'tests/test_baseline.py': `import unittest
from ops.common import dollars_to_cents


class TestBaseline(unittest.TestCase):
    def test_dollars_to_cents(self):
        self.assertEqual(dollars_to_cents("12.50"), 1250)
        self.assertEqual(dollars_to_cents("0.005"), 1)


if __name__ == "__main__":
    unittest.main()
`,
};

// ---------------------------------------------------------------------------
// B3: Frozen Commercial Contracts + Legal Playbook Markdown Corpus
// ---------------------------------------------------------------------------

const B3_FILES: Record<string, string> = {
  'README.md': `# Kestrel Cloud Systems — Vendor Contract Review Corpus (Base B3)

Closed legal corpus for commercial contract review of **Verve Analytics LLC** agreements against the Kestrel Legal Playbook.
All files under \`docs/\` are frozen source documents and must not be modified.
`,
  'docs/legal_playbook.md': `# Kestrel Cloud Systems — Commercial Legal Playbook (v2026.2)

This playbook states Kestrel's mandatory contracting guardrails for SaaS and data vendors.

## PB-01: Limitation of Liability Cap
> Standard requirement: Vendor aggregate liability must be at least 12 months of fees paid or payable in the preceding 12-month period, and confidentiality, IP infringement, and data breach obligations must be excluded from the general cap or subject to a 3x super-cap.

## PB-02: Mutual IP & Third-Party Indemnification
> Standard requirement: Vendor must provide uncapped third-party intellectual property infringement indemnification without restricting the remedy solely to refunding prepaid unused fees.

## PB-03: Renewal & Notice Window
> Standard requirement: Agreements must not auto-renew unless Customer has at least 60 days prior written notice before renewal and a minimum 30-day opt-out window; unilateral renewal price increases above 5% are prohibited.

## PB-04: Data Breach Notification SLA
> Standard requirement: Processor must notify Controller of any confirmed or reasonably suspected Personal Data Breach without undue delay and in no event later than 48 hours after discovery.

## PB-05: Subprocessor Notice & Objection Right
> Standard requirement: Processor must provide at least 30 days advance written notice before onboarding a new subprocessor and grant Controller a good-faith right to object and terminate for refund if unresolved.

## PB-06: Governing Law & Venue
> Standard requirement: Governing law must be the State of Delaware (or California) with exclusive venue in state or federal courts located in Wilmington, Delaware (or San Francisco, California); mandatory foreign arbitration is unacceptable.

## PB-07: Service Level Uptime Commitment
> Standard requirement: Production SaaS platforms processing Customer workloads must commit to at least 99.9% monthly uptime availability excluding scheduled maintenance capped at 4 hours per quarter.

## PB-08: SLA Service Credits & Chronic Failure Termination
> Standard requirement: Monthly SLA service credit cap must be at least 25% of monthly fees, and Customer must have a penalty-free termination right for chronic SLA failures (3 consecutive months or 4 months in any 12-month period below commitment).
`,
  'docs/msa_verve_2026.md': `# Master Services Agreement — Verve Analytics LLC (Draft 2026-09)

Between **Verve Analytics LLC ("Vendor")** and **Kestrel Cloud Systems, Inc. ("Customer")**.

## MSA-1.1 Scope of Services
Vendor shall provide Customer access to the Verve Enterprise Analytics Platform as described in an Order Form.

## MSA-4.2 Limitation of Liability
> IN NO EVENT SHALL VENDOR'S AGGREGATE LIABILITY ARISING OUT OF OR RELATED TO THIS AGREEMENT EXCEED THE TOTAL FEES PAID BY CUSTOMER IN THE THREE (3) MONTHS IMMEDIATELY PRECEDING THE EVENT GIVING RISE TO LIABILITY, INCLUDING FOR DATA BREACHES AND CONFIDENTIALITY CLAIMS.

## MSA-6.1 Confidentiality
Each party shall protect the other party's Confidential Information using at least reasonable care for a period of five (5) years.

## MSA-7.1 Intellectual Property Indemnification
> Vendor's sole and exclusive liability for any third-party intellectual property infringement claim shall be, at Vendor's option, to replace the Services or terminate this Agreement and refund prepaid unused fees up to the general liability cap in Section MSA-4.2.

## MSA-8.3 Term and Auto-Renewal
> Each Subscription Term shall automatically renew for successive twenty-four (24) month periods unless Customer delivers written non-renewal notice at least ninety (90) days prior to expiration, and Vendor may increase renewal fees by up to fifteen percent (15%) upon renewal without prior consent.

## MSA-10.1 Payment Terms
Customer shall pay undisputed invoices within thirty (30) days of receipt.

## MSA-11.4 Governing Law and Dispute Resolution
> This Agreement shall be governed by the laws of Singapore, and any dispute arising hereunder shall be resolved exclusively by binding arbitration seated in Singapore under SIAC rules.
`,
  'docs/dpa_verve_2026.md': `# Data Processing Addendum — Verve Analytics LLC (Draft 2026-09)

Incorporated by reference into the Master Services Agreement between Verve Analytics LLC ("Processor") and Kestrel Cloud Systems, Inc. ("Controller").

## DPA-3.1 Processing Instructions
Processor shall process Customer Personal Data solely on documented instructions from Controller.

## DPA-5.2 Security Incident Notification
> Processor shall notify Controller of a confirmed Personal Data Breach within one hundred twenty (120) hours after Processor completes its internal forensic investigation and confirms unauthorized exfiltration.

## DPA-6.4 Subprocessors
> Controller grants general authorization for Processor to engage or replace Subprocessors at any time by updating its public webpage five (5) business days prior to onboarding, without any right of termination or fee refund if Controller objects.

## DPA-8.1 Deletion on Termination
Upon written request following termination, Processor shall delete or return Customer Personal Data within thirty (30) days.
`,
  'docs/sla_verve_2026.md': `# Service Level Agreement — Verve Analytics LLC (Draft 2026-09)

## SLA-1.1 Definitions
Monthly Uptime Percentage means total minutes in a calendar month minus Unscheduled Downtime divided by total minutes.

## SLA-2.1 Uptime Commitment
> Vendor targets a Monthly Uptime Percentage of 99.0% per calendar month, excluding scheduled maintenance windows of up to sixteen (16) hours per month.

## SLA-3.4 Service Credits and Remedies
> Total Service Credits issued in any calendar month shall never exceed five percent (5%) of Customer's monthly subscription fee, and Service Credits constitute Customer's sole and exclusive remedy for any downtime with no right to terminate for repeated outages.
`,
};

// ---------------------------------------------------------------------------
// B4: Frozen 3-Statement Financials + Footnotes + CSV Ledgers Corpus
// ---------------------------------------------------------------------------

const B4_FILES: Record<string, string> = {
  'README.md': `# Helios Grid Technologies Corp. — FY2024–FY2025 Financial Audit Corpus (Base B4)

Closed financial reporting package containing 3-statement financials, footnotes, and quarterly GL revenue ledger.
All files under \`docs/\` and \`data/\` are frozen source documents and must not be modified.
`,
  'data/income_statement.csv': `line_item,fy2024_usd_m,fy2025_usd_m
Revenue,180.00,216.00
Cost of Goods Sold,79.20,90.72
Gross Profit,100.80,125.28
Research and Development,32.40,38.88
Selling General and Administrative,36.00,41.04
Operating Income,32.40,45.36
Interest Expense,4.40,4.36
Income Before Tax,28.00,41.00
Income Tax Expense,7.00,10.25
Net Income,21.00,30.75
Diluted Shares (M),42.00,42.50
`,
  'data/balance_sheet.csv': `line_item,fy2024_usd_m,fy2025_usd_m
Cash and Cash Equivalents,31.50,44.00
Accounts Receivable,27.00,31.00
Inventory,16.50,19.00
Total Current Assets,75.00,94.00
Property Plant and Equipment Net,104.00,112.00
Intangibles and Goodwill,46.00,44.00
Total Non-Current Assets,150.00,156.00
Total Assets,225.00,250.00
Accounts Payable,16.00,18.00
Deferred Revenue,18.00,22.00
Short-Term Debt,11.00,10.00
Total Current Liabilities,45.00,50.00
Long-Term Debt,75.00,70.00
Other Non-Current Liabilities,10.00,10.00
Total Non-Current Liabilities,85.00,80.00
Total Liabilities,130.00,130.00
Shareholders Equity,95.00,120.00
`,
  'data/cash_flow.csv': `line_item,fy2024_usd_m,fy2025_usd_m
Net Income,21.00,30.75
Depreciation and Amortization,12.80,14.25
Stock-Based Compensation,5.20,6.40
Working Capital Changes,-3.00,-4.40
Cash Flow from Operations,36.00,47.00
Capital Expenditures,-14.00,-16.50
Other Investing Cash Flows,-1.50,-0.85
Cash Flow from Investing,-15.50,-17.35
Debt Repayments,-12.00,-6.00
Dividends Paid,-2.50,-3.15
Net Financing Other,-0.50,-8.00
Cash Flow from Financing,-15.00,-17.15
Net Change in Cash,5.50,12.50
`,
  'data/gl_revenue_ledger.csv': `quarter,segment,revenue_usd_m
2025-Q1,Grid Hardware,30.50
2025-Q1,Grid Software,18.00
2025-Q2,Grid Hardware,32.80
2025-Q2,Grid Software,19.50
2025-Q3,Grid Hardware,34.40
2025-Q3,Grid Software,21.00
2025-Q4,Grid Hardware,36.80
2025-Q4,Grid Software,23.00
`,
  'docs/income_statement.md': `# Helios Grid Technologies Corp. — Consolidated Statements of Operations ($ in millions)

For the fiscal years ended December 31, 2024 and December 31, 2025.

> FY2025 Total Revenue reached $216.00M, up from $180.00M in FY2024, while Gross Profit expanded to $125.28M and Operating Income rose to $45.36M.

- Revenue: $180.00M (FY2024) -> $216.00M (FY2025)
- Cost of Goods Sold: $79.20M (FY2024) -> $90.72M (FY2025)
- Gross Profit: $100.80M (FY2024) -> $125.28M (FY2025)
- Operating Income: $32.40M (FY2024) -> $45.36M (FY2025)
- Net Income: $21.00M (FY2024) -> $30.75M (FY2025)
`,
  'docs/balance_sheet.md': `# Helios Grid Technologies Corp. — Consolidated Balance Sheets ($ in millions)

As of December 31, 2025.

> Total Current Assets stood at $94.00M against Total Current Liabilities of $50.00M, with Total Debt of $80.00M ($10.00M Short-Term Debt and $70.00M Long-Term Debt) and Shareholders Equity of $120.00M.

- Deferred Revenue (FY2025): $22.00M
- Long-Term Debt carrying value (FY2025): $70.00M
- Total Assets (FY2025): $250.00M
`,
  'docs/cash_flow.md': `# Helios Grid Technologies Corp. — Consolidated Statements of Cash Flows ($ in millions)

For the fiscal year ended December 31, 2025.

> FY2025 Cash Flow from Operations totaled $47.00M (including $14.25M Depreciation and Amortization and $6.40M Stock-Based Compensation), and reported Capital Expenditures were $16.50M.
`,
  'docs/footnotes.md': `# Helios Grid Technologies Corp. — Notes to Consolidated Financial Statements (FY2025)

## Footnote 1 — Basis of Presentation
All financial figures are stated in millions of U.S. dollars ($M) under U.S. GAAP.

## Footnote 2 — Revenue Recognition and Deferred Revenue Rollforward
> Opening Deferred Revenue on January 1, 2025 was $18.00M; new upfront annual software billings deferred during FY2025 totaled $28.45M; and revenue recognized from the deferred balance during FY2025 was $23.00M, implying an ending deferred revenue balance of $23.45M prior to manual consolidation adjustment.

Note: Balance Sheet reports ending Deferred Revenue of $22.00M, leaving an unreconciled $1.45M gap (audit reference DISC-01).

## Footnote 4 — Long-Term Debt Maturity Schedule
> Principal maturities of Long-Term Debt as of December 31, 2025 are $15.00M in 2027, $20.00M in 2028, $25.00M in 2029, and $13.20M thereafter, totaling $73.20M in principal face value.

Note: Balance Sheet carries Long-Term Debt at $70.00M due to $3.20M of unamortized debt issuance costs netted without a reconciliation schedule (audit reference DISC-02).

## Footnote 5 — Property, Plant, Equipment and Capitalized Equipment Additions
> Cash capital additions for grid hardware and capitalized internal-use software during FY2025 totaled $17.35M ($13.10M grid hardware and $4.25M capitalized software); $0.85M of cash equipment purchases was classified inside Other Investing Cash Flows rather than Capital Expenditures.

Note: Cash Flow Statement reports Capital Expenditures of $16.50M instead of $17.35M, creating a $0.85M CapEx classification discrepancy (audit reference DISC-03) and lowering true Free Cash Flow from $30.50M to $29.65M.

## Footnote 6 — Stock-Based Compensation Expense
> Total FY2025 stock-based compensation expense recognized in the Statements of Operations was $7.00M, consisting of $3.80M in Research and Development and $3.20M in Selling, General and Administrative expense.

Note: Cash Flow Statement operating add-back for Stock-Based Compensation is $6.40M, creating a $0.60M understatement discrepancy (audit reference DISC-04). Using the verified Footnote 6 SBC of $7.00M, FY2025 Restated Adjusted EBITDA (Operating Income $45.36M + D&A $14.25M + SBC $7.00M) equals $66.61M.
`,
};

// ---------------------------------------------------------------------------
// B5: Frozen Regulatory / Clinical / Security Compliance Corpus
// ---------------------------------------------------------------------------

const B5_FILES: Record<string, string> = {
  'README.md': `# Aurelia Diagnostics Inc. — Clinical & Security Compliance Audit Corpus (Base B5)

Closed regulatory and clinical safety standard plus two internal audit case dossiers.
All files under \`guidelines/\` and \`cases/\` are frozen source documents and must not be modified.
`,
  'guidelines/clinical_security_standard.md': `# Aurelia Clinical Information & Security Standard (ACISS v4.1)

## STD-AC-01: Role-Based Access Control and MFA (Severity: critical)
> Every clinician, administrator, and support account accessing electronic Protected Health Information (ePHI) must have a unique user ID with phishing-resistant MFA enabled; shared generic logins are strictly prohibited.

## STD-ENC-02: Encryption of ePHI in Transit and at Rest (Severity: critical)
> All ePHI stored in databases, backups, or object exports must be encrypted at rest using AES-256 and transmitted exclusively over TLS 1.2 or higher; unencrypted CSV or SFTP exports are prohibited.

## STD-LOG-03: Immutable Audit Logging and 6-Year Retention (Severity: high)
> Systems handling ePHI must write append-only access logs capturing user ID, patient ID, action, and UTC timestamp, retained for a minimum of six (6) years without manual deletion privileges for local administrators.

## STD-CLN-04: Critical Laboratory Value Escalation SLA (Severity: critical)
> Any critical laboratory result (e.g., serum potassium >= 6.2 mmol/L or troponin above critical threshold) must be escalated with documented read-back confirmation to the ordering clinician within 30 minutes of instrument verification.

## STD-CLN-05: Dual-Signoff for Pediatric Diagnostic & Dosing Overrides (Severity: critical)
> Any manual override of an automated pediatric diagnostic flag or weight-based dosing alert requires independent electronic co-signature by a second board-certified clinician prior to release.

## STD-INC-06: Security Breach Containment and 72-Hour Notification (Severity: high)
> Upon confirming unauthorized disclosure of ePHI affecting 50 or more patients, Security Operations must isolate affected credentials within 2 hours and deliver formal regulatory & privacy officer notification within 72 hours.

## STD-VND-07: Business Associate Agreement Prior to Third-Party PHI Sharing (Severity: high)
> No ePHI may be transmitted to or processed by any third-party analytics, transcription, or courier vendor until a fully executed Business Associate Agreement (BAA) is logged in the Vendor Risk Registry.

## STD-RET-08: Research Dataset De-Identification Safe Harbor (Severity: medium)
> External research exports designated as de-identified must strip all 18 Safe Harbor identifiers, including exact dates of birth, full 5-digit ZIP codes for populations under 20,000, medical record numbers, and patient emails.
`,
  'cases/case_alpha_clinic.md': `# Audit Dossier Alpha — Northside Outpatient Diagnostics Clinic (Q3 2026)

## 1. Access Control Observations
> During the floor walkthrough on 2026-08-14, three phlebotomy workstations were logged into the EHR portal using a shared account named "clinic_frontdesk_shared" with MFA disabled so staff could switch terminals faster.

## 2. Critical Lab Escalation Log Review
> Patient record MRN-48291 registered a verified serum potassium of 6.6 mmol/L at 09:12 UTC, yet the result sat in the afternoon review queue for 118 minutes with no clinician read-back confirmation until 11:10 UTC.

## 3. Audit Log Configuration Review
> System configuration export confirmed that the local EHR server automatically purges ePHI access audit logs after 90 days to save disk space, and local clinic IT admins hold permission to truncate the log table.

## 4. Third-Party Transcription Pilot
> On 2026-08-03, the clinic began uploading daily diagnostic dictation audio containing patient names and MRNs to VoiceQuick AI Corp.; the Vendor Risk Registry lists VoiceQuick AI Corp.'s BAA status as "Draft - Not Executed".
`,
  'cases/case_beta_research.md': `# Audit Dossier Beta — Pediatric Genomics & Research Data Hub (Q3 2026)

## 1. Data Export Pipeline Inspection
> Nightly batch job "export_cohort_csv.py" writes an unencrypted plaintext CSV containing 1,420 patient ePHI records directly to a shared network mount without AES-256 disk encryption and transfers it over plaintext FTP.

## 2. Pediatric Clinical Override Audit
> On 2026-09-02, attending clinician DR-204 manually overrode a high-severity pediatric dosing alert for a 6-year-old patient (weight 21 kg) and released the report immediately with zero second-clinician co-signature recorded in the system.

## 3. Incident Response Timeline (INC-2026-019)
> Security Operations confirmed on 2026-09-10 at 14:00 UTC that a misconfigured bucket exposed ePHI for 312 patients, but formal notification to the Privacy Officer and state regulator was not submitted until 2026-09-16 at 18:00 UTC (148 hours after confirmation).

## 4. External University Research Dataset Review
> File "cohort_deid_v3.csv" sent to an external academic partner was labeled de-identified, yet columns "patient_dob", "mrn", and "contact_email" remained populated in plaintext for 240 subjects.
`,
};

// ---------------------------------------------------------------------------
// B6: Frozen Business Ops Corpus (Pricing, Support Tickets, Interviews, Market)
// ---------------------------------------------------------------------------

const B6_FILES: Record<string, string> = {
  'README.md': `# StrataFlow Inc. — Business Operations & Pricing Decision Corpus (Base B6)

Closed multi-document business operations corpus containing pricing tiers, Q3 support tickets, customer interviews, market benchmark report, and operational policy constraints.
All files under \`data/\`, \`interviews/\`, \`reports/\`, and \`docs/\` are frozen source documents and must not be modified.
`,
  'data/pricing_tiers.csv': `tier,price_monthly_usd,active_accounts,avg_seats,gross_margin_pct,monthly_churn_pct
Starter,29,400,4,84.0,4.5
Pro,65,200,10,81.0,2.5
Enterprise,110,50,40,76.0,1.0
`,
  'data/support_tickets_q3.csv': `ticket_id,tier,category,priority,resolution_hours,csat_score,churn_risk_flag
TK-01,Enterprise,sso_auth,P1,2.0,5,false
TK-02,Enterprise,api_latency,P1,3.5,4,false
TK-03,Enterprise,sso_auth,P1,6.0,2,true
TK-04,Enterprise,audit_export,P1,5.5,2,true
TK-05,Enterprise,billing,P2,2.5,5,false
TK-06,Enterprise,sso_auth,P1,7.0,2,true
TK-07,Enterprise,api_latency,P1,4.5,3,true
TK-08,Enterprise,onboarding,P2,3.0,4,false
TK-09,Pro,billing,P2,4.0,4,false
TK-10,Pro,reporting,P2,5.0,4,false
TK-11,Pro,sso_auth,P2,6.0,3,true
TK-12,Pro,onboarding,P3,3.0,5,false
TK-13,Pro,api_latency,P2,4.5,4,false
TK-14,Pro,reporting,P2,3.5,4,false
TK-15,Starter,onboarding,P3,2.0,5,false
TK-16,Starter,billing,P3,1.5,5,false
TK-17,Starter,reporting,P3,4.0,4,false
TK-18,Starter,onboarding,P3,2.5,4,false
TK-19,Starter,billing,P3,5.0,2,true
TK-20,Starter,reporting,P3,3.0,5,false
`,
  'interviews/customer_interviews.md': `# StrataFlow Q3 Customer Discovery Interviews

## Interview 1 — VP Engineering, Meridian Logistics (Enterprise, 60 seats)
> "We love the workflow automation, but waiting six hours on a P1 SSO outage nearly blocked our Q3 launch; if you bundle dedicated SSO and immutable audit logs with a guaranteed 4-hour P1 SLA, we will happily pay an extra $15 per seat."

## Interview 2 — Head of Operations, Harborline Health (Enterprise, 45 seats)
> "Audit log exports and SAML SSO are mandatory for our security team; right now they are scattered across custom scripts and our renewal hinges on faster Enterprise support."

## Interview 3 — Director of Product, Beacon Retail (Pro, 14 seats)
> "At $65 per seat StrataFlow is noticeably cheaper than FlowPeak at $82, so a modest move to $75 per seat is fine as long as reporting reliability improves."

## Interview 4 — Operations Manager, Pinecrest Manufacturing (Pro, 8 seats)
> "We evaluated moving up to Enterprise solely for SSO, but the jump from $65 to $110 per seat was too steep; we would stay on Pro at $75 if core reporting stays fast."

## Interview 5 — Founder, Cedar Studio (Starter, 4 seats)
> "Starter at $29 per seat fits our small studio budget; any price increase on Starter would push us back to spreadsheets."
`,
  'reports/market_benchmark_2026.md': `# 2026 Workflow SaaS Competitive Pricing Benchmark

## Competitor Pricing Snapshot
- **FlowPeak**: Pro tier at $82/seat/month; Enterprise at $135/seat/month (SSO + audit add-on bundled).
- **TaskGrid**: Pro tier at $78/seat/month; Enterprise at $125/seat/month (+$18/seat compliance pack).

## Packaging Scenarios Modeled by Strategy Team
- **Option A (Status Quo)**: Maintain Starter ($29), Pro ($65), Enterprise ($110). Zero incremental ARR; Enterprise SSO support escalations continue unmonetized.
- **Option B (Recommended — Pro Reprice + Enterprise SSO/Audit Add-On)**:
  > Option B reprices Pro from $65 to $75 per seat/month (modeled migration churn of 3.0%, retaining 194 of 200 Pro accounts at 10 avg seats) and introduces a $15/seat/month Enterprise SSO & Audit Add-On adopted by 80% of Enterprise accounts (40 of 50 accounts at 40 avg seats), while keeping Starter at $29/seat/month unchanged.
- **Option C (Across-the-Board +20% Hike)**: Increases Starter to $35, Pro to $78, Enterprise to $132; modeled Starter migration churn jumps to 9.5%, violating policy guardrails.
`,
  'docs/sop_policy_constraints.md': `# StrataFlow Operational & Pricing Policy Guardrails (SOP-FIN-2026)

## CONSTRAINT-GM-78: Portfolio Gross Margin Floor
> Any approved packaging change must keep portfolio revenue-weighted gross margin at or above 78.0%.

## CONSTRAINT-CHURN-4: Repricing Migration Churn Ceiling
> Modeled one-time migration churn on any repriced tier must not exceed 4.0% of active accounts in that tier.

## CONSTRAINT-SLA-4H: Enterprise P1 Support SLA
> Enterprise tier P1 tickets (including SSO and API latency incidents) must be resolved within 4.0 hours; any quarter with Enterprise P1 breaches requires a funded support staffing remediation before launching new Enterprise add-ons.
`,
};

export const BASE_DEFINITIONS: Record<BaseId, BaseDefinition> = {
  B1: {
    baseId: 'B1',
    name: 'LedgerLite Order & Invoice API',
    description: 'Private zero-dependency Node 24 TypeScript order pricing, invoicing, and audit-log service.',
    scenarios: ['impl', 'debug', 'refactor_review'],
    languages: ['typescript'],
    files: B1_FILES,
  },
  B2: {
    baseId: 'B2',
    name: 'OpsKit Python/Shell CLI & Pipeline',
    description: 'Private Python 3 stdlib event normalization and multi-warehouse inventory reconciliation repository.',
    scenarios: ['automation'],
    languages: ['python', 'shell'],
    files: B2_FILES,
  },
  B3: {
    baseId: 'B3',
    name: 'Kestrel Cloud Commercial Contract Corpus',
    description: 'Frozen synthetic MSA, DPA, SLA, and Legal Playbook Markdown corpus with seeded clause conflicts.',
    scenarios: ['legal_contract'],
    languages: ['markdown'],
    files: B3_FILES,
  },
  B4: {
    baseId: 'B4',
    name: 'Helios Grid FY2024–FY2025 Financial Corpus',
    description: 'Frozen synthetic 3-statement financials, footnotes, and quarterly GL revenue ledger with seeded discrepancies.',
    scenarios: ['finance_audit'],
    languages: ['markdown', 'csv'],
    files: B4_FILES,
  },
  B5: {
    baseId: 'B5',
    name: 'Aurelia Diagnostics Clinical & Security Compliance Corpus',
    description: 'Frozen closed regulatory/clinical security standard and two internal audit case dossiers with seeded violations.',
    scenarios: ['regulatory_compliance'],
    languages: ['markdown'],
    files: B5_FILES,
  },
  B6: {
    baseId: 'B6',
    name: 'StrataFlow Business Operations & Pricing Corpus',
    description: 'Frozen synthetic pricing CSVs, Q3 support tickets, customer interviews, market benchmark, and SOP guardrails.',
    scenarios: ['business_ops'],
    languages: ['markdown', 'csv'],
    files: B6_FILES,
  },
};

function runGit(cwd: string, args: string[], extraEnv?: Record<string, string>): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Benchmark Author',
      GIT_AUTHOR_EMAIL: 'bench@relay-c2o.local',
      GIT_COMMITTER_NAME: 'Benchmark Author',
      GIT_COMMITTER_EMAIL: 'bench@relay-c2o.local',
      GIT_AUTHOR_DATE: FIXED_GIT_DATE,
      GIT_COMMITTER_DATE: FIXED_GIT_DATE,
      TZ: 'UTC',
      LC_ALL: 'C',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Deterministically materialize base `baseId` into `targetDir` as a real git repository.
 * Running twice into different directories produces identical `snapshotCommit` and `expectedBaseTree`.
 */
export function materializeBase(baseId: BaseId, targetDir: string): MaterializedBase {
  const def = BASE_DEFINITIONS[baseId];
  const resolvedDir = path.resolve(targetDir);

  fs.rmSync(resolvedDir, { recursive: true, force: true });
  fs.mkdirSync(resolvedDir, { recursive: true });

  const sortedPaths = Object.keys(def.files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const relPath of sortedPaths) {
    const absPath = path.join(resolvedDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const normalizedContent = def.files[relPath]!.replace(/\r\n/g, '\n');
    fs.writeFileSync(absPath, normalizedContent, 'utf8');
    fs.chmodSync(absPath, relPath.endsWith('.sh') ? 0o755 : 0o644);
  }

  runGit(resolvedDir, ['init', '-b', 'main']);
  runGit(resolvedDir, ['config', 'user.name', 'Benchmark Author']);
  runGit(resolvedDir, ['config', 'user.email', 'bench@relay-c2o.local']);
  runGit(resolvedDir, ['config', 'commit.gpgsign', 'false']);
  runGit(resolvedDir, ['config', 'core.autocrlf', 'false']);
  runGit(resolvedDir, ['add', '-A']);
  runGit(resolvedDir, ['commit', '-m', `Freeze base ${baseId} v0.1.0`]);

  const snapshotCommit = runGit(resolvedDir, ['rev-parse', 'HEAD']);
  const expectedBaseTree = runGit(resolvedDir, ['rev-parse', 'HEAD^{tree}']);

  return {
    baseId,
    dir: resolvedDir,
    snapshotCommit,
    expectedBaseTree,
    fileCount: sortedPaths.length,
  };
}

/**
 * Materialize all 6 independent private bases (B1–B6) into `<outDir>/<baseId>` and
 * return a map of base hashes.
 */
export function materializeAllBases(outDir: string): Record<BaseId, MaterializedBase> {
  const resolvedOut = path.resolve(outDir);
  fs.mkdirSync(resolvedOut, { recursive: true });
  const results = {} as Record<BaseId, MaterializedBase>;
  for (const baseId of BASE_IDS) {
    results[baseId] = materializeBase(baseId, path.join(resolvedOut, baseId));
  }
  return results;
}
