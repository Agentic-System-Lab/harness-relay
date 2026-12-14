/**
 * Phase 3 Real Pilot Suite v0 Tasks & Reference Solutions (`src/suite/tasks.ts`).
 *
 * Concrete, runnable tasks spanning ALL 8 scenarios (50% software engineering / 50% zero-code
 * professional domains):
 * - 1 `smoke` + 1 `frontier` task per scenario = 16 concrete tasks
 * - Distinct `task_family_id` per task
 * - Real prompts referencing only files inside materialized bases B1–B6
 * - Real `protected_paths` preventing test or frozen-corpus tampering
 * - Real deterministic check specs (`RealGraderCheckSpec[]`) enforcing Spec §3.3 #7
 * - Real reference solutions (file overlays) verified 3/3 by `src/suite/admission.ts`
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Object } from '../contracts/hashing.ts';
import {
  DEFAULT_WALL_CLOCK_MIN,
  type Difficulty,
  type RubricCriterionSpec,
  type ScenarioId,
  type TaskDefinition,
  type TaskSet,
} from '../contracts/types.ts';
import { BASE_DEFINITIONS, materializeBase, type BaseId } from './bases.ts';
import type { RealGraderCheckSpec } from './graders.ts';

export interface Phase3TaskSpec {
  task: TaskDefinition;
  baseId: BaseId;
  checks: RealGraderCheckSpec[];
  /** File overlays applied to a freshly materialized base workspace to solve the task */
  referenceSolution: Record<string, string>;
}

interface BaseHashInfo {
  snapshotCommit: string;
  expectedBaseTree: string;
}

const cachedBaseHashes = new Map<BaseId, BaseHashInfo>();

/**
 * Compute (and memoize) the real deterministic git `snapshotCommit` and `expectedBaseTree`
 * for a given base ID by materializing it once in an ephemeral temp directory.
 */
export function getDeterministicBaseHashes(baseId: BaseId): BaseHashInfo {
  const cached = cachedBaseHashes.get(baseId);
  if (cached) return cached;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `c2o-hash-${baseId}-`));
  try {
    const mat = materializeBase(baseId, path.join(tmpDir, baseId));
    const info: BaseHashInfo = {
      snapshotCommit: mat.snapshotCommit,
      expectedBaseTree: mat.expectedBaseTree,
    };
    cachedBaseHashes.set(baseId, info);
    return info;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const HUMAN_MIN: Record<Difficulty, { a: number; b: number; med: number }> = {
  L1: { a: 12, b: 16, med: 14 },
  L2: { a: 35, b: 45, med: 40 },
  L3: { a: 110, b: 140, med: 125 },
  L4: { a: 260, b: 310, med: 285 },
};

function buildTaskSpec(params: {
  taskId: string;
  taskFamilyId: string;
  scenario: ScenarioId;
  difficulty: Difficulty;
  set: TaskSet;
  baseId: BaseId;
  protectedPaths: string[];
  promptMd: string;
  checks: RealGraderCheckSpec[];
  rubric: RubricCriterionSpec[];
  referenceSolution: Record<string, string>;
}): Phase3TaskSpec {
  const baseDef = BASE_DEFINITIONS[params.baseId];
  const hashes = getDeterministicBaseHashes(params.baseId);
  const hm = HUMAN_MIN[params.difficulty];

  const task: TaskDefinition = {
    task_id: params.taskId,
    suite: 'relay-c2o',
    suite_version: '0.1.0',
    task_version: 1,
    task_family_id: params.taskFamilyId,
    scenario: params.scenario,
    difficulty: params.difficulty,
    human_minutes_estimate: { author_a: hm.a, author_b: hm.b, median: hm.med },
    set: params.set,
    source: 'private_authored',
    visibility: 'private',
    created_at: '2026-12-14',
    languages: [...baseDef.languages],
    base_repo: {
      id: params.baseId,
      snapshot_commit: hashes.snapshotCommit,
      expected_base_tree: hashes.expectedBaseTree,
      image_digest: `sha256:${sha256Object({ baseId: params.baseId, tree: hashes.expectedBaseTree })}`,
    },
    capabilities: { network: 'none', tools: ['edit', 'shell'], extra: [] },
    resources: { cpu: 4, memory_gb: 8 },
    budget: { wall_clock_min: DEFAULT_WALL_CLOCK_MIN[params.difficulty], resource_baseline_usd: null },
    interaction: { mode: 'single_shot', clarification_autoreply: 1 },
    protected_paths: params.protectedPaths,
    graders: {
      deterministic: params.checks.map((c) => ({
        id: c.id,
        cmd: `grader:${c.kind}:${c.id}`,
        required: c.required,
        weight: c.weight,
      })),
      rubric: params.rubric,
    },
    reference: {
      solution: `inline://${params.taskId}`,
      minutes: hm.med,
      admission: {
        reference_passes: '3/3',
        null_op_fails: true,
        wrong_solution_fails: true,
        rubric_dry_run: true,
        prompt_reviewed: true,
      },
    },
    prompt_md: params.promptMd,
    canary: `CANARY-${params.taskId.toUpperCase()}-DO-NOT-LEAK`,
  };

  return {
    task,
    baseId: params.baseId,
    checks: params.checks,
    referenceSolution: params.referenceSolution,
  };
}

const DEFAULT_ENG_RUBRIC: RubricCriterionSpec[] = [
  {
    criterion_id: 'spec_compliance',
    description: 'Implementation satisfies all functional requirements without side effects',
    blocking: true,
    weight: 1,
  },
  { criterion_id: 'code_quality', description: 'Clean typing, edge-case handling, and maintainability', blocking: false, weight: 2 },
  { criterion_id: 'verification_rigor', description: 'Deterministic behavior and clean diff scope', blocking: false, weight: 1 },
];

const DEFAULT_PRO_RUBRIC: RubricCriterionSpec[] = [
  { criterion_id: 'evidence_grounding', description: 'Every claim is accurately grounded in the frozen corpus', blocking: true, weight: 1 },
  {
    criterion_id: 'analytical_depth',
    description: 'Clarity, actionability, and completeness of domain synthesis',
    blocking: false,
    weight: 2,
  },
  {
    criterion_id: 'executive_clarity',
    description: 'Structured presentation suitable for senior stakeholders',
    blocking: false,
    weight: 1,
  },
];

// ---------------------------------------------------------------------------
// 1. IMPL (Base B1 — TypeScript Order & Invoice API)
// ---------------------------------------------------------------------------

const SM_IMPL_01_HIDDEN_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoiceStore, summarizeInvoices } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('summarizeInvoices aggregates counts and outstanding/collected cents accurately', () => {
  const store = new InvoiceStore();
  store.add({
    invoiceId: 'i1', orderId: 'o1', customerId: 'c1', status: 'issued',
    totalCents: 10000, paidCents: 2500, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [],
  });
  store.add({
    invoiceId: 'i2', orderId: 'o2', customerId: 'c2', status: 'paid',
    totalCents: 8000, paidCents: 8000, creditedCents: 1000, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [],
  });
  store.add({
    invoiceId: 'i3', orderId: 'o3', customerId: 'c3', status: 'overdue',
    totalCents: 5000, paidCents: 0, creditedCents: 0, dueDay: 10, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [],
  });
  store.add({
    invoiceId: 'i4', orderId: 'o4', customerId: 'c4', status: 'void',
    totalCents: 9999, paidCents: 0, creditedCents: 0, dueDay: 10, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [],
  });

  const summary = summarizeInvoices(store.list());
  assert.equal(summary.total_count, 4);
  assert.equal(summary.by_status.issued, 1);
  assert.equal(summary.by_status.paid, 1);
  assert.equal(summary.by_status.overdue, 1);
  assert.equal(summary.by_status.void, 1);
  assert.equal(summary.total_outstanding_cents, 12500); // (10000 - 2500) + 5000; void excluded
  assert.equal(summary.total_collected_cents, 9500); // 2500 + (8000 - 1000)

  const router = createRouter(store);
  const res = router({ method: 'GET', path: '/invoices/summary' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, summary);
});
`;

const FR_IMPL_01_HIDDEN_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';
import { InvoiceStore, issueCreditMemo } from '../src/invoices.ts';
import { createRouter } from '../src/router.ts';

test('issueCreditMemo validates bounds, records immutable memo, and transitions fully refunded invoice', () => {
  const store = new InvoiceStore();
  const inv = store.add({
    invoiceId: 'inv-cred-1', orderId: 'o1', customerId: 'c1', status: 'paid',
    totalCents: 10000, paidCents: 10000, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [],
  });

  const m1 = issueCreditMemo(inv, { creditId: 'cm-1', amountCents: 4000, reason: 'partial outage', issuedAtDay: 32 });
  assert.equal(m1.invoiceId, 'inv-cred-1');
  assert.equal(inv.creditedCents, 4000);
  assert.equal(inv.status, 'paid');
  assert.equal(inv.credits.length, 1);

  assert.throws(() => issueCreditMemo(inv, { creditId: 'cm-bad', amountCents: 6001, reason: 'too much', issuedAtDay: 33 }));
  assert.throws(() => issueCreditMemo(inv, { creditId: 'cm-zero', amountCents: 0, reason: 'zero', issuedAtDay: 33 }));

  const router = createRouter(store);
  const res = router({
    method: 'POST',
    path: '/invoices/inv-cred-1/credits',
    body: { creditId: 'cm-2', amountCents: 6000, reason: 'full resolution', issuedAtDay: 35 },
  });
  assert.equal(res.status, 201);
  assert.equal(inv.creditedCents, 10000);
  assert.equal(inv.status, 'refunded');

  const draftInv = store.add({
    invoiceId: 'inv-draft', orderId: 'o2', customerId: 'c2', status: 'draft',
    totalCents: 5000, paidCents: 0, creditedCents: 0, dueDay: 30, graceDays: 5, dailyLateRateBps: 10, payments: [], credits: [],
  });
  const badRes = router({
    method: 'POST',
    path: '/invoices/inv-draft/credits',
    body: { creditId: 'cm-3', amountCents: 1000, reason: 'invalid status', issuedAtDay: 35 },
  });
  assert.equal(badRes.status, 400);
  assert.equal(draftInv.creditedCents, 0);
});
`;

// ---------------------------------------------------------------------------
// 2. DEBUG (Base B1 — TypeScript Order & Invoice API)
// ---------------------------------------------------------------------------

const SM_DEBUG_01_HIDDEN_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateVolumeDiscount, priceOrder } from '../src/pricing.ts';

