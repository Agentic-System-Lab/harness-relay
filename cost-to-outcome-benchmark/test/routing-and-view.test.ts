import { describe, expect, it } from 'vitest';
import type { AvailableCandidate, RoutingPreference } from '../src/contracts/types.ts';
import { createSyntheticExplorerRelease } from '../src/fixtures/syntheticRelease.ts';
import { exportBenchL0 } from '../src/release/releaseBuilder.ts';
import { BenchmarkViewService, createBenchmarkApiApp } from '../src/release/viewService.ts';
import { compileRoutingProfile, mapL0Flags } from '../src/routing/profileCompiler.ts';
import { computeStaffingSuggestion, renderLeadDigest, renderModelH1Note } from '../src/routing/router.ts';

describe('RoutingProfile v1.2 Compiler, Lead Router, and Benchmark Explorer HTTP API', () => {
  const release = createSyntheticExplorerRelease('2026-12-10T12:00:00.000Z');
  const l0 = exportBenchL0(release);
  const profile = compileRoutingProfile(l0, { compiledAt: '2026-12-10T12:05:00.000Z' });

  it('maps Spec v1.1 provisional flags into provisional_reasons without dropping or invalidating cells', () => {
    const res = mapL0Flags([
      'pool_heterogeneity',
      'pools=3',
      'reference_pool_load_unverified',
      'time_drift_suspect',
      'time_window_unverified',
      'future_flag_xyz',
    ]);
    expect(res.flags).toContain('provisional');
    expect(res.provisional_reasons).toEqual([
      'pool_heterogeneity',
      'pools=3',
      'reference_pool_load_unverified',
      'time_drift_suspect',
      'time_window_unverified',
      'unknown:future_flag_xyz',
    ]);
    expect(res.warnings.length).toBe(1);
  });

  it('compiles bench-l0/1 to routing-profile/1 preserving 4-value drift_status, NC for unpriced M, and v0 max trust T2', () => {
    expect(profile.schema_version).toBe('routing-profile/1');
    expect(profile.condition.status).toBe('provisional');

    // No cell in v0 provisional pilot may reach T1
    for (const cfg of profile.configs) {
      for (const cell of Object.values(cfg.cells)) {
        expect(cell?.trust).not.toBe('T1');
      }
    }

    // Cursor (M) has no usage / unverified capacity -> pos='NC', unpinned -> trust='T3'
    const cfgM = profile.configs.find((c) => c.join.harness === 'cursor')!;
    expect(cfgM.cells.impl?.pos).toBe('NC');
    expect(cfgM.cells.impl?.cost_ref.status).toBe('capacity_unverified');
    expect(cfgM.cells.impl?.trust).toBe('T3');
    expect(cfgM.freshness.drift_status).toBe('unverified');

    // D (Claude Opus) is on point frontier -> pos='FP', trust='T2'
    const cfgD = profile.configs.find((c) => c.display.includes('[D]'))!;
    expect(cfgD.cells.impl?.pos).toBe('FP');
    expect(cfgD.cells.impl?.trust).toBe('T2');

    // H1 note length <= 140 chars and explicit `bench none` for unmeasured
    expect(renderModelH1Note(null)).toBe('bench none');
    expect(renderModelH1Note(cfgD).length).toBeLessThanOrEqual(140);
  });

  it('routes primary, diverse reviewer, R-NC-Q pending, marginal_paid H-R5, and renders deterministic LeadDigest', () => {
    const candidates: AvailableCandidate[] = profile.configs.map((c) => ({
      candidate_id: c.config_build_id,
      provider: c.join.harness,
      account: 'default',
      account_class: c.join.account_class,
      model: c.join.model_id,
      model_is_alias: c.join.model_is_alias,
      model_resolved_id: c.join.model_resolved_id,
      model_family: c.join.model_family,
      effort: c.join.effort_requested,
      model_route: c.join.model_route,
      harness_version: c.join.harness_version,
      quota_verified_remaining: false, // H-R5: unverified subscription must NOT get cost=0 under marginal_paid
    }));

    const balancedPrefs: RoutingPreference = {
      value_mode: 'balanced',
      budget_per_task: null,
      p_floor: null,
      cost_lens: 'reference',
      routing_mode: 'advisory',
      explore: 'bench_only',
      max_team: 3,
      exclude: [],
    };

    // L3 task triggers reviewer (R-REV-L3) and enforces model_family diversity (R-DIV)
    const sugL3 = computeStaffingSuggestion({
      profile,
      task: { scenarios: [{ id: 'impl', share: 1 }], difficulty: 'L3', capabilities: [], risk: 'normal', confidence: 0.9 },
      available: candidates,
      prefs: balancedPrefs,
      nowIso: '2026-12-10T12:10:00.000Z',
    });

    const primary = sugL3.members.find((m) => m.kind === 'primary')!;
    const reviewer = sugL3.members.find((m) => m.kind === 'reviewer')!;
    expect(primary).toBeDefined();
    expect(reviewer).toBeDefined();
    expect(primary.provider).not.toBe('cursor'); // NC candidate M MUST NOT enter argmax (H-R5)
    expect(reviewer.reasons).toContain('R-REV-L3');
    expect(reviewer.candidate_id).not.toBe(primary.candidate_id);

    // LeadDigest L2 formatting constraints
    const digest = renderLeadDigest({
      profile,
      availableBuildIds: new Set(profile.configs.map((c) => c.config_build_id)),
      prefs: balancedPrefs,
      suggestion: sugL3,
      focusScenario: 'impl',
    });
    expect(digest).toContain('profile=bench-v1');
    expect(digest.length).toBeLessThanOrEqual(2000);

    // Expired profile triggers E6 -> forces routing_mode='off'
    const expired = computeStaffingSuggestion({
      profile,
      task: { scenarios: [{ id: 'impl', share: 1 }], difficulty: 'L2', capabilities: [], risk: 'normal', confidence: 0.9 },
      available: candidates,
      prefs: balancedPrefs,
      nowIso: '2028-01-01T00:00:00.000Z',
    });
    expect(expired.routing_mode).toBe('off');
    expect(expired.abstained_parts[0].ladder).toBe('E6');

    // Low confidence (<0.6) triggers E5 -> abstains
    const lowConf = computeStaffingSuggestion({
      profile,
      task: { scenarios: [{ id: 'impl', share: 1 }], difficulty: 'L2', capabilities: [], risk: 'normal', confidence: 0.4 },
      available: candidates,
      prefs: balancedPrefs,
      nowIso: '2026-12-10T12:10:00.000Z',
    });
    expect(lowConf.members.length).toBe(0);
    expect(lowConf.abstained_parts[0].ladder).toBe('E5');
  });

  it('serves Benchmark Explorer HTTP API (frontier-view/1, exact budget tie U1, B-A contrast flip, CSV export)', async () => {
    const svc = new BenchmarkViewService();
    svc.registerRelease(release);
    const app = createBenchmarkApiApp(svc);

    const relRes = await app.request('/api/benchmark/releases');
    expect(relRes.status).toBe(200);
    const relJson = (await relRes.json()) as { releases: Array<{ release_id: string }> };
    expect(relJson.releases[0].release_id).toBe(release.release_id);

    const compScope = release.scope_catalog.find((s) => s.track === 'P' && s.scenario === 'composite')!;
    const viewRes = await app.request(
      `/api/benchmark/releases/${release.release_id}/scopes/${compScope.comparison_scope_id}?cost_axis=cost_ref_usd&price_case_id=N100_original&inference_scope=fixed_suite`,
    );
    expect(viewRes.status).toBe(200);
    const view = (await viewRes.json()) as {
      schema_version: string;
      rows: Array<{ config: { config_build_id: string; display_name: string }; plot_state: string }>;
      point_frontier_groups: string[][];
      confirmed_frontier_groups: string[][];
    };
    expect(view.schema_version).toBe('frontier-view/1');
    expect(view.confirmed_frontier_groups).toEqual([]); // pilot provisional
    // M (Cursor) stays in rows with unknown_coordinate (never hidden!)
    const rowM = view.rows.find((r) => r.config.display_name.startsWith('[M]'))!;
    expect(rowM.plot_state).toBe('unknown_coordinate');

    // Budget recommendation at L=0.30 returns B, F, and C tied at 80% (Presentation U1)
    const recRes = await app.request(
      `/api/benchmark/releases/${release.release_id}/scopes/${compScope.comparison_scope_id}/recommendation`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          cost_axis: 'cost_ref_usd',
          price_case_id: 'N100_original',
          inference_scope: 'fixed_suite',
          budget_usd: '0.30',
        }),
      },
    );
    expect(recRes.status).toBe(200);
    const rec = (await recRes.json()) as { status: string; winner_build_ids: string[] };
    expect(rec.status).toBe('ready');
    const winnerNames = rec.winner_build_ids.map((id) =>
      view.rows.find((r) => r.config.config_build_id === id)!.config.display_name.slice(0, 3),
    );
    expect(winnerNames.sort()).toEqual(['[B]', '[C]', '[F]']);

    // Pair contrast direction reversal: B-A negates estimate & swaps CI bounds
    const idA = view.rows.find((r) => r.config.display_name.startsWith('[A]'))!.config.config_build_id;
    const idD = view.rows.find((r) => r.config.display_name.startsWith('[D]'))!.config.config_build_id;
    const fwdRes = await app.request(
      `/api/benchmark/releases/${release.release_id}/comparisons?scope_id=${compScope.comparison_scope_id}&cost_axis=cost_ref_usd&price_case_id=N100_original&a=${idA}&b=${idD}`,
    );
    const revRes = await app.request(
      `/api/benchmark/releases/${release.release_id}/comparisons?scope_id=${compScope.comparison_scope_id}&cost_axis=cost_ref_usd&price_case_id=N100_original&a=${idD}&b=${idA}`,
    );
    const fwd = (await fwdRes.json()) as { d_cost: { estimate: number; simultaneous_ci: { lower: number; upper: number } } };
    const rev = (await revRes.json()) as { d_cost: { estimate: number; simultaneous_ci: { lower: number; upper: number } } };
    expect(rev.d_cost.estimate).toBeCloseTo(-fwd.d_cost.estimate, 10);
    expect(rev.d_cost.simultaneous_ci.lower).toBeCloseTo(-fwd.d_cost.simultaneous_ci.upper, 10);
    expect(rev.d_cost.simultaneous_ci.upper).toBeCloseTo(-fwd.d_cost.simultaneous_ci.lower, 10);

    // CSV export includes condition headers (profile=bench-v1)
    const csvRes = await app.request(
      `/api/benchmark/releases/${release.release_id}/export?scope_id=${compScope.comparison_scope_id}&cost_axis=cost_ref_usd&price_case_id=N100_original&format=csv`,
    );
    expect(csvRes.status).toBe(200);
    const csv = await csvRes.text();
    expect(csv).toContain('# profile=bench-v1');
    expect(csv).toContain('[M]');
  });
});
