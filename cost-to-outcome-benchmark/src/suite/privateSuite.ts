/**
 * Private `frontier` Suite Bundle Contract, Exporter & Integrity-Checked Loader
 * (`bench-private-suite/1`).
 *
 * The 48 private `frontier` tasks live exclusively in the private repository
 * `Agentic-System-Lab/harness-relay-pro` under `benchmark/private-suite/`.
 * Public `harness-relay` ships only the 40 public tasks (`smoke`, `dev`, `anchor`)
 * plus this loader so operators with access to `harness-relay-pro` can run full
 * 88-task admission and `frontier` campaigns via `--private-suite <dir>` or
 * `BENCH_PRIVATE_SUITE_DIR=<dir>`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256Object } from '../contracts/hashing.ts';
import { SCENARIOS, type ScenarioId } from '../contracts/types.ts';
import { BASE_IDS, type BaseId } from './bases.ts';
import { getDeterministicBaseHashes, type Phase3TaskSpec } from './taskBuilder.ts';

export const PRIVATE_SUITE_SCHEMA_VERSION = 'bench-private-suite/1' as const;
export const PRIVATE_SUITE_SCENARIO_SCHEMA_VERSION = 'bench-private-suite-scenario/1' as const;
export const PRIVATE_SUITE_ENV_VAR = 'BENCH_PRIVATE_SUITE_DIR' as const;
export const PRIVATE_SUITE_REPO_URL = 'https://github.com/Agentic-System-Lab/harness-relay-pro' as const;

export interface PrivateSuiteFileEntry {
  scenario: ScenarioId;
  path: string;
  task_count: number;
  sha256: string;
}

export interface PrivateSuiteManifest {
  schema_version: typeof PRIVATE_SUITE_SCHEMA_VERSION;
  suite: string;
  suite_version: string;
  created_at: string;
  task_count: number;
  scenarios: ScenarioId[];
  files: PrivateSuiteFileEntry[];
  bundle_sha256: string;
}

export interface PrivateSuiteScenarioFile {
  schema_version: typeof PRIVATE_SUITE_SCENARIO_SCHEMA_VERSION;
  scenario: ScenarioId;
  tasks: Phase3TaskSpec[];
}

export interface LoadedPrivateSuiteBundle {
  dir: string;
  manifest: PrivateSuiteManifest;
  tasks: Phase3TaskSpec[];
}

const HARNESS_RELAY_RE = /harness[-_]?relay/i;
const VALID_SCENARIOS = new Set<string>(SCENARIOS);
const VALID_BASES = new Set<string>(BASE_IDS);

function sha256Bytes(content: Buffer | string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function assertSafeRelativePath(relPath: string, label: string): void {
  if (typeof relPath !== 'string' || relPath.trim() === '') {
    throw new Error(`${label} must be a non-empty relative path`);
  }
  if (relPath.includes('\0') || path.isAbsolute(relPath) || path.win32.isAbsolute(relPath)) {
    throw new Error(`${label} must be relative: '${relPath}'`);
  }
  const normalized = path.posix.normalize(relPath.replaceAll('\\', '/'));
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`${label} escapes root: '${relPath}'`);
  }
}

function resolveRegularFileInsideDir(rootDir: string, realRoot: string, relPath: string): string {
  assertSafeRelativePath(relPath, 'Private suite file path');
  const root = path.resolve(rootDir);
  const resolved = path.resolve(root, relPath);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error(`Private suite file path escapes bundle root: '${relPath}'`);
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`Private suite file missing: ${relPath}`);
  }
  // Reject symlinks on the file itself AND verify canonical realpath stays inside realRoot (catches symlinked parent dirs too).
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Private suite entry must be a regular non-symlink file: '${relPath}'`);
  }
  const realFile = fs.realpathSync(resolved);
  if (!realFile.startsWith(realRoot + path.sep)) {
    throw new Error(`Private suite file realpath escapes bundle root: '${relPath}'`);
  }
  return realFile;
}

function referencesHarnessRelay(task: Phase3TaskSpec['task']): boolean {
  if (typeof task.base_repo?.id === 'string' && HARNESS_RELAY_RE.test(task.base_repo.id)) return true;
  if (typeof task.task_id === 'string' && HARNESS_RELAY_RE.test(task.task_id)) return true;
  if (typeof task.task_family_id === 'string' && HARNESS_RELAY_RE.test(task.task_family_id)) return true;
  if (
    task.source === 'relay_history_derived' &&
    typeof task.provenance?.conflict_checked_against === 'string' &&
    HARNESS_RELAY_RE.test(task.provenance.conflict_checked_against)
  ) {
    return true;
  }
  if (typeof task.provenance?.source_conversation_hash === 'string' && HARNESS_RELAY_RE.test(task.provenance.source_conversation_hash)) {
    return true;
  }
  return false;
}

function validatePrivateFrontierTask(spec: Phase3TaskSpec, expectedScenario?: ScenarioId): void {
  if (!spec || typeof spec !== 'object' || !spec.task || typeof spec.task !== 'object') {
    throw new Error('Private suite entry is missing task definition');
  }
  const { task } = spec;
  if (typeof task.task_id !== 'string' || task.task_id.trim() === '') {
    throw new Error('Private suite task has empty task_id');
  }
  if (typeof task.task_family_id !== 'string' || task.task_family_id.trim() === '') {
    throw new Error(`Private suite task '${task.task_id}' has empty task_family_id`);
  }
  if (task.set !== 'frontier') {
    throw new Error(`Private suite task '${task.task_id}' has set='${String(task.set)}' (only 'frontier' is permitted)`);
  }
  if (typeof task.source !== 'string' || task.visibility !== 'private' || task.source.startsWith('public_anchor')) {
    throw new Error(
      `Private suite task '${task.task_id}' violates private visibility/source (visibility='${String(task.visibility)}', source='${String(task.source)}')`,
    );
  }
  if (!VALID_SCENARIOS.has(task.scenario)) {
    throw new Error(`Private suite task '${task.task_id}' has unknown scenario '${String(task.scenario)}'`);
  }
  if (expectedScenario && task.scenario !== expectedScenario) {
    throw new Error(`Private suite task '${task.task_id}' scenario '${task.scenario}' does not match file scenario '${expectedScenario}'`);
  }
  if (!VALID_BASES.has(spec.baseId)) {
    throw new Error(`Private suite task '${task.task_id}' has unknown baseId '${String(spec.baseId)}'`);
  }
  if (!task.base_repo || typeof task.base_repo.id !== 'string' || typeof task.base_repo.expected_base_tree !== 'string') {
    throw new Error(`Private suite task '${task.task_id}' is missing base_repo metadata`);
  }
  if (referencesHarnessRelay(task)) {
    throw new Error(`Option A violation: private frontier task '${task.task_id}' must not reference Harness Relay`);
  }
  if (!Array.isArray(spec.checks) || !spec.checks.some((c) => c && c.required === true)) {
    throw new Error(`Private suite task '${task.task_id}' has no required deterministic check`);
  }
  if (!Array.isArray(task.graders?.deterministic) || !task.graders.deterministic.some((c) => c && c.required === true)) {
    throw new Error(`Private suite task '${task.task_id}' has no required deterministic grader in task.graders`);
  }
  if (!spec.referenceSolution || typeof spec.referenceSolution !== 'object' || Array.isArray(spec.referenceSolution)) {
    throw new Error(`Private suite task '${task.task_id}' has invalid referenceSolution`);
  }
  const refKeys = Object.keys(spec.referenceSolution);
  if (refKeys.length === 0) {
    throw new Error(`Private suite task '${task.task_id}' has empty referenceSolution`);
  }
  for (const relPath of refKeys) {
    assertSafeRelativePath(relPath, `referenceSolution path in '${task.task_id}'`);
    if (typeof spec.referenceSolution[relPath] !== 'string') {
      throw new Error(`Private suite task '${task.task_id}' referenceSolution['${relPath}'] must be a string`);
    }
  }
}

export function resolvePrivateSuiteDir(explicitDir?: string): string | undefined {
  const raw = explicitDir ?? process.env[PRIVATE_SUITE_ENV_VAR];
  if (!raw || raw.trim() === '') return undefined;
  return path.resolve(raw.trim());
}

export function missingPrivateSuiteMessage(context: string): string {
  return (
    `${context}: private 'frontier' tasks are isolated in ${PRIVATE_SUITE_REPO_URL} (benchmark/private-suite) ` +
    `and are not bundled in the public harness-relay repository. ` +
    `Provide --private-suite <path/to/benchmark/private-suite> or set ${PRIVATE_SUITE_ENV_VAR}=<path>.`
  );
}

/**
 * Export a validated set of private `frontier` tasks into a deterministic, SHA-256
 * verified `bench-private-suite/1` directory bundle.
 */
