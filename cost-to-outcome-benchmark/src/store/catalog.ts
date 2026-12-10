/**
 * SQLite (node:sqlite, WAL) Catalog for Cost-to-Outcome Benchmark.
 *
 * Enforces:
 * - Immutable frozen registry entries (grader_freeze, cost_policy, rate_card,
 *   cache_policy, bench_profile, inference_plan) with locked_at timestamps.
 * - Immutable append-only layered records:
 *   ExecutionRecord -> GradeRecord (revisioned) -> CostRecord (measurement_version)
 *   -> LogicalSlotResult (grade_revision_set) -> FrontierRelease (immutable once published).
 * - Write-ahead controller event log for crash recovery and reconciliation (Runner D6, §5.3).
 * - Deduplicated bench-request/1 inbox & status tracking (Blueprint §3.5).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonicalJson, sha256Object } from '../contracts/hashing.ts';
import type {
  BatchPlan,
  BenchRequest,
  BenchRequestStatus,
  ConfigBuildSpec,
  CostRecord,
  ExecutionRecord,
  FrontierRelease,
  GradeRecord,
  LogicalSlotResult,
  SlotManifestEntry,
} from '../contracts/types.ts';

export type FreezeKind = 'grader_freeze' | 'cost_policy' | 'rate_card' | 'cache_policy' | 'bench_profile' | 'inference_plan';

export interface FreezeRecord<T = unknown> {
  kind: FreezeKind;
  id: string;
  locked_at: string;
  content_hash: string;
  payload: T;
}

export interface ControllerEvent {
  seq?: number;
  execution_id: string;
  slot_id: string;
  batch_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export class BenchmarkCatalog {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(storeRoot: string) {
    fs.mkdirSync(storeRoot, { recursive: true });
    this.dbPath = path.join(storeRoot, 'catalog.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS freezes (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        locked_at TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (kind, id)
      );

      CREATE TABLE IF NOT EXISTS builds (
        config_build_id TEXT PRIMARY KEY,
        config_id TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS batches (
        batch_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        slot_manifest_hash TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS slot_manifest (
        slot_id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        config_build_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        trial_index INTEGER NOT NULL,
        run_order INTEGER NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS controller_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        execution_id TEXT NOT NULL,
        slot_id TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS executions (
        execution_id TEXT PRIMARY KEY,
        slot_id TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        config_build_id TEXT NOT NULL,
        execution_index INTEGER NOT NULL,
        validity TEXT NOT NULL,
        terminal_state TEXT,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS grades (
        execution_id TEXT NOT NULL,
        grader_freeze_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (execution_id, grader_freeze_id, revision)
      );

      CREATE TABLE IF NOT EXISTS costs (
        execution_id TEXT NOT NULL,
        measurement_version TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (execution_id, measurement_version)
      );

      CREATE TABLE IF NOT EXISTS slot_results (
        slot_id TEXT NOT NULL,
        grader_freeze_id TEXT NOT NULL,
        grade_revision_set TEXT NOT NULL,
        measurement_version TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (slot_id, grader_freeze_id, grade_revision_set, measurement_version)
      );

      CREATE TABLE IF NOT EXISTS releases (
        release_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bench_requests (
        request_id TEXT PRIMARY KEY,
        dedupe_key TEXT NOT NULL,
        state TEXT NOT NULL,
        priority TEXT NOT NULL,
        request_json TEXT NOT NULL,
        status_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_slot_manifest_batch ON slot_manifest(batch_id, run_order);
      CREATE INDEX IF NOT EXISTS idx_executions_slot ON executions(slot_id, execution_index);
      CREATE INDEX IF NOT EXISTS idx_executions_batch ON executions(batch_id);
      CREATE INDEX IF NOT EXISTS idx_bench_requests_dedupe ON bench_requests(dedupe_key, state);
    `);
  }

  // -------------------------------------------------------------------------
  // Registry Freezes (immutable once locked)
  // -------------------------------------------------------------------------

  saveFreeze<T>(kind: FreezeKind, id: string, payload: T, lockedAt = new Date().toISOString()): FreezeRecord<T> {
    const contentHash = sha256Object(payload);
    const existing = this.getFreeze<T>(kind, id);
    if (existing) {
      if (existing.content_hash !== contentHash) {
        throw new Error(`Cannot mutate locked freeze ${kind}/${id}: content hash mismatch`);
      }
      return existing;
    }
    const record: FreezeRecord<T> = { kind, id, locked_at: lockedAt, content_hash: contentHash, payload };
    this.db
      .prepare('INSERT INTO freezes (kind, id, locked_at, content_hash, payload_json) VALUES (?, ?, ?, ?, ?)')
      .run(kind, id, lockedAt, contentHash, canonicalJson(payload));
    return record;
  }

  getFreeze<T = unknown>(kind: FreezeKind, id: string): FreezeRecord<T> | null {
    const row = this.db
      .prepare('SELECT kind, id, locked_at, content_hash, payload_json FROM freezes WHERE kind = ? AND id = ?')
      .get(kind, id) as { kind: FreezeKind; id: string; locked_at: string; content_hash: string; payload_json: string } | undefined;
    if (!row) return null;
    return {
      kind: row.kind,
      id: row.id,
      locked_at: row.locked_at,
      content_hash: row.content_hash,
      payload: JSON.parse(row.payload_json) as T,
    };
  }

  // -------------------------------------------------------------------------
  // Builds & Batches & Slot Manifest
  // -------------------------------------------------------------------------

  saveBuild(build: ConfigBuildSpec): void {
    this.db
      .prepare('INSERT OR REPLACE INTO builds (config_build_id, config_id, batch_id, payload_json) VALUES (?, ?, ?, ?)')
      .run(build.config_build_id, build.config_id, build.batch_id, canonicalJson(build));
  }

  getBuild(configBuildId: string): ConfigBuildSpec | null {
    const row = this.db.prepare('SELECT payload_json FROM builds WHERE config_build_id = ?').get(configBuildId) as
      { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as ConfigBuildSpec) : null;
  }

  listBuilds(batchId?: string): ConfigBuildSpec[] {
    const rows = (
      batchId
        ? this.db.prepare('SELECT payload_json FROM builds WHERE batch_id = ?').all(batchId)
        : this.db.prepare('SELECT payload_json FROM builds').all()
    ) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as ConfigBuildSpec);
  }

  saveBatch(plan: BatchPlan, manifest: SlotManifestEntry[]): void {
    const existing = this.getBatch(plan.batch_id);
    if (existing && existing.status !== 'draft' && existing.slot_manifest_hash !== plan.slot_manifest_hash) {
      throw new Error(`Cannot alter slot manifest of locked batch ${plan.batch_id}`);
    }
    this.db
      .prepare('INSERT OR REPLACE INTO batches (batch_id, status, slot_manifest_hash, payload_json) VALUES (?, ?, ?, ?)')
      .run(plan.batch_id, plan.status, plan.slot_manifest_hash, canonicalJson(plan));

    if (!existing) {
      const stmt = this.db.prepare(
        'INSERT INTO slot_manifest (slot_id, batch_id, config_build_id, task_id, trial_index, run_order, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      for (const entry of manifest) {
        stmt.run(
          entry.slot_id,
          entry.batch_id,
          entry.config_build_id,
          entry.task_id,
          entry.trial_index,
          entry.run_order,
          canonicalJson(entry),
        );
      }
    }
  }

  updateBatchStatus(batchId: string, status: BatchPlan['status']): void {
    const batch = this.getBatch(batchId);
    if (!batch) throw new Error(`Unknown batch ${batchId}`);
    const updated: BatchPlan = { ...batch, status };
    this.db.prepare('UPDATE batches SET status = ?, payload_json = ? WHERE batch_id = ?').run(status, canonicalJson(updated), batchId);
  }

  getBatch(batchId: string): BatchPlan | null {
    const row = this.db.prepare('SELECT payload_json FROM batches WHERE batch_id = ?').get(batchId) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as BatchPlan) : null;
  }

  getSlotManifest(batchId: string): SlotManifestEntry[] {
    const rows = this.db.prepare('SELECT payload_json FROM slot_manifest WHERE batch_id = ? ORDER BY run_order ASC').all(batchId) as Array<{
      payload_json: string;
    }>;
    return rows.map((r) => JSON.parse(r.payload_json) as SlotManifestEntry);
  }

  // -------------------------------------------------------------------------
  // Write-Ahead Controller Event Log
  // -------------------------------------------------------------------------

  appendControllerEvent(event: Omit<ControllerEvent, 'seq'>): ControllerEvent {
    const res = this.db
      .prepare(
        'INSERT INTO controller_events (execution_id, slot_id, batch_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(event.execution_id, event.slot_id, event.batch_id, event.event_type, canonicalJson(event.payload), event.created_at);
    return { ...event, seq: Number(res.lastInsertRowid) };
  }

  listControllerEvents(batchId: string): ControllerEvent[] {
    const rows = this.db
      .prepare(
        'SELECT seq, execution_id, slot_id, batch_id, event_type, payload_json, created_at FROM controller_events WHERE batch_id = ? ORDER BY seq ASC',
      )
      .all(batchId) as Array<{
      seq: number;
      execution_id: string;
      slot_id: string;
      batch_id: string;
      event_type: string;
      payload_json: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      seq: r.seq,
      execution_id: r.execution_id,
      slot_id: r.slot_id,
      batch_id: r.batch_id,
      event_type: r.event_type,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
      created_at: r.created_at,
    }));
  }

  // -------------------------------------------------------------------------
  // Execution / Grade / Cost / SlotResult (append-only, immutable)
  // -------------------------------------------------------------------------

  saveExecution(record: ExecutionRecord): void {
    const existing = this.getExecution(record.execution_id);
    if (existing) {
      throw new Error(`ExecutionRecord ${record.execution_id} is immutable and already exists`);
    }
    this.db
      .prepare(
        'INSERT INTO executions (execution_id, slot_id, batch_id, config_build_id, execution_index, validity, terminal_state, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        record.execution_id,
        record.slot_id,
        record.batch_id,
        record.config_build_id,
        record.execution_index,
        record.validity,
        record.terminal_state,
        canonicalJson(record),
      );
  }

  getExecution(executionId: string): ExecutionRecord | null {
    const row = this.db.prepare('SELECT payload_json FROM executions WHERE execution_id = ?').get(executionId) as
      { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as ExecutionRecord) : null;
  }

  listExecutionsForBatch(batchId: string): ExecutionRecord[] {
    const rows = this.db.prepare('SELECT payload_json FROM executions WHERE batch_id = ? ORDER BY rowid ASC').all(batchId) as Array<{
      payload_json: string;
    }>;
    return rows.map((r) => JSON.parse(r.payload_json) as ExecutionRecord);
  }

  listExecutionsForSlot(slotId: string): ExecutionRecord[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM executions WHERE slot_id = ? ORDER BY execution_index ASC')
      .all(slotId) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as ExecutionRecord);
  }

  saveGrade(record: GradeRecord): void {
    const existing = this.db
      .prepare('SELECT content_hash FROM grades WHERE execution_id = ? AND grader_freeze_id = ? AND revision = ?')
      .get(record.execution_id, record.grader_freeze_id, record.revision) as { content_hash: string } | undefined;
    if (existing) {
      throw new Error(
        `GradeRecord ${record.execution_id}/${record.grader_freeze_id}/r${record.revision} is immutable; create revision+1 instead`,
      );
    }
    this.db
      .prepare('INSERT INTO grades (execution_id, grader_freeze_id, revision, content_hash, payload_json) VALUES (?, ?, ?, ?, ?)')
      .run(record.execution_id, record.grader_freeze_id, record.revision, record.content_hash, canonicalJson(record));
  }

  getLatestGrade(executionId: string, graderFreezeId: string): GradeRecord | null {
    const row = this.db
      .prepare('SELECT payload_json FROM grades WHERE execution_id = ? AND grader_freeze_id = ? ORDER BY revision DESC LIMIT 1')
      .get(executionId, graderFreezeId) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as GradeRecord) : null;
  }

  listGradeRevisions(executionId: string, graderFreezeId: string): GradeRecord[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM grades WHERE execution_id = ? AND grader_freeze_id = ? ORDER BY revision ASC')
      .all(executionId, graderFreezeId) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as GradeRecord);
  }

  saveCost(record: CostRecord): void {
    const existing = this.db
      .prepare('SELECT content_hash FROM costs WHERE execution_id = ? AND measurement_version = ?')
      .get(record.execution_id, record.measurement_version) as { content_hash: string } | undefined;
    if (existing) {
      if (existing.content_hash === record.content_hash) return;
      throw new Error(`CostRecord ${record.execution_id}/${record.measurement_version} is immutable; bump measurement_version to re-price`);
    }
    this.db
      .prepare('INSERT INTO costs (execution_id, measurement_version, content_hash, payload_json) VALUES (?, ?, ?, ?)')
      .run(record.execution_id, record.measurement_version, record.content_hash, canonicalJson(record));
  }

  getCost(executionId: string, measurementVersion: string): CostRecord | null {
    const row = this.db
      .prepare('SELECT payload_json FROM costs WHERE execution_id = ? AND measurement_version = ?')
      .get(executionId, measurementVersion) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as CostRecord) : null;
  }

  saveSlotResult(result: LogicalSlotResult): void {
    const existing = this.db
      .prepare(
        'SELECT payload_json FROM slot_results WHERE slot_id = ? AND grader_freeze_id = ? AND grade_revision_set = ? AND measurement_version = ?',
      )
      .get(result.slot_id, result.grader_freeze_id, result.grade_revision_set, result.measurement_version) as
      { payload_json: string } | undefined;
    if (existing) {
      if (existing.payload_json === canonicalJson(result)) return;
      throw new Error(
        `SlotResult ${result.slot_id} (${result.grade_revision_set}) is immutable; human override must produce a new grade_revision_set`,
      );
    }
    this.db
      .prepare(
        'INSERT INTO slot_results (slot_id, grader_freeze_id, grade_revision_set, measurement_version, batch_id, payload_json) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        result.slot_id,
        result.grader_freeze_id,
        result.grade_revision_set,
        result.measurement_version,
        result.batch_id,
        canonicalJson(result),
      );
  }

  listSlotResults(batchId: string, graderFreezeId: string, measurementVersion: string): LogicalSlotResult[] {
    const rows = this.db
      .prepare(
        'SELECT payload_json FROM slot_results WHERE batch_id = ? AND grader_freeze_id = ? AND measurement_version = ? ORDER BY rowid ASC',
      )
      .all(batchId, graderFreezeId, measurementVersion) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as LogicalSlotResult);
  }

  // -------------------------------------------------------------------------
  // Releases (immutable once published)
  // -------------------------------------------------------------------------

  saveRelease(release: FrontierRelease): void {
    const existing = this.getRelease(release.release_id);
    if (existing && existing.status === 'published') {
      if (canonicalJson(existing) !== canonicalJson(release)) {
        throw new Error(`Published FrontierRelease ${release.release_id} is immutable`);
      }
      return;
    }
    this.db
      .prepare('INSERT OR REPLACE INTO releases (release_id, status, created_at, payload_json) VALUES (?, ?, ?, ?)')
      .run(release.release_id, release.status, release.created_at, canonicalJson(release));
  }

  getRelease(releaseId: string): FrontierRelease | null {
    const row = this.db.prepare('SELECT payload_json FROM releases WHERE release_id = ?').get(releaseId) as
      { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as FrontierRelease) : null;
  }

  listReleases(): FrontierRelease[] {
    const rows = this.db.prepare('SELECT payload_json FROM releases ORDER BY created_at DESC').all() as Array<{
      payload_json: string;
    }>;
    return rows.map((r) => JSON.parse(r.payload_json) as FrontierRelease);
  }

  // -------------------------------------------------------------------------
  // bench-request/1 Inbox & Deduplication (Blueprint §3.5)
  // -------------------------------------------------------------------------

  private computeRequestDedupeKey(req: BenchRequest): string {
    const targetKey = req.target.config_build_id ? `build:${req.target.config_build_id}` : `key:${canonicalJson(req.target.config_key)}`;
    return `${targetKey}|scenario:${req.scenario ?? '*'}`;
  }

  submitBenchRequest(raw: unknown): { accepted: boolean; request?: BenchRequest; status: BenchRequestStatus } {
    const now = new Date().toISOString();
    const obj = raw as Record<string, unknown>;
    if (!obj || obj.schema_version !== 'bench-request/1') {
      return {
        accepted: false,
        status: {
          request_id: String(obj?.request_id ?? 'unknown'),
          state: 'rejected',
          action: 'none',
          batch_id: null,
          decline_reason: 'Unsupported or missing schema_version (expected bench-request/1)',
          updated_at: now,
        },
      };
    }

    // Forbidden fields check (Blueprint §3.5): never accept task content, user messages, prompts, or meta tasks
    const forbiddenFields = ['prompt', 'prompt_md', 'conversation', 'messages', 'expected_output', 'task_content', 'task_id', 'task_set'];
    for (const field of forbiddenFields) {
      if (field in obj && obj[field] !== undefined) {
        return {
          accepted: false,
          status: {
            request_id: String(obj.request_id ?? 'unknown'),
            state: 'rejected',
            action: 'none',
            batch_id: null,
            decline_reason: `Forbidden field "${field}" in bench-request/1`,
            updated_at: now,
          },
        };
      }
    }

    const req = obj as unknown as BenchRequest;
    const hasBuild = Boolean(req.target?.config_build_id);
    const hasKey = Boolean(req.target?.config_key);
    if (hasBuild === hasKey) {
      return {
        accepted: false,
        status: {
          request_id: req.request_id,
          state: 'rejected',
          action: 'none',
          batch_id: null,
          decline_reason: 'Exactly one of target.config_build_id or target.config_key must be set',
          updated_at: now,
        },
      };
    }

    const actionMap: Record<BenchRequest['reason'], BenchRequestStatus['action']> = {
      review_due: 'targeted_reproduction',
      drift_suspected: 'targeted_reproduction',
      unmeasured: 'smoke_gate_and_delta',
      alias_unresolved: 'smoke_gate_and_delta',
      cost_missing: 'telemetry_fix',
      low_coverage: 'telemetry_fix',
    };
    const action = actionMap[req.reason];
    if (!action) {
      return {
        accepted: false,
        status: {
          request_id: req.request_id,
          state: 'rejected',
          action: 'none',
          batch_id: null,
          decline_reason: `Unknown bench_request reason: ${String(req.reason)}`,
          updated_at: now,
        },
      };
    }

    const dedupeKey = this.computeRequestDedupeKey(req);
    const existingRow = this.db
      .prepare(
        "SELECT request_id, request_json, status_json FROM bench_requests WHERE dedupe_key = ? AND state IN ('received', 'queued', 'scheduled') LIMIT 1",
      )
      .get(dedupeKey) as { request_id: string; request_json: string; status_json: string } | undefined;

    const priorityRank: Record<BenchRequest['priority'], number> = { low: 0, normal: 1, high: 2 };

    if (existingRow) {
      const existingReq = JSON.parse(existingRow.request_json) as BenchRequest;
      const existingStatus = JSON.parse(existingRow.status_json) as BenchRequestStatus;
      const mergedPriority = priorityRank[req.priority] > priorityRank[existingReq.priority] ? req.priority : existingReq.priority;
      const mergedReq: BenchRequest = {
        ...existingReq,
        priority: mergedPriority,
        occurrence_count: existingReq.occurrence_count + Math.max(1, req.occurrence_count),
      };
      const updatedStatus: BenchRequestStatus = { ...existingStatus, updated_at: now };
      this.db
        .prepare('UPDATE bench_requests SET priority = ?, request_json = ?, status_json = ?, updated_at = ? WHERE request_id = ?')
        .run(mergedPriority, canonicalJson(mergedReq), canonicalJson(updatedStatus), now, existingRow.request_id);
      return { accepted: true, request: mergedReq, status: updatedStatus };
    }

    const status: BenchRequestStatus = {
      request_id: req.request_id,
      state: 'queued',
      action,
      batch_id: null,
      decline_reason: null,
      updated_at: now,
    };
    this.db
      .prepare(
        'INSERT INTO bench_requests (request_id, dedupe_key, state, priority, request_json, status_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(req.request_id, dedupeKey, status.state, req.priority, canonicalJson(req), canonicalJson(status), now);
    return { accepted: true, request: req, status };
  }

  listBenchRequests(): Array<{ request: BenchRequest; status: BenchRequestStatus }> {
    const rows = this.db.prepare('SELECT request_json, status_json FROM bench_requests ORDER BY updated_at DESC').all() as Array<{
      request_json: string;
      status_json: string;
    }>;
    return rows.map((r) => ({
      request: JSON.parse(r.request_json) as BenchRequest,
      status: JSON.parse(r.status_json) as BenchRequestStatus,
    }));
  }
}
