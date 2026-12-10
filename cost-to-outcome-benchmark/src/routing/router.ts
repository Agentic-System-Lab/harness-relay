/**
 * Lead-Team Router & LeadDigest Renderer (Lead Team Routing Design v1.2 §1.4–2.11).
 *
 * Implements:
 * - L2 `LeadDigest` rendering: H1 per-model notes (<=140 chars, `bench none` when unmeasured),
 *   and BENCH DIGEST block (<=2,000 chars, mandatory `profile=bench-v1` disclosure).
 * - Conservative success `p_tilde = p_hat - 0.5*(p_hat - p_lo) - m_tier` (single T3 penalty, H-R4).
 * - Utility `U_a = V_d * p_tilde - C_tilde` (`NC` candidates excluded from argmax, H-R5).
 * - Tie-break band `delta_U = 0.02 * V_d` (trust -> continuity -> stability -> lower cost).
 * - Collaborator rule (`share >= 0.25 && share*(U_b - U_a) > 0.05*V_d`) & Reviewer rule
 *   (4 triggers + model_family diversity `R-DIV` + `risk=high` override without T4).
 * - E0–E6 degradation ladder, P1–P3 priors, and `bench-request/1` emission.
 * - Full-team expected cost `C_team` (H-R6).
 */

import crypto from 'node:crypto';
import { normalizeModelVersion, resolveEffectiveEffort } from '../contracts/hashing.ts';
import {
  ENGINEERING_SCENARIOS,
  type AvailableCandidate,
  type BenchRequest,
  type Difficulty,
  type ReasonCode,
  type RoutingCell,
  type RoutingConfigEntry,
  type RoutingMarker,
  type RoutingPreference,
  type RoutingProfile,
  type ScenarioId,
  type StabilityGrade,
  type StaffingSuggestion,
  type TaskProfile,
  type TrustTier,
} from '../contracts/types.ts';

export const ROUTING_POLICY_VERSION = 'routing-policy/1.2';

const V_L2_BY_MODE: Record<RoutingPreference['value_mode'], number> = {
  economy: 1,
  balanced: 5,
  quality: 25,
};

const DIFFICULTY_MULT: Record<Difficulty, number> = {
  L1: 0.2,
  L2: 1,
  L3: 4,
  L4: 10,
};

const TRUST_RANK: Record<TrustTier, number> = { T1: 4, T2: 3, T3: 2, T4: 1, T0: 0 };
const STAB_RANK: Record<StabilityGrade, number> = { S1: 3, S2: 2, S3: 1, 'S?': 0 };
const EFFORT_ORDER = ['none', 'off', 'low', 'medium', 'high', 'xhigh', 'max'];

function freshnessLabel(reviewDueAt: string, driftStatus: string, nowIso: string): 'fresh' | 'due' | 'stale' | 'drift' {
  if (driftStatus === 'drift_detected') return 'drift';
  const deltaDays = (Date.parse(nowIso) - Date.parse(reviewDueAt)) / (24 * 60 * 60 * 1000);
  if (deltaDays <= 0) return 'fresh';
  if (deltaDays <= 30) return 'due';
  return 'stale';
}

function majorMinor(version: string | null): string | null {
  if (!version) return null;
  const m = version.match(/(\d+)\.(\d+)/);
  return m ? `${m[1]}.${m[2]}` : null;
}

interface CandidateEval {
  candidate: AvailableCandidate;
  effort_effective: string;
  config_entry: RoutingConfigEntry | null;
  cell: RoutingCell | null;
  tier: TrustTier | null;
  ladder: 'E0' | 'E1' | 'E2' | 'E3' | 'E4';
  prior: 'P1' | 'P2' | 'P3' | null;
  p_hat: number | null;
  p_lo: number | null;
  p_hi: number | null;
  p_tilde: number | null;
  c_tilde: number | null;
  U: number | null;
  U_hi: number | null;
  multi_build: boolean;
  markers: RoutingMarker[];
  bench_request_reason: BenchRequest['reason'] | null;
}

function computeConservativeP(pHat: number, pLo: number | null, ciValid: boolean, mTier: number): number {
  const effectiveLo = ciValid && pLo !== null ? pLo : 0;
  const raw = pHat - 0.5 * (pHat - effectiveLo) - mTier;
  return Math.max(0, Math.min(1, raw));
}

