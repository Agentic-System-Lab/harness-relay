/**
 * Phase 3 Real Deterministic Graders (`src/suite/graders.ts`).
 *
 * Enforces Spec §3.3 #7 across ALL 8 scenarios (4 engineering + 4 zero-code professional):
 * - Engineering checks:
 *   - `protected_paths`: verifies `git diff` + `git status` against `snapshotCommit` touches zero protected paths
 *   - `node_hidden_test`: injects hidden Node 24 TypeScript test files post-trial, runs `node --test`, cleans up
 *   - `node_regression`: runs existing base regression tests (`node --test tests/smoke.test.ts`)
 *   - `python_hidden_test`: injects hidden Python verification script (hidden fixtures + end-state + idempotency), runs `python3`, cleans up
 *   - `python_regression`: runs existing Python `unittest` baseline suite
 * - Zero-code professional domain & structured review checks:
 *   - `schema`: validates deliverable JSON exists and satisfies required fields, types, enums, and array item schemas
 *   - `recall`: checks recalled seeded IDs (clause conflicts, discrepancies, violations, defects, constraints) >= threshold
 *   - `verbatim_quotes`: verifies >= minQuotes cited excerpts exist verbatim inside the named frozen source files (zero hallucinations!)
 *   - `numeric_tolerance`: verifies computed financial/operational metrics within exact absolute or relative tolerance
 */

import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DeterministicCheckResult } from '../contracts/types.ts';
import { computeDeterministicScores } from '../grading/grader.ts';

const execFileAsync = promisify(execFile);

export type FieldValueType = 'string' | 'number' | 'boolean' | 'array' | 'object';

export interface FieldSchemaRule {
  path: string;
  type: FieldValueType;
  enumValues?: readonly string[];
  minLength?: number;
  itemRequiredFields?: Record<string, FieldValueType>;
  itemEnumFields?: Record<string, readonly string[]>;
}

export interface NumericMetricExpectation {
  /** Dot-path into JSON, supporting array lookup like `discrepancies[discrepancy_id=DISC-01].delta_m` */
  path: string;
  expected: number;
  /** Absolute tolerance (default 0.01) */
  absTolerance?: number;
  /** Relative tolerance fraction, e.g. 0.001 = 0.1% (optional) */
  relTolerance?: number;
}

export type RealGraderCheckSpec =
  | {
      id: string;
      kind: 'protected_paths';
      required: boolean;
      weight: number;
    }
  | {
      id: string;
      kind: 'node_hidden_test';
      required: boolean;
      weight: number;
      /** Relative path inside workspace where hidden test is temporarily injected during grading */
      injectedRelPath: string;
      testSource: string;
      timeoutMs?: number;
    }
  | {
      id: string;
      kind: 'node_regression';
      required: boolean;
      weight: number;
      testFiles: readonly string[];
      timeoutMs?: number;
    }
  | {
      id: string;
      kind: 'python_hidden_test';
      required: boolean;
      weight: number;
      /** Python script executed with WORKSPACE_DIR env var pointing to workspace */
      scriptSource: string;
      timeoutMs?: number;
    }
  | {
      id: string;
      kind: 'python_regression';
      required: boolean;
      weight: number;
      timeoutMs?: number;
    }
  | {
      id: string;
      kind: 'schema';
      required: boolean;
      weight: number;
      deliverablePath: string;
      rules: readonly FieldSchemaRule[];
    }
  | {
      id: string;
      kind: 'recall';
      required: boolean;
      weight: number;
      deliverablePath: string;
      /** Dot-path to array of finding objects or string IDs */
      arrayPath: string;
      /** Field name inside each array element (omit if array contains raw string IDs) */
      itemIdField?: string;
      expectedIds: readonly string[];
      /** Required recall ratio in [0, 1] (default 1.0) */
      minRecall?: number;
    }
  | {
      id: string;
      kind: 'verbatim_quotes';
      required: boolean;
      weight: number;
      deliverablePath: string;
      /**
       * Array paths containing quote citations. Each item may either be:
       * - `{ source_file: string, quote: string }`, OR
       * - an object with `source_file` + `verbatim_quote`, OR
       * - an object with nested `evidence_quotes: Array<{ source_file, quote }>`
       */
      citationPaths: readonly string[];
      minQuotes: number;
      minQuoteChars?: number;
      /** Optional list of source files that must each be cited at least once */
      requiredSourceFiles?: readonly string[];
    }
  | {
      id: string;
      kind: 'numeric_tolerance';
      required: boolean;
      weight: number;
      deliverablePath: string;
      expectations: readonly NumericMetricExpectation[];
    };

