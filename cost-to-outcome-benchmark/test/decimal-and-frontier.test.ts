import { describe, expect, it } from 'vitest';
import { Rational } from '../src/contracts/decimal.ts';
import { SCENARIOS, WEIGHT_PRESETS, type LogicalSlotResult, type RateCard, type UsageEvent } from '../src/contracts/types.ts';
import { computeGeneralizedCost, rateUsageEvent } from '../src/cost/costEngine.ts';
import { createDefaultRateCard } from '../src/fixtures/pilotTasks.ts';
import { computeCostPerSuccess, computePassAllK, computeSlotWeights, weightedMeanExact } from '../src/stats/aggregation.ts';
import { computePointFrontier, selectBudgetWinners, type FrontierCandidate } from '../src/stats/frontier.ts';
import {
  clopperPearsonBoundaryGuard,
  computeLocalGuardK,
  evaluateReproductionDrift,
  oneSidedBinomialUpperBound,
  runJointBlockBootstrap,
} from '../src/stats/inference.ts';

describe('Exact Rational & Spec §11.7 Numerical Verification', () => {
  it('avoids floating-point drift on decimals and subscription ratios', () => {
    const a = Rational.parse('0.1').add(Rational.parse('0.2'));
    expect(a.eq(Rational.parse('0.3'))).toBe(true);

    const subN300 = Rational.fromFraction(20, 300);
    expect(subN300.eq(Rational.fromFraction(1, 15))).toBe(true);
    expect(subN300.toExactString()).toBe('1/15');
    expect(subN300.lt(Rational.parse('0.10'))).toBe(true);
  });

  it('matches Spec §11.7 Example 1: usage buckets, cold counterfactual (0.249 vs 0.28), and generalized cost (0.949)', () => {
    const rateCard: RateCard = createDefaultRateCard();
    // Example 1: input total=100,000 (uncached=70,000, read=20,000, write=10,000),
    // output total=10,000 (non-reasoning=6,000, reasoning=4,000)
    // rates: r_I=2, r_R=0.2, r_W=2.5, r_O=r_H=8 (openai gpt-5.2-20261101 in default rate card)
    const ev: UsageEvent = {
      event_id: 'ex1_ev',
      attempt: 1,
      component: 'member',
      billing_identity_id: 'bid_1',
      quota_pool_id: 'pool_1',
      billing_provider: 'openai',
      model_sku: 'gpt-5.2-20261101',
      billing_plan_id: null,
      tariff_key: 'standard',
      usage_semantics_version: 'test/1',
      evidence_ref: 'cas://ex1',
      normalized: {
        input_uncached: 70_000,
        cache_read: 20_000,
        cache_write_by_class: { default: 10_000 },
        output_nonreasoning: 6_000,
        reasoning: 4_000,
        credits_by_class: null,
      },
      cache_evidence_ref: null,
      batch_warm_cache: 'possible',
    };

    const rated = rateUsageEvent(ev, rateCard, 'native');
    expect(rated.original.status).toBe('rated');
    expect(rated.original.value).toBe('0.249');
    expect(rated.cold.status).toBe('rated');
    expect(rated.cold.value).toBe('0.28');

    // Generalized cost: wait=120s @ $6/h (=0.20), 2 approvals * 0.5min @ $30/h (=0.50) -> G = 0.949
    const gen = computeGeneralizedCost({
      service_cost: rated.original,
      wall_seconds: 120,
      human_approvals: 2,
      clarifications: 0,
      policy: {
        wait_usd_per_hour: '6',
        approval_minutes: '0.5',
        clarification_minutes: '1',
        attention_usd_per_hour: '30',
      },
    });
    expect(gen.value).toBe('0.949');
  });

  it('matches Spec §11.7 Example 2 & Presentation U1: frontier E-A-(B/F)-D, N sensitivity, and L=0.30 tie winners B/F/C', () => {
    const mk = (id: string, c: string, p: string, zero = false): FrontierCandidate => ({
      config_build_id: id,
      cost: Rational.parse(c),
      success_rate: Rational.parse(p),
      cost_is_verified_zero: zero,
    });

    const n100: FrontierCandidate[] = [
      mk('E', '0', '0.20', true),
      mk('H', '0.05', '0'),
      mk('A', '0.10', '0.60'),
      mk('B', '0.20', '0.80'),
      mk('F', '0.20', '0.80'),
      mk('C', '0.30', '0.80'),
      mk('D', '0.40', '0.95'),
    ];

    const pf100 = computePointFrontier(n100);
    // Exact ordered groups: [[E], [A], [B, F], [D]] (C dominated by B & F, H dominated by E)
    expect(pf100.point_frontier_groups).toEqual([['E'], ['A'], ['B', 'F'], ['D']]);
    expect(pf100.zero_cost_build_ids).toEqual(['E']);
    expect(pf100.point_dominators['C']).toEqual(['B', 'F']);
    expect(pf100.point_dominators['H']).toEqual(['E']);

    // Budget L=0.30: ALL three tied at 0.80 (B, F, C) MUST be listed (C included even though point-dominated!)
    const rec = selectBudgetWinners(n100, Rational.parse('0.30'));
    expect(rec.winner_build_ids).toEqual(['B', 'F', 'C']);
    expect(rec.winning_success_rate).toBeCloseTo(0.8, 12);

    // Budget L=0: only E is affordable (Presentation U14)
    const recZero = selectBudgetWinners(n100, Rational.ZERO);
    expect(recZero.winner_build_ids).toEqual(['E']);

    // N=20 -> B becomes 1.00 USD -> dominated by D; frontier becomes E, A, F, D
    const n20 = n100.map((x) => (x.config_build_id === 'B' ? { ...x, cost: Rational.parse('1') } : x));
    const pf20 = computePointFrontier(n20);
    expect(pf20.point_frontier_groups).toEqual([['E'], ['A'], ['F'], ['D']]);
    expect(pf20.point_dominators['B']).toContain('D');

    // N=300 -> B becomes 20/300 = 1/15 (~0.0667) -> dominates A & F & C; frontier becomes E, B, D
    const n300 = n100.map((x) => (x.config_build_id === 'B' ? { ...x, cost: Rational.fromFraction(20, 300) } : x));
    const pf300 = computePointFrontier(n300);
    expect(pf300.point_frontier_groups).toEqual([['E'], ['B'], ['D']]);
    expect(pf300.point_dominators['A']).toEqual(['B']);

    // CPS edge cases: H (0.05 / 0 -> no_observed_success), 0/0 -> undefined, E (0 / 0.2 -> 0)
    expect(computeCostPerSuccess(Rational.parse('0.05'), Rational.ZERO).status).toBe('no_observed_success');
    expect(computeCostPerSuccess(Rational.ZERO, Rational.ZERO).status).toBe('undefined');
    const cpsE = computeCostPerSuccess(Rational.ZERO, Rational.parse('0.20'));
    expect(cpsE.status).toBe('finite');
    expect(cpsE.estimate).toBe(0);
  });

  it('matches Spec §11.7 Example 3 & §5.2 calibration: pass^3, CP local guard K=38220, and composite CPS', () => {
    // 2 tasks, 5 repeats each: task 1 all pass ($1), task 2 all fail ($3)
    const mkSlot = (task: string, idx: number, pass: boolean, cost: string): LogicalSlotResult => ({
      slot_id: `s_${task}_${idx}`,
      batch_id: 'b1',
      config_id: 'c1',
      config_build_id: 'bld1',
      task_id: task,
      task_set: 'frontier',
      task_family_id: `fam_${task}`,
      scenario: 'impl',
      difficulty: 'L2',
      trial_index: idx,
      wave_id: `w${idx}`,
      inference_block_id: `w${idx}`,
      grader_freeze_id: 'gf1',
      grade_revision_set: 'rev1',
      measurement_version: 'mv1',
      executions: [`e_${task}_${idx}`],
      terminal_execution_id: `e_${task}_${idx}`,
      unresolved: false,
      terminal_validity: 'valid',
      terminal_state: 'completed',
      failure_class: null,
      success: pass,
      quality: pass ? 1 : 0,
      d_score: pass ? 1 : 0,
      budget_eligible: true,
      operational_success: pass,
      conditional_cost_ref_usd: { value: cost, lower: cost, upper: cost, status: 'rated', source: 't', evidence_ref: null },
      conditional_cost_ref_cold_usd: { value: cost, lower: cost, upper: cost, status: 'rated', source: 't', evidence_ref: null },
      conditional_cost_api_list_usd: { value: cost, lower: cost, upper: cost, status: 'rated', source: 't', evidence_ref: null },
      conditional_cost_api_list_cold_usd: { value: cost, lower: cost, upper: cost, status: 'rated', source: 't', evidence_ref: null },
      operational_cost_ref_usd: { value: cost, lower: cost, upper: cost, status: 'rated', source: 't', evidence_ref: null },
      infra_variable_cost_usd: { value: '0', lower: '0', upper: '0', status: 'rated', source: 't', evidence_ref: null },
      contaminated_variable_cost_usd: { value: '0', lower: '0', upper: '0', status: 'rated', source: 't', evidence_ref: null },
      infra_executions: 0,
      provider_incident_executions: 0,
      contaminated_executions: 0,
      replacements_infra: 0,
      replacements_contaminated: 0,
      block_window_violated: false,
      price_cases: {},
      conditional_wall_seconds: 10,
      operational_elapsed_seconds: 10,
      operational_elapsed_source: 'sum_executions',
      human_approvals: 0,
      clarifications: 0,
      usage_tokens_terminal: null,
      cache_read_input_fraction: 0,
    });

    const slots: LogicalSlotResult[] = [
      ...[1, 2, 3, 4, 5].map((i) => mkSlot('t1', i, true, '1')),
      ...[1, 2, 3, 4, 5].map((i) => mkSlot('t2', i, false, '3')),
    ];

    const weights = {
      impl: 1,
      debug: 0,
      refactor_review: 0,
      automation: 0,
      legal_contract: 0,
      finance_audit: 0,
      regulatory_compliance: 0,
      business_ops: 0,
    };
    const { items, missing_scenarios } = computeSlotWeights({ slots, scenario: 'impl', scenario_weights: weights });
    const pMean = weightedMeanExact(items, missing_scenarios, (s) => (s.success ? Rational.ONE : Rational.ZERO), [0, 1]);
    const cMean = weightedMeanExact(items, missing_scenarios, (s) => Rational.parse(s.conditional_cost_ref_usd.value!));
    expect(pMean.exact!.toNumber()).toBe(0.5);
    expect(cMean.exact!.toNumber()).toBe(2);
    expect(computeCostPerSuccess(cMean.exact, pMean.exact).estimate).toBe(4);

    // pass^3 = 0.5 (NOT 0.5^3 = 0.125!)
    const pass3 = computePassAllK({ slots, scenario: 'impl', scenario_weights: weights, k: 3 });
    expect(pass3.exact!.toNumber()).toBe(0.5);

    // Diagnostic 95% CP bounds on 5/5 and 0/5
    const cpPass = clopperPearsonBoundaryGuard(5, 5, 0.05);
    const cpFail = clopperPearsonBoundaryGuard(0, 5, 0.05);
    expect(cpPass.lower).toBeCloseTo(0.4782, 3);
    expect(cpFail.upper).toBeCloseTo(0.5218, 3);
    expect(cpPass.v_guard).toBeCloseTo(0.05, 6);

    // Formal K = 38,220 -> alpha_loc = 0.005 / 38220 (~1.3082e-7) -> all-pass lower ~ 0.0366
    const { K, alpha_loc } = computeLocalGuardK([{ A: 13, L: 20, J: 6, D: 3 }]);
    expect(K).toBe((13 + 78) * 20 * 7 * 3); // 38,220!
    expect(alpha_loc).toBeCloseTo(1.3082e-7, 10);
    const formalCp = clopperPearsonBoundaryGuard(5, 5, alpha_loc);
    expect(formalCp.lower).toBeCloseTo(0.0366, 3);

    // Spec §5.2 judge calibration: 4/40 false passes -> one-sided 95% CP upper bound ~ 21.4% (>10% -> fails)
    const upper4of40 = oneSidedBinomialUpperBound(4, 40, 0.05);
    expect(upper4of40).toBeGreaterThan(0.21);
    expect(upper4of40).toBeLessThan(0.22);

    // Reproduction drift check (±10pp): inside -> supported_reproduction, outside -> drift_detected, crossing -> inconclusive
    expect(evaluateReproductionDrift({ diff_success_ci: { lower: -0.06, upper: 0.04, valid: true } })).toBe('supported_reproduction');
    expect(evaluateReproductionDrift({ diff_success_ci: { lower: -0.18, upper: -0.11, valid: true } })).toBe('drift_detected');
    expect(evaluateReproductionDrift({ diff_success_ci: { lower: -0.12, upper: 0.02, valid: true } })).toBe('inconclusive');
  });

  it('MEDIUM-5: runJointBlockBootstrap stratifies by scenario for task_cluster on composite without collapsing to [0, 0]', () => {
    const mkCompositeSlots = (buildId: string, baseCost: number, passMask: boolean[]): LogicalSlotResult[] => {
      const out: LogicalSlotResult[] = [];
      let idx = 0;
      for (const sc of SCENARIOS) {
        for (let fam = 1; fam <= 3; fam++) {
          const ok = passMask[idx % passMask.length]!;
          const cost = (baseCost + fam * 0.15 + (ok ? 0.05 : 0)).toFixed(4);
          out.push({
            slot_id: `sl_${buildId}_${sc}_${fam}`,
            batch_id: 'b1',
            config_id: `cfg_${buildId}`,
            config_build_id: buildId,
            task_id: `fr-${sc}-0${fam}`,
            task_set: 'frontier',
            task_family_id: `fam_${sc}_${fam}`,
            scenario: sc,
            difficulty: 'L2',
            trial_index: 1,
            wave_id: 'wave_1',
            inference_block_id: 'wave_1',
            grader_freeze_id: 'gf1',
            grade_revision_set: 'r1',
            measurement_version: 'mv1',
            executions: [`e_${idx}`],
            terminal_execution_id: `e_${idx}`,
            unresolved: false,
            terminal_validity: 'valid',
            terminal_state: 'completed',
            failure_class: null,
            success: ok,
            quality: ok ? 1 : 0,
            d_score: ok ? 1 : 0,
            budget_eligible: true,
            operational_success: ok,
            conditional_cost_ref_usd: { value: cost, lower: cost, upper: cost, status: 'rated', source: 'rc', evidence_ref: null },
            conditional_cost_ref_cold_usd: { value: cost, lower: cost, upper: cost, status: 'rated', source: 'rc', evidence_ref: null },
            conditional_cost_api_list_usd: { value: cost, lower: cost, upper: cost, status: 'rated', source: 'rc', evidence_ref: null },
            conditional_cost_api_list_cold_usd: {
              value: cost,
              lower: cost,
              upper: cost,
              status: 'rated',
              source: 'rc',
              evidence_ref: null,
            },
            operational_cost_ref_usd: { value: cost, lower: cost, upper: cost, status: 'rated', source: 'rc', evidence_ref: null },
            infra_variable_cost_usd: { value: '0', lower: '0', upper: '0', status: 'rated', source: 'rc', evidence_ref: null },
            contaminated_variable_cost_usd: { value: '0', lower: '0', upper: '0', status: 'rated', source: 'rc', evidence_ref: null },
            infra_executions: 0,
            provider_incident_executions: 0,
            contaminated_executions: 0,
            replacements_infra: 0,
            replacements_contaminated: 0,
            block_window_violated: false,
            price_cases: {},
            conditional_wall_seconds: 10,
            operational_elapsed_seconds: 10,
            operational_elapsed_source: 'sum_executions',
            human_approvals: 0,
            clarifications: 0,
            usage_tokens_terminal: null,
            cache_read_input_fraction: 0,
          });
          idx++;
        }
      }
      return out;
    };

    const slotsByBuild = new Map<string, LogicalSlotResult[]>([
      ['bld_a', mkCompositeSlots('bld_a', 1.0, [true, true, false])],
      ['bld_b', mkCompositeSlots('bld_b', 0.4, [true, false, false])],
    ]);

    const res = runJointBlockBootstrap({
      comparison_scope_id: 'scp_tc',
      comparison_family_id: 'fam_tc',
      cost_axis: 'cost_ref_usd',
      price_case_id: 'N100_original',
      inference_scope: 'task_cluster',
      scenario: 'composite',
      scenario_weights: WEIGHT_PRESETS.equal,
      eligible_build_ids: ['bld_a', 'bld_b'],
      slots_by_build: slotsByBuild,
      cost_extractor: (s) => Rational.parse(s.conditional_cost_ref_usd.value!),
      bootstrap_draws: 120,
      seed: 12345,
      local_guard_K: 100,
      provisional: true,
    });

    expect(res.independent_units).toBe(24);
    expect(res.marginal_cost_ci.bld_a.valid).toBe(true);
    expect(res.marginal_cost_ci.bld_a.lower).toBeGreaterThan(1.0);
    expect(res.marginal_cost_ci.bld_a.upper).toBeGreaterThan(res.marginal_cost_ci.bld_a.lower!);
    expect(res.marginal_success_ci.bld_a.valid).toBe(true);
    expect(res.marginal_success_ci.bld_a.lower).toBeGreaterThan(0.4);
    expect(res.marginal_success_ci.bld_b.lower).toBeGreaterThan(0.1);
    expect(res.contrasts).toHaveLength(1);
    expect(res.contrasts[0]!.d_cost.simultaneous_ci?.valid).toBe(true);
    expect(res.contrasts[0]!.d_cost.simultaneous_ci?.lower).toBeGreaterThan(0.4);
  });
});
