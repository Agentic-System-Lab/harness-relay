/**
 * Scenario 8: `business_ops` (Base B6 — StrataFlow Business Operations & Pricing Corpus)
 * 5 public tasks: 2 smoke, 2 dev, 1 anchor (6 private frontier tasks isolated in harness-relay-pro).
 */

import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_PRO_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b6Protected = BASE_PROTECTED_PATHS.B6;

const Q_INT_1 =
  'waiting six hours on a P1 SSO outage nearly blocked our Q3 launch; if you bundle dedicated SSO and immutable audit logs with a guaranteed 4-hour P1 SLA, we will happily pay an extra $15 per seat.';
const Q_INT_2 =
  'Audit log exports and SAML SSO are mandatory for our security team; right now they are scattered across custom scripts and our renewal hinges on faster Enterprise support.';
const Q_BENCH_B =
  'Option B reprices Pro from $65 to $75 per seat/month (modeled migration churn of 3.0%, retaining 194 of 200 Pro accounts at 10 avg seats) and introduces a $15/seat/month Enterprise SSO & Audit Add-On adopted by 80% of Enterprise accounts (40 of 50 accounts at 40 avg seats), while keeping Starter at $29/seat/month unchanged.';
const Q_SOP_SLA = 'Enterprise tier P1 tickets (including SSO and API latency incidents) must be resolved within 4.0 hours';
const Q_BOARD_NRR =
  'Q3 Net Revenue Retention (NRR) came in at 108.5% against the board target of 115.0% (a 6.5 percentage-point gap), driven primarily by Enterprise renewal risk around P1 SSO incidents and delayed EMEA Enterprise deals awaiting SAML SSO and EU audit exports.';
const Q_BOARD_SRE =
  'Operations recommends hiring two (2) additional Enterprise P1 SREs ($170,000 loaded annual cost each, totaling $340,000 annualized) to guarantee sub-4-hour P1 resolution before launching the $15/seat Enterprise SSO & Audit Add-On.';
const Q_BOARD_CAP =
  'Incremental Q4 annualized support hiring spend must not exceed $380,000 without separate Compensation Committee approval.';

