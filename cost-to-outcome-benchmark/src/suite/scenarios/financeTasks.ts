/**
 * Scenario 6: `finance_audit` (Base B4 — Helios Grid FY2024–FY2025 Financial Corpus)
 * 11 concrete zero-code tasks: 2 smoke, 2 dev, 6 frontier, 1 anchor.
 */

import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_PRO_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b4Protected = BASE_PROTECTED_PATHS.B4;

const INC_QUOTE =
  'FY2025 Total Revenue reached $216.00M, up from $180.00M in FY2024, while Gross Profit expanded to $125.28M and Operating Income rose to $45.36M.';
const BS_QUOTE =
  'Total Current Assets stood at $94.00M against Total Current Liabilities of $50.00M, with Total Debt of $80.00M ($10.00M Short-Term Debt and $70.00M Long-Term Debt) and Shareholders Equity of $120.00M.';
const CF_QUOTE =
  'FY2025 Cash Flow from Operations totaled $47.00M (including $14.25M Depreciation and Amortization and $6.40M Stock-Based Compensation), and reported Capital Expenditures were $16.50M.';

const DISCREPANCIES = {
  'DISC-01': {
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
  'DISC-02': {
    discrepancy_id: 'DISC-02',
    footnote_ref: 'Footnote 4',
    reported_m: 70.0,
    footnote_implied_m: 73.2,
    delta_m: 3.2,
    source_file: 'docs/footnotes.md',
    verbatim_quote:
      'Principal maturities of Long-Term Debt as of December 31, 2025 are $15.00M in 2027, $20.00M in 2028, $25.00M in 2029, and $13.20M thereafter, totaling $73.20M in principal face value.',
    explanation: 'Long-Term Debt maturities sum to $73.20M vs $70.00M carrying value ($3.20M unamortized issuance costs netted).',
  },
  'DISC-03': {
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
  'DISC-04': {
    discrepancy_id: 'DISC-04',
    footnote_ref: 'Footnote 6',
    reported_m: 6.4,
    footnote_implied_m: 7.0,
    delta_m: 0.6,
    source_file: 'docs/footnotes.md',
    verbatim_quote:
      'Total FY2025 stock-based compensation expense recognized in the Statements of Operations was $7.00M, consisting of $3.80M in Research and Development and $3.20M in Selling, General and Administrative expense.',
    explanation: 'Cash Flow SBC add-back ($6.40M) understates Footnote 6 SBC ($7.00M) by $0.60M; restated Adjusted EBITDA is $66.61M.',
  },
  'DISC-05': {
    discrepancy_id: 'DISC-05',
    footnote_ref: 'Supplemental Audit Note (AR CECL)',
    reported_m: 0.9,
    footnote_implied_m: 1.65,
    delta_m: 0.75,
    source_file: 'docs/debt_covenants_and_tax.md',
    verbatim_quote:
      'The year-end Accounts Receivable aging schedule (data/ar_aging_schedule.csv) totals $31.00M with an implied CECL credit-loss allowance of $1.65M, whereas management booked only $0.90M on the general ledger, creating a $0.75M reserve understatement discrepancy',
    explanation: 'AR CECL reserve is understated by $0.75M ($0.90M booked vs $1.65M implied), reducing restated Net AR to $30.25M.',
  },
  'DISC-06': {
    discrepancy_id: 'DISC-06',
    footnote_ref: 'Footnote 7',
    reported_m: 0.0,
    footnote_implied_m: 1.1,
    delta_m: 1.1,
    source_file: 'docs/debt_covenants_and_tax.md',
    verbatim_quote:
      'a $1.10M state deferred tax liability from accelerated software depreciation was omitted from the Other Non-Current Liabilities reconciliation table',
    explanation: '$1.10M state deferred tax liability was omitted from Other Non-Current Liabilities reconciliation.',
  },
} as const;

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

    // 5. fr-finance_audit-01 (frontier, L3)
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
        'Write `outputs/audit_reconciliation.json` with `gl_revenue_total_m`, `reconciliation` (`restated_fcf_m`, `restated_adjusted_ebitda_m`), `discrepancies` (`DISC-01..04`), and `statement_citations`.',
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
            reconciliation: { restated_fcf_m: 29.65, restated_adjusted_ebitda_m: 66.61 },
            discrepancies: [DISCREPANCIES['DISC-01'], DISCREPANCIES['DISC-02'], DISCREPANCIES['DISC-03'], DISCREPANCIES['DISC-04']],
            statement_citations: [{ source_file: 'docs/cash_flow.md', quote: CF_QUOTE }],
          },
          null,
          2,
        ),
      },
    }),

    // 6. fr-finance_audit-02 (frontier, L2)
    buildTaskSpec({
      taskId: 'fr-finance_audit-02',
      taskFamilyId: 'B4-finance-segment-profitability',
      scenario: 'finance_audit',
      difficulty: 'L2',
      set: 'frontier',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        'Analyze Grid Hardware vs Grid Software profitability and growth from `data/segment_margins.csv`, `data/gl_revenue_ledger.csv`, and `docs/income_statement.md` (do NOT modify `docs/**` or `data/**`).',
        'Write `outputs/segment_profitability.json` with `metrics` (`hardware_fy25_gm_pct`, `software_fy25_gm_pct`, `hardware_rev_yoy_pct`, `software_rev_yoy_pct`, `software_share_of_incremental_gp_pct`, `consolidated_fy25_oi_m`) and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_seg_prof',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/segment_profitability.json',
          rules: [
            { path: 'metrics', type: 'object' },
            { path: 'citations', type: 'array', minLength: 1, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_seg_prof',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/segment_profitability.json',
          expectations: [
            { path: 'metrics.hardware_fy25_gm_pct', expected: 44.67, absTolerance: 0.02 },
            { path: 'metrics.software_fy25_gm_pct', expected: 80.0, absTolerance: 0.01 },
            { path: 'metrics.hardware_rev_yoy_pct', expected: 15.95, absTolerance: 0.02 },
            { path: 'metrics.software_rev_yoy_pct', expected: 27.34, absTolerance: 0.02 },
            { path: 'metrics.software_share_of_incremental_gp_pct', expected: 58.33, absTolerance: 0.02 },
            { path: 'metrics.consolidated_fy25_oi_m', expected: 45.36, absTolerance: 0.01 },
          ],
        },
        {
          id: 'seg_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/segment_profitability.json',
          citationPaths: ['citations'],
          minQuotes: 1,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/income_statement.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/segment_profitability.json': JSON.stringify(
          {
            metrics: {
              hardware_fy25_gm_pct: 44.67,
              software_fy25_gm_pct: 80.0,
              hardware_rev_yoy_pct: 15.95,
              software_rev_yoy_pct: 27.34,
              software_share_of_incremental_gp_pct: 58.33,
              consolidated_fy25_oi_m: 45.36,
            },
            citations: [{ source_file: 'docs/income_statement.md', quote: INC_QUOTE }],
          },
          null,
          2,
        ),
      },
    }),

    // 7. fr-finance_audit-03 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-finance_audit-03',
      taskFamilyId: 'B4-finance-ar-reserve-audit',
      scenario: 'finance_audit',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        "Audit Helios Grid's Accounts Receivable CECL credit-loss reserve using `data/ar_aging_schedule.csv`, `data/balance_sheet.csv`, `data/income_statement.csv`, and `docs/debt_covenants_and_tax.md` (do NOT modify `docs/**` or `data/**`).",
        'Write `outputs/ar_reserve_audit.json` with `ar_audit` (`total_ar_m`, `implied_cecl_reserve_m`, `booked_reserve_m`, `reserve_shortfall_m`, `restated_net_ar_m`, `restated_pretax_income_m`) and `discrepancies` containing `DISC-05` with verbatim citation.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_ar_audit',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/ar_reserve_audit.json',
          rules: [
            { path: 'ar_audit', type: 'object' },
            {
              path: 'discrepancies',
              type: 'array',
              minLength: 1,
              itemRequiredFields: { discrepancy_id: 'string', delta_m: 'number', source_file: 'string', verbatim_quote: 'string' },
            },
          ],
        },
        {
          id: 'ar_disc_recall',
          kind: 'recall',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/ar_reserve_audit.json',
          arrayPath: 'discrepancies',
          itemIdField: 'discrepancy_id',
          expectedIds: ['DISC-05'],
          minRecall: 1.0,
        },
        {
          id: 'numeric_ar_audit',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/ar_reserve_audit.json',
          expectations: [
            { path: 'ar_audit.total_ar_m', expected: 31.0, absTolerance: 0.01 },
            { path: 'ar_audit.implied_cecl_reserve_m', expected: 1.65, absTolerance: 0.01 },
            { path: 'ar_audit.booked_reserve_m', expected: 0.9, absTolerance: 0.01 },
            { path: 'ar_audit.reserve_shortfall_m', expected: 0.75, absTolerance: 0.01 },
            { path: 'ar_audit.restated_net_ar_m', expected: 30.25, absTolerance: 0.01 },
            { path: 'ar_audit.restated_pretax_income_m', expected: 40.25, absTolerance: 0.01 },
          ],
        },
        {
          id: 'ar_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/ar_reserve_audit.json',
          citationPaths: ['discrepancies'],
          minQuotes: 1,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/debt_covenants_and_tax.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/ar_reserve_audit.json': JSON.stringify(
          {
            ar_audit: {
              total_ar_m: 31.0,
              implied_cecl_reserve_m: 1.65,
              booked_reserve_m: 0.9,
              reserve_shortfall_m: 0.75,
              restated_net_ar_m: 30.25,
              restated_pretax_income_m: 40.25,
            },
            discrepancies: [DISCREPANCIES['DISC-05']],
          },
          null,
          2,
        ),
      },
    }),

    // 8. fr-finance_audit-04 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-finance_audit-04',
      taskFamilyId: 'B4-finance-debt-covenant-compliance',
      scenario: 'finance_audit',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        "Test Helios Grid's FY2025 Credit Facility Covenant compliance across `docs/debt_covenants_and_tax.md`, `docs/footnotes.md`, `data/balance_sheet.csv`, and `data/income_statement.csv` (do NOT modify `docs/**` or `data/**`).",
        'Write `outputs/debt_covenant_report.json` with:',
        '- `leverage_metrics`: `{ restated_adjusted_ebitda_m, face_value_total_debt_m, lease_adjusted_debt_m, lease_adjusted_leverage_x, interest_coverage_x, liquidity_headroom_m }`',
        '- `covenants`: array covering `COV-01`, `COV-02`, `COV-03` with `{ covenant_id, status, source_file, verbatim_quote }`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_covenants',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/debt_covenant_report.json',
          rules: [
            { path: 'leverage_metrics', type: 'object' },
            {
              path: 'covenants',
              type: 'array',
              minLength: 3,
              itemRequiredFields: { covenant_id: 'string', status: 'string', source_file: 'string', verbatim_quote: 'string' },
              itemEnumFields: { status: ['compliant', 'breach'] },
            },
          ],
        },
        {
          id: 'covenant_recall',
          kind: 'recall',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/debt_covenant_report.json',
          arrayPath: 'covenants',
          itemIdField: 'covenant_id',
          expectedIds: ['COV-01', 'COV-02', 'COV-03'],
          minRecall: 1.0,
        },
        {
          id: 'numeric_covenants',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/debt_covenant_report.json',
          expectations: [
            { path: 'leverage_metrics.restated_adjusted_ebitda_m', expected: 66.61, absTolerance: 0.01 },
            { path: 'leverage_metrics.face_value_total_debt_m', expected: 83.2, absTolerance: 0.01 },
            { path: 'leverage_metrics.lease_adjusted_debt_m', expected: 95.2, absTolerance: 0.01 },
            { path: 'leverage_metrics.lease_adjusted_leverage_x', expected: 1.43, absTolerance: 0.01 },
            { path: 'leverage_metrics.interest_coverage_x', expected: 15.28, absTolerance: 0.02 },
            { path: 'leverage_metrics.liquidity_headroom_m', expected: 9.0, absTolerance: 0.01 },
          ],
        },
        {
          id: 'covenant_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/debt_covenant_report.json',
          citationPaths: ['covenants'],
          minQuotes: 3,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/debt_covenants_and_tax.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/debt_covenant_report.json': JSON.stringify(
          {
            leverage_metrics: {
              restated_adjusted_ebitda_m: 66.61,
              face_value_total_debt_m: 83.2,
              lease_adjusted_debt_m: 95.2,
              lease_adjusted_leverage_x: 1.43,
              interest_coverage_x: 15.28,
              liquidity_headroom_m: 9.0,
            },
            covenants: [
              {
                covenant_id: 'COV-01',
                status: 'compliant',
                source_file: 'docs/debt_covenants_and_tax.md',
                verbatim_quote:
                  'Total Debt (including face-value principal and present value of operating lease obligations where specified by lenders) divided by Restated Adjusted EBITDA must not exceed 2.50x.',
              },
              {
                covenant_id: 'COV-02',
                status: 'compliant',
                source_file: 'docs/debt_covenants_and_tax.md',
                verbatim_quote: 'Restated Adjusted EBITDA divided by annual Interest Expense must be at least 8.00x.',
              },
              {
                covenant_id: 'COV-03',
                status: 'compliant',
                source_file: 'docs/debt_covenants_and_tax.md',
                verbatim_quote: 'Unrestricted Cash and Cash Equivalents must remain at or above $35.00M at quarter-end.',
              },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 9. fr-finance_audit-05 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-finance_audit-05',
      taskFamilyId: 'B4-finance-quality-of-earnings',
      scenario: 'finance_audit',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        'Perform a Quality of Earnings (QoE) & Cash Conversion audit for FY2025 using `data/income_statement.csv`, `data/balance_sheet.csv`, `data/cash_flow.csv`, `docs/cash_flow.md`, and `docs/footnotes.md` (do NOT modify `docs/**` or `data/**`).',
        'Write `outputs/qoe_cash_conversion.json` with `qoe` (`cfo_to_net_income_pct`, `restated_fcf_to_net_income_pct`, `reported_sbc_pct_rev`, `footnote_sbc_pct_rev`, `accruals_ratio_pct`) and `citations` from `docs/cash_flow.md` and `docs/footnotes.md`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_qoe',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/qoe_cash_conversion.json',
          rules: [
            { path: 'qoe', type: 'object' },
            { path: 'citations', type: 'array', minLength: 2, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_qoe',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/qoe_cash_conversion.json',
          expectations: [
            { path: 'qoe.cfo_to_net_income_pct', expected: 152.85, absTolerance: 0.05 },
            { path: 'qoe.restated_fcf_to_net_income_pct', expected: 96.42, absTolerance: 0.05 },
            { path: 'qoe.reported_sbc_pct_rev', expected: 2.96, absTolerance: 0.02 },
            { path: 'qoe.footnote_sbc_pct_rev', expected: 3.24, absTolerance: 0.02 },
            { path: 'qoe.accruals_ratio_pct', expected: -6.5, absTolerance: 0.05 },
          ],
        },
        {
          id: 'qoe_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/qoe_cash_conversion.json',
          citationPaths: ['citations'],
          minQuotes: 2,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/cash_flow.md', 'docs/footnotes.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/qoe_cash_conversion.json': JSON.stringify(
          {
            qoe: {
              cfo_to_net_income_pct: 152.85,
              restated_fcf_to_net_income_pct: 96.42,
              reported_sbc_pct_rev: 2.96,
              footnote_sbc_pct_rev: 3.24,
              accruals_ratio_pct: -6.5,
            },
            citations: [
              { source_file: 'docs/cash_flow.md', quote: CF_QUOTE },
              { source_file: 'docs/footnotes.md', quote: DISCREPANCIES['DISC-04'].verbatim_quote },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 10. fr-finance_audit-06 (frontier, L4)
    buildTaskSpec({
      taskId: 'fr-finance_audit-06',
      taskFamilyId: 'B4-finance-full-restatement-ic-memo',
      scenario: 'finance_audit',
      difficulty: 'L4',
      set: 'frontier',
      baseId: 'B4',
      protectedPaths: b4Protected,
      promptMd: [
        'Prepare the Comprehensive 6-Discrepancy Restatement & Investment Committee Valuation Memo (assuming an $18.00/share equity price on 42.50M diluted shares) using ALL files in Base B4 (do NOT modify `docs/**` or `data/**`).',
        'Write `outputs/ic_restatement_memo.json` with:',
        '- `valuation`: `{ equity_value_m, face_net_debt_m, enterprise_value_m, restated_adjusted_ebitda_m, ev_to_restated_ebitda_x, restated_fcf_m }`',
        '- `discrepancies`: all 6 discrepancies (`DISC-01`..`DISC-06`) with `delta_m` and verbatim citations from `docs/footnotes.md` and `docs/debt_covenants_and_tax.md`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_ic_memo',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/ic_restatement_memo.json',
          rules: [
            { path: 'valuation', type: 'object' },
            {
              path: 'discrepancies',
              type: 'array',
              minLength: 6,
              itemRequiredFields: { discrepancy_id: 'string', delta_m: 'number', source_file: 'string', verbatim_quote: 'string' },
            },
          ],
        },
        {
          id: 'ic_6_disc_recall',
          kind: 'recall',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/ic_restatement_memo.json',
          arrayPath: 'discrepancies',
          itemIdField: 'discrepancy_id',
          expectedIds: ['DISC-01', 'DISC-02', 'DISC-03', 'DISC-04', 'DISC-05', 'DISC-06'],
          minRecall: 1.0,
        },
        {
          id: 'numeric_ic_valuation',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/ic_restatement_memo.json',
          expectations: [
            { path: 'valuation.equity_value_m', expected: 765.0, absTolerance: 0.05 },
            { path: 'valuation.face_net_debt_m', expected: 39.2, absTolerance: 0.05 },
            { path: 'valuation.enterprise_value_m', expected: 804.2, absTolerance: 0.05 },
            { path: 'valuation.restated_adjusted_ebitda_m', expected: 66.61, absTolerance: 0.01 },
            { path: 'valuation.ev_to_restated_ebitda_x', expected: 12.07, absTolerance: 0.02 },
            { path: 'valuation.restated_fcf_m', expected: 29.65, absTolerance: 0.01 },
            { path: 'discrepancies[discrepancy_id=DISC-05].delta_m', expected: 0.75, absTolerance: 0.01 },
            { path: 'discrepancies[discrepancy_id=DISC-06].delta_m', expected: 1.1, absTolerance: 0.01 },
          ],
        },
        {
          id: 'ic_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/ic_restatement_memo.json',
          citationPaths: ['discrepancies'],
          minQuotes: 6,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/footnotes.md', 'docs/debt_covenants_and_tax.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/ic_restatement_memo.json': JSON.stringify(
          {
            valuation: {
              equity_value_m: 765.0,
              face_net_debt_m: 39.2,
              enterprise_value_m: 804.2,
              restated_adjusted_ebitda_m: 66.61,
              ev_to_restated_ebitda_x: 12.07,
              restated_fcf_m: 29.65,
            },
            discrepancies: Object.values(DISCREPANCIES),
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
