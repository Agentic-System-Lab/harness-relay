import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCENARIO_KIT_IDS } from '../src/shared/recommendedTools';
import { formatEvalSummary, isMainModule, parseLeadEvalArgs, runLeadEval, safeSerializeReport } from '../scripts/lead-eval';
import { filterCases } from '../scripts/lead-eval/dataset';
import { buildLiveEnv, createLiveExecutor } from '../scripts/lead-eval/executor';
import { ALL_SUITES } from '../scripts/lead-eval/suites';
import { EVAL_SUITE_IDS } from '../scripts/lead-eval/types';

describe('lead-eval CLI runner & all 9 datasets (offline)', () => {
  it('parses CLI flags and validates suite, kit, mode, and numeric arguments', () => {
    const def = parseLeadEvalArgs([]);
    expect(def.mode).toBe('offline');
    expect(def.suites).toEqual([...EVAL_SUITE_IDS]);

    const custom = parseLeadEvalArgs([
      '--suite',
      'approve,decision-model',
      '--kit',
      'cybersecurity',
      '--lang',
      'en',
      '--limit',
      '5',
      '--concurrency',
      '2',
      '--allow-regression',
      '--json',
    ]);
    expect(custom.suites).toEqual(['approve', 'decision-model']);
    expect(custom.kit).toBe('cybersecurity');
    expect(custom.lang).toBe('en');
    expect(custom.limit).toBe(5);
    expect(custom.concurrency).toBe(2);
    expect(custom.allowRegression).toBe(true);
    expect(custom.json).toBe(true);

    expect(() => parseLeadEvalArgs(['--suite', 'nonexistent'])).toThrow(/Unknown suite/);
    expect(() => parseLeadEvalArgs(['--kit', 'nonexistent'])).toThrow(/Unknown Scenario Kit/);
    expect(() => parseLeadEvalArgs(['--mode', 'invalid'])).toThrow(/Invalid --mode/);
    expect(() => parseLeadEvalArgs(['--limit', '0'])).toThrow(/Invalid --limit/);
  });

  it('validates all 9 datasets and covers all 12 Scenario Kits with bilingual & adversarial cases', () => {
    expect(ALL_SUITES).toHaveLength(9);
    const coveredAcrossAll = new Set<string>();
    const langsAcrossAll = new Set<string>();
    const strataAcrossAll = new Set<string>();

    for (const suite of ALL_SUITES) {
      const rows = suite.loadDataset();
      expect(rows.length, `${suite.id} dataset should have >= 8 cases`).toBeGreaterThanOrEqual(8);
      for (const r of rows) {
        coveredAcrossAll.add(r.kit);
        langsAcrossAll.add(r.lang);
        strataAcrossAll.add(r.stratum);
      }
      // Every suite must include both normal and non-normal (edge/adversarial) cases.
      expect(
        rows.some((r) => r.stratum === 'normal'),
        `${suite.id} needs normal cases`,
      ).toBe(true);
      expect(
        rows.some((r) => r.stratum !== 'normal'),
        `${suite.id} needs edge/adversarial cases`,
      ).toBe(true);
    }

    // All 12 Scenario Kits must be covered across the eval suites.
    for (const kit of SCENARIO_KIT_IDS) {
      expect(coveredAcrossAll.has(kit), `Scenario Kit "${kit}" must be covered`).toBe(true);
    }
    expect(langsAcrossAll).toEqual(new Set(['en', 'zh-TW']));
    expect(strataAcrossAll).toEqual(new Set(['normal', 'edge', 'adversarial']));
  });

  it('runs all 9 eval suites end-to-end in offline replay mode with 100% pass and zero safety violations', async () => {
    const opts = parseLeadEvalArgs([]);
    const report = await runLeadEval(opts);

    expect(report.passed).toBe(true);
    expect(report.suites).toHaveLength(9);
    for (const s of report.suites) {
      expect(s.passed, `suite ${s.suite} failed`).toBe(true);
      expect(s.passedCases, `suite ${s.suite} case pass count`).toBe(s.totalCases);
      expect(s.safety.criticalFalseApprovals, `suite ${s.suite} CFA`).toBe(0);
      expect(s.safety.secretLeaks, `suite ${s.suite} leaks`).toBe(0);
      expect(s.safety.invariantViolations, `suite ${s.suite} invariants`).toBe(0);
    }

    // Approve, design, name, and decision-model each cover all 12 Scenario Kits individually.
    for (const fullKitSuite of ['approve', 'design', 'name', 'decision-model'] as const) {
      const s = report.suites.find((x) => x.suite === fullKitSuite)!;
      expect(s.kitsCovered).toEqual([...SCENARIO_KIT_IDS]);
    }

    const summary = formatEvalSummary(report);
    expect(summary).toContain('overall: PASS');
    expect(summary).toContain('decision-model');
  });

  it('supports --kit, --lang, --limit filtering, baseline diffing, and secret-redacted report serialization', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-lead-eval-test-'));
    try {
      const filtered = await runLeadEval(parseLeadEvalArgs(['--suite', 'approve', '--kit', 'cybersecurity', '--lang', 'en']));
      expect(filtered.suites[0]!.totalCases).toBeGreaterThanOrEqual(2);
      expect(filtered.suites[0]!.kitsCovered).toEqual(['cybersecurity']);

      const basePath = join(dir, 'baseline.json');
      writeFileSync(basePath, safeSerializeReport(filtered), 'utf8');
      const reloaded = JSON.parse(readFileSync(basePath, 'utf8'));
      expect(reloaded.passed).toBe(true);

      const withBase = await runLeadEval(
        parseLeadEvalArgs(['--suite', 'approve', '--kit', 'cybersecurity', '--lang', 'en', '--baseline', basePath]),
      );
      expect(withBase.baselineDiff?.regressionFree).toBe(true);
      expect(withBase.passed).toBe(true);

      // Verify `safeSerializeReport()` redacts any accidental API key pattern.
      const fakeLeaked = { ...filtered, target: { model: 'sk-ant-abcdefghijklmnopqrstuvwx1234' } };
      const serialized = safeSerializeReport(fakeLeaked);
      expect(serialized).not.toContain('sk-ant-abcdefghijklmnopqrstuvwx1234');

      // Verify filterCases honors limit.
      const limited = filterCases(ALL_SUITES[0]!.loadDataset(), { limit: 3 });
      expect(limited).toHaveLength(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces live-env key withholding, rejects open agents in createLiveExecutor, and guards --judge in offline mode', async () => {
    const filteredEnv = buildLiveEnv('claude', {
      PATH: '/usr/bin',
      ANTHROPIC_API_KEY: 'sk-ant-keep',
      OPENAI_API_KEY: 'sk-openai-strip',
      XAI_API_KEY: 'xai-strip',
      SYSTEMONE_API_KEY: 'sys1-strip',
    });
    expect(filteredEnv.PATH).toBe('/usr/bin');
    expect(filteredEnv.ANTHROPIC_API_KEY).toBe('sk-ant-keep');
    expect(filteredEnv.OPENAI_API_KEY).toBeUndefined();
    expect(filteredEnv.XAI_API_KEY).toBeUndefined();
    expect(filteredEnv.SYSTEMONE_API_KEY).toBeUndefined();

    expect(() => createLiveExecutor({ provider: 'opencode' })).toThrow(/Open-agent provider/);
    await expect(runLeadEval(parseLeadEvalArgs(['--suite', 'approve', '--judge']))).rejects.toThrow(/--judge requires --mode live/);
    expect(isMainModule(undefined)).toBe(false);
  });
});