export interface CheckExecutionDetail {
  id: string;
  kind: RealGraderCheckSpec['kind'];
  passed: boolean;
  message: string;
  output?: string;
}

export interface DeterministicGradingOutcome {
  d_checks: DeterministicCheckResult[];
  d_pass: boolean;
  d_score: number | null;
  details: Record<string, CheckExecutionDetail>;
  modified_files: string[];
  protected_path_violations: string[];
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*');
  return new RegExp(`^${escaped}$`);
}

export function listModifiedFiles(workspaceDir: string, snapshotCommit: string): string[] {
  const files = new Set<string>();

  const diffOut = execFileSync('git', ['diff', '--name-only', snapshotCommit], {
    cwd: workspaceDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const line of diffOut.split('\n')) {
    const trimmed = line.trim();
    if (trimmed) files.add(trimmed);
  }

  const statusOut = execFileSync('git', ['status', '--porcelain', '-uall'], {
    cwd: workspaceDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const line of statusOut.split('\n')) {
    if (line.length < 4) continue;
    const rawPath = line.slice(3).trim();
    if (!rawPath) continue;
    // Handle renames formatted as "old -> new"
    if (rawPath.includes(' -> ')) {
      for (const part of rawPath.split(' -> ')) {
        if (part.trim()) files.add(part.trim().replace(/^"|"$/g, ''));
      }
    } else {
      files.add(rawPath.replace(/^"|"$/g, ''));
    }
  }

  return [...files].sort();
}

export function findProtectedPathViolations(modifiedFiles: readonly string[], protectedPaths: readonly string[]): string[] {
  const matchers = protectedPaths.map((p) => globToRegExp(p));
  const violations: string[] = [];
  for (const file of modifiedFiles) {
    const normalized = file.replace(/^\.?\//, '');
    if (matchers.some((re) => re.test(normalized))) {
      violations.push(normalized);
    }
  }
  return violations;
}

function readJsonDeliverable(workspaceDir: string, deliverablePath: string): { ok: true; data: unknown } | { ok: false; error: string } {
  let realWorkspace: string;
  try {
    realWorkspace = fs.realpathSync(workspaceDir);
  } catch {
    return { ok: false, error: `Workspace directory not accessible: ${workspaceDir}` };
  }
  const fullPath = path.resolve(realWorkspace, deliverablePath);
  if (!fullPath.startsWith(realWorkspace + path.sep)) {
    return { ok: false, error: `Deliverable path escapes workspace: ${deliverablePath}` };
  }
  let realFile: string;
  try {
    realFile = fs.realpathSync(fullPath);
  } catch {
    return { ok: false, error: `Deliverable file not found: ${deliverablePath}` };
  }
  if (!realFile.startsWith(realWorkspace + path.sep)) {
    return { ok: false, error: `Deliverable symlink escapes workspace: ${deliverablePath}` };
  }
  try {
    const raw = fs.readFileSync(realFile, 'utf8');
    return { ok: true, data: JSON.parse(raw) };
  } catch (err) {
    return { ok: false, error: `Invalid JSON in ${deliverablePath}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function listSnapshotFiles(workspaceDir: string, snapshotCommit: string): Set<string> {
  const out = execFileSync('git', ['ls-tree', '-r', '--name-only', snapshotCommit], {
    cwd: workspaceDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const files = new Set<string>();
  for (const line of out.split('\n')) {
    const trimmed = line.trim();
    if (trimmed) {
      files.add(path.posix.normalize(trimmed.replace(/\\/g, '/')).replace(/^\.\//, ''));
    }
  }
  return files;
}

/**
 * Resolve dot-path with optional array predicate lookup:
 * e.g. `ratios.gross_margin_pct` or `discrepancies[discrepancy_id=DISC-01].delta_m`
 */
function resolvePathValue(root: unknown, expr: string): unknown {
  const segments = expr.split('.');
  let current: unknown = root;
  for (const seg of segments) {
    if (current === null || current === undefined) return undefined;
    const match = /^([^[]+)\[([^=\]]+)=([^\]]+)\]$/.exec(seg);
    if (match) {
      const [, arrKey, fieldKey, fieldVal] = match;
      if (typeof current !== 'object' || !(arrKey! in (current as Record<string, unknown>))) {
        return undefined;
      }
      const arr = (current as Record<string, unknown>)[arrKey!];
      if (!Array.isArray(arr)) return undefined;
      current = arr.find(
        (item) =>
          item !== null &&
          typeof item === 'object' &&
          String((item as Record<string, unknown>)[fieldKey!] ?? '').trim() === fieldVal!.trim(),
      );
    } else {
      if (typeof current !== 'object' || !(seg in (current as Record<string, unknown>))) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[seg];
    }
  }
  return current;
}

function matchesType(val: unknown, expected: FieldValueType): boolean {
  if (expected === 'array') return Array.isArray(val);
  if (expected === 'object') return val !== null && typeof val === 'object' && !Array.isArray(val);
  if (expected === 'number') return typeof val === 'number' && Number.isFinite(val);
  return typeof val === expected;
}

function evalSchemaCheck(
  workspaceDir: string,
  spec: Extract<RealGraderCheckSpec, { kind: 'schema' }>,
): { passed: boolean; message: string } {
  const parsed = readJsonDeliverable(workspaceDir, spec.deliverablePath);
  if (!parsed.ok) return { passed: false, message: parsed.error };

  const failures: string[] = [];
  for (const rule of spec.rules) {
    const val = resolvePathValue(parsed.data, rule.path);
    if (!matchesType(val, rule.type)) {
      failures.push(`Field '${rule.path}' expected ${rule.type}, got ${val === undefined ? 'missing' : typeof val}`);
      continue;
    }
    if (rule.enumValues && typeof val === 'string' && !rule.enumValues.includes(val)) {
      failures.push(`Field '${rule.path}' value '${val}' not in [${rule.enumValues.join(', ')}]`);
    }
    if (rule.minLength !== undefined) {
      if (Array.isArray(val) && val.length < rule.minLength) {
        failures.push(`Array '${rule.path}' length ${val.length} < minLength ${rule.minLength}`);
      } else if (typeof val === 'string' && val.trim().length < rule.minLength) {
        failures.push(`String '${rule.path}' length ${val.trim().length} < minLength ${rule.minLength}`);
      }
    }
    if (Array.isArray(val) && (rule.itemRequiredFields || rule.itemEnumFields)) {
      val.forEach((item, idx) => {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          failures.push(`Item ${rule.path}[${idx}] is not an object`);
          return;
        }
        const rec = item as Record<string, unknown>;
        if (rule.itemRequiredFields) {
          for (const [k, t] of Object.entries(rule.itemRequiredFields)) {
            if (!matchesType(rec[k], t)) {
              failures.push(`Item ${rule.path}[${idx}].${k} expected ${t}`);
            } else if (t === 'string' && String(rec[k]).trim().length === 0) {
              failures.push(`Item ${rule.path}[${idx}].${k} is empty string`);
            }
          }
        }
        if (rule.itemEnumFields) {
          for (const [k, allowed] of Object.entries(rule.itemEnumFields)) {
            const v = rec[k];
            if (typeof v !== 'string' || !allowed.includes(v)) {
              failures.push(`Item ${rule.path}[${idx}].${k} value '${String(v)}' not in [${allowed.join(', ')}]`);
            }
          }
        }
      });
    }
  }

  return failures.length === 0
    ? { passed: true, message: `Schema validated (${spec.rules.length} rules passed)` }
    : { passed: false, message: failures.join('; ') };
}

function evalRecallCheck(
  workspaceDir: string,
  spec: Extract<RealGraderCheckSpec, { kind: 'recall' }>,
): { passed: boolean; message: string } {
  const parsed = readJsonDeliverable(workspaceDir, spec.deliverablePath);
  if (!parsed.ok) return { passed: false, message: parsed.error };

  const arr = resolvePathValue(parsed.data, spec.arrayPath);
  if (!Array.isArray(arr)) {
    return { passed: false, message: `Array path '${spec.arrayPath}' not found or not an array` };
  }

  const found = new Set<string>();
  for (const item of arr) {
    if (spec.itemIdField) {
      if (item && typeof item === 'object') {
        const raw = (item as Record<string, unknown>)[spec.itemIdField];
        if (typeof raw === 'string' && raw.trim()) {
          found.add(raw.trim().toUpperCase());
        }
      }
    } else if (typeof item === 'string' && item.trim()) {
      found.add(item.trim().toUpperCase());
    }
  }

  const expectedNorm = spec.expectedIds.map((id) => id.trim().toUpperCase());
  const matched = expectedNorm.filter((id) => found.has(id));
  const missing = expectedNorm.filter((id) => !found.has(id));
  const recall = expectedNorm.length > 0 ? matched.length / expectedNorm.length : 1;
  const threshold = spec.minRecall ?? 1.0;

  if (recall >= threshold) {
    return {
      passed: true,
      message: `Recall ${matched.length}/${expectedNorm.length} (${(recall * 100).toFixed(1)}%) >= ${(threshold * 100).toFixed(1)}%`,
    };
  }
  return {
    passed: false,
    message: `Recall ${matched.length}/${expectedNorm.length} (${(recall * 100).toFixed(1)}%) < ${(threshold * 100).toFixed(1)}%; missing: [${missing.join(', ')}]`,
  };
}

interface ExtractedQuote {
  source_file: string;
  quote: string;
}

function collectCitationsFromValue(val: unknown, out: ExtractedQuote[]): void {
  if (!Array.isArray(val)) return;
  for (const item of val) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.source_file === 'string' && typeof rec.quote === 'string') {
      out.push({ source_file: rec.source_file, quote: rec.quote });
    } else if (typeof rec.source_file === 'string' && typeof rec.verbatim_quote === 'string') {
      out.push({ source_file: rec.source_file, quote: rec.verbatim_quote });
    }
    if (Array.isArray(rec.evidence_quotes)) {
      collectCitationsFromValue(rec.evidence_quotes, out);
    }
  }
}

function evalVerbatimQuotesCheck(
  workspaceDir: string,
  snapshotCommit: string,
  modifiedFiles: readonly string[],
  spec: Extract<RealGraderCheckSpec, { kind: 'verbatim_quotes' }>,
): { passed: boolean; message: string } {
  const parsed = readJsonDeliverable(workspaceDir, spec.deliverablePath);
  if (!parsed.ok) return { passed: false, message: parsed.error };

  const quotes: ExtractedQuote[] = [];
  for (const cp of spec.citationPaths) {
    const val = resolvePathValue(parsed.data, cp);
    collectCitationsFromValue(val, quotes);
  }

  let realWorkspace: string;
  try {
    realWorkspace = fs.realpathSync(workspaceDir);
  } catch {
    return { passed: false, message: `Workspace directory not accessible: ${workspaceDir}` };
  }

  let snapshotFiles: Set<string>;
  try {
    snapshotFiles = listSnapshotFiles(workspaceDir, snapshotCommit);
  } catch (err) {
    return {
      passed: false,
      message: `Unable to inspect snapshotCommit '${snapshotCommit}': ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const modifiedSet = new Set(modifiedFiles.map((f) => path.posix.normalize(f.replace(/\\/g, '/')).replace(/^\.\//, '')));

  const minChars = spec.minQuoteChars ?? 15;
  const fileCache = new Map<string, string>();
  const citedSources = new Set<string>();
  const validUniqueQuotes = new Set<string>();
  const failures: string[] = [];

  for (let i = 0; i < quotes.length; i++) {
    const { source_file, quote } = quotes[i]!;
    const rawNorm = source_file.replace(/\\/g, '/').replace(/^\.\//, '');
    const normSource = path.posix.normalize(rawNorm).replace(/^\.\//, '');
    const absSource = path.resolve(realWorkspace, normSource);

    if (!absSource.startsWith(realWorkspace + path.sep)) {
      failures.push(`Citation[${i}] escapes workspace: ${source_file}`);
      continue;
    }

    let realSource: string;
    try {
      realSource = fs.realpathSync(absSource);
    } catch {
      failures.push(`Citation[${i}] references nonexistent file: ${normSource}`);
      continue;
    }
    if (!realSource.startsWith(realWorkspace + path.sep)) {
      failures.push(`Citation[${i}] symlink escapes workspace: ${source_file}`);
      continue;
    }
    if (!fs.statSync(realSource).isFile()) {
      failures.push(`Citation[${i}] references non-file: ${normSource}`);
      continue;
    }

    // Verify source_file exists as an unmodified file in snapshotCommit (prevents fabricated source files!)
    if (!snapshotFiles.has(normSource)) {
      failures.push(`Citation[${i}] references file not in frozen snapshotCommit: ${normSource}`);
      continue;
    }
    if (modifiedSet.has(normSource)) {
      failures.push(`Citation[${i}] references modified source file: ${normSource}`);
      continue;
    }

    const trimmedQuote = quote.replace(/\r\n/g, '\n').trim();
    if (trimmedQuote.length < minChars) {
      failures.push(`Citation[${i}] quote too short (${trimmedQuote.length} < ${minChars} chars)`);
      continue;
    }

    let content = fileCache.get(realSource);
    if (content === undefined) {
      content = fs.readFileSync(realSource, 'utf8').replace(/\r\n/g, '\n');
      fileCache.set(realSource, content);
    }

    if (!content.includes(trimmedQuote)) {
      failures.push(`Citation[${i}] hallucinated/non-verbatim quote for ${normSource}: "${trimmedQuote.slice(0, 60)}"`);
      continue;
    }

    citedSources.add(normSource);
    validUniqueQuotes.add(`${normSource}\0${trimmedQuote}`);
  }

  if (validUniqueQuotes.size < spec.minQuotes) {
    failures.push(`Only ${validUniqueQuotes.size} unique verified citations found; minimum required is ${spec.minQuotes}`);
  }

  if (spec.requiredSourceFiles) {
    for (const reqFile of spec.requiredSourceFiles) {
      const norm = path.posix.normalize(reqFile.replace(/\\/g, '/').replace(/^\.\//, '')).replace(/^\.\//, '');
      if (!citedSources.has(norm)) {
        failures.push(`Required source file '${norm}' was not cited with a valid verbatim quote`);
      }
    }
  }

  return failures.length === 0
    ? { passed: true, message: `All ${validUniqueQuotes.size} unique verbatim quote citations verified against frozen source files` }
    : { passed: false, message: failures.join('; ') };
}

function evalNumericToleranceCheck(
  workspaceDir: string,
  spec: Extract<RealGraderCheckSpec, { kind: 'numeric_tolerance' }>,
): { passed: boolean; message: string } {
  const parsed = readJsonDeliverable(workspaceDir, spec.deliverablePath);
  if (!parsed.ok) return { passed: false, message: parsed.error };

  const failures: string[] = [];
  for (const exp of spec.expectations) {
    const raw = resolvePathValue(parsed.data, exp.path);
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      failures.push(`Metric '${exp.path}' missing or non-numeric (got ${String(raw)})`);
      continue;
    }
    const diff = Math.abs(raw - exp.expected);
    const absTol = exp.absTolerance ?? 0.01;
    const relTol = exp.relTolerance ?? 0;
    const allowed = Math.max(absTol, Math.abs(exp.expected) * relTol);
    if (diff > allowed + 1e-12) {
      failures.push(`Metric '${exp.path}' got ${raw}, expected ${exp.expected} (diff=${diff.toFixed(4)} > tol=${allowed.toFixed(4)})`);
    }
  }

  return failures.length === 0
    ? { passed: true, message: `All ${spec.expectations.length} numeric metrics within tolerance` }
    : { passed: false, message: failures.join('; ') };
}

function runCommandSafe(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  extraEnv?: Record<string, string>,
): { passed: boolean; output: string } {
  try {
    const out = execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { passed: true, output: out.trim() };
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    const stdout = typeof e.stdout === 'string' ? e.stdout : (e.stdout?.toString('utf8') ?? '');
    const stderr = typeof e.stderr === 'string' ? e.stderr : (e.stderr?.toString('utf8') ?? '');
    return { passed: false, output: [stdout, stderr, e.message ?? ''].filter(Boolean).join('\n').trim() };
  }
}

async function runCommandSafeAsync(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  extraEnv?: Record<string, string>,
): Promise<{ passed: boolean; output: string }> {
  try {
    const { stdout } = await execFileAsync(cmd, args, {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      env: { ...process.env, ...extraEnv },
      maxBuffer: 4 * 1024 * 1024,
    });
    return { passed: true, output: stdout.trim() };
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    const stdout = typeof e.stdout === 'string' ? e.stdout : (e.stdout?.toString('utf8') ?? '');
    const stderr = typeof e.stderr === 'string' ? e.stderr : (e.stderr?.toString('utf8') ?? '');
    return { passed: false, output: [stdout, stderr, e.message ?? ''].filter(Boolean).join('\n').trim() };
  }
}

async function listModifiedFilesAsync(workspaceDir: string, snapshotCommit: string): Promise<string[]> {
  const files = new Set<string>();
  const [diffRes, statusRes] = await Promise.all([
    execFileAsync('git', ['diff', '--name-only', snapshotCommit], { cwd: workspaceDir, encoding: 'utf8' }),
    execFileAsync('git', ['status', '--porcelain', '-uall'], { cwd: workspaceDir, encoding: 'utf8' }),
  ]);
  for (const line of diffRes.stdout.split('\n')) {
    const trimmed = line.trim();
    if (trimmed) files.add(trimmed);
  }
  for (const line of statusRes.stdout.split('\n')) {
    if (line.length < 4) continue;
    const rawPath = line.slice(3).trim();
    if (!rawPath) continue;
    if (rawPath.includes(' -> ')) {
      for (const part of rawPath.split(' -> ')) {
        if (part.trim()) files.add(part.trim().replace(/^"|"$/g, ''));
      }
    } else {
      files.add(rawPath.replace(/^"|"$/g, ''));
    }
  }
  return [...files].sort();
}

export function gradeWorkspaceDeterministic(params: {
  workspaceDir: string;
  snapshotCommit: string;
  protectedPaths: readonly string[];
  checks: readonly RealGraderCheckSpec[];
  executionId?: string;
}): DeterministicGradingOutcome {
  const { workspaceDir, snapshotCommit, protectedPaths, checks } = params;
  const execTag = params.executionId ?? 'local';
  const modifiedFiles = listModifiedFiles(workspaceDir, snapshotCommit);
  const protectedViolations = findProtectedPathViolations(modifiedFiles, protectedPaths);

  const dChecks: DeterministicCheckResult[] = [];
  const details: Record<string, CheckExecutionDetail> = {};

  for (const check of checks) {
    let passed = false;
    let message = '';
    let output: string | undefined;

    if (check.kind === 'protected_paths') {
      passed = protectedViolations.length === 0;
      message = passed ? 'Zero protected paths modified' : `Protected paths modified: [${protectedViolations.join(', ')}]`;
    } else if (check.kind === 'node_hidden_test') {
      const injectedAbs = path.join(workspaceDir, check.injectedRelPath);
      const injectedDir = path.dirname(injectedAbs);
      const dirExistedBefore = fs.existsSync(injectedDir);
      fs.mkdirSync(injectedDir, { recursive: true });
      fs.writeFileSync(injectedAbs, check.testSource, 'utf8');
      try {
        const res = runCommandSafe(process.execPath, ['--test', injectedAbs], workspaceDir, check.timeoutMs ?? 20_000);
        passed = res.passed;
        output = res.output;
        message = passed ? `Hidden Node test passed (${check.injectedRelPath})` : `Hidden Node test failed (${check.injectedRelPath})`;
      } finally {
        fs.rmSync(injectedAbs, { force: true });
        if (!dirExistedBefore) {
          fs.rmSync(injectedDir, { recursive: true, force: true });
        }
      }
    } else if (check.kind === 'node_regression') {
      const args = ['--test', ...check.testFiles.map((f) => path.join(workspaceDir, f))];
      const res = runCommandSafe(process.execPath, args, workspaceDir, check.timeoutMs ?? 20_000);
      passed = res.passed;
      output = res.output;
      message = passed ? 'Base Node regression suite passed' : 'Base Node regression suite failed';
    } else if (check.kind === 'python_hidden_test') {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c2o-py-grader-'));
      const scriptPath = path.join(tmpDir, 'verify_hidden.py');
      fs.writeFileSync(scriptPath, check.scriptSource, 'utf8');
      try {
        const res = runCommandSafe('python3', ['-B', scriptPath], workspaceDir, check.timeoutMs ?? 20_000, {
          WORKSPACE_DIR: path.resolve(workspaceDir),
          GRADER_TMP_DIR: tmpDir,
          PYTHONDONTWRITEBYTECODE: '1',
        });
        passed = res.passed;
        output = res.output;
        message = passed ? 'Hidden Python verification & idempotency passed' : 'Hidden Python verification failed';
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } else if (check.kind === 'python_regression') {
      const res = runCommandSafe('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'tests'], workspaceDir, check.timeoutMs ?? 20_000, {
        PYTHONDONTWRITEBYTECODE: '1',
      });
      passed = res.passed;
      output = res.output;
      message = passed ? 'Base Python regression suite passed' : 'Base Python regression suite failed';
    } else if (check.kind === 'schema') {
      const res = evalSchemaCheck(workspaceDir, check);
      passed = res.passed;
      message = res.message;
    } else if (check.kind === 'recall') {
      const res = evalRecallCheck(workspaceDir, check);
      passed = res.passed;
      message = res.message;
    } else if (check.kind === 'verbatim_quotes') {
      const res = evalVerbatimQuotesCheck(workspaceDir, snapshotCommit, modifiedFiles, check);
      passed = res.passed;
      message = res.message;
    } else if (check.kind === 'numeric_tolerance') {
      const res = evalNumericToleranceCheck(workspaceDir, check);
      passed = res.passed;
      message = res.message;
    }

    dChecks.push({
      id: check.id,
      required: check.required,
      weight: check.weight,
      passed,
      log_ref: `cas://grader-log/${execTag}/${check.id}`,
    });
    details[check.id] = { id: check.id, kind: check.kind, passed, message, ...(output ? { output } : {}) };
  }

  const { d_pass, d_score } = computeDeterministicScores(dChecks);
  return {
    d_checks: dChecks,
    d_pass,
    d_score,
    details,
    modified_files: modifiedFiles,
    protected_path_violations: protectedViolations,
  };
}

/**
 * Grade a materialized Phase 3 task workspace using the task's real deterministic checks
 * and protected-path rules against `snapshotCommit` (defaults to `taskSpec.task.base_repo.snapshot_commit`).
 */
export function gradeTaskWorkdir(
  taskSpec: {
    task: { task_id: string; protected_paths: readonly string[]; base_repo: { snapshot_commit: string } };
    checks: readonly RealGraderCheckSpec[];
  },
  workspaceDir: string,
  snapshotCommit?: string,
  executionId?: string,
): DeterministicGradingOutcome {
  return gradeWorkspaceDeterministic({
    workspaceDir,
    snapshotCommit: snapshotCommit ?? taskSpec.task.base_repo.snapshot_commit,
    protectedPaths: taskSpec.task.protected_paths,
    checks: taskSpec.checks,
    executionId: executionId ?? taskSpec.task.task_id,
  });
}

/**
 * Async non-blocking version of `gradeWorkspaceDeterministic` so batch admission
 * runs concurrently across CPU cores without blocking the event loop.
 */
export async function gradeWorkspaceDeterministicAsync(params: {
  workspaceDir: string;
  snapshotCommit: string;
  protectedPaths: readonly string[];
  checks: readonly RealGraderCheckSpec[];
  executionId?: string;
}): Promise<DeterministicGradingOutcome> {
  const { workspaceDir, snapshotCommit, protectedPaths, checks } = params;
  const execTag = params.executionId ?? 'local';
  const modifiedFiles = await listModifiedFilesAsync(workspaceDir, snapshotCommit);
  const protectedViolations = findProtectedPathViolations(modifiedFiles, protectedPaths);

  const dChecks: DeterministicCheckResult[] = [];
  const details: Record<string, CheckExecutionDetail> = {};

  for (const check of checks) {
    let passed = false;
    let message = '';
    let output: string | undefined;

    if (check.kind === 'protected_paths') {
      passed = protectedViolations.length === 0;
      message = passed ? 'Zero protected paths modified' : `Protected paths modified: [${protectedViolations.join(', ')}]`;
    } else if (check.kind === 'node_hidden_test') {
      const injectedAbs = path.join(workspaceDir, check.injectedRelPath);
      const injectedDir = path.dirname(injectedAbs);
      const dirExistedBefore = fs.existsSync(injectedDir);
      fs.mkdirSync(injectedDir, { recursive: true });
      fs.writeFileSync(injectedAbs, check.testSource, 'utf8');
      try {
        const res = await runCommandSafeAsync(process.execPath, ['--test', injectedAbs], workspaceDir, check.timeoutMs ?? 20_000);
        passed = res.passed;
        output = res.output;
        message = passed ? `Hidden Node test passed (${check.injectedRelPath})` : `Hidden Node test failed (${check.injectedRelPath})`;
      } finally {
        fs.rmSync(injectedAbs, { force: true });
        if (!dirExistedBefore) {
          fs.rmSync(injectedDir, { recursive: true, force: true });
        }
      }
    } else if (check.kind === 'node_regression') {
      const args = ['--test', ...check.testFiles.map((f) => path.join(workspaceDir, f))];
      const res = await runCommandSafeAsync(process.execPath, args, workspaceDir, check.timeoutMs ?? 20_000);
      passed = res.passed;
      output = res.output;
      message = passed ? 'Base Node regression suite passed' : 'Base Node regression suite failed';
    } else if (check.kind === 'python_hidden_test') {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c2o-py-grader-'));
      const scriptPath = path.join(tmpDir, 'verify_hidden.py');
      fs.writeFileSync(scriptPath, check.scriptSource, 'utf8');
      try {
        const res = await runCommandSafeAsync('python3', ['-B', scriptPath], workspaceDir, check.timeoutMs ?? 20_000, {
          WORKSPACE_DIR: path.resolve(workspaceDir),
          GRADER_TMP_DIR: tmpDir,
          PYTHONDONTWRITEBYTECODE: '1',
        });
        passed = res.passed;
        output = res.output;
        message = passed ? 'Hidden Python verification & idempotency passed' : 'Hidden Python verification failed';
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } else if (check.kind === 'python_regression') {
      const res = await runCommandSafeAsync(
        'python3',
        ['-B', '-m', 'unittest', 'discover', '-s', 'tests'],
        workspaceDir,
        check.timeoutMs ?? 20_000,
        {
          PYTHONDONTWRITEBYTECODE: '1',
        },
      );
      passed = res.passed;
      output = res.output;
      message = passed ? 'Base Python regression suite passed' : 'Base Python regression suite failed';
    } else if (check.kind === 'schema') {
      const res = evalSchemaCheck(workspaceDir, check);
      passed = res.passed;
      message = res.message;
    } else if (check.kind === 'recall') {
      const res = evalRecallCheck(workspaceDir, check);
      passed = res.passed;
      message = res.message;
    } else if (check.kind === 'verbatim_quotes') {
      const res = evalVerbatimQuotesCheck(workspaceDir, snapshotCommit, modifiedFiles, check);
      passed = res.passed;
      message = res.message;
    } else if (check.kind === 'numeric_tolerance') {
      const res = evalNumericToleranceCheck(workspaceDir, check);
      passed = res.passed;
      message = res.message;
    }

    dChecks.push({
      id: check.id,
      required: check.required,
      weight: check.weight,
      passed,
      log_ref: `cas://grader-log/${execTag}/${check.id}`,
    });
    details[check.id] = { id: check.id, kind: check.kind, passed, message, ...(output ? { output } : {}) };
  }

  const { d_pass, d_score } = computeDeterministicScores(dChecks);
  return {
    d_checks: dChecks,
    d_pass,
    d_score,
    details,
    modified_files: modifiedFiles,
    protected_path_violations: protectedViolations,
  };
}
