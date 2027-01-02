export declare const GEN_CASE_RE: RegExp;
export declare function isGeneralizationCase(caseId: string): boolean;
export declare function escapeHtml(value: unknown): string;
export declare function validateEvalReport(raw: unknown): { ok: true; report: any } | { ok: false; error: string };
export declare function defaultRunLabel(report: any, fileName?: string): string;
export declare function summarizeRun(report: any): {
  passed: boolean;
  suitesPassed: boolean;
  failedByBaselineOnly: boolean;
  baselineRegressions: { suite: string; metric: string; baseline: number; current: number; delta: number }[];
  mode: string;
  provider: string;
  cliVersion: string;
  model: string;
  effort: string;
  passedSuites: number;
  totalSuites: number;
  passedCases: number;
  totalCases: number;
  passRate: number;
  origPassed: number;
  origTotal: number;
  origRate: number | null;
  genPassed: number;
  genTotal: number;
  genRate: number | null;
  criticalFalseApprovals: number;
  secretLeaks: number;
  invariantViolations: number;
  avgLatencyMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
};
export declare function filterCatalogCases(
  catalog: any,
  filters?: { suite?: string; set?: string; kit?: string; lang?: string; stratum?: string; query?: string },
): { suite: string; leadKind: string; case: any }[];
export declare function buildSuiteComparison(
  runs: { label: string; report: any }[],
  baselineIdx?: number,
): { suite: string; cells: any[] }[];
export declare function buildCaseDiffRows(
  runs: { label: string; report: any }[],
  baselineIdx?: number,
): {
  suite: string;
  caseId: string;
  kit: string;
  lang: string;
  stratum: string;
  isGeneralization: boolean;
  status: string;
  results: any[];
}[];
export declare function exportComparisonMarkdown(runs: { label: string; report: any }[], baselineIdx?: number): string;