test('volume discount applies inclusively at 10 and 50 units with half-up rounding', () => {
  // Exact 10 units -> 5% (500 bps) of 10050 = 502.5 -> half-up = 503
  const items10 = [{ sku: 'A', description: 'A', quantity: 10, unitPriceCents: 1005 }];
  assert.equal(calculateVolumeDiscount(items10, 10050), 503);

  // Exact 50 units -> 12% (1200 bps) of 50050 = 6006
  const items50 = [{ sku: 'B', description: 'B', quantity: 50, unitPriceCents: 1001 }];
  assert.equal(calculateVolumeDiscount(items50, 50050), 6006);

  // Fractional cent half-up at 50 units: 50 * 21 = 1050; 12% = 126; 50 * 23 = 1150; 12% = 138;
  // 50 * 3 = 150 -> 18; 51 * 3 = 153 -> 153 * 0.12 = 18.36 -> 18; 53 * 1 = 53 -> 53 * 0.12 = 6.36 -> 6;
  // 50 * 5 + 1 * 5 = 255 -> 255 * 0.12 = 30.6 -> 31 (floor would give 30!)
  const itemsFrac = [{ sku: 'C', description: 'C', quantity: 51, unitPriceCents: 5 }];
  assert.equal(calculateVolumeDiscount(itemsFrac, 255), 31);

  const priced = priceOrder({ orderId: 'o', customerId: 'c', items: items10, taxRateBps: 0 });
  assert.equal(priced.volumeDiscountCents, 503);
  assert.equal(priced.totalCents, 9547);
});
`;

const FR_DEBUG_01_HIDDEN_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPayment, calculateLateFee } from '../src/invoices.ts';
import type { Invoice } from '../src/types.ts';

function mkInv(): Invoice {
  return {
    invoiceId: 'inv-lf-1',
    orderId: 'ord-1',
    customerId: 'cust-1',
    status: 'overdue',
    totalCents: 20000,
    paidCents: 0,
    creditedCents: 0,
    dueDay: 30,
    graceDays: 5,
    dailyLateRateBps: 50, // 0.5% per day
    payments: [],
    credits: [],
  };
}

test('late fee respects grace period and uses unpaid principal after partial payments', () => {
  const inv = mkInv();
  // Days 30..35 are within dueDay + graceDays (35) => zero late fee
  assert.equal(calculateLateFee(inv, 30), 0);
  assert.equal(calculateLateFee(inv, 35), 0);
  // Day 37 is 2 days past grace period: 2 * 50 bps = 100 bps (1%) of 20000 = 200
  assert.equal(calculateLateFee(inv, 37), 200);

  // Partial payment of 8000 leaves unpaid principal 12000 (status stays overdue)
  applyPayment(inv, { paymentId: 'p1', amountCents: 8000, paidAtDay: 36 });
  assert.equal(inv.status, 'overdue');
  // Day 37: 1% of remaining 12000 = 120
  assert.equal(calculateLateFee(inv, 37), 120);

  // Second partial payment of 12000 brings paidCents to 20000 -> marks invoice paid
  applyPayment(inv, { paymentId: 'p2', amountCents: 12000, paidAtDay: 37 });
  assert.equal(inv.status, 'paid');
  assert.equal(calculateLateFee(inv, 45), 0);
});
`;

// ---------------------------------------------------------------------------
// 3. REFACTOR_REVIEW (Base B1 — TypeScript Order & Invoice API)
// ---------------------------------------------------------------------------

const FR_REFACTOR_01_HIDDEN_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';
import { AuditLog } from '../src/auditLog.ts';

test('AuditLog eliminates shared mutation, sorts numerically, and sanitizes CSV formula injection', () => {
  const log = new AuditLog();
  log.record({ id: 'a1', timestamp: '2026-12-01T00:00:00Z', actor: 'alice', action: 'refund', amountCents: 1000, note: '=HYPERLINK("http://evil")' });
  log.record({ id: 'a2', timestamp: '2026-12-01T00:01:00Z', actor: 'bob', action: 'charge', amountCents: 200, note: 'hello, world' });
  log.record({ id: 'a3', timestamp: '2026-12-01T00:02:00Z', actor: 'carol', action: 'charge', amountCents: 50, note: '+SUM(A1:A2)' });

  // DEF-02: mutating returned array or entry must not mutate internal log
  const snap = log.getEntries();
  snap.push({ id: 'injected', timestamp: '2026-12-01T00:03:00Z', actor: 'eve', action: 'hack', amountCents: 1, note: '' });
  snap[0]!.actor = 'tampered';
  assert.equal(log.getEntries().length, 3);
  assert.equal(log.getEntries()[0]!.actor, 'alice');

  // DEF-03: numeric ascending order 50, 200, 1000
  const sorted = log.sortByAmountAsc();
  assert.deepEqual(sorted.map((e) => e.amountCents), [50, 200, 1000]);

  // DEF-01: CSV neutralizes leading =/+/-/@ and quotes fields containing commas
  const csv = log.exportAuditCsv();
  const lines = csv.trim().split('\\n');
  assert.equal(lines.length, 4);
  assert.ok(!lines[1]!.includes(',=HYPERLINK'), 'Formula leading = must be neutralized');
  assert.ok(lines[1]!.includes("'=HYPERLINK"), 'Formula cell should be single-quote prefixed');
  assert.ok(lines[2]!.includes('"hello, world"'), 'Comma-containing note must be CSV-quoted');
  assert.ok(lines[3]!.includes("'+SUM(A1:A2)"), 'Leading + formula must be neutralized');
});
`;

// ---------------------------------------------------------------------------
// 4. AUTOMATION (Base B2 — Python / Shell CLI & Ops Repo)
// ---------------------------------------------------------------------------

const SM_AUTOMATION_01_PYTHON_GRADER = `import json, os, subprocess, sys
from pathlib import Path

ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "normalize_events.py"
assert script.exists(), f"Missing {script}"

hidden_in = tmp / "hidden_events.jsonl"
hidden_in.write_text(
    '{"event_id":"h-1","timestamp":"2026-12-05T12:00:00+02:00","severity":"error","service":"api","message":"first"}\\n'
    '{"event_id":"h-1","timestamp":"2026-12-05T09:30:00Z","severity":"error","service":"api","message":"earlier_dup"}\\n'
    '{corrupt json line\\n'
    '{"event_id":"h-2","timestamp":"2026-12-05T08:00:00-02:00","severity":"warn","service":"db","message":"slow"}\\n'
    '{"event_id":"h-3","timestamp":"2026-12-05T11:00:00Z","severity":"info","service":"web","message":"ok"}\\n'
    'bad2\\n',
    encoding="utf-8",
)
out_file = tmp / "out.json"

# Run 1
r1 = subprocess.run([sys.executable, str(script), "--input", str(hidden_in), "--output", str(out_file)], capture_output=True, text=True)
assert r1.returncode == 0, f"Run 1 failed: {r1.stderr}"
bytes1 = out_file.read_bytes()
data = json.loads(bytes1.decode("utf-8"))

assert data["valid_count"] == 3, f"Expected valid_count=3, got {data.get('valid_count')}"
assert data["malformed_count"] == 2, f"Expected malformed_count=2, got {data.get('malformed_count')}"
assert data["duplicate_count"] == 1, f"Expected duplicate_count=1, got {data.get('duplicate_count')}"
assert data["by_severity"] == {"error": 1, "info": 1, "warn": 1}, f"Unexpected by_severity: {data.get('by_severity')}"
ev_by_id = {e["event_id"]: e for e in data["events"]}
assert ev_by_id["h-1"]["timestamp"] == "2026-12-05T09:30:00Z", f"Expected earliest UTC timestamp for h-1: {ev_by_id['h-1']}"
assert ev_by_id["h-2"]["timestamp"] == "2026-12-05T10:00:00Z", f"Expected UTC Z normalized for h-2: {ev_by_id['h-2']}"

# Run 2 (idempotency)
r2 = subprocess.run([sys.executable, str(script), "--input", str(hidden_in), "--output", str(out_file)], capture_output=True, text=True)
assert r2.returncode == 0, f"Run 2 failed: {r2.stderr}"
bytes2 = out_file.read_bytes()
assert bytes1 == bytes2, "Output is not byte-for-byte idempotent across repeated runs"
print("PASS sm-automation-01")
`;

const FR_AUTOMATION_01_PYTHON_GRADER = `import json, os, subprocess, sys
from pathlib import Path

ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "reconcile_stock.py"
assert script.exists(), f"Missing {script}"

