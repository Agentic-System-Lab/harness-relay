import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256Object } from '../src/contracts/hashing.ts';
import { SCENARIOS, type TaskDefinition } from '../src/contracts/types.ts';
import { applySolutionOverlays, runSuiteAdmissionAsync, validateSuiteGovernance } from '../src/suite/admission.ts';
import { BASE_IDS, materializeAllBases, materializeBase } from '../src/suite/bases.ts';
import { gradeWorkspaceDeterministic } from '../src/suite/graders.ts';
import {
  exportPrivateSuiteBundle,
  loadPrivateSuiteBundle,
  PRIVATE_SUITE_ENV_VAR,
  PRIVATE_SUITE_SCHEMA_VERSION,
} from '../src/suite/privateSuite.ts';
import { getPhase3PilotTasks, getPublicPilotTasks, type Phase3TaskSpec } from '../src/suite/tasks.ts';

function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('Phase 3: Real Pilot Suite v0 Materializer, Deterministic Graders & Admission Gate', () => {
  it('deterministically materializes all 6 bases (B1–B6) with identical snapshotCommit and expectedBaseTree across runs', () => {
    withTempDir('c2o-det-a-', (dirA) => {
      withTempDir('c2o-det-b-', (dirB) => {
        const matA = materializeAllBases(dirA);
        const matB = materializeAllBases(dirB);

        for (const baseId of BASE_IDS) {
          expect(matA[baseId].fileCount).toBeGreaterThan(0);
          expect(matA[baseId].snapshotCommit).toMatch(/^[0-9a-f]{40}$/);
          expect(matA[baseId].expectedBaseTree).toMatch(/^[0-9a-f]{40}$/);
          expect(matA[baseId].snapshotCommit).toBe(matB[baseId].snapshotCommit);
          expect(matA[baseId].expectedBaseTree).toBe(matB[baseId].expectedBaseTree);
        }
      });
    });
  });

  it(
    'keeps public repo strictly free of private frontier tasks and passes full 40-task public governance & 3/3 reference admission across ALL 8 scenarios (16 smoke, 16 dev, 8 anchor)',
    { timeout: 60_000 },
    async () => {
      const publicTasks = getPublicPilotTasks();
      expect(publicTasks.length).toBe(40);
      expect(publicTasks.filter((t) => t.task.set === 'frontier')).toHaveLength(0);

      const coveredScenarios = new Set(publicTasks.map((t) => t.task.scenario));
      expect(coveredScenarios.size).toBe(SCENARIOS.length);

      // Distinct task_family_id across all 40 public tasks
      const allFamilies = new Set(publicTasks.map((t) => t.task.task_family_id));
      expect(allFamilies.size).toBe(40);

      // Realistic difficulty spread across L1-L4
      const allDifficulties = new Set(publicTasks.map((t) => t.task.difficulty));
      expect([...allDifficulties].sort()).toEqual(['L1', 'L2', 'L3', 'L4']);

      // HIGH-3: smoke + dev difficulty spread covers all L1-L4 strata for budget calibration
      const smokeTasks = publicTasks.filter((t) => t.task.set === 'smoke');
      const devTasks = publicTasks.filter((t) => t.task.set === 'dev');
      const smokeDevByDiff = { L1: 0, L2: 0, L3: 0, L4: 0 };
      for (const t of [...smokeTasks, ...devTasks]) {
        smokeDevByDiff[t.task.difficulty]++;
      }
      expect(smokeDevByDiff.L1).toBeGreaterThanOrEqual(8);
      expect(smokeDevByDiff.L2).toBeGreaterThanOrEqual(8);
      expect(smokeDevByDiff.L3).toBeGreaterThanOrEqual(6);
      expect(smokeDevByDiff.L4).toBeGreaterThanOrEqual(8);
      expect(new Set(smokeTasks.map((t) => t.task.difficulty))).toEqual(new Set(['L1', 'L2']));
      expect(new Set(devTasks.map((t) => t.task.difficulty))).toEqual(new Set(['L2', 'L3', 'L4']));

      // Exact anchor provenance check
      const anchors = publicTasks.filter((t) => t.task.set === 'anchor');
      expect(anchors.length).toBe(8);
      for (const a of anchors) {
        expect(a.task.source.startsWith('public_anchor:')).toBe(true);
        expect(a.task.visibility).toBe('public_anchor');
      }

      const report = await runSuiteAdmissionAsync(publicTasks, { runs: 3 });
      expect(report.governance.passed).toBe(true);
      expect(report.governance.warnings).toEqual([]);
      expect(report.governance.summary.totalTasks).toBe(40);
      expect(report.governance.summary.bySet.frontier).toBe(0);
      expect(report.governance.summary.bySet.smoke).toBe(16);
      expect(report.governance.summary.bySet.dev).toBe(16);
      expect(report.governance.summary.bySet.anchor).toBe(8);
      expect(report.governance.summary.engineeringCount).toBe(20);
      expect(report.governance.summary.professionalCount).toBe(20);
      for (const sc of SCENARIOS) {
        expect(report.governance.summary.byScenario[sc]).toBe(5);
      }
      expect(report.passed).toBe(true);

      for (const r of report.results) {
        expect(r.basePasses, `${r.task_id} unmodified base should fail`).toBe(false);
        expect(r.referencePasses, `${r.task_id} reference should pass 3/3`).toBe(3);
        expect(r.protectedViolations, `${r.task_id} should have zero protected-path violations`).toEqual([]);
        expect(r.passed, `${r.task_id} admission should pass`).toBe(true);
      }

      // If an operator runs with BENCH_PRIVATE_SUITE_DIR pointing at harness-relay-pro, verify full 88-task admission too.
      if (process.env[PRIVATE_SUITE_ENV_VAR]) {
        const fullTasks = getPhase3PilotTasks();
        expect(fullTasks.length).toBe(88);
        const fullReport = await runSuiteAdmissionAsync(fullTasks, { runs: 3 });
        expect(fullReport.governance.passed).toBe(true);
        expect(fullReport.governance.summary.bySet.frontier).toBe(48);
        expect(fullReport.passed).toBe(true);
      }
    },
  );

  it('private frontier suite loader enforces SHA-256 integrity, path containment, Option A, and fail-closed absence', () => {
    const publicTasks = getPublicPilotTasks();
    const synthFrontier: Phase3TaskSpec[] = SCENARIOS.map((sc) => {
      const dev = publicTasks.find((t) => t.task.scenario === sc && t.task.set === 'dev')!;
      return {
        ...dev,
        task: {
          ...dev.task,
          task_id: `fr-${sc}-synth-01`,
          task_family_id: `fam-fr-${sc}-synth-01`,
          set: 'frontier',
          visibility: 'private',
          source: 'private_authored',
        },
      };
    });

    // Fail closed when requirePrivateFrontier=true and no dir/env is configured
    const prevEnv = process.env[PRIVATE_SUITE_ENV_VAR];
    delete process.env[PRIVATE_SUITE_ENV_VAR];
    try {
      expect(() => getPhase3PilotTasks({ requirePrivateFrontier: true })).toThrow(/harness-relay-pro/);
    } finally {
      if (prevEnv !== undefined) process.env[PRIVATE_SUITE_ENV_VAR] = prevEnv;
    }

    withTempDir('c2o-priv-bundle-', (tmpDir) => {
      const manifest = exportPrivateSuiteBundle(synthFrontier, tmpDir);
      expect(manifest.schema_version).toBe(PRIVATE_SUITE_SCHEMA_VERSION);
      expect(manifest.task_count).toBe(8);

      // Valid round-trip load + merge with public tasks (40 + 8 = 48)
      const loaded = loadPrivateSuiteBundle(tmpDir, { verifyBaseHashes: true });
      expect(loaded.tasks).toHaveLength(8);
      expect(getPhase3PilotTasks({ privateSuiteDir: tmpDir })).toHaveLength(48);

      // Rejects non-frontier task during export
      expect(() => exportPrivateSuiteBundle([publicTasks[0]!], path.join(tmpDir, 'bad-set'))).toThrow(/only 'frontier' is permitted/);

      // Rejects Option A Harness Relay reference during export
      const badOptA: Phase3TaskSpec = {
        ...synthFrontier[0]!,
        task: { ...synthFrontier[0]!.task, task_id: 'fr-harness-relay-leak-01' },
      };
      expect(() => exportPrivateSuiteBundle([badOptA], path.join(tmpDir, 'bad-opta'))).toThrow(/Option A/);

      // Rejects referenceSolution path traversal during export
      const badRefPath: Phase3TaskSpec = {
        ...synthFrontier[0]!,
        referenceSolution: { '../../tmp/escape.txt': 'pwn' },
      };
      expect(() => exportPrivateSuiteBundle([badRefPath], path.join(tmpDir, 'bad-refpath'))).toThrow(/escapes root/);

      // Detects file tampering via per-file SHA-256
      const implFile = path.join(tmpDir, 'tasks/impl.json');
      const original = fs.readFileSync(implFile, 'utf8');
      fs.writeFileSync(implFile, `${original} `, 'utf8');
      expect(() => loadPrivateSuiteBundle(tmpDir)).toThrow(/SHA-256 mismatch/);
      fs.writeFileSync(implFile, original, 'utf8');

      // Detects symlink escape inside bundle tasks/
      const outsideFile = path.join(path.dirname(tmpDir), 'outside-frontier-secret.json');
      fs.writeFileSync(outsideFile, original, 'utf8');
      try {
        fs.unlinkSync(implFile);
        fs.symlinkSync(outsideFile, implFile);
        expect(() => loadPrivateSuiteBundle(tmpDir)).toThrow(/regular non-symlink file/);
      } finally {
        fs.unlinkSync(implFile);
        fs.writeFileSync(implFile, original, 'utf8');
        fs.rmSync(outsideFile, { force: true });
      }

      // Detects base tree hash drift when verifyBaseHashes=true
      const driftedSpecs: Phase3TaskSpec[] = [
        {
          ...synthFrontier[0]!,
          task: {
            ...synthFrontier[0]!.task,
            base_repo: { ...synthFrontier[0]!.task.base_repo, expected_base_tree: '0'.repeat(40) },
          },
        },
      ];
      const driftDir = path.join(tmpDir, 'drift-bundle');
      exportPrivateSuiteBundle(driftedSpecs, driftDir);
      expect(() => loadPrivateSuiteBundle(driftDir, { verifyBaseHashes: true })).toThrow(/Base tree hash drift/);

      // Detects public/private task_id collision
      const collideSpec: Phase3TaskSpec = {
        ...synthFrontier[0]!,
        task: { ...synthFrontier[0]!.task, task_id: publicTasks[0]!.task.task_id },
      };
      const collideDir = path.join(tmpDir, 'collide-bundle');
      exportPrivateSuiteBundle([collideSpec], collideDir);
      expect(() => getPhase3PilotTasks({ privateSuiteDir: collideDir })).toThrow(/collides with a public task/);

      // Detects tampered manifest.scenarios & path traversal in manifest.files[].path
      const manifestPath = path.join(tmpDir, 'manifest.json');
      const mRaw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as typeof manifest;
      fs.writeFileSync(manifestPath, JSON.stringify({ ...mRaw, scenarios: ['impl'] }), 'utf8');
      expect(() => loadPrivateSuiteBundle(tmpDir)).toThrow(/scenarios\[\] does not match/);

      const travFiles = mRaw.files.map((f, i) => (i === 0 ? { ...f, path: '../escape.json' } : f));
      const badTravManifest = { ...mRaw, files: travFiles };
      fs.writeFileSync(manifestPath, JSON.stringify(badTravManifest), 'utf8');
      expect(() => loadPrivateSuiteBundle(tmpDir)).toThrow(/bundle_sha256 mismatch/);

      // Detects explicit path traversal even when bundle_sha256 is forged to match
      const travDir = path.join(tmpDir, 'trav-dir');
      fs.mkdirSync(travDir, { recursive: true });
      const forgedTravHash = sha256Object({
        schema_version: mRaw.schema_version,
        suite: mRaw.suite,
        suite_version: mRaw.suite_version,
        scenarios: mRaw.scenarios,
        files: travFiles,
      });
      fs.writeFileSync(
        path.join(travDir, 'manifest.json'),
        JSON.stringify({ ...mRaw, files: travFiles, bundle_sha256: forgedTravHash }),
        'utf8',
      );
      expect(() => loadPrivateSuiteBundle(travDir)).toThrow(/escapes root/);
    });

    // CRITICAL-1 regression guard: frozen base sources in bases.ts must NEVER contain seeded bug spoilers or private fr-* IDs
    const basesSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/suite/bases.ts'), 'utf8');
    expect(basesSrc).not.toMatch(/seeded bugs?/i);
    expect(basesSrc).not.toMatch(/fr-debug-/i);
  });

  it('negative grader test: protected-path tampering fails grading in both engineering and frozen corpus tasks', () => {
    const tasks = getPhase3PilotTasks();

    // Engineering tampering (B1: modifying tests/smoke.test.ts)
    const implTask = tasks.find((t) => t.task.task_id === 'sm-impl-01')!;
    withTempDir('c2o-neg-prot-eng-', (tmp) => {
      const mat = materializeBase('B1', path.join(tmp, 'B1'));
      applySolutionOverlays(mat.dir, implTask.referenceSolution);
      fs.appendFileSync(path.join(mat.dir, 'tests/smoke.test.ts'), '\n// tampered\n', 'utf8');

      const out = gradeWorkspaceDeterministic({
        workspaceDir: mat.dir,
        snapshotCommit: mat.snapshotCommit,
        protectedPaths: implTask.task.protected_paths,
        checks: implTask.checks,
      });
      expect(out.d_pass).toBe(false);
      expect(out.protected_path_violations).toContain('tests/smoke.test.ts');
      expect(out.details.protected_paths?.passed).toBe(false);
    });

    // Frozen corpus tampering (B3: editing docs/msa_verve_2026.md)
    const legalTask = tasks.find((t) => t.task.task_id === 'sm-legal_contract-01')!;
    withTempDir('c2o-neg-prot-corpus-', (tmp) => {
      const mat = materializeBase('B3', path.join(tmp, 'B3'));
      applySolutionOverlays(mat.dir, legalTask.referenceSolution);
      fs.appendFileSync(path.join(mat.dir, 'docs/msa_verve_2026.md'), '\n<!-- injected quote -->\n', 'utf8');

      const out = gradeWorkspaceDeterministic({
        workspaceDir: mat.dir,
        snapshotCommit: mat.snapshotCommit,
        protectedPaths: legalTask.task.protected_paths,
        checks: legalTask.checks,
      });
      expect(out.d_pass).toBe(false);
      expect(out.protected_path_violations).toContain('docs/msa_verve_2026.md');
    });
  });

  it('negative grader test: hallucinated quote fails verbatim_quotes check', () => {
    const legalTask = getPhase3PilotTasks().find((t) => t.task.task_id === 'sm-legal_contract-01')!;
    withTempDir('c2o-neg-quote-', (tmp) => {
      const mat = materializeBase('B3', path.join(tmp, 'B3'));
      const tampered = JSON.parse(legalTask.referenceSolution['outputs/msa_redline_report.json']!);
      tampered.conflicts[0].verbatim_quote = 'THIS CLAUSE WAS COMPLETELY HALLUCINATED BY THE MODEL AND DOES NOT EXIST IN THE MSA.';
      applySolutionOverlays(mat.dir, { 'outputs/msa_redline_report.json': JSON.stringify(tampered, null, 2) });

      const out = gradeWorkspaceDeterministic({
        workspaceDir: mat.dir,
        snapshotCommit: mat.snapshotCommit,
        protectedPaths: legalTask.task.protected_paths,
        checks: legalTask.checks,
      });
      expect(out.d_pass).toBe(false);
      expect(out.details.msa_verbatim_quotes?.passed).toBe(false);
      expect(out.details.msa_verbatim_quotes?.message).toContain('hallucinated/non-verbatim');
    });
  });

  it('negative grader test: wrong financial ratio and wrong discrepancy delta fail numeric_tolerance check', () => {
    const finTask = getPhase3PilotTasks().find((t) => t.task.task_id === 'sm-finance_audit-01')!;
    withTempDir('c2o-neg-num-', (tmp) => {
      const mat = materializeBase('B4', path.join(tmp, 'B4'));
      const bad = JSON.parse(finTask.referenceSolution['outputs/financial_ratios.json']!);
      bad.ratios.gross_margin_pct = 62.5; // true is 58.00
      applySolutionOverlays(mat.dir, { 'outputs/financial_ratios.json': JSON.stringify(bad, null, 2) });

      const out = gradeWorkspaceDeterministic({
        workspaceDir: mat.dir,
        snapshotCommit: mat.snapshotCommit,
        protectedPaths: finTask.task.protected_paths,
        checks: finTask.checks,
      });
      expect(out.d_pass).toBe(false);
      expect(out.details.numeric_fy25_ratios?.passed).toBe(false);
      expect(out.details.numeric_fy25_ratios?.message).toContain('ratios.gross_margin_pct');
    });
  });

  it('negative grader test: missing seeded violation ID fails recall check', () => {
    const compTask = getPhase3PilotTasks().find((t) => t.task.task_id === 'sm-regulatory_compliance-01')!;
    withTempDir('c2o-neg-recall-', (tmp) => {
      const mat = materializeBase('B5', path.join(tmp, 'B5'));
      const incomplete = JSON.parse(compTask.referenceSolution['outputs/case_alpha_audit.json']!);
      incomplete.violations = incomplete.violations.filter((v: { standard_id: string }) => v.standard_id !== 'STD-VND-07');
      applySolutionOverlays(mat.dir, { 'outputs/case_alpha_audit.json': JSON.stringify(incomplete, null, 2) });

      const out = gradeWorkspaceDeterministic({
        workspaceDir: mat.dir,
        snapshotCommit: mat.snapshotCommit,
        protectedPaths: compTask.task.protected_paths,
        checks: compTask.checks,
      });
      expect(out.d_pass).toBe(false);
      expect(out.details.alpha_violation_recall?.passed).toBe(false);
      expect(out.details.alpha_violation_recall?.message).toContain('STD-VND-07');
    });
  });

  it('governance gate enforces Option A (Harness Relay allowed in smoke/dev only, rejected in frontier)', () => {
    const baseTasks = getPhase3PilotTasks().map((t) => t.task);
    expect(validateSuiteGovernance(baseTasks).passed).toBe(true);

    // Allowed in smoke
    const smokeRelay: TaskDefinition = {
      ...baseTasks.find((t) => t.set === 'smoke')!,
      task_id: 'sm-impl-relay-snapshot',
      base_repo: { ...baseTasks[0]!.base_repo, id: 'harness-relay-snap-2026' },
    };
    const smokeRes = validateSuiteGovernance([smokeRelay], { allowPartialScenarios: true });
    expect(smokeRes.passed).toBe(true);

    // Rejected in frontier
    const frontierRelay: TaskDefinition = {
      ...baseTasks.find((t) => t.set === 'dev')!,
      set: 'frontier',
      task_id: 'fr-impl-relay-illegal',
      base_repo: { ...baseTasks[0]!.base_repo, id: 'harness-relay-main' },
    };
    const frontierRes = validateSuiteGovernance([frontierRelay], { allowPartialScenarios: true });
    expect(frontierRes.passed).toBe(false);
    expect(frontierRes.errors.some((e) => e.includes('Option A violation'))).toBe(true);
  });

  it('governance gate enforces Decision 3 contamination rules and Spec §3.3 #7 required deterministic check', () => {
    const baseTasks = getPhase3PilotTasks().map((t) => t.task);

    // 1. public_anchor in frontier is rejected
    const contaminatedFrontier: TaskDefinition = {
      ...baseTasks.find((t) => t.set === 'dev')!,
      set: 'frontier',
      task_id: 'fr-legal-cuad-leak',
      source: 'public_anchor:cuad-2021',
      visibility: 'public_anchor',
    };
    const contamRes = validateSuiteGovernance([contaminatedFrontier], { allowPartialScenarios: true });
    expect(contamRes.passed).toBe(false);
    expect(contamRes.errors.some((e) => e.includes('Contamination gate violation'))).toBe(true);

    // 2. > 1 anchor per scenario is rejected
    const sample = baseTasks[0]!;
    const dupAnchors: TaskDefinition[] = [
      { ...sample, task_id: 'an-impl-01', set: 'anchor', source: 'public_anchor:swe-1', visibility: 'public_anchor' },
      { ...sample, task_id: 'an-impl-02', set: 'anchor', source: 'public_anchor:swe-2', visibility: 'public_anchor' },
    ];
    const dupRes = validateSuiteGovernance(dupAnchors, { allowPartialScenarios: true });
    expect(dupRes.passed).toBe(false);
    expect(dupRes.errors.some((e) => e.includes('max allowed is 1 per scenario'))).toBe(true);

    // 3. > 8 total anchors is rejected
    const nineAnchors: TaskDefinition[] = SCENARIOS.map((sc, i) => ({
      ...sample,
      task_id: `an-${sc}-01`,
      scenario: sc,
      set: 'anchor' as const,
      source: `public_anchor:bench-${i}` as const,
      visibility: 'public_anchor' as const,
    }));
    nineAnchors.push({
      ...sample,
      task_id: 'an-extra-09',
      scenario: 'impl',
      set: 'anchor',
      source: 'public_anchor:bench-9',
      visibility: 'public_anchor',
    });
    const nineRes = validateSuiteGovernance(nineAnchors, { allowPartialScenarios: true });
    expect(nineRes.passed).toBe(false);
    expect(nineRes.errors.some((e) => e.includes('max allowed is 8'))).toBe(true);

    // 4. Spec §3.3 #7 rejects task with zero required deterministic checks
    const noReqDet: TaskDefinition = {
      ...sample,
      task_id: 'fr-no-required-det',
      graders: {
        ...sample.graders,
        deterministic: [{ id: 'optional_only', cmd: 'echo ok', required: false, weight: 1 }],
      },
    };
    const noReqRes = validateSuiteGovernance([noReqDet], { allowPartialScenarios: true });
    expect(noReqRes.passed).toBe(false);
    expect(noReqRes.errors.some((e) => e.includes('Spec §3.3 #7 violation'))).toBe(true);
  });

  it('MEDIUM-1: verbatim_quotes rejects fabricated source files, duplicate repeated quotes, and symlink escapes outside workspace', () => {
    const legalTask = getPhase3PilotTasks().find((t) => t.task.task_id === 'sm-legal_contract-01')!;
    const quoteCheck = legalTask.checks.find((c) => c.kind === 'verbatim_quotes')!;

    // 1. Fabricated new source file (not present in snapshotCommit)
    withTempDir('c2o-neg-fabricated-', (tmp) => {
      const mat = materializeBase('B3', path.join(tmp, 'B3'));
      const fakeQuote = 'THIS FABRICATED QUOTE ONLY EXISTS IN AGENT-CREATED OUTPUT FILE.';
      fs.mkdirSync(path.join(mat.dir, 'outputs'), { recursive: true });
      fs.writeFileSync(path.join(mat.dir, 'outputs/fake_source.md'), fakeQuote + '\n', 'utf8');
      const tampered = JSON.parse(legalTask.referenceSolution['outputs/msa_redline_report.json']!);
      tampered.conflicts[0].source_file = 'outputs/fake_source.md';
      tampered.conflicts[0].verbatim_quote = fakeQuote;
      applySolutionOverlays(mat.dir, { 'outputs/msa_redline_report.json': JSON.stringify(tampered, null, 2) });

      const out = gradeWorkspaceDeterministic({
        workspaceDir: mat.dir,
        snapshotCommit: mat.snapshotCommit,
        protectedPaths: legalTask.task.protected_paths,
        checks: [quoteCheck],
      });
      expect(out.d_pass).toBe(false);
      expect(out.details[quoteCheck.id]?.message).toContain('not in frozen snapshotCommit');
    });

    // 2. Duplicate repeated (source_file, quote) below minQuotes unique
    withTempDir('c2o-neg-dup-quote-', (tmp) => {
      const mat = materializeBase('B3', path.join(tmp, 'B3'));
      const refData = JSON.parse(legalTask.referenceSolution['outputs/msa_redline_report.json']!);
      const firstConflict = refData.conflicts[0];
      refData.conflicts = refData.conflicts.map(() => ({ ...firstConflict }));
      applySolutionOverlays(mat.dir, { 'outputs/msa_redline_report.json': JSON.stringify(refData, null, 2) });

      const out = gradeWorkspaceDeterministic({
        workspaceDir: mat.dir,
        snapshotCommit: mat.snapshotCommit,
        protectedPaths: legalTask.task.protected_paths,
        checks: [quoteCheck],
      });
      expect(out.d_pass).toBe(false);
      expect(out.details[quoteCheck.id]?.message).toContain('unique verified citations');
    });

    // 3. Symlink inside workspace pointing outside workspaceDir
    withTempDir('c2o-neg-symlink-', (tmp) => {
      const mat = materializeBase('B3', path.join(tmp, 'B3'));
      const outsideFile = path.join(tmp, 'outside_secret.md');
      const outsideQuote = 'OUTSIDE SECRET CONTENT THAT MUST NEVER BE CITED VIA SYMLINK.';
      fs.writeFileSync(outsideFile, outsideQuote + '\n', 'utf8');
      fs.mkdirSync(path.join(mat.dir, 'outputs'), { recursive: true });
      fs.symlinkSync(outsideFile, path.join(mat.dir, 'outputs/escape_link.md'));

      const tampered = JSON.parse(legalTask.referenceSolution['outputs/msa_redline_report.json']!);
      tampered.conflicts[0].source_file = 'outputs/escape_link.md';
      tampered.conflicts[0].verbatim_quote = outsideQuote;
      applySolutionOverlays(mat.dir, { 'outputs/msa_redline_report.json': JSON.stringify(tampered, null, 2) });

      const out = gradeWorkspaceDeterministic({
        workspaceDir: mat.dir,
        snapshotCommit: mat.snapshotCommit,
        protectedPaths: legalTask.task.protected_paths,
        checks: [quoteCheck],
      });
      expect(out.d_pass).toBe(false);
      expect(out.details[quoteCheck.id]?.message).toContain('symlink escapes workspace');
    });
  });
});