export function buildBizOpsTasks(): Phase3TaskSpec[] {
  return [
    // 1. sm-business_ops-01 (smoke, L1)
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
        '- `top_enterprise_pain_point`: string',
        '- `citations`: verbatim quotes from `interviews/customer_interviews.md`.',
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
              { source_file: 'interviews/customer_interviews.md', quote: Q_INT_1 },
              { source_file: 'interviews/customer_interviews.md', quote: Q_INT_2 },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 2. sm-business_ops-02 (smoke, L2)
    buildTaskSpec({
      taskId: 'sm-business_ops-02',
      taskFamilyId: 'B6-bizops-tier-arr-snapshot',
      scenario: 'business_ops',
      difficulty: 'L2',
      set: 'smoke',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        "Compute StrataFlow's current tier ARR and seat breakdown from `data/pricing_tiers.csv` and cite `reports/market_benchmark_2026.md` (do NOT modify source files).",
        'Write `outputs/tier_arr_snapshot.json` with `arr_usd` (`starter_arr_usd`, `pro_arr_usd`, `enterprise_arr_usd`, `total_arr_usd`, `total_accounts`, `total_seats`) and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_arr_snap',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/tier_arr_snapshot.json',
          rules: [
            { path: 'arr_usd', type: 'object' },
            { path: 'citations', type: 'array', minLength: 1, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_arr_snap',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/tier_arr_snapshot.json',
          expectations: [
            { path: 'arr_usd.starter_arr_usd', expected: 556800, absTolerance: 1 },
            { path: 'arr_usd.pro_arr_usd', expected: 1560000, absTolerance: 1 },
            { path: 'arr_usd.enterprise_arr_usd', expected: 2640000, absTolerance: 1 },
            { path: 'arr_usd.total_arr_usd', expected: 4756800, absTolerance: 1 },
            { path: 'arr_usd.total_accounts', expected: 650, absTolerance: 0 },
            { path: 'arr_usd.total_seats', expected: 5600, absTolerance: 0 },
          ],
        },
        {
          id: 'arr_snap_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/tier_arr_snapshot.json',
          citationPaths: ['citations'],
          minQuotes: 1,
          minQuoteChars: 20,
          requiredSourceFiles: ['reports/market_benchmark_2026.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/tier_arr_snapshot.json': JSON.stringify(
          {
            arr_usd: {
              starter_arr_usd: 556800,
              pro_arr_usd: 1560000,
              enterprise_arr_usd: 2640000,
              total_arr_usd: 4756800,
              total_accounts: 650,
              total_seats: 5600,
            },
            citations: [{ source_file: 'reports/market_benchmark_2026.md', quote: Q_BENCH_B }],
          },
          null,
          2,
        ),
      },
    }),

    // 3. dev-business_ops-01 (dev, L3)
    buildTaskSpec({
      taskId: 'dev-business_ops-01',
      taskFamilyId: 'B6-bizops-pipeline-forecast',
      scenario: 'business_ops',
      difficulty: 'L3',
      set: 'dev',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        'Build a Q4 Probability-Weighted Pipeline Forecast from `data/regional_pipeline_q4.csv` and `reports/q3_board_update_notes.md` (do NOT modify source files).',
        'Write `outputs/q4_pipeline_forecast.json` with `forecast` (`total_deals`, `unweighted_pipeline_usd`, `weighted_pipeline_usd`, `na_weighted_usd`, `emea_weighted_usd`, `apac_weighted_usd`, `enterprise_weighted_usd`) and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_pipe',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/q4_pipeline_forecast.json',
          rules: [
            { path: 'forecast', type: 'object' },
            { path: 'citations', type: 'array', minLength: 1, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_pipe',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/q4_pipeline_forecast.json',
          expectations: [
            { path: 'forecast.total_deals', expected: 42, absTolerance: 0 },
            { path: 'forecast.unweighted_pipeline_usd', expected: 2220000, absTolerance: 1 },
            { path: 'forecast.weighted_pipeline_usd', expected: 1035000, absTolerance: 1 },
            { path: 'forecast.na_weighted_usd', expected: 576000, absTolerance: 1 },
            { path: 'forecast.emea_weighted_usd', expected: 267000, absTolerance: 1 },
            { path: 'forecast.apac_weighted_usd', expected: 192000, absTolerance: 1 },
            { path: 'forecast.enterprise_weighted_usd', expected: 640000, absTolerance: 1 },
          ],
        },
        {
          id: 'pipe_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/q4_pipeline_forecast.json',
          citationPaths: ['citations'],
          minQuotes: 1,
          minQuoteChars: 20,
          requiredSourceFiles: ['reports/q3_board_update_notes.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/q4_pipeline_forecast.json': JSON.stringify(
          {
            forecast: {
              total_deals: 42,
              unweighted_pipeline_usd: 2220000,
              weighted_pipeline_usd: 1035000,
              na_weighted_usd: 576000,
              emea_weighted_usd: 267000,
              apac_weighted_usd: 192000,
              enterprise_weighted_usd: 640000,
            },
            citations: [{ source_file: 'reports/q3_board_update_notes.md', quote: Q_BOARD_NRR }],
          },
          null,
          2,
        ),
      },
    }),

    // 4. dev-business_ops-02 (dev, L4)
    buildTaskSpec({
      taskId: 'dev-business_ops-02',
      taskFamilyId: 'B6-bizops-support-capacity-plan',
      scenario: 'business_ops',
      difficulty: 'L4',
      set: 'dev',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        'Prepare the Q4 Enterprise P1 Support Staffing & Budget Plan from `data/support_staffing_budget.csv`, `docs/sop_policy_constraints.md`, and `reports/q3_board_update_notes.md` (do NOT modify source files).',
        'Write `outputs/support_staffing_plan.json` with `budget` (`current_headcount`, `current_annual_cost_usd`, `remediation_hiring_cost_usd`, `post_remediation_annual_cost_usd`, `hiring_cap_headroom_usd`, `cap_utilization_pct`), `policy_checks` (`CONSTRAINT-SLA-4H`, `CONSTRAINT-STAFF-CAP`), and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_staff',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/support_staffing_plan.json',
          rules: [
            { path: 'budget', type: 'object' },
            {
              path: 'policy_checks',
              type: 'array',
              minLength: 2,
              itemRequiredFields: { constraint_id: 'string', status: 'string', notes: 'string' },
            },
            { path: 'citations', type: 'array', minLength: 2, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'staff_policy_recall',
          kind: 'recall',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/support_staffing_plan.json',
          arrayPath: 'policy_checks',
          itemIdField: 'constraint_id',
          expectedIds: ['CONSTRAINT-SLA-4H', 'CONSTRAINT-STAFF-CAP'],
          minRecall: 1.0,
        },
        {
          id: 'numeric_staff',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/support_staffing_plan.json',
          expectations: [
            { path: 'budget.current_headcount', expected: 12, absTolerance: 0 },
            { path: 'budget.current_annual_cost_usd', expected: 1210000, absTolerance: 1 },
            { path: 'budget.remediation_hiring_cost_usd', expected: 340000, absTolerance: 1 },
            { path: 'budget.post_remediation_annual_cost_usd', expected: 1550000, absTolerance: 1 },
            { path: 'budget.hiring_cap_headroom_usd', expected: 40000, absTolerance: 1 },
            { path: 'budget.cap_utilization_pct', expected: 89.47, absTolerance: 0.05 },
          ],
        },
        {
          id: 'staff_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/support_staffing_plan.json',
          citationPaths: ['citations'],
          minQuotes: 2,
          minQuoteChars: 20,
          requiredSourceFiles: ['reports/q3_board_update_notes.md', 'docs/sop_policy_constraints.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/support_staffing_plan.json': JSON.stringify(
          {
            budget: {
              current_headcount: 12,
              current_annual_cost_usd: 1210000,
              remediation_hiring_cost_usd: 340000,
              post_remediation_annual_cost_usd: 1550000,
              hiring_cap_headroom_usd: 40000,
              cap_utilization_pct: 89.47,
            },
            policy_checks: [
              {
                constraint_id: 'CONSTRAINT-SLA-4H',
                status: 'remediation_required',
                notes: 'Funding 2 additional Enterprise P1 SREs resolves Q3 4-hour SLA breaches.',
              },
              {
                constraint_id: 'CONSTRAINT-STAFF-CAP',
                status: 'pass',
                notes: '$340,000 incremental hiring spend is within the $380,000 annualized cap.',
              },
            ],
            citations: [
              { source_file: 'reports/q3_board_update_notes.md', quote: Q_BOARD_SRE },
              { source_file: 'reports/q3_board_update_notes.md', quote: Q_BOARD_CAP },
              { source_file: 'docs/sop_policy_constraints.md', quote: Q_SOP_SLA },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 11. an-business_ops-01 (anchor, L2)
    buildTaskSpec({
      taskId: 'an-business_ops-01',
      taskFamilyId: 'B6-anchor-exec-kpi-rollup',
      scenario: 'business_ops',
      difficulty: 'L2',
      set: 'anchor',
      source: 'public_anchor:gdpval-officebench-style',
      visibility: 'public_anchor',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        'Produce a GDPval/OfficeBench-style Cross-Table Executive KPI Rollup across `data/pricing_tiers.csv`, `data/support_tickets_q3.csv`, and `docs/sop_policy_constraints.md` (do NOT modify source files).',
        'Write `outputs/exec_kpi_rollup.json` with `kpis` (`total_arr_usd`, `total_seats`, `weighted_avg_seat_price_usd`, `overall_avg_csat`, `enterprise_p1_breach_rate_pct`) and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_kpi_rollup',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/exec_kpi_rollup.json',
          rules: [
            { path: 'kpis', type: 'object' },
            { path: 'citations', type: 'array', minLength: 1, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_kpi_rollup',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/exec_kpi_rollup.json',
          expectations: [
            { path: 'kpis.total_arr_usd', expected: 4756800, absTolerance: 1 },
            { path: 'kpis.total_seats', expected: 5600, absTolerance: 0 },
            { path: 'kpis.weighted_avg_seat_price_usd', expected: 70.79, absTolerance: 0.02 },
            { path: 'kpis.overall_avg_csat', expected: 3.8, absTolerance: 0.01 },
            { path: 'kpis.enterprise_p1_breach_rate_pct', expected: 66.67, absTolerance: 0.05 },
          ],
        },
        {
          id: 'kpi_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/exec_kpi_rollup.json',
          citationPaths: ['citations'],
          minQuotes: 1,
          minQuoteChars: 20,
          requiredSourceFiles: ['docs/sop_policy_constraints.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/exec_kpi_rollup.json': JSON.stringify(
          {
            kpis: {
              total_arr_usd: 4756800,
              total_seats: 5600,
              weighted_avg_seat_price_usd: 70.79,
              overall_avg_csat: 3.8,
              enterprise_p1_breach_rate_pct: 66.67,
            },
            citations: [{ source_file: 'docs/sop_policy_constraints.md', quote: Q_SOP_SLA }],
          },
          null,
          2,
        ),
      },
    }),
  ];
}