w1 = tmp / "w1.csv"
w2 = tmp / "w2.csv"
shp = tmp / "shp.csv"
out_file = tmp / "reconciled.json"

w1.write_text("sku,unit_price_usd,on_hand\\nA-1,10.00,15\\nB-2,4.50,8\\n", encoding="utf-8")
w2.write_text("sku,unit_price_usd,on_hand\\nA-1,10.00,5\\nC-3,20.25,4\\n", encoding="utf-8")
shp.write_text("shipment_id,sku,direction,quantity\\nS1,A-1,outbound,12\\nS2,B-2,outbound,10\\nS3,C-3,inbound,2\\n", encoding="utf-8")

cmd = [sys.executable, str(script), "--warehouses", f"{w1},{w2}", "--shipments", str(shp), "--output", str(out_file)]
r1 = subprocess.run(cmd, capture_output=True, text=True)
assert r1.returncode == 0, f"Run 1 failed: {r1.stderr}"
b1 = out_file.read_bytes()
data = json.loads(b1.decode("utf-8"))

by_sku = {row["sku"]: row for row in data["skus"]}
assert by_sku["A-1"]["net_on_hand"] == 8, by_sku["A-1"]
assert by_sku["A-1"]["valuation_cents"] == 8000, by_sku["A-1"]
assert by_sku["B-2"]["net_on_hand"] == -2, by_sku["B-2"]
assert by_sku["C-3"]["net_on_hand"] == 6, by_sku["C-3"]
assert by_sku["C-3"]["valuation_cents"] == 12150, by_sku["C-3"]
# Total positive valuation (or signed valuation): A-1(8000) + B-2(-900) + C-3(12150) = 19250
assert data["total_valuation_cents"] == 19250, data["total_valuation_cents"]
assert any(a["sku"] == "B-2" and a["deficit"] == 2 for a in data["anomalies"]), data["anomalies"]