function resolveCostForLens(
  cell: RoutingCell,
  candidate: AvailableCandidate,
  lens: RoutingPreference['cost_lens'],
): { usd: number | null; marker?: RoutingMarker } {
  if (lens === 'marginal_paid') {
    if (candidate.account_class === 'subscription') {
      if (candidate.quota_near_limit) {
        return resolveCostForLens(cell, candidate, 'reference');
      }
      // H-R5: Only 0 when quota is explicitly verified remaining! Unknown stays null.
      if (candidate.quota_verified_remaining === true) {
        return { usd: candidate.known_overage_usd ?? 0 };
      }
      return { usd: null, marker: 'cost_unknown' };
    }
    if (candidate.account_class === 'api_key') {
      return resolveCostForLens(cell, candidate, 'api_list');
    }
  }

  const money = lens === 'api_list' ? cell.cost_api_list : cell.cost_ref;
  if (money.status === 'rated' || money.status === 'allocated') {
    return { usd: money.usd };
  }
  if (money.status === 'bounded' && money.hi !== null) {
    return { usd: money.hi };
  }
  return { usd: null, marker: 'cost_unknown' };
}

function evaluateCandidateForScenario(params: {
  profile: RoutingProfile;
  candidate: AvailableCandidate;
  scenario: ScenarioId;
  difficulty: Difficulty;
  V_d: number;
  prefs: RoutingPreference;
  nowIso: string;
}): CandidateEval {
  const { profile, candidate, scenario, V_d, prefs, nowIso } = params;
  const effEffective = resolveEffectiveEffort(candidate.provider, candidate.model_route, candidate.effort);
  const candNorm = normalizeModelVersion(candidate.model_family ?? candidate.provider, candidate.model_resolved_id ?? candidate.model);

  // Find exact matching builds in profile
  const matchingBuilds = profile.configs.filter((cfg) => {
    if (cfg.join.harness !== candidate.provider) return false;
    if (cfg.join.effort_effective !== effEffective) return false;
    if (cfg.join.model_resolved_id && candNorm.normalized) {
      const cfgNorm = normalizeModelVersion(cfg.join.model_family, cfg.join.model_resolved_id);
      if (cfgNorm.normalized && cfgNorm.normalized === candNorm.normalized) return true;
    }
    return cfg.join.model_id === candidate.model;
  });

  if (matchingBuilds.length > 0) {
    // PI-1: Multiple indistinguishable builds (e.g. only differing in pool) are NOT merged/averaged; pick min p_tilde
    const scored = matchingBuilds
      .map((cfg) => {
        const cell = cfg.cells[scenario] ?? null;
        if (!cell || !cell.p) return { cfg, cell: null, pTilde: -1, tier: 'T3' as TrustTier };
        let tier: Exclude<TrustTier, 'T4'> = cell.trust;
        // Runtime CLI major.minor mismatch downgrades to T3 (single deduction, H-R4)
        const localMM = majorMinor(candidate.harness_version);
        const profMM = majorMinor(cfg.join.harness_version);
        if (tier !== 'T0' && (!localMM || !profMM || localMM !== profMM)) {
          tier = 'T3';
        }
        if (tier !== 'T0' && candidate.model_is_alias && !candidate.model_resolved_id) {
          tier = 'T3';
        }
        const mTier = tier === 'T3' ? 0.05 : 0;
        const pTilde = computeConservativeP(cell.p.est, cell.p.lo, cell.p.ci_valid, mTier);
        return { cfg, cell, pTilde, tier };
      })
      .filter((x) => x.cell !== null);

    if (scored.length > 0) {
      scored.sort((a, b) => a.pTilde - b.pTilde);
      const chosen = scored[0];
      const cell = chosen.cell!;
      const costRes = resolveCostForLens(cell, candidate, prefs.cost_lens);
      const U = costRes.usd !== null ? V_d * chosen.pTilde - costRes.usd : null;
      const pHi = cell.p!.hi ?? cell.p!.est;
      const U_hi = costRes.usd !== null ? V_d * pHi - costRes.usd : null;
      const markers: RoutingMarker[] = [];
      if (matchingBuilds.length > 1) markers.push('multi_build');
      if (costRes.marker) markers.push(costRes.marker);

      const fresh = freshnessLabel(cell.freshness.review_due_at, cell.freshness.drift_status, nowIso);
      let reqReason: BenchRequest['reason'] | null = null;
      if (cell.freshness.drift_status === 'inconclusive') reqReason = 'drift_suspected';
      else if (fresh === 'due' || fresh === 'stale') reqReason = 'review_due';
      else if (costRes.usd === null) reqReason = 'cost_missing';
      else if (cell.flags.includes('ci_unreliable')) reqReason = 'low_coverage';

      return {
        candidate,
        effort_effective: effEffective,
        config_entry: chosen.cfg,
        cell,
        tier: chosen.tier,
        ladder: chosen.tier === 'T3' ? 'E1' : 'E0',
        prior: null,
        p_hat: cell.p!.est,
        p_lo: cell.p!.lo,
        p_hi: pHi,
        p_tilde: chosen.pTilde,
        c_tilde: costRes.usd,
        U,
        U_hi,
        multi_build: matchingBuilds.length > 1,
        markers,
        bench_request_reason: reqReason,
      };
    }
  }

  // E3 / P1 prior: same harness + same model, nearest measured effort (§2.8)
  const sameModelBuilds = profile.configs.filter(
    (cfg) => cfg.join.harness === candidate.provider && cfg.join.model_id === candidate.model && Boolean(cfg.cells[scenario]?.p),
  );
  if (sameModelBuilds.length > 0) {
    const reqIdx = EFFORT_ORDER.indexOf(effEffective);
    let bestNeighbor = sameModelBuilds[0];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const nb of sameModelBuilds) {
      const nbIdx = EFFORT_ORDER.indexOf(nb.join.effort_effective);
      const dist = reqIdx >= 0 && nbIdx >= 0 ? Math.abs(reqIdx - nbIdx) : 1;
      if (dist < bestDist) {
        bestDist = dist;
        bestNeighbor = nb;
      }
    }
    const nbCell = bestNeighbor.cells[scenario]!;
    const pTilde = computeConservativeP(nbCell.p!.est, nbCell.p!.lo, nbCell.p!.ci_valid, 0.05);
    const nbCost = resolveCostForLens(nbCell, candidate, prefs.cost_lens);
    const nbIdx = EFFORT_ORDER.indexOf(bestNeighbor.join.effort_effective);
    const higherEffort = reqIdx >= 0 && nbIdx >= 0 && reqIdx > nbIdx;
    const cTilde = nbCost.usd !== null ? nbCost.usd * (higherEffort ? 1.25 : 1) : null;
    const U = cTilde !== null ? V_d * pTilde - cTilde : null;
    const pHi = Math.min(1, nbCell.p!.hi ?? nbCell.p!.est);
    const U_hi = cTilde !== null ? V_d * pHi - cTilde : null;

    return {
      candidate,
      effort_effective: effEffective,
      config_entry: bestNeighbor,
      cell: nbCell,
      tier: 'T4',
      ladder: 'E3',
      prior: 'P1',
      p_hat: nbCell.p!.est,
      p_lo: nbCell.p!.lo,
      p_hi: pHi,
      p_tilde: pTilde,
      c_tilde: cTilde,
      U,
      U_hi,
      multi_build: false,
      markers: cTilde === null ? ['cost_unknown'] : [],
      bench_request_reason: 'unmeasured',
    };
  }

  // E4: Unmeasured with no usable prior
  return {
    candidate,
    effort_effective: effEffective,
    config_entry: null,
    cell: null,
    tier: null,
    ladder: 'E4',
    prior: null,
    p_hat: null,
    p_lo: null,
    p_hi: null,
    p_tilde: null,
    c_tilde: null,
    U: null,
    U_hi: null,
    multi_build: false,
    markers: ['no_data'],
    bench_request_reason: candidate.model_is_alias && !candidate.model_resolved_id ? 'alias_unresolved' : 'unmeasured',
  };
}

