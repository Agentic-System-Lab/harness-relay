/**
 * Scenario 8: `business_ops` (Base B6 — StrataFlow Business Operations & Pricing Corpus)
 * 11 concrete zero-code tasks: 2 smoke, 2 dev, 6 frontier, 1 anchor.
 */

import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_PRO_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b6Protected = BASE_PROTECTED_PATHS.B6;

const Q_INT_1 =
  'waiting six hours on a P1 SSO outage nearly blocked our Q3 launch; if you bundle dedicated SSO and immutable audit logs with a guaranteed 4-hour P1 SLA, we will happily pay an extra $15 per seat.';
const Q_INT_2 =
  'Audit log exports and SAML SSO are mandatory for our security team; right now they are scattered across custom scripts and our renewal hinges on faster Enterprise support.';
const Q_INT_3 =
  'At $65 per seat StrataFlow is noticeably cheaper than FlowPeak at $82, so a modest move to $75 per seat is fine as long as reporting reliability improves.';
const Q_INT_5 = 'Starter at $29 per seat fits our small studio budget; any price increase on Starter would push us back to spreadsheets.';
const Q_BENCH_B =
  'Option B reprices Pro from $65 to $75 per seat/month (modeled migration churn of 3.0%, retaining 194 of 200 Pro accounts at 10 avg seats) and introduces a $15/seat/month Enterprise SSO & Audit Add-On adopted by 80% of Enterprise accounts (40 of 50 accounts at 40 avg seats), while keeping Starter at $29/seat/month unchanged.';
const Q_BENCH_C =
  'Increases Starter to $35, Pro to $78, Enterprise to $132; modeled Starter migration churn jumps to 9.5%, violating policy guardrails.';