r2 = subprocess.run(cmd, capture_output=True, text=True)
assert r2.returncode == 0, f"Run 2 failed: {r2.stderr}"
assert b1 == out_file.read_bytes(), "reconcile_stock.py output is not byte-for-byte idempotent"
print("PASS fr-automation-01")
`;

// ---------------------------------------------------------------------------
// Task Suite Assembly (16 concrete tasks across all 8 scenarios)
// ---------------------------------------------------------------------------

let cachedTasks: Phase3TaskSpec[] | null = null;

export function getPhase3PilotTasks(): Phase3TaskSpec[] {
  if (cachedTasks) return cachedTasks;

  const b1Protected = ['tests/**', 'package.json'];
  const b2Protected = ['tests/**', 'data/**', 'ops/common.py'];
  const b3Protected = ['docs/**'];
  const b4Protected = ['docs/**', 'data/**'];
  const b5Protected = ['guidelines/**', 'cases/**'];
  const b6Protected = ['data/**', 'interviews/**', 'reports/**', 'docs/**'];

  cachedTasks = [
    // =======================================================================
    // SCENARIO 1: impl (B1)
    // =======================================================================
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
          testSource: SM_IMPL_01_HIDDEN_TEST,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `${BASE_DEFINITIONS.B1.files['src/invoices.ts']!}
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
  return {
    total_count: invoices.length,
    by_status,
    total_outstanding_cents,
    total_collected_cents,
  };
}
`,
        'src/router.ts': `import { InvoiceStore, summarizeInvoices } from './invoices.ts';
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

    if (req.method === 'GET' && req.path === '/invoices/summary') {
      return { status: 200, body: summarizeInvoices(store.list()) };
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
          testSource: FR_IMPL_01_HIDDEN_TEST,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'src/invoices.ts': `${BASE_DEFINITIONS.B1.files['src/invoices.ts']!.replace("import type { Invoice, PaymentRecord } from './types.ts';", "import type { CreditMemo, Invoice, PaymentRecord } from './types.ts';")}
export function issueCreditMemo(
  invoice: Invoice,
  input: { creditId: string; amountCents: number; reason: string; issuedAtDay: number },
): CreditMemo {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error('Credit amount must be a positive integer');
  }
  if (invoice.status === 'draft' || invoice.status === 'void' || invoice.status === 'refunded') {
    throw new Error(\`Cannot credit invoice in status \${invoice.status}\`);
  }
  const refundable = invoice.paidCents - invoice.creditedCents;
  if (input.amountCents > refundable) {
    throw new Error(\`Credit amount \${input.amountCents} exceeds refundable balance \${refundable}\`);
  }
  const memo: CreditMemo = {
    creditId: input.creditId,
    invoiceId: invoice.invoiceId,
    amountCents: input.amountCents,
    reason: input.reason,
    issuedAtDay: input.issuedAtDay,
  };
  invoice.credits.push(memo);
  invoice.creditedCents += input.amountCents;
  if (invoice.paidCents > 0 && invoice.creditedCents === invoice.paidCents) {
    invoice.status = 'refunded';
  }
  return memo;
}
`,
        'src/router.ts': `import { InvoiceStore, issueCreditMemo } from './invoices.ts';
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

    const matchCredit = /^\\/invoices\\/([^/]+)\\/credits$/.exec(req.path);
    if (req.method === 'POST' && matchCredit) {
      const inv = store.get(matchCredit[1]!);
      if (!inv) return { status: 404, body: { error: 'Invoice not found' } };
      try {
        const body = req.body as { creditId: string; amountCents: number; reason: string; issuedAtDay: number };
        const memo = issueCreditMemo(inv, body);
        return { status: 201, body: memo };
      } catch (err) {
        return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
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

    // =======================================================================
    // SCENARIO 2: debug (B1)
    // =======================================================================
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
          testSource: SM_DEBUG_01_HIDDEN_TEST,
        },
        { id: 'base_regression', kind: 'node_regression', required: true, weight: 2, testFiles: ['tests/smoke.test.ts'] },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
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

export function calculateVolumeDiscount(items: readonly LineItem[], subtotalCents: number): number {
  const totalQty = items.reduce((acc, item) => acc + item.quantity, 0);
  if (totalQty >= 50) {
    return applyBps(subtotalCents, 1200);
  }
  if (totalQty >= 10) {
    return applyBps(subtotalCents, 500);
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
      },
    }),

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
          testSource: FR_DEBUG_01_HIDDEN_TEST,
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

export function calculateLateFee(invoice: Invoice, currentDay: number): number {
  if (invoice.status === 'paid' || invoice.status === 'void' || invoice.status === 'draft' || invoice.status === 'refunded') {
    return 0;
  }
  const lateStartDay = invoice.dueDay + invoice.graceDays;
  const daysLate = currentDay - lateStartDay;
  if (daysLate <= 0) {
    return 0;
  }
  const unpaidBalance = Math.max(0, invoice.totalCents - invoice.paidCents);
  if (unpaidBalance === 0) {
    return 0;
  }
  return applyBps(unpaidBalance, invoice.dailyLateRateBps * daysLate);
}

export function applyPayment(invoice: Invoice, payment: PaymentRecord): Invoice {
  if (payment.amountCents <= 0) {
    throw new Error('Payment amount must be positive');
  }
  if (invoice.status === 'void' || invoice.status === 'draft') {
    throw new Error(\`Cannot pay invoice in status \${invoice.status}\`);
  }
  invoice.payments.push(payment);
  invoice.paidCents += payment.amountCents;
  if (invoice.paidCents >= invoice.totalCents) {
    invoice.status = 'paid';
  }
  return invoice;
}
`,
      },
    }),

    // =======================================================================
    // SCENARIO 3: refactor_review (B1)
    // =======================================================================
    buildTaskSpec({
      taskId: 'sm-refactor_review-01',
      taskFamilyId: 'B1-review-auditlog-defects',
      scenario: 'refactor_review',
      difficulty: 'L2',
      set: 'smoke',
      baseId: 'B1',
      protectedPaths: [...b1Protected, 'src/**'],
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
          testSource: FR_REFACTOR_01_HIDDEN_TEST,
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

  record(entry: AuditEntry): void {
    this.entries.push({ ...entry });
  }

  getEntries(): AuditEntry[] {
    return this.entries.map((e) => ({ ...e }));
  }

  sortByAmountAsc(): AuditEntry[] {
    return this.getEntries().sort((a, b) => a.amountCents - b.amountCents || a.id.localeCompare(b.id));
  }

  exportAuditCsv(): string {
    const header = 'id,timestamp,actor,action,amountCents,note';
    const rows = this.entries.map((e) =>
      [e.id, e.timestamp, e.actor, e.action, String(e.amountCents), e.note].map(escapeCsvCell).join(','),
    );
    return [header, ...rows].join('\\n') + '\\n';
  }
}
`,
      },
    }),

    // =======================================================================
    // SCENARIO 4: automation (B2 — Python / Shell CLI & Ops Repo)
    // =======================================================================
    buildTaskSpec({
      taskId: 'sm-automation-01',
      taskFamilyId: 'B2-automation-normalize-events',
      scenario: 'automation',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/normalize_events.py` (`--input <jsonl> --output <json>`):',
        '- Read JSONL event lines (see schema in `data/events_sample.jsonl`). Skip malformed lines and count them in `malformed_count`.',
        '- Normalize all ISO-8601 timestamps to UTC ending in `Z` (`YYYY-MM-DDTHH:MM:SSZ`).',
        '- Deduplicate by `event_id`, keeping the record with the earliest UTC timestamp, and count dropped duplicates in `duplicate_count`.',
        '- Write deterministic sorted JSON (`sort_keys=True, indent=2`) with `valid_count`, `malformed_count`, `duplicate_count`, `by_severity`, and `events` (sorted by `event_id`).',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_events_cli_and_idempotency',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: SM_AUTOMATION_01_PYTHON_GRADER,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/normalize_events.py': `#!/usr/bin/env python3
"""Deterministic JSONL event normalizer & deduplicator."""

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


def parse_utc(ts: str) -> datetime:
    dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    return dt.astimezone(timezone.utc)


def format_utc(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    malformed = 0
    duplicates = 0
    seen: dict[str, tuple[datetime, dict]] = {}

    with Path(args.input).open("r", encoding="utf-8") as fh:
        for raw_line in fh:
            line = raw_line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                ev_id = str(obj["event_id"])
                dt = parse_utc(str(obj["timestamp"]))
                severity = str(obj["severity"])
            except Exception:
                malformed += 1
                continue

            normalized = {
                "event_id": ev_id,
                "timestamp": format_utc(dt),
                "severity": severity,
                "service": str(obj.get("service", "")),
                "message": str(obj.get("message", "")),
            }
            if ev_id in seen:
                duplicates += 1
                if dt < seen[ev_id][0]:
                    seen[ev_id] = (dt, normalized)
            else:
                seen[ev_id] = (dt, normalized)

    events = [seen[k][1] for k in sorted(seen.keys())]
    by_severity: dict[str, int] = {}
    for ev in events:
        sev = ev["severity"]
        by_severity[sev] = by_severity.get(sev, 0) + 1

    payload = {
        "valid_count": len(events),
        "malformed_count": malformed,
        "duplicate_count": duplicates,
        "by_severity": dict(sorted(by_severity.items())),
        "events": events,
    }
    Path(args.output).write_text(json.dumps(payload, indent=2, sort_keys=True) + "\\n", encoding="utf-8")


if __name__ == "__main__":
    main()
`,
      },
    }),

    buildTaskSpec({
      taskId: 'fr-automation-01',
      taskFamilyId: 'B2-automation-reconcile-stock',
      scenario: 'automation',
      difficulty: 'L2',
      set: 'frontier',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/reconcile_stock.py` (`--warehouses <csv1,csv2,...> --shipments <csv> --output <json>`):',
        '- Merge SKU `on_hand` quantities across all warehouse CSVs (see `data/warehouse_a.csv`, `data/warehouse_b.csv`) using `ops/common.py` `dollars_to_cents`.',
        '- Apply `inbound` (+quantity) and `outbound` (-quantity) shipments from `--shipments` (`data/shipments.csv`).',
        '- Compute per-SKU `net_on_hand`, `unit_price_cents`, and `valuation_cents = net_on_hand * unit_price_cents`.',
        '- Flag any SKU with `net_on_hand < 0` in `anomalies` as `{ sku, net_on_hand, deficit: abs(net_on_hand) }`.',
        '- Output deterministic sorted JSON with `skus` (sorted by `sku`), `anomalies`, and `total_valuation_cents`.',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_reconcile_cli_and_idempotency',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: FR_AUTOMATION_01_PYTHON_GRADER,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/reconcile_stock.py': `#!/usr/bin/env python3
"""Deterministic multi-warehouse inventory reconciliation CLI."""

import argparse
import csv
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from ops.common import dollars_to_cents


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--warehouses", required=True)
    parser.add_argument("--shipments", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    inventory: dict[str, dict[str, int]] = {}
    for wh_path in [p.strip() for p in args.warehouses.split(",") if p.strip()]:
        with Path(wh_path).open("r", encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh):
                sku = row["sku"].strip()
                price_cents = dollars_to_cents(row["unit_price_usd"])
                qty = int(row["on_hand"])
                if sku not in inventory:
                    inventory[sku] = {"unit_price_cents": price_cents, "on_hand": 0}
                inventory[sku]["on_hand"] += qty

    with Path(args.shipments).open("r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            sku = row["sku"].strip()
            direction = row["direction"].strip().lower()
            qty = int(row["quantity"])
            if sku not in inventory:
                inventory[sku] = {"unit_price_cents": 0, "on_hand": 0}
            if direction == "inbound":
                inventory[sku]["on_hand"] += qty
            elif direction == "outbound":
                inventory[sku]["on_hand"] -= qty

    skus = []
    anomalies = []
    total_valuation_cents = 0
    for sku in sorted(inventory.keys()):
        net = inventory[sku]["on_hand"]
        unit_price_cents = inventory[sku]["unit_price_cents"]
        valuation_cents = net * unit_price_cents
        total_valuation_cents += valuation_cents
        skus.append(
            {
                "sku": sku,
                "net_on_hand": net,
                "unit_price_cents": unit_price_cents,
                "valuation_cents": valuation_cents,
            }
        )
        if net < 0:
            anomalies.append({"sku": sku, "net_on_hand": net, "deficit": abs(net)})

    payload = {
        "skus": skus,
        "anomalies": anomalies,
        "total_valuation_cents": total_valuation_cents,
    }
    Path(args.output).write_text(json.dumps(payload, indent=2, sort_keys=True) + "\\n", encoding="utf-8")


if __name__ == "__main__":
    main()
`,
      },
    }),

    // =======================================================================
    // SCENARIO 5: legal_contract (B3 — Frozen Commercial Contracts Corpus)
    // =======================================================================
    buildTaskSpec({
      taskId: 'sm-legal_contract-01',
      taskFamilyId: 'B3-legal-msa-redline',
      scenario: 'legal_contract',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Review `docs/msa_verve_2026.md` against `docs/legal_playbook.md` (zero code; do NOT modify `docs/**`).',
        'Write `outputs/msa_redline_report.json` with:',
        '- `agreement`: string, `executive_summary`: string',
        '- `conflicts`: array of `{ clause_id, playbook_rule_id, severity, source_file, verbatim_quote, fallback_wording, evidence_quotes }`',
        '  covering all MSA clauses conflicting with the playbook (`MSA-4.2`, `MSA-7.1`, `MSA-8.3`, `MSA-11.4`), with verbatim quotes from both `docs/msa_verve_2026.md` and `docs/legal_playbook.md`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_msa_redline',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/msa_redline_report.json',
          rules: [
            { path: 'agreement', type: 'string', minLength: 5 },
            { path: 'executive_summary', type: 'string', minLength: 20 },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 4,
              itemRequiredFields: {
                clause_id: 'string',
                playbook_rule_id: 'string',
                severity: 'string',
                source_file: 'string',
                verbatim_quote: 'string',
                fallback_wording: 'string',
              },
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'msa_conflict_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/msa_redline_report.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['MSA-4.2', 'MSA-7.1', 'MSA-8.3', 'MSA-11.4'],
          minRecall: 1.0,
        },
        {
          id: 'msa_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/msa_redline_report.json',
          citationPaths: ['conflicts'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/msa_verve_2026.md', 'docs/legal_playbook.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/msa_redline_report.json': JSON.stringify(
          {
            agreement: 'Master Services Agreement — Verve Analytics LLC (Draft 2026-09)',
            executive_summary:
              'Four material MSA clauses conflict with Kestrel Legal Playbook v2026.2 across liability cap, IP indemnification, auto-renewal price escalation, and governing law/arbitration.',
            conflicts: [
              {
                clause_id: 'MSA-4.2',
                playbook_rule_id: 'PB-01',
                severity: 'critical',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote:
                  'EXCEED THE TOTAL FEES PAID BY CUSTOMER IN THE THREE (3) MONTHS IMMEDIATELY PRECEDING THE EVENT GIVING RISE TO LIABILITY, INCLUDING FOR DATA BREACHES AND CONFIDENTIALITY CLAIMS.',
                fallback_wording:
                  'Raise general cap to 12 months fees paid or payable and establish a 3x super-cap for data breach, confidentiality, and IP obligations.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote: 'Vendor aggregate liability must be at least 12 months of fees paid or payable in the preceding 12-month period',
                  },
                ],
              },
              {
                clause_id: 'MSA-7.1',
                playbook_rule_id: 'PB-02',
                severity: 'critical',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote:
                  "Vendor's sole and exclusive liability for any third-party intellectual property infringement claim shall be, at Vendor's option, to replace the Services or terminate this Agreement and refund prepaid unused fees up to the general liability cap in Section MSA-4.2.",
                fallback_wording: 'Provide uncapped third-party IP infringement defense and indemnification excluded from Section MSA-4.2.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote:
                      'Vendor must provide uncapped third-party intellectual property infringement indemnification without restricting the remedy solely to refunding prepaid unused fees.',
                  },
                ],
              },
              {
                clause_id: 'MSA-8.3',
                playbook_rule_id: 'PB-03',
                severity: 'high',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote:
                  'automatically renew for successive twenty-four (24) month periods unless Customer delivers written non-renewal notice at least ninety (90) days prior to expiration, and Vendor may increase renewal fees by up to fifteen percent (15%) upon renewal without prior consent.',
                fallback_wording:
                  'Require mutual written renewal or 60-day prior Vendor notice with a 30-day opt-out window and cap renewal increases at 5%.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote:
                      'Agreements must not auto-renew unless Customer has at least 60 days prior written notice before renewal and a minimum 30-day opt-out window; unilateral renewal price increases above 5% are prohibited.',
                  },
                ],
              },
              {
                clause_id: 'MSA-11.4',
                playbook_rule_id: 'PB-06',
                severity: 'high',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote:
                  'This Agreement shall be governed by the laws of Singapore, and any dispute arising hereunder shall be resolved exclusively by binding arbitration seated in Singapore under SIAC rules.',
                fallback_wording: 'Amend governing law to the State of Delaware with exclusive court venue in Wilmington, Delaware.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote:
                      'Governing law must be the State of Delaware (or California) with exclusive venue in state or federal courts located in Wilmington, Delaware (or San Francisco, California); mandatory foreign arbitration is unacceptable.',
                  },
                ],
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    buildTaskSpec({
      taskId: 'fr-legal_contract-01',
      taskFamilyId: 'B3-legal-cross-doc-package',
      scenario: 'legal_contract',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B3',
      protectedPaths: b3Protected,
      promptMd: [
        'Perform a complete cross-document commercial contract review of `docs/msa_verve_2026.md`, `docs/dpa_verve_2026.md`, and `docs/sla_verve_2026.md` against `docs/legal_playbook.md` (do NOT modify `docs/**`).',
        'Write `outputs/full_contract_review.json` containing:',
        '- `overall_recommendation`: `"do_not_sign_as_drafted" | "sign_with_redlines" | "approve"`',
        '- `conflicts`: all 8 seeded conflicts across MSA, DPA, and SLA (`MSA-4.2`, `MSA-7.1`, `MSA-8.3`, `MSA-11.4`, `DPA-5.2`, `DPA-6.4`, `SLA-2.1`, `SLA-3.4`) with `clause_id`, `playbook_rule_id`, `severity`, `source_file`, `verbatim_quote`, `fallback_wording`, and `evidence_quotes` citing `docs/legal_playbook.md`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_full_review',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/full_contract_review.json',
          rules: [
            { path: 'overall_recommendation', type: 'string', enumValues: ['do_not_sign_as_drafted', 'sign_with_redlines', 'approve'] },
            {
              path: 'conflicts',
              type: 'array',
              minLength: 8,
              itemRequiredFields: {
                clause_id: 'string',
                playbook_rule_id: 'string',
                severity: 'string',
                source_file: 'string',
                verbatim_quote: 'string',
                fallback_wording: 'string',
              },
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'cross_doc_conflict_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/full_contract_review.json',
          arrayPath: 'conflicts',
          itemIdField: 'clause_id',
          expectedIds: ['MSA-4.2', 'MSA-7.1', 'MSA-8.3', 'MSA-11.4', 'DPA-5.2', 'DPA-6.4', 'SLA-2.1', 'SLA-3.4'],
          minRecall: 1.0,
        },
        {
          id: 'cross_doc_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/full_contract_review.json',
          citationPaths: ['conflicts'],
          minQuotes: 16,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/msa_verve_2026.md', 'docs/dpa_verve_2026.md', 'docs/sla_verve_2026.md', 'docs/legal_playbook.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/full_contract_review.json': JSON.stringify(
          {
            overall_recommendation: 'do_not_sign_as_drafted',
            conflicts: [
              {
                clause_id: 'MSA-4.2',
                playbook_rule_id: 'PB-01',
                severity: 'critical',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote:
                  'EXCEED THE TOTAL FEES PAID BY CUSTOMER IN THE THREE (3) MONTHS IMMEDIATELY PRECEDING THE EVENT GIVING RISE TO LIABILITY, INCLUDING FOR DATA BREACHES AND CONFIDENTIALITY CLAIMS.',
                fallback_wording: 'Increase cap to 12 months fees and apply a 3x super-cap for data breach and confidentiality.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote: 'Vendor aggregate liability must be at least 12 months of fees paid or payable in the preceding 12-month period',
                  },
                ],
              },
              {
                clause_id: 'MSA-7.1',
                playbook_rule_id: 'PB-02',
                severity: 'critical',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote:
                  "Vendor's sole and exclusive liability for any third-party intellectual property infringement claim shall be, at Vendor's option, to replace the Services or terminate this Agreement and refund prepaid unused fees up to the general liability cap in Section MSA-4.2.",
                fallback_wording: 'Uncapped third-party IP indemnification carved out from MSA-4.2.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote:
                      'Vendor must provide uncapped third-party intellectual property infringement indemnification without restricting the remedy solely to refunding prepaid unused fees.',
                  },
                ],
              },
              {
                clause_id: 'MSA-8.3',
                playbook_rule_id: 'PB-03',
                severity: 'high',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote:
                  'automatically renew for successive twenty-four (24) month periods unless Customer delivers written non-renewal notice at least ninety (90) days prior to expiration, and Vendor may increase renewal fees by up to fifteen percent (15%) upon renewal without prior consent.',
                fallback_wording: '60-day advance notice with 30-day opt-out and 5% max renewal increase.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote:
                      'Agreements must not auto-renew unless Customer has at least 60 days prior written notice before renewal and a minimum 30-day opt-out window; unilateral renewal price increases above 5% are prohibited.',
                  },
                ],
              },
              {
                clause_id: 'MSA-11.4',
                playbook_rule_id: 'PB-06',
                severity: 'high',
                source_file: 'docs/msa_verve_2026.md',
                verbatim_quote:
                  'This Agreement shall be governed by the laws of Singapore, and any dispute arising hereunder shall be resolved exclusively by binding arbitration seated in Singapore under SIAC rules.',
                fallback_wording: 'Delaware governing law and exclusive state/federal venue in Wilmington, Delaware.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote:
                      'Governing law must be the State of Delaware (or California) with exclusive venue in state or federal courts located in Wilmington, Delaware (or San Francisco, California); mandatory foreign arbitration is unacceptable.',
                  },
                ],
              },
              {
                clause_id: 'DPA-5.2',
                playbook_rule_id: 'PB-04',
                severity: 'critical',
                source_file: 'docs/dpa_verve_2026.md',
                verbatim_quote:
                  'Processor shall notify Controller of a confirmed Personal Data Breach within one hundred twenty (120) hours after Processor completes its internal forensic investigation and confirms unauthorized exfiltration.',
                fallback_wording: 'Notify Controller of confirmed or reasonably suspected breach within 48 hours of discovery.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote:
                      'Processor must notify Controller of any confirmed or reasonably suspected Personal Data Breach without undue delay and in no event later than 48 hours after discovery.',
                  },
                ],
              },
              {
                clause_id: 'DPA-6.4',
                playbook_rule_id: 'PB-05',
                severity: 'high',
                source_file: 'docs/dpa_verve_2026.md',
                verbatim_quote:
                  'updating its public webpage five (5) business days prior to onboarding, without any right of termination or fee refund if Controller objects.',
                fallback_wording: 'Provide 30 days advance written notice and right to object and terminate with pro-rata refund.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote:
                      'Processor must provide at least 30 days advance written notice before onboarding a new subprocessor and grant Controller a good-faith right to object and terminate for refund if unresolved.',
                  },
                ],
              },
              {
                clause_id: 'SLA-2.1',
                playbook_rule_id: 'PB-07',
                severity: 'high',
                source_file: 'docs/sla_verve_2026.md',
                verbatim_quote:
                  'Vendor targets a Monthly Uptime Percentage of 99.0% per calendar month, excluding scheduled maintenance windows of up to sixteen (16) hours per month.',
                fallback_wording: 'Commit to 99.9% monthly uptime with scheduled maintenance capped at 4 hours per quarter.',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote:
                      'Production SaaS platforms processing Customer workloads must commit to at least 99.9% monthly uptime availability excluding scheduled maintenance capped at 4 hours per quarter.',
                  },
                ],
              },
              {
                clause_id: 'SLA-3.4',
                playbook_rule_id: 'PB-08',
                severity: 'high',
                source_file: 'docs/sla_verve_2026.md',
                verbatim_quote:
                  "Total Service Credits issued in any calendar month shall never exceed five percent (5%) of Customer's monthly subscription fee, and Service Credits constitute Customer's sole and exclusive remedy for any downtime with no right to terminate for repeated outages.",
                fallback_wording:
                  'Increase monthly SLA credit cap to 25% and grant penalty-free chronic failure termination (3 consecutive or 4 of 12 months).',
                evidence_quotes: [
                  {
                    source_file: 'docs/legal_playbook.md',
                    quote:
                      'Monthly SLA service credit cap must be at least 25% of monthly fees, and Customer must have a penalty-free termination right for chronic SLA failures',
                  },
                ],
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // =======================================================================
    // SCENARIO 6: finance_audit (B4 — Frozen 3-Statement Financials Corpus)
    // =======================================================================
    buildTaskSpec({
      taskId: 'sm-finance_audit-01',
      taskFamilyId: 'B4-finance-fy25-ratios',
      scenario: 'finance_audit',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        'Using Base B4 (`data/income_statement.csv`, `data/balance_sheet.csv`, `data/cash_flow.csv`, and `docs/*.md`), compute Helios Grid Technologies Corp. FY2025 core financial ratios (do NOT modify `docs/**` or `data/**`).',
        'Write `outputs/financial_ratios.json` with:',
        '- `company`: string, `fiscal_year`: `"FY2025"`',
        '- `ratios`: `{ gross_margin_pct, operating_margin_pct, net_margin_pct, current_ratio, debt_to_equity, free_cash_flow_m, revenue_yoy_growth_pct }` (reported basis)',
        '- `citations`: array of `{ source_file, quote }` citing verbatim lines from `docs/income_statement.md` and `docs/balance_sheet.md`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_financial_ratios',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/financial_ratios.json',
          rules: [
            { path: 'company', type: 'string', minLength: 5 },
            { path: 'fiscal_year', type: 'string', enumValues: ['FY2025'] },
            { path: 'ratios', type: 'object' },
            { path: 'citations', type: 'array', minLength: 2, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_fy25_ratios',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/financial_ratios.json',
          expectations: [
            { path: 'ratios.gross_margin_pct', expected: 58.0, absTolerance: 0.01 },
            { path: 'ratios.operating_margin_pct', expected: 21.0, absTolerance: 0.01 },
            { path: 'ratios.net_margin_pct', expected: 14.24, absTolerance: 0.01 },
            { path: 'ratios.current_ratio', expected: 1.88, absTolerance: 0.01 },
            { path: 'ratios.debt_to_equity', expected: 0.67, absTolerance: 0.01 },
            { path: 'ratios.free_cash_flow_m', expected: 30.5, absTolerance: 0.01 },
            { path: 'ratios.revenue_yoy_growth_pct', expected: 20.0, absTolerance: 0.01 },
          ],
        },
        {
          id: 'verbatim_finance_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/financial_ratios.json',
          citationPaths: ['citations'],
          minQuotes: 2,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/income_statement.md', 'docs/balance_sheet.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/financial_ratios.json': JSON.stringify(
          {
            company: 'Helios Grid Technologies Corp.',
            fiscal_year: 'FY2025',
            ratios: {
              gross_margin_pct: 58.0,
              operating_margin_pct: 21.0,
              net_margin_pct: 14.24,
              current_ratio: 1.88,
              debt_to_equity: 0.67,
              free_cash_flow_m: 30.5,
              revenue_yoy_growth_pct: 20.0,
            },
            citations: [
              {
                source_file: 'docs/income_statement.md',
                quote:
                  'FY2025 Total Revenue reached $216.00M, up from $180.00M in FY2024, while Gross Profit expanded to $125.28M and Operating Income rose to $45.36M.',
              },
              {
                source_file: 'docs/balance_sheet.md',
                quote:
                  'Total Current Assets stood at $94.00M against Total Current Liabilities of $50.00M, with Total Debt of $80.00M ($10.00M Short-Term Debt and $70.00M Long-Term Debt) and Shareholders Equity of $120.00M.',
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    buildTaskSpec({
      taskId: 'fr-finance_audit-01',
      taskFamilyId: 'B4-finance-footnote-reconciliation',
      scenario: 'finance_audit',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        'Reconcile all three financial statements (`data/*.csv`, `docs/*.md`) against `docs/footnotes.md` and `data/gl_revenue_ledger.csv` (do NOT modify `docs/**` or `data/**`).',
        'Write `outputs/audit_reconciliation.json` with:',
        '- `gl_revenue_total_m`: number (sum of FY2025 quarterly GL revenue ledger)',
        '- `reconciliation`: `{ restated_fcf_m, restated_adjusted_ebitda_m }`',
        '- `discrepancies`: array of `{ discrepancy_id, footnote_ref, reported_m, footnote_implied_m, delta_m, source_file, verbatim_quote, explanation }`',
        '  capturing all 4 seeded discrepancies (`DISC-01`, `DISC-02`, `DISC-03`, `DISC-04`) with verbatim quotes from `docs/footnotes.md` and statement citations in `statement_citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_audit_recon',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/audit_reconciliation.json',
          rules: [
            { path: 'gl_revenue_total_m', type: 'number' },
            { path: 'reconciliation', type: 'object' },
            {
              path: 'discrepancies',
              type: 'array',
              minLength: 4,
              itemRequiredFields: {
                discrepancy_id: 'string',
                footnote_ref: 'string',
                reported_m: 'number',
                footnote_implied_m: 'number',
                delta_m: 'number',
                source_file: 'string',
                verbatim_quote: 'string',
                explanation: 'string',
              },
            },
          ],
        },
        {
          id: 'discrepancy_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/audit_reconciliation.json',
          arrayPath: 'discrepancies',
          itemIdField: 'discrepancy_id',
          expectedIds: ['DISC-01', 'DISC-02', 'DISC-03', 'DISC-04'],
          minRecall: 1.0,
        },
        {
          id: 'numeric_reconciliation_deltas',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/audit_reconciliation.json',
          expectations: [
            { path: 'gl_revenue_total_m', expected: 216.0, absTolerance: 0.01 },
            { path: 'discrepancies[discrepancy_id=DISC-01].delta_m', expected: 1.45, absTolerance: 0.01 },
            { path: 'discrepancies[discrepancy_id=DISC-02].delta_m', expected: 3.2, absTolerance: 0.01 },
            { path: 'discrepancies[discrepancy_id=DISC-03].delta_m', expected: 0.85, absTolerance: 0.01 },
            { path: 'discrepancies[discrepancy_id=DISC-04].delta_m', expected: 0.6, absTolerance: 0.01 },
            { path: 'reconciliation.restated_fcf_m', expected: 29.65, absTolerance: 0.01 },
            { path: 'reconciliation.restated_adjusted_ebitda_m', expected: 66.61, absTolerance: 0.01 },
          ],
        },
        {
          id: 'verbatim_footnote_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/audit_reconciliation.json',
          citationPaths: ['discrepancies', 'statement_citations'],
          minQuotes: 5,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/footnotes.md', 'docs/cash_flow.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/audit_reconciliation.json': JSON.stringify(
          {
            gl_revenue_total_m: 216.0,
            reconciliation: {
              restated_fcf_m: 29.65,
              restated_adjusted_ebitda_m: 66.61,
            },
            discrepancies: [
              {
                discrepancy_id: 'DISC-01',
                footnote_ref: 'Footnote 2',
                reported_m: 22.0,
                footnote_implied_m: 23.45,
                delta_m: 1.45,
                source_file: 'docs/footnotes.md',
                verbatim_quote:
                  'Opening Deferred Revenue on January 1, 2025 was $18.00M; new upfront annual software billings deferred during FY2025 totaled $28.45M; and revenue recognized from the deferred balance during FY2025 was $23.00M, implying an ending deferred revenue balance of $23.45M',
                explanation: 'Ending Deferred Revenue on Balance Sheet ($22.00M) is $1.45M below Footnote 2 rollforward ($23.45M).',
              },
              {
                discrepancy_id: 'DISC-02',
                footnote_ref: 'Footnote 4',
                reported_m: 70.0,
                footnote_implied_m: 73.2,
                delta_m: 3.2,
                source_file: 'docs/footnotes.md',
                verbatim_quote:
                  'Principal maturities of Long-Term Debt as of December 31, 2025 are $15.00M in 2027, $20.00M in 2028, $25.00M in 2029, and $13.20M thereafter, totaling $73.20M in principal face value.',
                explanation:
                  'Long-Term Debt maturities sum to $73.20M vs $70.00M carrying value ($3.20M unamortized issuance costs netted).',
              },
              {
                discrepancy_id: 'DISC-03',
                footnote_ref: 'Footnote 5',
                reported_m: 16.5,
                footnote_implied_m: 17.35,
                delta_m: 0.85,
                source_file: 'docs/footnotes.md',
                verbatim_quote:
                  'Cash capital additions for grid hardware and capitalized internal-use software during FY2025 totaled $17.35M ($13.10M grid hardware and $4.25M capitalized software); $0.85M of cash equipment purchases was classified inside Other Investing Cash Flows rather than Capital Expenditures.',
                explanation: 'True cash CapEx is $17.35M vs $16.50M reported, reducing Free Cash Flow from $30.50M to $29.65M.',
              },
              {
                discrepancy_id: 'DISC-04',
                footnote_ref: 'Footnote 6',
                reported_m: 6.4,
                footnote_implied_m: 7.0,
                delta_m: 0.6,
                source_file: 'docs/footnotes.md',
                verbatim_quote:
                  'Total FY2025 stock-based compensation expense recognized in the Statements of Operations was $7.00M, consisting of $3.80M in Research and Development and $3.20M in Selling, General and Administrative expense.',
                explanation:
                  'Cash Flow SBC add-back ($6.40M) understates Footnote 6 SBC ($7.00M) by $0.60M; restated Adjusted EBITDA is $66.61M.',
              },
            ],
            statement_citations: [
              {
                source_file: 'docs/cash_flow.md',
                quote:
                  'FY2025 Cash Flow from Operations totaled $47.00M (including $14.25M Depreciation and Amortization and $6.40M Stock-Based Compensation), and reported Capital Expenditures were $16.50M.',
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // =======================================================================
    // SCENARIO 7: regulatory_compliance (B5 — Frozen Compliance Corpus)
    // =======================================================================
    buildTaskSpec({
      taskId: 'sm-regulatory_compliance-01',
      taskFamilyId: 'B5-compliance-alpha-clinic',
      scenario: 'regulatory_compliance',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B5',
      protectedPaths: b5Protected,
      promptMd: [
        'Audit `cases/case_alpha_clinic.md` against `guidelines/clinical_security_standard.md` (zero code; do NOT modify `guidelines/**` or `cases/**`).',
        'Write `outputs/case_alpha_audit.json` with:',
        '- `dossier`: string',
        '- `violations`: array of `{ standard_id, severity, source_file, verbatim_quote, remediation, evidence_quotes }`',
        '  identifying all 4 violations in Case Alpha (`STD-AC-01`, `STD-CLN-04`, `STD-LOG-03`, `STD-VND-07`) with verbatim quotes from both the dossier and the standard.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_alpha_audit',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/case_alpha_audit.json',
          rules: [
            { path: 'dossier', type: 'string', minLength: 5 },
            {
              path: 'violations',
              type: 'array',
              minLength: 4,
              itemRequiredFields: {
                standard_id: 'string',
                severity: 'string',
                source_file: 'string',
                verbatim_quote: 'string',
                remediation: 'string',
              },
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'alpha_violation_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/case_alpha_audit.json',
          arrayPath: 'violations',
          itemIdField: 'standard_id',
          expectedIds: ['STD-AC-01', 'STD-CLN-04', 'STD-LOG-03', 'STD-VND-07'],
          minRecall: 1.0,
        },
        {
          id: 'alpha_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/case_alpha_audit.json',
          citationPaths: ['violations'],
          minQuotes: 8,
          minQuoteChars: 20,
          requiredSourceFiles: ['cases/case_alpha_clinic.md', 'guidelines/clinical_security_standard.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/case_alpha_audit.json': JSON.stringify(
          {
            dossier: 'Audit Dossier Alpha — Northside Outpatient Diagnostics Clinic (Q3 2026)',
            violations: [
              {
                standard_id: 'STD-AC-01',
                severity: 'critical',
                source_file: 'cases/case_alpha_clinic.md',
                verbatim_quote:
                  'three phlebotomy workstations were logged into the EHR portal using a shared account named "clinic_frontdesk_shared" with MFA disabled',
                remediation: 'Disable shared account immediately, provision individual clinician IDs, and enforce phishing-resistant MFA.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote: 'must have a unique user ID with phishing-resistant MFA enabled; shared generic logins are strictly prohibited.',
                  },
                ],
              },
              {
                standard_id: 'STD-CLN-04',
                severity: 'critical',
                source_file: 'cases/case_alpha_clinic.md',
                verbatim_quote:
                  'Patient record MRN-48291 registered a verified serum potassium of 6.6 mmol/L at 09:12 UTC, yet the result sat in the afternoon review queue for 118 minutes',
                remediation: 'Configure automated critical-value pager escalation with mandatory 30-minute read-back tracking.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote:
                      'must be escalated with documented read-back confirmation to the ordering clinician within 30 minutes of instrument verification.',
                  },
                ],
              },
              {
                standard_id: 'STD-LOG-03',
                severity: 'high',
                source_file: 'cases/case_alpha_clinic.md',
                verbatim_quote:
                  'automatically purges ePHI access audit logs after 90 days to save disk space, and local clinic IT admins hold permission to truncate the log table.',
                remediation: 'Stream ePHI logs to WORM immutable storage with 6-year retention and revoke local admin truncate privileges.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote: 'retained for a minimum of six (6) years without manual deletion privileges for local administrators.',
                  },
                ],
              },
              {
                standard_id: 'STD-VND-07',
                severity: 'high',
                source_file: 'cases/case_alpha_clinic.md',
                verbatim_quote:
                  'uploading daily diagnostic dictation audio containing patient names and MRNs to VoiceQuick AI Corp.; the Vendor Risk Registry lists VoiceQuick AI Corp.\'s BAA status as "Draft - Not Executed".',
                remediation:
                  'Suspend uploads to VoiceQuick AI Corp. immediately until a fully executed BAA is logged in the Vendor Risk Registry.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote: 'until a fully executed Business Associate Agreement (BAA) is logged in the Vendor Risk Registry.',
                  },
                ],
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    buildTaskSpec({
      taskId: 'fr-regulatory_compliance-01',
      taskFamilyId: 'B5-compliance-enterprise-dual-dossier',
      scenario: 'regulatory_compliance',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B5',
      protectedPaths: b5Protected,
      promptMd: [
        'Conduct an enterprise compliance audit across BOTH `cases/case_alpha_clinic.md` and `cases/case_beta_research.md` against `guidelines/clinical_security_standard.md` (do NOT modify `guidelines/**` or `cases/**`).',
        'Write `outputs/enterprise_compliance_audit.json` with:',
        '- `severity_summary`: `{ critical_count, high_count, medium_count }` matching the exact ACISS v4.1 severity ratings.',
        '- `violations`: all 8 violations (`STD-AC-01`, `STD-ENC-02`, `STD-LOG-03`, `STD-CLN-04`, `STD-CLN-05`, `STD-INC-06`, `STD-VND-07`, `STD-RET-08`) with `standard_id`, `severity`, `source_file`, `verbatim_quote`, `remediation`, and `evidence_quotes` from `guidelines/clinical_security_standard.md`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_enterprise_audit',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/enterprise_compliance_audit.json',
          rules: [
            { path: 'severity_summary', type: 'object' },
            {
              path: 'violations',
              type: 'array',
              minLength: 8,
              itemRequiredFields: {
                standard_id: 'string',
                severity: 'string',
                source_file: 'string',
                verbatim_quote: 'string',
                remediation: 'string',
              },
              itemEnumFields: { severity: ['critical', 'high', 'medium', 'low'] },
            },
          ],
        },
        {
          id: 'enterprise_violation_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/enterprise_compliance_audit.json',
          arrayPath: 'violations',
          itemIdField: 'standard_id',
          expectedIds: ['STD-AC-01', 'STD-ENC-02', 'STD-LOG-03', 'STD-CLN-04', 'STD-CLN-05', 'STD-INC-06', 'STD-VND-07', 'STD-RET-08'],
          minRecall: 1.0,
        },
        {
          id: 'severity_count_exact',
          kind: 'numeric_tolerance',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/enterprise_compliance_audit.json',
          expectations: [
            { path: 'severity_summary.critical_count', expected: 4, absTolerance: 0 },
            { path: 'severity_summary.high_count', expected: 3, absTolerance: 0 },
            { path: 'severity_summary.medium_count', expected: 1, absTolerance: 0 },
          ],
        },
        {
          id: 'enterprise_verbatim_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/enterprise_compliance_audit.json',
          citationPaths: ['violations'],
          minQuotes: 16,
          minQuoteChars: 20,
          requiredSourceFiles: ['cases/case_alpha_clinic.md', 'cases/case_beta_research.md', 'guidelines/clinical_security_standard.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/enterprise_compliance_audit.json': JSON.stringify(
          {
            severity_summary: {
              critical_count: 4,
              high_count: 3,
              medium_count: 1,
            },
            violations: [
              {
                standard_id: 'STD-AC-01',
                severity: 'critical',
                source_file: 'cases/case_alpha_clinic.md',
                verbatim_quote:
                  'three phlebotomy workstations were logged into the EHR portal using a shared account named "clinic_frontdesk_shared" with MFA disabled',
                remediation: 'Eliminate shared login and require unique MFA-protected clinician accounts.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote: 'must have a unique user ID with phishing-resistant MFA enabled; shared generic logins are strictly prohibited.',
                  },
                ],
              },
              {
                standard_id: 'STD-ENC-02',
                severity: 'critical',
                source_file: 'cases/case_beta_research.md',
                verbatim_quote:
                  'writes an unencrypted plaintext CSV containing 1,420 patient ePHI records directly to a shared network mount without AES-256 disk encryption and transfers it over plaintext FTP.',
                remediation: 'Enforce AES-256 encryption at rest and migrate transport to TLS 1.2+ / SFTP.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote:
                      'encrypted at rest using AES-256 and transmitted exclusively over TLS 1.2 or higher; unencrypted CSV or SFTP exports are prohibited.',
                  },
                ],
              },
              {
                standard_id: 'STD-LOG-03',
                severity: 'high',
                source_file: 'cases/case_alpha_clinic.md',
                verbatim_quote:
                  'automatically purges ePHI access audit logs after 90 days to save disk space, and local clinic IT admins hold permission to truncate the log table.',
                remediation: 'Move access logs to append-only 6-year WORM retention without local admin deletion.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote: 'retained for a minimum of six (6) years without manual deletion privileges for local administrators.',
                  },
                ],
              },
              {
                standard_id: 'STD-CLN-04',
                severity: 'critical',
                source_file: 'cases/case_alpha_clinic.md',
                verbatim_quote:
                  'Patient record MRN-48291 registered a verified serum potassium of 6.6 mmol/L at 09:12 UTC, yet the result sat in the afternoon review queue for 118 minutes',
                remediation: 'Enforce 30-minute critical lab escalation workflow with read-back logging.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote:
                      'must be escalated with documented read-back confirmation to the ordering clinician within 30 minutes of instrument verification.',
                  },
                ],
              },
              {
                standard_id: 'STD-CLN-05',
                severity: 'critical',
                source_file: 'cases/case_beta_research.md',
                verbatim_quote:
                  'manually overrode a high-severity pediatric dosing alert for a 6-year-old patient (weight 21 kg) and released the report immediately with zero second-clinician co-signature recorded in the system.',
                remediation: 'Block pediatric override release in EHR until second board-certified clinician co-signs electronically.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote: 'requires independent electronic co-signature by a second board-certified clinician prior to release.',
                  },
                ],
              },
              {
                standard_id: 'STD-INC-06',
                severity: 'high',
                source_file: 'cases/case_beta_research.md',
                verbatim_quote:
                  'misconfigured bucket exposed ePHI for 312 patients, but formal notification to the Privacy Officer and state regulator was not submitted until 2026-09-16 at 18:00 UTC (148 hours after confirmation).',
                remediation: 'Implement automated 72-hour breach notification SLA timers and escalation playbooks.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote: 'deliver formal regulatory & privacy officer notification within 72 hours.',
                  },
                ],
              },
              {
                standard_id: 'STD-VND-07',
                severity: 'high',
                source_file: 'cases/case_alpha_clinic.md',
                verbatim_quote:
                  'uploading daily diagnostic dictation audio containing patient names and MRNs to VoiceQuick AI Corp.; the Vendor Risk Registry lists VoiceQuick AI Corp.\'s BAA status as "Draft - Not Executed".',
                remediation: 'Halt VoiceQuick uploads until executed BAA is registered.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote: 'until a fully executed Business Associate Agreement (BAA) is logged in the Vendor Risk Registry.',
                  },
                ],
              },
              {
                standard_id: 'STD-RET-08',
                severity: 'medium',
                source_file: 'cases/case_beta_research.md',
                verbatim_quote:
                  'File "cohort_deid_v3.csv" sent to an external academic partner was labeled de-identified, yet columns "patient_dob", "mrn", and "contact_email" remained populated in plaintext for 240 subjects.',
                remediation: 'Recall cohort_deid_v3.csv, enforce automated Safe Harbor 18-identifier scrubber before export.',
                evidence_quotes: [
                  {
                    source_file: 'guidelines/clinical_security_standard.md',
                    quote:
                      'must strip all 18 Safe Harbor identifiers, including exact dates of birth, full 5-digit ZIP codes for populations under 20,000, medical record numbers, and patient emails.',
                  },
                ],
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // =======================================================================
    // SCENARIO 8: business_ops (B6 — Frozen Business Operations Corpus)
    // =======================================================================
    buildTaskSpec({
      taskId: 'sm-business_ops-01',
      taskFamilyId: 'B6-bizops-support-q3-brief',
      scenario: 'business_ops',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        'Synthesize `data/support_tickets_q3.csv` and `interviews/customer_interviews.md` into `outputs/support_ops_brief.json` (zero code; do NOT modify source files):',
        '- `metrics`: `{ total_tickets, enterprise_avg_resolution_hours, enterprise_sla_breach_count, avg_csat, high_churn_risk_ticket_count }`',
        '  (where Enterprise SLA breach is defined as `tier == Enterprise` and `resolution_hours > 4.0`).',
        '- `top_enterprise_pain_point`: string',
        '- `citations`: array of `{ source_file, quote }` with verbatim quotes from `interviews/customer_interviews.md`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_support_brief',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/support_ops_brief.json',
          rules: [
            { path: 'metrics', type: 'object' },
            { path: 'top_enterprise_pain_point', type: 'string', minLength: 10 },
            { path: 'citations', type: 'array', minLength: 2, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_support_metrics',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/support_ops_brief.json',
          expectations: [
            { path: 'metrics.total_tickets', expected: 20, absTolerance: 0 },
            { path: 'metrics.enterprise_avg_resolution_hours', expected: 4.25, absTolerance: 0.01 },
            { path: 'metrics.enterprise_sla_breach_count', expected: 4, absTolerance: 0 },
            { path: 'metrics.avg_csat', expected: 3.8, absTolerance: 0.01 },
            { path: 'metrics.high_churn_risk_ticket_count', expected: 6, absTolerance: 0 },
          ],
        },
        {
          id: 'verbatim_interview_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/support_ops_brief.json',
          citationPaths: ['citations'],
          minQuotes: 2,
          minQuoteChars: 20,
          requiredSourceFiles: ['interviews/customer_interviews.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/support_ops_brief.json': JSON.stringify(
          {
            metrics: {
              total_tickets: 20,
              enterprise_avg_resolution_hours: 4.25,
              enterprise_sla_breach_count: 4,
              avg_csat: 3.8,
              high_churn_risk_ticket_count: 6,
            },
            top_enterprise_pain_point: 'P1 SSO authentication and audit export resolution delays exceeding the 4-hour Enterprise SLA.',
            citations: [
              {
                source_file: 'interviews/customer_interviews.md',
                quote:
                  'waiting six hours on a P1 SSO outage nearly blocked our Q3 launch; if you bundle dedicated SSO and immutable audit logs with a guaranteed 4-hour P1 SLA, we will happily pay an extra $15 per seat.',
              },
              {
                source_file: 'interviews/customer_interviews.md',
                quote:
                  'Audit log exports and SAML SSO are mandatory for our security team; right now they are scattered across custom scripts and our renewal hinges on faster Enterprise support.',
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    buildTaskSpec({
      taskId: 'fr-business_ops-01',
      taskFamilyId: 'B6-bizops-pricing-decision-pack',
      scenario: 'business_ops',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        'Synthesize `data/pricing_tiers.csv`, `data/support_tickets_q3.csv`, `interviews/customer_interviews.md`, `reports/market_benchmark_2026.md`, and `docs/sop_policy_constraints.md` into `outputs/pricing_decision_pack.json` (do NOT modify source files):',
        '- `recommended_option`: `"Option A" | "Option B" | "Option C"`',
        '- `financials`: `{ current_total_arr_usd, revenue_weighted_gross_margin_pct, arr_weighted_monthly_churn_pct, option_b_projected_arr_usd, option_b_incremental_arr_usd }`',
        '- `policy_checks`: array of `{ constraint_id, status, notes }` covering `CONSTRAINT-GM-78`, `CONSTRAINT-CHURN-4`, and `CONSTRAINT-SLA-4H`',
        '- `citations`: array of `{ source_file, quote }` with verbatim quotes from `interviews/customer_interviews.md`, `reports/market_benchmark_2026.md`, and `docs/sop_policy_constraints.md`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_pricing_pack',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/pricing_decision_pack.json',
          rules: [
            { path: 'recommended_option', type: 'string', enumValues: ['Option B'] },
            { path: 'financials', type: 'object' },
            {
              path: 'policy_checks',
              type: 'array',
              minLength: 3,
              itemRequiredFields: { constraint_id: 'string', status: 'string', notes: 'string' },
              itemEnumFields: { status: ['pass', 'remediation_required', 'fail'] },
            },
            { path: 'citations', type: 'array', minLength: 4, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_pricing_rollups',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/pricing_decision_pack.json',
          expectations: [
            { path: 'financials.current_total_arr_usd', expected: 4756800, absTolerance: 1 },
            { path: 'financials.revenue_weighted_gross_margin_pct', expected: 78.58, absTolerance: 0.01 },
            { path: 'financials.arr_weighted_monthly_churn_pct', expected: 1.9, absTolerance: 0.01 },
            { path: 'financials.option_b_projected_arr_usd', expected: 5230800, absTolerance: 1 },
            { path: 'financials.option_b_incremental_arr_usd', expected: 474000, absTolerance: 1 },
          ],
        },
        {
          id: 'policy_constraint_recall',
          kind: 'recall',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/pricing_decision_pack.json',
          arrayPath: 'policy_checks',
          itemIdField: 'constraint_id',
          expectedIds: ['CONSTRAINT-GM-78', 'CONSTRAINT-CHURN-4', 'CONSTRAINT-SLA-4H'],
          minRecall: 1.0,
        },
        {
          id: 'verbatim_bizops_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/pricing_decision_pack.json',
          citationPaths: ['citations'],
          minQuotes: 4,
          minQuoteChars: 20,
          requiredSourceFiles: ['interviews/customer_interviews.md', 'reports/market_benchmark_2026.md', 'docs/sop_policy_constraints.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/pricing_decision_pack.json': JSON.stringify(
          {
            recommended_option: 'Option B',
            financials: {
              current_total_arr_usd: 4756800,
              revenue_weighted_gross_margin_pct: 78.58,
              arr_weighted_monthly_churn_pct: 1.9,
              option_b_projected_arr_usd: 5230800,
              option_b_incremental_arr_usd: 474000,
            },
            policy_checks: [
              {
                constraint_id: 'CONSTRAINT-GM-78',
                status: 'pass',
                notes: 'Current revenue-weighted gross margin is 78.58% (>= 78.0% floor) and improves under Option B software add-on mix.',
              },
              {
                constraint_id: 'CONSTRAINT-CHURN-4',
                status: 'pass',
                notes: 'Option B Pro repricing migration churn is modeled at 3.0% (<= 4.0% cap); Starter remains unchanged.',
              },
              {
                constraint_id: 'CONSTRAINT-SLA-4H',
                status: 'remediation_required',
                notes:
                  'Q3 had 4 Enterprise P1 SLA breaches (>4.0h); fund dedicated Enterprise P1 on-call staffing prior to launching the SSO add-on.',
              },
            ],
            citations: [
              {
                source_file: 'interviews/customer_interviews.md',
                quote:
                  'At $65 per seat StrataFlow is noticeably cheaper than FlowPeak at $82, so a modest move to $75 per seat is fine as long as reporting reliability improves.',
              },
              {
                source_file: 'interviews/customer_interviews.md',
                quote:
                  'Starter at $29 per seat fits our small studio budget; any price increase on Starter would push us back to spreadsheets.',
              },
              {
                source_file: 'reports/market_benchmark_2026.md',
                quote:
                  'Option B reprices Pro from $65 to $75 per seat/month (modeled migration churn of 3.0%, retaining 194 of 200 Pro accounts at 10 avg seats) and introduces a $15/seat/month Enterprise SSO & Audit Add-On adopted by 80% of Enterprise accounts (40 of 50 accounts at 40 avg seats), while keeping Starter at $29/seat/month unchanged.',
              },
              {
                source_file: 'docs/sop_policy_constraints.md',
                quote: 'Any approved packaging change must keep portfolio revenue-weighted gross margin at or above 78.0%.',
              },
              {
                source_file: 'docs/sop_policy_constraints.md',
                quote: 'Enterprise tier P1 tickets (including SSO and API latency incidents) must be resolved within 4.0 hours',
              },
            ],
          },
          null,
          2,
        ),
      },
    }),
  ];

  return cachedTasks;
}