function makeBenchRequest(params: {
  profileId: string | null;
  ev: CandidateEval;
  scenario: ScenarioId;
  priority: BenchRequest['priority'];
  nowIso: string;
}): BenchRequest {
  const useBuildId =
    params.ev.config_entry !== null &&
    params.ev.bench_request_reason !== 'unmeasured' &&
    params.ev.bench_request_reason !== 'alias_unresolved';
  return {
    schema_version: 'bench-request/1',
    request_id: `breq_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
    requested_by: { system: 'routing-profile', profile_id: params.profileId },
    target: {
      config_build_id: useBuildId ? params.ev.config_entry!.config_build_id : null,
      config_key: useBuildId
        ? null
        : {
            harness: params.ev.candidate.provider,
            model_id: params.ev.candidate.model,
            effort_requested: params.ev.candidate.effort,
            model_route: params.ev.candidate.model_route,
            account_class: params.ev.candidate.account_class,
          },
    },
    scenario: params.scenario,
    difficulty: null,
    reason: params.ev.bench_request_reason ?? 'unmeasured',
    priority: params.priority,
    first_seen_at: params.nowIso,
    occurrence_count: 1,
    created_at: params.nowIso,
  };
}

/**
 * Main Lead-Team Router entry point (v1.2 §2.1–2.10).
 */
export function computeStaffingSuggestion(params: {
  profile: RoutingProfile | null;
  task: TaskProfile;
  available: readonly AvailableCandidate[];
  prefs: RoutingPreference;
  orchestration_overhead_usd?: { plan?: number | null; classifier?: number | null; system1?: number | null; probe?: number | null };
  nowIso?: string;
}): StaffingSuggestion {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const decisionId = `dec_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const difficulty: Difficulty = params.task.difficulty === 'unknown' ? 'L2' : params.task.difficulty;
  const V_d = V_L2_BY_MODE[params.prefs.value_mode] * DIFFICULTY_MULT[difficulty];

  // E6: Missing, expired, or invalid schema profile -> force routing_mode='off'
  const profileValid =
    params.profile !== null &&
    params.profile.schema_version === 'routing-profile/1' &&
    Date.parse(params.profile.expires_at) > Date.parse(nowIso);

  if (!profileValid || params.prefs.routing_mode === 'off') {
    return {
      decision_id: decisionId,
      profile_id: params.profile?.profile_id ?? null,
      policy_version: ROUTING_POLICY_VERSION,
      routing_mode: 'off',
      task: params.task,
      prefs: params.prefs,
      members: [],
      pending: [],
      team_cost: { total: null, parts: [], budget_ok: null },
      lead_alone: false,
      abstained_parts: [
        {
          role: 'primary',
          scenario: params.task.scenarios[0]?.id ?? 'other:unknown',
          ladder: !profileValid ? 'E6' : 'E4',
        },
      ],
      bench_requests: [],
    };
  }

  const profile = params.profile!;

  // E5: Low confidence (<0.6) or non-bench scenario (`other:*`) -> abstain
  const sortedScenarios = [...params.task.scenarios].sort((a, b) => b.share - a.share);
  const primaryScenarioRaw = sortedScenarios[0]?.id ?? 'other:unknown';
  if (params.task.confidence < 0.6 || primaryScenarioRaw.startsWith('other:')) {
    return {
      decision_id: decisionId,
      profile_id: profile.profile_id,
      policy_version: ROUTING_POLICY_VERSION,
      routing_mode: params.prefs.routing_mode,
      task: params.task,
      prefs: params.prefs,
      members: [],
      pending: [],
      team_cost: { total: null, parts: [], budget_ok: null },
      lead_alone: false,
      abstained_parts: [{ role: 'primary', scenario: primaryScenarioRaw, ladder: 'E5' }],
      bench_requests: [],
    };
  }

  const primaryScenario = primaryScenarioRaw as ScenarioId;
  const excludedSet = new Set(params.prefs.exclude);

  // Evaluate all available candidates for primary scenario
  const evals = params.available
    .filter((c) => !excludedSet.has(c.provider) && !excludedSet.has(c.model) && !excludedSet.has(c.candidate_id))
    .filter((c) => params.task.capabilities.every((cap) => (c.capabilities ?? []).includes(cap)))
    .map((candidate) =>
      evaluateCandidateForScenario({
        profile,
        candidate,
        scenario: primaryScenario,
        difficulty,
        V_d,
        prefs: params.prefs,
        nowIso,
      }),
    );

  // Hard filter for primary argmax (H-R5: U === null never enters argmax!)
  const hasE0 = evals.some((e) => e.ladder === 'E0' && e.U !== null);
  const eligible = evals.filter((e) => {
    if (e.tier === 'T0' || e.U === null || e.p_tilde === null || e.c_tilde === null) return false;
    if ((difficulty === 'L4' || params.prefs.value_mode === 'quality') && hasE0 && (e.ladder === 'E1' || e.tier === 'T4')) {
      return false;
    }
    if (params.prefs.budget_per_task !== null && e.c_tilde > params.prefs.budget_per_task) return false;
    if (params.prefs.p_floor !== null && e.p_tilde < params.prefs.p_floor) return false;
    return true;
  });

  const pending: StaffingSuggestion['pending'] = [];
  const benchRequests: BenchRequest[] = [];

  if (eligible.length === 0) {
    // Check if relaxing p_floor yields a pending proposal (R-FLOOR-RELAXED, H-R6)
    const withoutFloor = evals.filter(
      (e) =>
        e.tier !== 'T0' &&
        e.U !== null &&
        e.p_tilde !== null &&
        (params.prefs.budget_per_task === null || (e.c_tilde ?? Infinity) <= params.prefs.budget_per_task),
    );
    if (params.prefs.p_floor !== null && withoutFloor.length > 0) {
      withoutFloor.sort((a, b) => (b.p_tilde ?? 0) - (a.p_tilde ?? 0));
      const top = withoutFloor[0];
      pending.push({
        kind: 'floor_relaxed',
        display: `${top.candidate.provider} / ${top.candidate.model} / ${top.effort_effective}`,
        p_tilde: top.p_tilde!,
        note: `R-FLOOR-RELAXED: best available p_tilde=${(top.p_tilde! * 100).toFixed(1)}% is below p_floor=${(params.prefs.p_floor * 100).toFixed(1)}%`,
      });
    }

    if (params.prefs.explore !== 'off') {
      for (const e of evals.filter((x) => x.bench_request_reason !== null)) {
        benchRequests.push(
          makeBenchRequest({ profileId: profile.profile_id, ev: e, scenario: primaryScenario, priority: 'normal', nowIso }),
        );
      }
    }

    return {
      decision_id: decisionId,
      profile_id: profile.profile_id,
      policy_version: ROUTING_POLICY_VERSION,
      routing_mode: params.prefs.routing_mode,
      task: params.task,
      prefs: params.prefs,
      members: [],
      pending,
      team_cost: { total: null, parts: [], budget_ok: null },
      lead_alone: false,
      abstained_parts: [{ role: 'primary', scenario: primaryScenario, ladder: 'E4' }],
      bench_requests: benchRequests,
    };
  }

  // Pick primary with tie-break band delta_U = 0.02 * V_d (§2.4)
  const maxU = Math.max(...eligible.map((e) => e.U!));
  const deltaU = 0.02 * V_d;
  const tied = eligible.filter((e) => maxU - e.U! <= deltaU);
  tied.sort((a, b) => {
    const tCmp = TRUST_RANK[b.tier!] - TRUST_RANK[a.tier!];
    if (tCmp !== 0) return tCmp;
    const contA = a.candidate.in_current_team || a.candidate.is_lead ? 1 : 0;
    const contB = b.candidate.in_current_team || b.candidate.is_lead ? 1 : 0;
    if (contB !== contA) return contB - contA;
    const sCmp = STAB_RANK[b.cell?.stab ?? 'S?'] - STAB_RANK[a.cell?.stab ?? 'S?'];
    if (sCmp !== 0) return sCmp;
    return (a.c_tilde ?? Infinity) - (b.c_tilde ?? Infinity);
  });

  const primary = tied[0];
  const primaryReasons: ReasonCode[] = ['R-BAL'];
  if (tied.length > 1) primaryReasons.push('R-TIE-TIER');
  if (params.prefs.cost_lens === 'marginal_paid') primaryReasons.push('R-LENS-MARGINAL');

  // Quality mode NC candidate check (R-NC-Q, §2.4): never auto-selected, listed as pending
  if (params.prefs.value_mode === 'quality') {
    const maxPricedP = Math.max(...eligible.map((e) => e.p_tilde!));
    for (const nc of evals.filter((e) => e.c_tilde === null && e.p_tilde !== null && e.tier !== 'T0')) {
      if (nc.p_tilde! >= maxPricedP + 0.05) {
        pending.push({
          kind: 'nc_quality',
          display: `${nc.candidate.provider} / ${nc.candidate.model} / ${nc.effort_effective}`,
          p_tilde: nc.p_tilde!,
          note: 'R-NC-Q: cost_unknown candidate has p_tilde >= best priced + 0.05; requires explicit user/lead approval',
        });
      }
    }
  }

  const members: StaffingSuggestion['members'] = [
    {
      slot_id: 'slot_primary',
      candidate_id: primary.candidate.candidate_id,
      kind: 'primary',
      provider: primary.candidate.provider,
      account: primary.candidate.account,
      model: primary.candidate.model,
      effort_requested: primary.candidate.effort,
      effort_effective: primary.effort_effective,
      scenario: primaryScenario,
      difficulty,
      evidence:
        primary.config_entry && primary.cell && primary.tier && primary.ladder !== 'E4'
          ? {
              config_build_id: primary.config_entry.config_build_id,
              scope_id: primary.cell.scope_id,
              tier: primary.tier as 'T1' | 'T2' | 'T3' | 'T4',
              ladder: primary.ladder,
              prior: primary.prior,
              pos: primary.cell.pos,
              p_tilde: primary.p_tilde!,
              c_tilde: primary.c_tilde,
              U: primary.U,
              provisional_reasons: primary.cell.provisional_reasons,
            }
          : null,
      reasons: primaryReasons,
      markers: [...primary.markers],
      alternatives: eligible
        .filter((e) => e.candidate.candidate_id !== primary.candidate.candidate_id)
        .sort((a, b) => (b.U ?? -Infinity) - (a.U ?? -Infinity))
        .slice(0, 2)
        .map((alt) => ({
          display: `${alt.candidate.provider} / ${alt.candidate.model} / ${alt.effort_effective}`,
          U: alt.U,
          why_not: `Lower utility (${alt.U?.toFixed(3)} vs ${primary.U?.toFixed(3)}) or tie-break`,
        })),
    },
  ];

  // Collaborators (§2.5): secondary scenario with share >= 0.25 and share*(U_b - U_a) > 0.05*V_d
  const cCoord = 0.05 * V_d;
  for (const sec of sortedScenarios.slice(1)) {
    if (members.length >= params.prefs.max_team) break;
    if (sec.share < 0.25 || sec.id.startsWith('other:')) continue;
    const secId = sec.id as ScenarioId;
    const secEvals = params.available
      .filter((c) => !excludedSet.has(c.provider) && !excludedSet.has(c.model))
      .map((candidate) =>
        evaluateCandidateForScenario({ profile, candidate, scenario: secId, difficulty, V_d, prefs: params.prefs, nowIso }),
      )
      .filter((e) => e.tier !== 'T0' && e.U !== null);

    const primaryInSec = secEvals.find((e) => e.candidate.candidate_id === primary.candidate.candidate_id);
    if (!primaryInSec || primaryInSec.U === null) continue;
    secEvals.sort((a, b) => b.U! - a.U!);
    const bestCollab = secEvals[0];
    if (
      bestCollab &&
      bestCollab.candidate.candidate_id !== primary.candidate.candidate_id &&
      sec.share * (bestCollab.U! - primaryInSec.U) > cCoord
    ) {
      members.push({
        slot_id: `slot_collab_${secId}`,
        candidate_id: bestCollab.candidate.candidate_id,
        kind: 'collaborator',
        provider: bestCollab.candidate.provider,
        account: bestCollab.candidate.account,
        model: bestCollab.candidate.model,
        effort_requested: bestCollab.candidate.effort,
        effort_effective: bestCollab.effort_effective,
        scenario: secId,
        difficulty,
        evidence:
          bestCollab.config_entry && bestCollab.cell && bestCollab.tier && bestCollab.ladder !== 'E4'
            ? {
                config_build_id: bestCollab.config_entry.config_build_id,
                scope_id: bestCollab.cell.scope_id,
                tier: bestCollab.tier as 'T1' | 'T2' | 'T3' | 'T4',
                ladder: bestCollab.ladder,
                prior: bestCollab.prior,
                pos: bestCollab.cell.pos,
                p_tilde: bestCollab.p_tilde!,
                c_tilde: bestCollab.c_tilde,
                U: bestCollab.U,
                provisional_reasons: bestCollab.cell.provisional_reasons,
              }
            : null,
        reasons: ['R-COLLAB'],
        markers: [...bestCollab.markers],
        alternatives: [],
      });
    }
  }

  // Reviewer (§2.6): 4 triggers
  const revTriggers: ReasonCode[] = [];
  if (difficulty === 'L3' || difficulty === 'L4') revTriggers.push('R-REV-L3');
  if (params.task.risk === 'high') revTriggers.push('R-REV-RISK');
  if (params.prefs.value_mode === 'quality') revTriggers.push('R-REV-Q');
  if (
    (primary.tier === 'T1' || primary.tier === 'T2') &&
    primary.p_hat !== null &&
    primary.p_hat < 0.7 &&
    primary.p_hi !== null &&
    primary.p_hi < 0.85
  ) {
    revTriggers.push('R-REV-p');
  }

  let addedReviewer = false;
  const abstainedParts: StaffingSuggestion['abstained_parts'] = [];

  if (revTriggers.length > 0 && members.length < params.prefs.max_team) {
    const revValue = 0.5 * V_d;
    const leadScenario = sortedScenarios[0]?.id;
    const reviewerScenario: ScenarioId =
      leadScenario && !leadScenario.startsWith('other:') && !ENGINEERING_SCENARIOS.includes(leadScenario as ScenarioId)
        ? (leadScenario as ScenarioId)
        : 'refactor_review';
    const revEvals = params.available
      .filter((c) => c.candidate_id !== primary.candidate.candidate_id)
      .filter((c) => !excludedSet.has(c.provider) && !excludedSet.has(c.model))
      .map((candidate) =>
        evaluateCandidateForScenario({
          profile,
          candidate,
          scenario: reviewerScenario,
          difficulty,
          V_d: revValue,
          prefs: params.prefs,
          nowIso,
        }),
      )
      .filter((e) => e.tier !== 'T0' && !(params.task.risk === 'high' && e.tier === 'T4'));

    const pricedRev = revEvals.filter((e) => e.U !== null && (params.task.risk === 'high' || e.U! > 0));
    if (pricedRev.length > 0) {
      const maxRevU = Math.max(...pricedRev.map((e) => e.U!));
      const revBand = pricedRev.filter((e) => maxRevU - e.U! <= 0.02 * revValue);
      const primaryFamily = primary.config_entry?.join.model_family ?? primary.candidate.model_family;
      const diverse = revBand.filter((e) => (e.config_entry?.join.model_family ?? e.candidate.model_family) !== primaryFamily);
      const chosenRev = (diverse.length > 0 ? diverse : revBand).sort((a, b) => b.U! - a.U!)[0];
      const revReasons = [...revTriggers];
      if (diverse.length > 0) revReasons.push('R-DIV');
      const revMarkers: RoutingMarker[] = [...chosenRev.markers];
      if (params.task.risk === 'high' && chosenRev.U! <= 0) {
        revMarkers.push('reviewer_safety_override');
      }

      members.push({
        slot_id: 'slot_reviewer',
        candidate_id: chosenRev.candidate.candidate_id,
        kind: 'reviewer',
        provider: chosenRev.candidate.provider,
        account: chosenRev.candidate.account,
        model: chosenRev.candidate.model,
        effort_requested: chosenRev.candidate.effort,
        effort_effective: chosenRev.effort_effective,
        scenario: reviewerScenario,
        difficulty,
        evidence:
          chosenRev.config_entry && chosenRev.cell && chosenRev.tier && chosenRev.ladder !== 'E4'
            ? {
                config_build_id: chosenRev.config_entry.config_build_id,
                scope_id: chosenRev.cell.scope_id,
                tier: chosenRev.tier as 'T1' | 'T2' | 'T3' | 'T4',
                ladder: chosenRev.ladder,
                prior: chosenRev.prior,
                pos: chosenRev.cell.pos,
                p_tilde: chosenRev.p_tilde!,
                c_tilde: chosenRev.c_tilde,
                U: chosenRev.U,
                provisional_reasons: chosenRev.cell.provisional_reasons,
              }
            : null,
        reasons: revReasons,
        markers: revMarkers,
        alternatives: [],
      });
      addedReviewer = true;
    } else if (revEvals.every((e) => e.ladder === 'E4')) {
      abstainedParts.push({ role: 'reviewer', scenario: reviewerScenario, ladder: 'E4' });
    }
  }

  // Lead-alone suggestion (§2.4): lead candidate is within primary tie band and no reviewer added
  const leadInBand = tied.some((e) => e.candidate.is_lead);
  const leadAlone = leadInBand && !addedReviewer && members.length === 1;

  // Full-team expected cost C_team (H-R6, §2.4)
  const oh = params.orchestration_overhead_usd ?? { plan: 0, classifier: 0, system1: 0, probe: 0 };
  const costParts: StaffingSuggestion['team_cost']['parts'] = [
    ...members.map((m) => ({
      item: (m.kind === 'collaborator' ? 'collab' : m.kind === 'reviewer' ? 'reviewer' : 'primary') as 'primary' | 'collab' | 'reviewer',
      usd: m.evidence?.c_tilde ?? null,
      source: m.evidence ? `profile:${m.evidence.config_build_id}` : 'unknown',
    })),
    { item: 'plan', usd: oh.plan ?? null, source: oh.plan !== undefined ? 'ledger_est' : 'unknown' },
    { item: 'classifier', usd: oh.classifier ?? null, source: oh.classifier !== undefined ? 'ledger_est' : 'unknown' },
    { item: 'system1', usd: oh.system1 ?? null, source: oh.system1 !== undefined ? 'ledger_est' : 'unknown' },
    { item: 'probe', usd: oh.probe ?? null, source: oh.probe !== undefined ? 'ledger_est' : 'unknown' },
  ];
  const anyCostUnknown = costParts.some((p) => p.usd === null);
  const totalTeamCost = anyCostUnknown ? null : costParts.reduce((acc, p) => acc + (p.usd ?? 0), 0);
  const budgetOk =
    params.prefs.budget_per_task === null
      ? totalTeamCost !== null
      : totalTeamCost !== null && totalTeamCost <= params.prefs.budget_per_task;

  // E-bench exploration requests (§2.9)
  if (params.prefs.explore !== 'off') {
    for (const ev of evals) {
      if (!ev.bench_request_reason) continue;
      const optimisticBeatsPrimary = ev.U_hi !== null && primary.U !== null && ev.U_hi > primary.U;
      const isSelectedAndStale =
        ev.candidate.candidate_id === primary.candidate.candidate_id &&
        (ev.bench_request_reason === 'review_due' || ev.bench_request_reason === 'drift_suspected');
      const isE4Gap = ev.ladder === 'E4';
      if (optimisticBeatsPrimary || isSelectedAndStale || isE4Gap) {
        benchRequests.push(
          makeBenchRequest({
            profileId: profile.profile_id,
            ev,
            scenario: primaryScenario,
            priority: optimisticBeatsPrimary || isSelectedAndStale ? 'high' : 'normal',
            nowIso,
          }),
        );
      }
    }
  }

  return {
    decision_id: decisionId,
    profile_id: profile.profile_id,
    policy_version: ROUTING_POLICY_VERSION,
    routing_mode: params.prefs.routing_mode,
    task: params.task,
    prefs: params.prefs,
    members,
    pending,
    team_cost: {
      total: totalTeamCost,
      parts: costParts,
      budget_ok: budgetOk,
    },
    lead_alone: leadAlone,
    abstained_parts: abstainedParts,
    bench_requests: benchRequests,
  };
}

/**
 * Render L2 H1 per-model note (v1.2 §1.4(a), <= 140 chars, explicit `bench none` if unmeasured).
 */
export function renderModelH1Note(entry: RoutingConfigEntry | null, nowIso = new Date().toISOString()): string {
  if (!entry) return 'bench none';
  const fresh = freshnessLabel(entry.freshness.review_due_at, entry.freshness.drift_status, nowIso);
  const posTags = entry.strengths.slice(0, 3).join(' ');
  const negTags = entry.weaknesses.slice(0, 3).join(' ');
  const parts = [`bench@${entry.join.effort_effective}`, `${entry.trust}/${fresh}`, entry.stability, posTags, negTags].filter(Boolean);
  const full = parts.join(' ');
  return full.length <= 140 ? full : `${full.slice(0, 137)}...`;
}

/**
 * Render L2 BENCH DIGEST block for lead planner prompt (v1.2 §1.4(b), <= 2,000 chars).
 * Strictly deterministic from L1 RoutingProfile — contains mandatory `profile=bench-v1`
 * disclaimer and never calls an LLM.
 */
export function renderLeadDigest(params: {
  profile: RoutingProfile;
  availableBuildIds: ReadonlySet<string>;
  prefs: RoutingPreference;
  suggestion?: StaffingSuggestion;
  focusScenario?: ScenarioId;
}): string {
  const { profile, availableBuildIds, prefs, suggestion, focusScenario } = params;
  const vL2 = V_L2_BY_MODE[prefs.value_mode];
  const lines: string[] = [
    `BENCH DIGEST — measured under profile=bench-v1 (single-shot task, fresh env, auto-approval; NO team, memory or clarification). "prov" = pilot-sized evidence, not confirmed.`,
    `profile ${profile.profile_id} · ${profile.condition.status} · measured ${profile.condition.price_as_of} · $ = avg USD/task incl. failures, ref N=${profile.condition.canonical_N}/mo`,
    `prefs: ${prefs.value_mode} (a L2-size success is worth $${vL2}) · cost lens: ${prefs.cost_lens} · mode: ${prefs.routing_mode}`,
    `scenario | usable frontier points, cheap->strong: pos p% $/task stab trust || others you own`,
  ];

  const orderedScenarios = [...profile.scenarios].sort((a, b) => {
    if (a.id === focusScenario) return -1;
    if (b.id === focusScenario) return 1;
    return a.id.localeCompare(b.id);
  });

  const availConfigs = profile.configs.filter((c) => availableBuildIds.has(c.config_build_id));

  for (const sc of orderedScenarios) {
    const frontierPts: Array<{ cfg: RoutingConfigEntry; cell: RoutingCell }> = [];
    const otherPts: Array<{ cfg: RoutingConfigEntry; cell: RoutingCell }> = [];

    for (const cfg of availConfigs) {
      const cell = cfg.cells[sc.id];
      if (!cell || cell.pos === 'NA') continue;
      if (cell.pos === 'FC' || cell.pos === 'FP') frontierPts.push({ cfg, cell });
      else if (cell.pos === 'NC' || cell.pos === 'DM') otherPts.push({ cfg, cell });
    }

    if (frontierPts.length === 0 && otherPts.length === 0) {
      lines.push(`${sc.id.padEnd(10)} | no measured data for your CLIs — use STAFFING rules`);
      continue;
    }

    frontierPts.sort((a, b) => (a.cell.cost_ref.usd ?? Infinity) - (b.cell.cost_ref.usd ?? Infinity));
    const fmt = (x: { cfg: RoutingConfigEntry; cell: RoutingCell }) => {
      const pStr = x.cell.p ? `${Math.round(x.cell.p.est * 100)}%` : 'N/A';
      const cStr = x.cell.cost_ref.usd !== null ? `$${x.cell.cost_ref.usd.toFixed(2)}` : '$?';
      const shortDisp = `${x.cfg.join.harness}/${x.cfg.join.model_id}/${x.cfg.join.effort_effective}`;
      return `${x.cell.pos} ${shortDisp} ${pStr} ${cStr} ${x.cell.stab} ${x.cell.trust}`;
    };

    const left = frontierPts.slice(0, 3).map(fmt).join(' · ');
    const right = otherPts.slice(0, 2).map(fmt).join(' · ');
    lines.push(`${sc.id.padEnd(10)} | ${left}${right ? ` || ${right}` : ''}`);
  }

  if (suggestion && suggestion.members.length > 0) {
    const prim = suggestion.members.find((m) => m.kind === 'primary');
    const rev = suggestion.members.find((m) => m.kind === 'reviewer');
    if (prim) {
      lines.push(
        `SUGGESTED ${prim.scenario}·${prim.difficulty}: primary ${prim.provider}/${prim.model}/${prim.effort_effective ?? 'default'} [${prim.reasons.join(',')}] · ${rev ? `reviewer ${rev.provider}/${rev.model}` : 'no reviewer (no trigger)'}`,
      );
    }
  }

  const out = lines.join('\n');
  return out.length <= 2000 ? out : `${out.slice(0, 1997)}...`;
}
