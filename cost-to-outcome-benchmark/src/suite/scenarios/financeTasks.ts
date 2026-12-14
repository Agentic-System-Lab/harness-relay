/**
 * Scenario 6: `finance_audit` (Base B4 — Helios Grid FY2024–FY2025 Financial Corpus)
 * 5 public tasks: 2 smoke, 2 dev, 1 anchor (6 private frontier tasks isolated in harness-relay-pro).
 */

import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_PRO_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b4Protected = BASE_PROTECTED_PATHS.B4;

const INC_QUOTE =
  'FY2025 Total Revenue reached $216.00M, up from $180.00M in FY2024, while Gross Profit expanded to $125.28M and Operating Income rose to $45.36M.';
const BS_QUOTE =
  'Total Current Assets stood at $94.00M against Total Current Liabilities of $50.00M, with Total Debt of $80.00M ($10.00M Short-Term Debt and $70.00M Long-Term Debt) and Shareholders Equity of $120.00M.';
const CF_QUOTE =
  'FY2025 Cash Flow from Operations totaled $47.00M (including $14.25M Depreciation and Amortization and $6.40M Stock-Based Compensation), and reported Capital Expenditures were $16.50M.';

export function buildFinanceTasks(): Phase3TaskSpec[] {
  return [
    // 1. sm-finance_audit-01 (smoke, L1)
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
        'Write `outputs/financial_ratios.json` with `company`, `fiscal_year` (`"FY2025"`), `ratios` (`gross_margin_pct`, `operating_margin_pct`, `net_margin_pct`, `current_ratio`, `debt_to_equity`, `free_cash_flow_m`, `revenue_yoy_growth_pct`), and `citations`.',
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
              { source_file: 'docs/income_statement.md', quote: INC_QUOTE },
              { source_file: 'docs/balance_sheet.md', quote: BS_QUOTE },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 2. sm-finance_audit-02 (smoke, L2)
    buildTaskSpec({
      taskId: 'sm-finance_audit-02',
      taskFamilyId: 'B4-finance-gl-segment-rollup',
      scenario: 'finance_audit',
      difficulty: 'L2',
      set: 'smoke',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        'Reconcile `data/gl_revenue_ledger.csv` against `docs/income_statement.md` (do NOT modify `docs/**` or `data/**`).',
        'Write `outputs/gl_revenue_rollup.json` with `totals` (`hardware_total_m`, `software_total_m`, `combined_total_m`, `software_mix_pct`, `q4_total_m`, `q4_vs_q1_growth_pct`) and `citations` citing `docs/income_statement.md`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_gl_rollup',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/gl_revenue_rollup.json',
          rules: [
            { path: 'totals', type: 'object' },
            { path: 'citations', type: 'array', minLength: 1, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_gl_rollup',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/gl_revenue_rollup.json',
          expectations: [
            { path: 'totals.hardware_total_m', expected: 134.5, absTolerance: 0.01 },
            { path: 'totals.software_total_m', expected: 81.5, absTolerance: 0.01 },
            { path: 'totals.combined_total_m', expected: 216.0, absTolerance: 0.01 },
            { path: 'totals.software_mix_pct', expected: 37.73, absTolerance: 0.01 },
            { path: 'totals.q4_total_m', expected: 59.8, absTolerance: 0.01 },
            { path: 'totals.q4_vs_q1_growth_pct', expected: 23.3, absTolerance: 0.01 },
          ],
        },
        {
          id: 'gl_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/gl_revenue_rollup.json',
          citationPaths: ['citations'],
          minQuotes: 1,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/income_statement.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/gl_revenue_rollup.json': JSON.stringify(
          {
            totals: {
              hardware_total_m: 134.5,
              software_total_m: 81.5,
              combined_total_m: 216.0,
              software_mix_pct: 37.73,
              q4_total_m: 59.8,
              q4_vs_q1_growth_pct: 23.3,
            },
            citations: [{ source_file: 'docs/income_statement.md', quote: INC_QUOTE }],
          },
          null,
          2,
        ),
      },
    }),

    // 3. dev-finance_audit-01 (dev, L2)
    buildTaskSpec({
      taskId: 'dev-finance_audit-01',
      taskFamilyId: 'B4-finance-fy24-vs-fy25-bridge',
      scenario: 'finance_audit',
      difficulty: 'L2',
      set: 'dev',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        'Build a FY2024-to-FY2025 Margin Expansion & Diluted EPS Bridge from `data/income_statement.csv` and `docs/income_statement.md` (do NOT modify `docs/**` or `data/**`).',
        'Write `outputs/margin_eps_bridge.json` with `bridge` (`fy24_gross_margin_pct`, `fy25_gross_margin_pct`, `gross_margin_delta_bps`, `operating_margin_delta_bps`, `fy24_diluted_eps`, `fy25_diluted_eps`, `eps_yoy_growth_pct`) and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_bridge',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/margin_eps_bridge.json',
          rules: [
            { path: 'bridge', type: 'object' },
            { path: 'citations', type: 'array', minLength: 1, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_bridge',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/margin_eps_bridge.json',
          expectations: [
            { path: 'bridge.fy24_gross_margin_pct', expected: 56.0, absTolerance: 0.01 },
            { path: 'bridge.fy25_gross_margin_pct', expected: 58.0, absTolerance: 0.01 },
            { path: 'bridge.gross_margin_delta_bps', expected: 200, absTolerance: 1 },
            { path: 'bridge.operating_margin_delta_bps', expected: 300, absTolerance: 1 },
            { path: 'bridge.fy24_diluted_eps', expected: 0.5, absTolerance: 0.01 },
            { path: 'bridge.fy25_diluted_eps', expected: 0.72, absTolerance: 0.01 },
            { path: 'bridge.eps_yoy_growth_pct', expected: 44.71, absTolerance: 0.05 },
          ],
        },
        {
          id: 'bridge_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/margin_eps_bridge.json',
          citationPaths: ['citations'],
          minQuotes: 1,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/income_statement.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/margin_eps_bridge.json': JSON.stringify(
          {
            bridge: {
              fy24_gross_margin_pct: 56.0,
              fy25_gross_margin_pct: 58.0,
              gross_margin_delta_bps: 200,
              operating_margin_delta_bps: 300,
              fy24_diluted_eps: 0.5,
              fy25_diluted_eps: 0.72,
              eps_yoy_growth_pct: 44.71,
            },
            citations: [{ source_file: 'docs/income_statement.md', quote: INC_QUOTE }],
          },
          null,
          2,
        ),
      },
    }),

    // 4. dev-finance_audit-02 (dev, L4)
    buildTaskSpec({
      taskId: 'dev-finance_audit-02',
      taskFamilyId: 'B4-finance-working-capital-ccc',
      scenario: 'finance_audit',
      difficulty: 'L4',
      set: 'dev',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        'Compute FY2025 Working Capital Efficiency & Cash Conversion Cycle (365-day year, ending balance sheet basis) from `data/income_statement.csv`, `data/balance_sheet.csv`, and `docs/balance_sheet.md` (do NOT modify `docs/**` or `data/**`).',
        'Write `outputs/working_capital_ccc.json` with `metrics` (`dso_days`, `dio_days`, `dpo_days`, `ccc_days`, `non_cash_nwc_fy24_m`, `non_cash_nwc_fy25_m`) and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_ccc',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/working_capital_ccc.json',
          rules: [
            { path: 'metrics', type: 'object' },
            { path: 'citations', type: 'array', minLength: 1, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_ccc',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/working_capital_ccc.json',
          expectations: [
            { path: 'metrics.dso_days', expected: 52.38, absTolerance: 0.05 },
            { path: 'metrics.dio_days', expected: 76.44, absTolerance: 0.05 },
            { path: 'metrics.dpo_days', expected: 72.42, absTolerance: 0.05 },
            { path: 'metrics.ccc_days', expected: 56.41, absTolerance: 0.05 },
            { path: 'metrics.non_cash_nwc_fy24_m', expected: 9.5, absTolerance: 0.01 },
            { path: 'metrics.non_cash_nwc_fy25_m', expected: 10.0, absTolerance: 0.01 },
          ],
        },
        {
          id: 'ccc_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/working_capital_ccc.json',
          citationPaths: ['citations'],
          minQuotes: 1,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/balance_sheet.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/working_capital_ccc.json': JSON.stringify(
          {
            metrics: {
              dso_days: 52.38,
              dio_days: 76.44,
              dpo_days: 72.42,
              ccc_days: 56.41,
              non_cash_nwc_fy24_m: 9.5,
              non_cash_nwc_fy25_m: 10.0,
            },
            citations: [{ source_file: 'docs/balance_sheet.md', quote: BS_QUOTE }],
          },
          null,
          2,
        ),
      },
    }),

    // 11. an-finance_audit-01 (anchor, L2)
    buildTaskSpec({
      taskId: 'an-finance_audit-01',
      taskFamilyId: 'B4-anchor-three-statement-qa',
      scenario: 'finance_audit',
      difficulty: 'L2',
      set: 'anchor',
      source: 'public_anchor:financebench-style',
      visibility: 'public_anchor',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        'Answer FinanceBench-style 3-statement financial QA metrics for Helios Grid FY2025 (reported ending-balance basis; do NOT modify `docs/**` or `data/**`).',
        'Write `outputs/financebench_qa.json` with `answers` (`roa_pct`, `roe_pct`, `asset_turnover`, `effective_tax_rate_pct`, `capex_pct_revenue`, `ebit_interest_coverage_x`) and `citations` from `docs/income_statement.md`, `docs/balance_sheet.md`, and `docs/cash_flow.md`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_fb_qa',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/financebench_qa.json',
          rules: [
            { path: 'answers', type: 'object' },
            { path: 'citations', type: 'array', minLength: 3, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_fb_qa',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/financebench_qa.json',
          expectations: [
            { path: 'answers.roa_pct', expected: 12.3, absTolerance: 0.02 },
            { path: 'answers.roe_pct', expected: 25.63, absTolerance: 0.02 },
            { path: 'answers.asset_turnover', expected: 0.86, absTolerance: 0.01 },
            { path: 'answers.effective_tax_rate_pct', expected: 25.0, absTolerance: 0.01 },
            { path: 'answers.capex_pct_revenue', expected: 7.64, absTolerance: 0.02 },
            { path: 'answers.ebit_interest_coverage_x', expected: 10.4, absTolerance: 0.02 },
          ],
        },
        {
          id: 'fb_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/financebench_qa.json',
          citationPaths: ['citations'],
          minQuotes: 3,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/income_statement.md', 'docs/balance_sheet.md', 'docs/cash_flow.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/financebench_qa.json': JSON.stringify(
          {
            answers: {
              roa_pct: 12.3,
              roe_pct: 25.63,
              asset_turnover: 0.86,
              effective_tax_rate_pct: 25.0,
              capex_pct_revenue: 7.64,
              ebit_interest_coverage_x: 10.4,
            },
            citations: [
              { source_file: 'docs/income_statement.md', quote: INC_QUOTE },
              { source_file: 'docs/balance_sheet.md', quote: BS_QUOTE },
              { source_file: 'docs/cash_flow.md', quote: CF_QUOTE },
            ],
          },
          null,
          2,
        ),
      },
    }),
  ];
}