export function exportPrivateSuiteBundle(
  tasks: readonly Phase3TaskSpec[],
  outDir: string,
  options: { createdAt?: string; suite?: string; suiteVersion?: string } = {},
): PrivateSuiteManifest {
  if (tasks.length === 0) {
    throw new Error('Cannot export an empty private frontier suite bundle');
  }

  const seenIds = new Set<string>();
  const byScenario = new Map<ScenarioId, Phase3TaskSpec[]>();

  for (const spec of tasks) {
    validatePrivateFrontierTask(spec);
    if (seenIds.has(spec.task.task_id)) {
      throw new Error(`Duplicate private frontier task_id '${spec.task.task_id}'`);
    }
    seenIds.add(spec.task.task_id);
    const list = byScenario.get(spec.task.scenario) ?? [];
    list.push(spec);
    byScenario.set(spec.task.scenario, list);
  }

  const root = path.resolve(outDir);
  const tasksDir = path.join(root, 'tasks');
  fs.mkdirSync(tasksDir, { recursive: true });

  const presentScenarios = SCENARIOS.filter((s) => byScenario.has(s));
  const files: PrivateSuiteFileEntry[] = [];

  for (const scenario of presentScenarios) {
    const scenarioTasks = [...(byScenario.get(scenario) ?? [])].sort((a, b) => a.task.task_id.localeCompare(b.task.task_id));
    const relPath = `tasks/${scenario}.json`;
    const payload: PrivateSuiteScenarioFile = {
      schema_version: PRIVATE_SUITE_SCENARIO_SCHEMA_VERSION,
      scenario,
      tasks: scenarioTasks,
    };
    const serialized = `${JSON.stringify(payload, null, 2)}\n`;
    fs.writeFileSync(path.join(root, relPath), serialized, 'utf8');
    files.push({
      scenario,
      path: relPath,
      task_count: scenarioTasks.length,
      sha256: sha256Bytes(serialized),
    });
  }

  const suite = options.suite ?? tasks[0]!.task.suite;
  const suiteVersion = options.suiteVersion ?? tasks[0]!.task.suite_version;
  const createdAt = options.createdAt ?? '2026-12-14T00:00:00.000Z';
  const bundleSha256 = sha256Object({
    schema_version: PRIVATE_SUITE_SCHEMA_VERSION,
    suite,
    suite_version: suiteVersion,
    scenarios: presentScenarios,
    files,
  });

  const manifest: PrivateSuiteManifest = {
    schema_version: PRIVATE_SUITE_SCHEMA_VERSION,
    suite,
    suite_version: suiteVersion,
    created_at: createdAt,
    task_count: tasks.length,
    scenarios: presentScenarios,
    files,
    bundle_sha256: bundleSha256,
  };

  fs.writeFileSync(path.join(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

/**
 * Load and cryptographically verify an external `bench-private-suite/1` directory bundle.
 * Fails closed on any missing file, symlink escape, hash mismatch, path traversal, or schema/policy violation.
 */
export function loadPrivateSuiteBundle(bundleDir: string, options: { verifyBaseHashes?: boolean } = {}): LoadedPrivateSuiteBundle {
  const root = path.resolve(bundleDir);
  if (!fs.existsSync(root)) {
    throw new Error(`Private suite directory not found: ${root}`);
  }
  const realRoot = fs.realpathSync(root);
  const manifestRealPath = resolveRegularFileInsideDir(root, realRoot, 'manifest.json');

  const manifest = JSON.parse(fs.readFileSync(manifestRealPath, 'utf8')) as PrivateSuiteManifest;
  if (manifest.schema_version !== PRIVATE_SUITE_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported private suite manifest schema_version '${String(manifest.schema_version)}' (expected '${PRIVATE_SUITE_SCHEMA_VERSION}')`,
    );
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('Private suite manifest contains no scenario task files');
  }
  if (!Array.isArray(manifest.scenarios)) {
    throw new Error('Private suite manifest is missing scenarios[]');
  }

  const fileScenarios = manifest.files.map((f) => f.scenario);
  if (manifest.scenarios.length !== fileScenarios.length || manifest.scenarios.some((sc, idx) => sc !== fileScenarios[idx])) {
    throw new Error('Private suite manifest scenarios[] does not match files[] scenarios');
  }

  const expectedBundleHash = sha256Object({
    schema_version: manifest.schema_version,
    suite: manifest.suite,
    suite_version: manifest.suite_version,
    scenarios: manifest.scenarios,
    files: manifest.files,
  });
  if (manifest.bundle_sha256 !== expectedBundleHash) {
    throw new Error(`Private suite bundle_sha256 mismatch: expected ${expectedBundleHash}, got ${manifest.bundle_sha256}`);
  }

  const tasks: Phase3TaskSpec[] = [];
  const seenIds = new Set<string>();
  const seenScenarios = new Set<string>();
  const seenPaths = new Set<string>();
  const verifyBaseHashes = options.verifyBaseHashes ?? true;

  for (const entry of manifest.files) {
    if (!VALID_SCENARIOS.has(entry.scenario)) {
      throw new Error(`Private suite manifest references unknown scenario '${String(entry.scenario)}'`);
    }
    if (seenScenarios.has(entry.scenario)) {
      throw new Error(`Private suite manifest contains duplicate scenario '${entry.scenario}'`);
    }
    seenScenarios.add(entry.scenario);

    const filePath = resolveRegularFileInsideDir(root, realRoot, entry.path);
    if (seenPaths.has(filePath)) {
      throw new Error(`Private suite manifest contains duplicate file path '${entry.path}'`);
    }
    seenPaths.add(filePath);

    const raw = fs.readFileSync(filePath);
    const actualHash = sha256Bytes(raw);
    if (actualHash !== entry.sha256) {
      throw new Error(`Private suite file SHA-256 mismatch for ${entry.path}: expected ${entry.sha256}, got ${actualHash}`);
    }

    const parsed = JSON.parse(raw.toString('utf8')) as PrivateSuiteScenarioFile;
    if (parsed.schema_version !== PRIVATE_SUITE_SCENARIO_SCHEMA_VERSION) {
      throw new Error(`Invalid scenario file schema_version in ${entry.path}: '${String(parsed.schema_version)}'`);
    }
    if (parsed.scenario !== entry.scenario) {
      throw new Error(`Scenario mismatch in ${entry.path}: expected '${entry.scenario}', got '${String(parsed.scenario)}'`);
    }
    if (!Array.isArray(parsed.tasks) || parsed.tasks.length !== entry.task_count) {
      throw new Error(
        `Task count mismatch in ${entry.path}: manifest says ${entry.task_count}, found ${Array.isArray(parsed.tasks) ? parsed.tasks.length : 'non-array'}`,
      );
    }

    for (const spec of parsed.tasks) {
      validatePrivateFrontierTask(spec, entry.scenario);
      if (seenIds.has(spec.task.task_id)) {
        throw new Error(`Duplicate private frontier task_id '${spec.task.task_id}' in bundle`);
      }
      seenIds.add(spec.task.task_id);

      if (verifyBaseHashes) {
        const localHashes = getDeterministicBaseHashes(spec.baseId as BaseId);
        if (spec.task.base_repo.expected_base_tree !== localHashes.expectedBaseTree) {
          throw new Error(
            `Base tree hash drift for private task '${spec.task.task_id}' (${spec.baseId}): bundle has ${spec.task.base_repo.expected_base_tree}, local materialized base has ${localHashes.expectedBaseTree}`,
          );
        }
      }
      tasks.push(spec);
    }
  }

  if (tasks.length !== manifest.task_count) {
    throw new Error(`Private suite total task_count mismatch: manifest says ${manifest.task_count}, loaded ${tasks.length}`);
  }

  return { dir: realRoot, manifest, tasks };
}