const Q_SOP_GM = 'Any approved packaging change must keep portfolio revenue-weighted gross margin at or above 78.0%.';
const Q_SOP_CHURN = 'Modeled one-time migration churn on any repriced tier must not exceed 4.0% of active accounts in that tier.';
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

    // 5. fr-business_ops-01 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-business_ops-01',
      taskFamilyId: 'B6-bizops-pricing-decision-pack',
      scenario: 'business_ops',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        'Synthesize `data/pricing_tiers.csv`, `data/support_tickets_q3.csv`, `interviews/customer_interviews.md`, `reports/market_benchmark_2026.md`, and `docs/sop_policy_constraints.md` into `outputs/pricing_decision_pack.json` (do NOT modify source files):',
        '- `recommended_option`: `"Option B"`, `financials`, `policy_checks` (`CONSTRAINT-GM-78`, `CONSTRAINT-CHURN-4`, `CONSTRAINT-SLA-4H`), and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_pricing_pack',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/pricing_decision_pack.json',
          rules: [
            { path: 'recommended_option', type: 'string', enumValues: ['Option B'] },
            { path: 'financials', type: 'object' },
            {
              path: 'policy_checks',
              type: 'array',
              minLength: 3,
              itemRequiredFields: { constraint_id: 'string', status: 'string', notes: 'string' },
              itemEnumFields: { status: ['pass', 'remediation_required', 'fail'] },
            },
            { path: 'citations', type: 'array', minLength: 4, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_pricing_rollups',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/pricing_decision_pack.json',
          expectations: [
            { path: 'financials.current_total_arr_usd', expected: 4756800, absTolerance: 1 },
            { path: 'financials.revenue_weighted_gross_margin_pct', expected: 78.58, absTolerance: 0.01 },
            { path: 'financials.arr_weighted_monthly_churn_pct', expected: 1.9, absTolerance: 0.01 },
            { path: 'financials.option_b_projected_arr_usd', expected: 5230800, absTolerance: 1 },
            { path: 'financials.option_b_incremental_arr_usd', expected: 474000, absTolerance: 1 },
          ],
        },
        {
          id: 'policy_constraint_recall',
          kind: 'recall',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/pricing_decision_pack.json',
          arrayPath: 'policy_checks',
          itemIdField: 'constraint_id',
          expectedIds: ['CONSTRAINT-GM-78', 'CONSTRAINT-CHURN-4', 'CONSTRAINT-SLA-4H'],
          minRecall: 1.0,
        },
        {
          id: 'verbatim_bizops_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/pricing_decision_pack.json',
          citationPaths: ['citations'],
          minQuotes: 4,
          minQuoteChars: 20,
          requiredSourceFiles: ['interviews/customer_interviews.md', 'reports/market_benchmark_2026.md', 'docs/sop_policy_constraints.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/pricing_decision_pack.json': JSON.stringify(
          {
            recommended_option: 'Option B',
            financials: {
              current_total_arr_usd: 4756800,
              revenue_weighted_gross_margin_pct: 78.58,
              arr_weighted_monthly_churn_pct: 1.9,
              option_b_projected_arr_usd: 5230800,
              option_b_incremental_arr_usd: 474000,
            },
            policy_checks: [
              { constraint_id: 'CONSTRAINT-GM-78', status: 'pass', notes: 'Current margin 78.58% >= 78.0% floor.' },
              { constraint_id: 'CONSTRAINT-CHURN-4', status: 'pass', notes: 'Option B Pro churn 3.0% <= 4.0% cap.' },
              {
                constraint_id: 'CONSTRAINT-SLA-4H',
                status: 'remediation_required',
                notes: 'Q3 had 4 Enterprise P1 SLA breaches (>4.0h); fund staffing remediation first.',
              },
            ],
            citations: [
              { source_file: 'interviews/customer_interviews.md', quote: Q_INT_3 },
              { source_file: 'interviews/customer_interviews.md', quote: Q_INT_5 },
              { source_file: 'reports/market_benchmark_2026.md', quote: Q_BENCH_B },
              { source_file: 'docs/sop_policy_constraints.md', quote: Q_SOP_GM },
              { source_file: 'docs/sop_policy_constraints.md', quote: Q_SOP_SLA },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 6. fr-business_ops-02 (frontier, L2)
    buildTaskSpec({
      taskId: 'fr-business_ops-02',
      taskFamilyId: 'B6-bizops-churn-root-cause',
      scenario: 'business_ops',
      difficulty: 'L2',
      set: 'frontier',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        'Conduct a Churn-Risk & CSAT Root-Cause Synthesis across `data/support_tickets_q3.csv` and `interviews/customer_interviews.md` (do NOT modify source files).',
        'Write `outputs/churn_root_cause.json` with `churn_metrics` (`enterprise_churn_risk_pct`, `pro_churn_risk_pct`, `starter_churn_risk_pct`, `sso_auth_churn_risk_pct`, `sso_auth_avg_resolution_hours`, `sso_auth_avg_csat`) and `citations` citing 3 distinct interviews.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_churn_rc',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/churn_root_cause.json',
          rules: [
            { path: 'churn_metrics', type: 'object' },
            { path: 'citations', type: 'array', minLength: 3, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_churn_rc',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/churn_root_cause.json',
          expectations: [
            { path: 'churn_metrics.enterprise_churn_risk_pct', expected: 50.0, absTolerance: 0.05 },
            { path: 'churn_metrics.pro_churn_risk_pct', expected: 16.67, absTolerance: 0.05 },
            { path: 'churn_metrics.starter_churn_risk_pct', expected: 16.67, absTolerance: 0.05 },
            { path: 'churn_metrics.sso_auth_churn_risk_pct', expected: 75.0, absTolerance: 0.05 },
            { path: 'churn_metrics.sso_auth_avg_resolution_hours', expected: 5.25, absTolerance: 0.01 },
            { path: 'churn_metrics.sso_auth_avg_csat', expected: 3.0, absTolerance: 0.01 },
          ],
        },
        {
          id: 'churn_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/churn_root_cause.json',
          citationPaths: ['citations'],
          minQuotes: 3,
          minQuoteChars: 20,
          requiredSourceFiles: ['interviews/customer_interviews.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/churn_root_cause.json': JSON.stringify(
          {
            churn_metrics: {
              enterprise_churn_risk_pct: 50.0,
              pro_churn_risk_pct: 16.67,
              starter_churn_risk_pct: 16.67,
              sso_auth_churn_risk_pct: 75.0,
              sso_auth_avg_resolution_hours: 5.25,
              sso_auth_avg_csat: 3.0,
            },
            citations: [
              { source_file: 'interviews/customer_interviews.md', quote: Q_INT_1 },
              { source_file: 'interviews/customer_interviews.md', quote: Q_INT_2 },
              { source_file: 'interviews/customer_interviews.md', quote: Q_INT_3 },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 7. fr-business_ops-03 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-business_ops-03',
      taskFamilyId: 'B6-bizops-competitive-gap-analysis',
      scenario: 'business_ops',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        "Analyze StrataFlow's Competitive Pricing Position vs FlowPeak and TaskGrid using `data/pricing_tiers.csv`, `reports/market_benchmark_2026.md`, and `interviews/customer_interviews.md` (do NOT modify source files).",
        'Write `outputs/competitive_pricing_gap.json` with `gaps` (`pro_current_discount_vs_flowpeak_pct`, `pro_option_b_discount_vs_flowpeak_pct`, `ent_option_b_effective_seat_usd`, `ent_option_b_discount_vs_flowpeak_pct`, `ent_option_b_discount_vs_taskgrid_bundled_pct`) and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_comp_gap',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/competitive_pricing_gap.json',
          rules: [
            { path: 'gaps', type: 'object' },
            { path: 'citations', type: 'array', minLength: 2, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'numeric_comp_gap',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/competitive_pricing_gap.json',
          expectations: [
            { path: 'gaps.pro_current_discount_vs_flowpeak_pct', expected: -20.73, absTolerance: 0.05 },
            { path: 'gaps.pro_option_b_discount_vs_flowpeak_pct', expected: -8.54, absTolerance: 0.05 },
            { path: 'gaps.ent_option_b_effective_seat_usd', expected: 125, absTolerance: 0 },
            { path: 'gaps.ent_option_b_discount_vs_flowpeak_pct', expected: -7.41, absTolerance: 0.05 },
            { path: 'gaps.ent_option_b_discount_vs_taskgrid_bundled_pct', expected: -12.59, absTolerance: 0.05 },
          ],
        },
        {
          id: 'comp_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/competitive_pricing_gap.json',
          citationPaths: ['citations'],
          minQuotes: 2,
          minQuoteChars: 20,
          requiredSourceFiles: ['reports/market_benchmark_2026.md', 'interviews/customer_interviews.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/competitive_pricing_gap.json': JSON.stringify(
          {
            gaps: {
              pro_current_discount_vs_flowpeak_pct: -20.73,
              pro_option_b_discount_vs_flowpeak_pct: -8.54,
              ent_option_b_effective_seat_usd: 125,
              ent_option_b_discount_vs_flowpeak_pct: -7.41,
              ent_option_b_discount_vs_taskgrid_bundled_pct: -12.59,
            },
            citations: [
              { source_file: 'reports/market_benchmark_2026.md', quote: Q_BENCH_B },
              { source_file: 'interviews/customer_interviews.md', quote: Q_INT_3 },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 8. fr-business_ops-04 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-business_ops-04',
      taskFamilyId: 'B6-bizops-option-c-rejection-audit',
      scenario: 'business_ops',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        'Stress-test Option C vs Option B against `docs/sop_policy_constraints.md`, `data/pricing_tiers.csv`, `reports/market_benchmark_2026.md`, and `interviews/customer_interviews.md` (do NOT modify source files).',
        'Write `outputs/option_c_rejection_audit.json` with `stress_test` (`option_c_starter_churn_pct`, `option_c_churn_cap_breach_pts`, `option_c_lost_starter_accounts`, `option_b_pro_churn_pct`, `option_b_lost_pro_accounts`, `option_b_incremental_arr_usd`), `failed_constraints` (`["CONSTRAINT-CHURN-4"]`), and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_optc',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/option_c_rejection_audit.json',
          rules: [
            { path: 'stress_test', type: 'object' },
            { path: 'failed_constraints', type: 'array', minLength: 1 },
            { path: 'citations', type: 'array', minLength: 3, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'optc_constraint_recall',
          kind: 'recall',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/option_c_rejection_audit.json',
          arrayPath: 'failed_constraints',
          expectedIds: ['CONSTRAINT-CHURN-4'],
          minRecall: 1.0,
        },
        {
          id: 'numeric_optc',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/option_c_rejection_audit.json',
          expectations: [
            { path: 'stress_test.option_c_starter_churn_pct', expected: 9.5, absTolerance: 0.01 },
            { path: 'stress_test.option_c_churn_cap_breach_pts', expected: 5.5, absTolerance: 0.01 },
            { path: 'stress_test.option_c_lost_starter_accounts', expected: 38, absTolerance: 0 },
            { path: 'stress_test.option_b_pro_churn_pct', expected: 3.0, absTolerance: 0.01 },
            { path: 'stress_test.option_b_lost_pro_accounts', expected: 6, absTolerance: 0 },
            { path: 'stress_test.option_b_incremental_arr_usd', expected: 474000, absTolerance: 1 },
          ],
        },
        {
          id: 'optc_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/option_c_rejection_audit.json',
          citationPaths: ['citations'],
          minQuotes: 3,
          minQuoteChars: 20,
          requiredSourceFiles: ['reports/market_benchmark_2026.md', 'docs/sop_policy_constraints.md', 'interviews/customer_interviews.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/option_c_rejection_audit.json': JSON.stringify(
          {
            stress_test: {
              option_c_starter_churn_pct: 9.5,
              option_c_churn_cap_breach_pts: 5.5,
              option_c_lost_starter_accounts: 38,
              option_b_pro_churn_pct: 3.0,
              option_b_lost_pro_accounts: 6,
              option_b_incremental_arr_usd: 474000,
            },
            failed_constraints: ['CONSTRAINT-CHURN-4'],
            citations: [
              { source_file: 'reports/market_benchmark_2026.md', quote: Q_BENCH_C },
              { source_file: 'docs/sop_policy_constraints.md', quote: Q_SOP_CHURN },
              { source_file: 'interviews/customer_interviews.md', quote: Q_INT_5 },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 9. fr-business_ops-05 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-business_ops-05',
      taskFamilyId: 'B6-bizops-emea-gtm-plan',
      scenario: 'business_ops',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        'Synthesize the Regional GTM & Support Remediation Operating Plan from `data/regional_pipeline_q4.csv`, `data/support_staffing_budget.csv`, `docs/sop_policy_constraints.md`, and `reports/q3_board_update_notes.md` (do NOT modify source files).',
        'Write `outputs/regional_gtm_plan.json` with `gtm_metrics` (`nrr_gap_pct_pts`, `emea_weighted_pipeline_usd`, `emea_enterprise_weighted_usd`, `cac_payback_headroom_months`, `sre_budget_utilization_pct`), `policy_checks` (`CONSTRAINT-SLA-4H`, `CONSTRAINT-STAFF-CAP`, `CONSTRAINT-PAYBACK-12`), and `citations`.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_gtm',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/regional_gtm_plan.json',
          rules: [
            { path: 'gtm_metrics', type: 'object' },
            {
              path: 'policy_checks',
              type: 'array',
              minLength: 3,
              itemRequiredFields: { constraint_id: 'string', status: 'string', notes: 'string' },
            },
            { path: 'citations', type: 'array', minLength: 3, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'gtm_policy_recall',
          kind: 'recall',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/regional_gtm_plan.json',
          arrayPath: 'policy_checks',
          itemIdField: 'constraint_id',
          expectedIds: ['CONSTRAINT-SLA-4H', 'CONSTRAINT-STAFF-CAP', 'CONSTRAINT-PAYBACK-12'],
          minRecall: 1.0,
        },
        {
          id: 'numeric_gtm',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/regional_gtm_plan.json',
          expectations: [
            { path: 'gtm_metrics.nrr_gap_pct_pts', expected: 6.5, absTolerance: 0.01 },
            { path: 'gtm_metrics.emea_weighted_pipeline_usd', expected: 267000, absTolerance: 1 },
            { path: 'gtm_metrics.emea_enterprise_weighted_usd', expected: 168000, absTolerance: 1 },
            { path: 'gtm_metrics.cac_payback_headroom_months', expected: 1.6, absTolerance: 0.05 },
            { path: 'gtm_metrics.sre_budget_utilization_pct', expected: 89.47, absTolerance: 0.05 },
          ],
        },
        {
          id: 'gtm_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/regional_gtm_plan.json',
          citationPaths: ['citations'],
          minQuotes: 3,
          minQuoteChars: 20,
          requiredSourceFiles: ['reports/q3_board_update_notes.md', 'docs/sop_policy_constraints.md'],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/regional_gtm_plan.json': JSON.stringify(
          {
            gtm_metrics: {
              nrr_gap_pct_pts: 6.5,
              emea_weighted_pipeline_usd: 267000,
              emea_enterprise_weighted_usd: 168000,
              cac_payback_headroom_months: 1.6,
              sre_budget_utilization_pct: 89.47,
            },
            policy_checks: [
              {
                constraint_id: 'CONSTRAINT-SLA-4H',
                status: 'remediation_required',
                notes: 'Hire 2 Enterprise P1 SREs before SSO add-on launch.',
              },
              { constraint_id: 'CONSTRAINT-STAFF-CAP', status: 'pass', notes: '$340k hiring spend <= $380k cap.' },
              { constraint_id: 'CONSTRAINT-PAYBACK-12', status: 'pass', notes: '10.4 months blended CAC payback <= 12.0 months.' },
            ],
            citations: [
              { source_file: 'reports/q3_board_update_notes.md', quote: Q_BOARD_NRR },
              { source_file: 'reports/q3_board_update_notes.md', quote: Q_BOARD_SRE },
              { source_file: 'docs/sop_policy_constraints.md', quote: Q_SOP_SLA },
            ],
          },
          null,
          2,
        ),
      },
    }),

    // 10. fr-business_ops-06 (frontier, L4)
    buildTaskSpec({
      taskId: 'fr-business_ops-06',
      taskFamilyId: 'B6-bizops-executive-q4-operating-pack',
      scenario: 'business_ops',
      difficulty: 'L4',
      set: 'frontier',
      baseId: 'B6',
      protectedPaths: b6Protected,
      promptMd: [
        'Assemble the CEO/Board Q4 Integrated Operating Pack synthesizing ALL 8 files in Base B6 (`pricing_tiers`, `support_tickets_q3`, `regional_pipeline_q4`, `support_staffing_budget`, `customer_interviews`, `market_benchmark_2026`, `sop_policy_constraints`, `q3_board_update_notes`; do NOT modify source files).',
        'Write `outputs/q4_board_operating_pack.json` with:',
        '- `recommended_option`: `"Option B"`',
        '- `integrated_model`: `{ option_b_incremental_arr_usd, sre_remediation_cost_usd, net_year1_contribution_usd, q4_weighted_pipeline_usd, total_projected_arr_with_pipeline_usd, current_gross_margin_pct }`',
        '- `policy_checks`: all 5 constraints (`CONSTRAINT-GM-78`, `CONSTRAINT-CHURN-4`, `CONSTRAINT-SLA-4H`, `CONSTRAINT-PAYBACK-12`, `CONSTRAINT-STAFF-CAP`)',
        '- `citations`: verbatim quotes spanning all 4 narrative docs.',
      ].join('\n'),
      checks: [
        {
          id: 'schema_board_pack',
          kind: 'schema',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/q4_board_operating_pack.json',
          rules: [
            { path: 'recommended_option', type: 'string', enumValues: ['Option B'] },
            { path: 'integrated_model', type: 'object' },
            {
              path: 'policy_checks',
              type: 'array',
              minLength: 5,
              itemRequiredFields: { constraint_id: 'string', status: 'string', notes: 'string' },
              itemEnumFields: { status: ['pass', 'remediation_required', 'fail'] },
            },
            { path: 'citations', type: 'array', minLength: 5, itemRequiredFields: { source_file: 'string', quote: 'string' } },
          ],
        },
        {
          id: 'board_5_policy_recall',
          kind: 'recall',
          required: true,
          weight: 2,
          deliverablePath: 'outputs/q4_board_operating_pack.json',
          arrayPath: 'policy_checks',
          itemIdField: 'constraint_id',
          expectedIds: ['CONSTRAINT-GM-78', 'CONSTRAINT-CHURN-4', 'CONSTRAINT-SLA-4H', 'CONSTRAINT-PAYBACK-12', 'CONSTRAINT-STAFF-CAP'],
          minRecall: 1.0,
        },
        {
          id: 'numeric_board_pack',
          kind: 'numeric_tolerance',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/q4_board_operating_pack.json',
          expectations: [
            { path: 'integrated_model.option_b_incremental_arr_usd', expected: 474000, absTolerance: 1 },
            { path: 'integrated_model.sre_remediation_cost_usd', expected: 340000, absTolerance: 1 },
            { path: 'integrated_model.net_year1_contribution_usd', expected: 134000, absTolerance: 1 },
            { path: 'integrated_model.q4_weighted_pipeline_usd', expected: 1035000, absTolerance: 1 },
            { path: 'integrated_model.total_projected_arr_with_pipeline_usd', expected: 6265800, absTolerance: 1 },
            { path: 'integrated_model.current_gross_margin_pct', expected: 78.58, absTolerance: 0.01 },
          ],
        },
        {
          id: 'board_pack_quotes',
          kind: 'verbatim_quotes',
          required: true,
          weight: 3,
          deliverablePath: 'outputs/q4_board_operating_pack.json',
          citationPaths: ['citations'],
          minQuotes: 5,
          minQuoteChars: 20,
          requiredSourceFiles: [
            'interviews/customer_interviews.md',
            'reports/market_benchmark_2026.md',
            'docs/sop_policy_constraints.md',
            'reports/q3_board_update_notes.md',
          ],
        },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_PRO_RUBRIC,
      referenceSolution: {
        'outputs/q4_board_operating_pack.json': JSON.stringify(
          {
            recommended_option: 'Option B',
            integrated_model: {
              option_b_incremental_arr_usd: 474000,
              sre_remediation_cost_usd: 340000,
              net_year1_contribution_usd: 134000,
              q4_weighted_pipeline_usd: 1035000,
              total_projected_arr_with_pipeline_usd: 6265800,
              current_gross_margin_pct: 78.58,
            },
            policy_checks: [
              { constraint_id: 'CONSTRAINT-GM-78', status: 'pass', notes: 'Portfolio gross margin 78.58% >= 78.0%.' },
              { constraint_id: 'CONSTRAINT-CHURN-4', status: 'pass', notes: 'Option B Pro churn 3.0% <= 4.0%.' },
              {
                constraint_id: 'CONSTRAINT-SLA-4H',
                status: 'remediation_required',
                notes: '2 Enterprise P1 SRE hires funded ($340k) prior to add-on launch.',
              },
              { constraint_id: 'CONSTRAINT-PAYBACK-12', status: 'pass', notes: 'Blended CAC payback 10.4 months <= 12.0 months.' },
              { constraint_id: 'CONSTRAINT-STAFF-CAP', status: 'pass', notes: 'Hiring spend $340k <= $380k cap.' },
            ],
            citations: [
              { source_file: 'interviews/customer_interviews.md', quote: Q_INT_1 },
              { source_file: 'reports/market_benchmark_2026.md', quote: Q_BENCH_B },
              { source_file: 'docs/sop_policy_constraints.md', quote: Q_SOP_GM },
              { source_file: 'reports/q3_board_update_notes.md', quote: Q_BOARD_NRR },
              { source_file: 'reports/q3_board_update_notes.md', quote: Q_BOARD_SRE },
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
