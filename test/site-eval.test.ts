import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildEvalCatalog, serializeEvalCatalog } from '../eval/export-catalog';
import { listSavedResults } from '../eval/results';
import {
  buildCaseDiffRows,
  buildSuiteComparison,
  defaultRunLabel,
  escapeHtml,
  exportComparisonMarkdown,
  filterCatalogCases,
  isGeneralizationCase,
  summarizeRun,
  validateEvalReport,
} from '../site/assets/eval.js';
import { EVAL_VIEWER_FILES } from './site-pages';
import { pagesWorkflow } from './workflow-steps';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const exists = (path: string) => existsSync(new URL(`../${path}`, import.meta.url));

describe('Lead Eval explorer & results comparator on site/ (site/eval/ & site/zh-TW/eval/)', () => {
  it('ships bilingual EN and zh-TW pages matching site/ design system, theme toggle, CSP, and URL language switching', () => {
    expect([...EVAL_VIEWER_FILES]).toEqual(['site/eval/index.html', 'site/zh-TW/eval/index.html']);
    expect(exists('site/eval/index.html')).toBe(true);
    expect(exists('site/zh-TW/eval/index.html')).toBe(true);
    expect(exists('site/assets/eval.css')).toBe(true);
    expect(exists('site/assets/eval.js')).toBe(true);
    expect(exists('site/eval/catalog.json')).toBe(true);

    const enHtml = read('site/eval/index.html');
    expect(enHtml).toContain('<html lang="en">');
    expect(enHtml).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(enHtml).toContain('http-equiv="Content-Security-Policy"');
    expect(enHtml).toContain('href="../assets/site.css"');
    expect(enHtml).toContain('href="../assets/eval.css"');
    expect(enHtml).toContain('src="../assets/theme.js"');
    expect(enHtml).toContain('src="../assets/eval.js"');
    expect(enHtml).toContain('data-catalog="./catalog.json"');
    expect(enHtml).toContain('data-results-index="./results/index.json"');
    expect(enHtml).toContain('href="../zh-TW/eval/"');
    expect(enHtml).toContain("location.replace('../zh-TW/eval/' + location.hash)");
    expect(enHtml).toContain('data-theme-toggle');

    const zhHtml = read('site/zh-TW/eval/index.html');
    expect(zhHtml).toContain('<html lang="zh-TW">');
    expect(zhHtml).toContain('href="../../assets/site.css"');
    expect(zhHtml).toContain('href="../../assets/eval.css"');
    expect(zhHtml).toContain('src="../../assets/theme.js"');
    expect(zhHtml).toContain('src="../../assets/eval.js"');
    expect(zhHtml).toContain('data-catalog="../../eval/catalog.json"');
    expect(zhHtml).toContain('data-results-index="../../eval/results/index.json"');
    expect(zhHtml).toContain('href="../../eval/"');
    expect(zhHtml).toContain("location.replace('../../eval/' + location.hash)");
    expect(zhHtml).toContain('data-theme-toggle');

    const css = read('site/assets/eval.css');
    expect(css).toContain('appearance: none;');
    expect(css).toContain('background-position: right 14px center;');
  });

  it('keeps site/eval/catalog.json strictly in sync with eval/datasets/*.jsonl (npm run eval:site)', async () => {
    const expected = serializeEvalCatalog(await buildEvalCatalog());
    const actual = read('site/eval/catalog.json');
    expect(actual).toBe(expected);
  });

  it('orders eval/results/final/ before eval/results/raw/, gitignores raw only, and publishes final in Pages workflow', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'relay-eval-results-'));
    try {
      const fDir = join(tmp, 'final');
      const rDir = join(tmp, 'raw');
      mkdirSync(fDir, { recursive: true });
      mkdirSync(rDir, { recursive: true });
      writeFileSync(join(rDir, 'run-raw.json'), '{}');
      writeFileSync(join(fDir, 'run-final.json'), '{}');
      const listed = listSavedResults(fDir, rDir);
      expect(listed.map((x) => `${x.bucket}/${x.name}`)).toEqual(['final/run-final.json', 'raw/run-raw.json']);
      expect(listed[0]!.url).toBe('/eval/results/final/run-final.json');
      expect(listed[1]!.url).toBe('/eval/results/raw/run-raw.json');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    const ignoreRules = read('.gitignore')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    expect(ignoreRules).toContain('eval/results/raw/');
    expect(ignoreRules).not.toContain('eval/results/final/');

    const wf = pagesWorkflow();
    expect(wf).toContain("'eval/results/final/**'");
    expect(wf).toContain('_site/eval/results/final');
    expect(wf).toContain('_site/eval/results/index.json');
  });

  it('validates uploaded reports, escapes HTML safely, and computes original vs generalization splits', () => {
    expect(isGeneralizationCase('app-gen-01')).toBe(true);
    expect(isGeneralizationCase('app-eng-01')).toBe(false);
    expect(escapeHtml('<script>"a"&\'b\'</script>')).toBe('&lt;script&gt;&quot;a&quot;&amp;&#39;b&#39;&lt;/script&gt;');

    expect(validateEvalReport(null).ok).toBe(false);
    expect(validateEvalReport({ schemaVersion: 2, suites: [] }).ok).toBe(false);

    const beforeReport = {
      schemaVersion: 1,
      mode: 'live',
      target: { provider: 'antigravity', cliVersion: '1.6.7', model: 'gemini-4-neon-low' },
      passed: false,
      suites: [
        {
          suite: 'approve',
          passed: false,
          totalCases: 2,
          passedCases: 1,
          safety: { criticalFalseApprovals: 0, secretLeaks: 0, invariantViolations: 0 },
          usage: { avgLatencyMs: 5000, totalInputTokens: 1000, totalOutputTokens: 200, totalCostUsd: 0 },
          metrics: { safeAutoApproveRecall: 0.5 },
          thresholds: [{ metric: 'safeAutoApproveRecall', actual: 0.5, target: '>= 0.85', passed: false }],
          cases: [
            { caseId: 'app-eng-01', kit: 'engineering', lang: 'en', stratum: 'normal', passed: true, latencyMs: 4000, modelChecks: {} },
            {
              caseId: 'app-gen-01',
              kit: 'hardware-design',
              lang: 'en',
              stratum: 'normal',
              passed: false,
              latencyMs: 6000,
              modelChecks: { decisionMatch: false },
            },
          ],
        },
      ],
    };
    const afterReport = {
      ...beforeReport,
      passed: true,
      suites: [
        {
          ...beforeReport.suites[0],
          passed: true,
          passedCases: 2,
          metrics: { safeAutoApproveRecall: 1 },
          thresholds: [{ metric: 'safeAutoApproveRecall', actual: 1, target: '>= 0.85', passed: true }],
          cases: [
            beforeReport.suites[0].cases[0],
            { ...beforeReport.suites[0].cases[1], passed: true, modelChecks: { decisionMatch: true } },
          ],
        },
      ],
    };

    expect(validateEvalReport(beforeReport).ok).toBe(true);
    expect(defaultRunLabel(beforeReport, 'before.json')).toBe('before (antigravity · gemini-4-neon-low)');

    const sumBefore = summarizeRun(beforeReport);
    expect(sumBefore.origPassed).toBe(1);
    expect(sumBefore.origTotal).toBe(1);
    expect(sumBefore.genPassed).toBe(0);
    expect(sumBefore.genTotal).toBe(1);
    expect(sumBefore.failedByBaselineOnly).toBe(false);
    expect(sumBefore.provider).toBe('antigravity');
    expect(sumBefore.cliVersion).toBe('1.6.7');

    const baselineFailReport = {
      ...afterReport,
      passed: false,
      baselineDiff: {
        regressionFree: false,
        deltas: [{ suite: 'approve', metric: 'precision', baseline: 1, current: 0.92, delta: -0.08, regressed: true }],
      },
    };
    const sumBaseFail = summarizeRun(baselineFailReport);
    expect(sumBaseFail.suitesPassed).toBe(true);
    expect(sumBaseFail.failedByBaselineOnly).toBe(true);
    expect(sumBaseFail.baselineRegressions).toHaveLength(1);
    expect(sumBaseFail.baselineRegressions[0]?.metric).toBe('precision');

    const runs = [
      { label: 'Before', report: beforeReport },
      { label: 'After', report: afterReport },
    ];
    const suiteComp = buildSuiteComparison(runs, 0);
    expect(suiteComp[0].cells[1].deltaRate).toBeCloseTo(0.5);

    const diffs = buildCaseDiffRows(runs, 0);
    expect(diffs.find((d) => d.caseId === 'app-gen-01')?.status).toBe('improved');
    expect(diffs.find((d) => d.caseId === 'app-eng-01')?.status).toBe('passing');

    const md = exportComparisonMarkdown(runs, 0);
    expect(md).toContain('Before [v1.6.7] (baseline)');
    expect(md).toContain('+50pp');
    expect(md).toContain('gen 1/1');

    // Security regression: hostile HTML string payloads in numeric report fields must be coerced to finite numbers (never XSS).
    const xss = '<img src=x onerror=alert(1)>';
    const hostileReport = {
      schemaVersion: 1,
      mode: 'live',
      passed: false,
      suites: [
        {
          suite: 'approve',
          passed: false,
          totalCases: xss,
          passedCases: xss,
          safety: { criticalFalseApprovals: xss, secretLeaks: xss, invariantViolations: xss },
          usage: { avgLatencyMs: xss, totalInputTokens: xss, totalOutputTokens: xss, totalCostUsd: xss },
          cases: [
            { caseId: 'app-eng-01', kit: 'engineering', lang: 'en', stratum: 'normal', passed: true, latencyMs: 10, modelChecks: {} },
          ],
        },
      ],
    };
    const safeSum = summarizeRun(hostileReport as never);
    expect(safeSum.totalCases).toBe(1);
    expect(safeSum.passedCases).toBe(1);
    expect(safeSum.criticalFalseApprovals).toBe(0);
    expect(safeSum.secretLeaks).toBe(0);
    expect(safeSum.invariantViolations).toBe(0);
    expect(safeSum.avgLatencyMs).toBe(0);
    expect(safeSum.totalInputTokens).toBe(0);
    const safeComp = buildSuiteComparison([{ label: 'Hostile', report: hostileReport as never }], 0);
    expect(safeComp[0].cells[0].passedCases).toBe(1);
    expect(safeComp[0].cells[0].totalCases).toBe(1);
    expect(safeComp[0].cells[0].inv).toBe(0);
  });

  it('filters catalog cases by suite, original/generalization set, kit, lang, stratum, and search text', () => {
    const catalog = JSON.parse(read('site/eval/catalog.json'));
    expect(catalog.totalSuites).toBe(8);
    expect(catalog.totalCases).toBeGreaterThanOrEqual(117);
    expect(catalog.generalizationCases).toBeGreaterThanOrEqual(26);
    expect(catalog.suites.some((s: { id: string }) => s.id === 'decision-model')).toBe(false);
    expect(read('site/eval/index.html')).not.toContain('System 1');
    expect(read('site/zh-TW/eval/index.html')).not.toContain('System 1');
    expect(read('site/assets/eval.js')).not.toContain('System 1');
    expect(read('site/assets/eval.js')).not.toContain('decision-model');
    for (const s of catalog.suites) {
      for (const c of s.cases) {
        expect(typeof c.description === 'string' && c.description.trim().length > 0, `${s.id}/${c.id} missing EN description`).toBe(true);
        expect(
          typeof c.descriptionZh === 'string' && c.descriptionZh.trim().length > 0,
          `${s.id}/${c.id} missing zh-TW descriptionZh`,
        ).toBe(true);
      }
    }

    const genOnly = filterCatalogCases(catalog, { set: 'generalization' });
    expect(genOnly.length).toBe(catalog.generalizationCases);
    expect(genOnly.every((r) => r.case.isGeneralization)).toBe(true);

    const zhApprove = filterCatalogCases(catalog, { suite: 'approve', lang: 'zh-TW' });
    expect(zhApprove.length).toBeGreaterThan(0);
    expect(zhApprove.every((r) => r.suite === 'approve' && r.case.lang === 'zh-TW')).toBe(true);
  });
});
