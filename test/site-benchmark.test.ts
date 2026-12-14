import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDefaultCostPolicy, createDefaultRateCard } from '../cost-to-outcome-benchmark/src/fixtures/pilotTasks.ts';
import { createSyntheticExplorerRelease } from '../cost-to-outcome-benchmark/src/fixtures/syntheticRelease.ts';
import { buildSiteBundle } from '../cost-to-outcome-benchmark/src/release/siteExport.ts';
import {
  agentColorVar,
  buildFrontierView,
  compareRational,
  computeBudgetRecommendation,
  computePairContrast,
  COPY,
  exportViewCsv,
  formatRateCardRows,
  formatSubscriptionRows,
  getAvailableAxesForScope,
  parseNonNegativeDecimal,
  parseRational,
  rationalToNumber,
  resolveQueryForScope,
  selectBudgetWinners,
} from '../site/assets/benchmark.js';
import { SITE } from './site-pages';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const bundle = JSON.parse(read('site/assets/benchmark-release.json')) as {
  schema_version: string;
  data_origin: string;
  release: {
    release_id: string;
    configs: Array<{ config_build_id: string; display_name: string; harness: string }>;
    scope_catalog: Array<{ comparison_scope_id: string; track: string; scenario: string; planned_comparators: string[] }>;
    anchors: unknown[];
    disclosures: Record<string, unknown>;
  };
  slices: Record<string, { analysis_status: string; rows: Array<Record<string, unknown>> }>;
  contrasts: Record<string, unknown[]>;
  rate_card: { rate_card_id: string; has_placeholders: boolean; entries: unknown[] };
  cost_policy: { rate_card_id: string; subscription_plans: Record<string, unknown> };
};

describe('public Benchmark Explorer data bundle & math', () => {
  it('ships a valid compact benchmark-site-bundle/1 with honest provenance and auditable rate card', () => {
    expect(bundle.schema_version).toBe('benchmark-site-bundle/1');
    expect(['synthetic_pilot_fixture', 'published_empirical']).toContain(bundle.data_origin);
    expect(bundle.release.configs.length).toBeGreaterThanOrEqual(4);
    expect(bundle.release.scope_catalog.length).toBeGreaterThanOrEqual(4);
    expect(bundle.rate_card.entries.length).toBeGreaterThanOrEqual(1);
    expect(bundle.cost_policy.rate_card_id).toBe(bundle.rate_card.rate_card_id);
    if (bundle.data_origin === 'synthetic_pilot_fixture') {
      expect(bundle.rate_card.has_placeholders).toBe(true);
    }
    const rawJson = read('site/assets/benchmark-release.json');
    for (const forbiddenKey of ['"prompt_md":', '"reference_solution":', '"canary":', '"api_key":', '"secret":']) {
      expect(rawJson).not.toContain(forbiddenKey);
    }
  });

  it('performs exact BigInt Rational parsing and comparison without float drift or DoS scale blowup', () => {
    const a = parseRational('1/3')!;
    const b = parseRational('0.33333333333333333333')!;
    expect(compareRational(a, b)).toBe(1);
    expect(compareRational(parseRational('0.10')!, parseRational('1/10')!)).toBe(0);
    expect(compareRational(parseRational('-1.5e-1')!, parseRational('-3/20')!)).toBe(0);
    expect(parseRational('1/0')).toBeNull();
    expect(parseRational('1.')).toBeNull();
    expect(parseRational(`0.${'0'.repeat(1005)}1`)).toBeNull();
    expect(parseNonNegativeDecimal('-0.01')).toBeNull();
    expect(parseNonNegativeDecimal('abc')).toBeNull();
    expect(parseNonNegativeDecimal('0.15')).not.toBeNull();
    expect(parseNonNegativeDecimal('1.5e-2')).not.toBeNull();
    expect(rationalToNumber(parseRational('3/4')!)).toBeCloseTo(0.75, 10);
  });

  it('selects exact C <= L same-budget winners while preserving exact ties', () => {
    const candidates = [
      { config_build_id: 'b_expensive_tie', cost: parseRational('0.15')!, success: parseRational('3/4')! },
      { config_build_id: 'a_cheap_tie', cost: parseRational('0.10')!, success: parseRational('75/100')! },
      { config_build_id: 'c_over_budget', cost: parseRational('0.1500000001')!, success: parseRational('1')! },
      { config_build_id: 'd_lower_success', cost: parseRational('0.05')!, success: parseRational('74/100')! },
    ];
    const sel = selectBudgetWinners(candidates, '0.15');
    expect(sel.status).toBe('ready');
    expect(sel.winner_build_ids).toEqual(['a_cheap_tie', 'b_expensive_tie']);
    expect(sel.affordable_build_ids).not.toContain('c_over_budget');

    const empty = selectBudgetWinners(candidates, '0.01');
    expect(empty.status).toBe('no_affordable');
    expect(empty.min_considered_cost_usd).toBeCloseTo(0.05, 6);
  });

  it('resolves valid slices cleanly across ALL Track P & Track H scopes and fallback transitions (HIGH-1 regression)', () => {
    for (const scope of bundle.release.scope_catalog) {
      const axes = getAvailableAxesForScope(bundle, scope.comparison_scope_id);
      expect(axes.length, scope.comparison_scope_id).toBeGreaterThanOrEqual(1);

      // Simulate every tricky user transition: N=20 + cold -> wall_seconds, invalid axis -> auto-fallback, Track P -> Track H.
      for (const desired of [
        { cost_axis: 'cost_api_list_usd', n_per_month: 20, cache_price: 'cold' },
        { cost_axis: 'wall_seconds', n_per_month: 20, cache_price: 'cold' },
        { cost_axis: 'human_approvals', n_per_month: 300, cache_price: 'cold' },
        { cost_axis: 'cost_ref_usd', n_per_month: 100, cache_price: 'original' },
      ]) {
        const resolved = resolveQueryForScope(bundle, scope.comparison_scope_id, desired);
        expect(resolved, `${scope.comparison_scope_id} ${JSON.stringify(desired)}`).not.toBeNull();
        const view = buildFrontierView(bundle, resolved!);
        expect(view, `${scope.comparison_scope_id} view`).not.toBeNull();
        expect(view!.rows.length).toBe(scope.planned_comparators.length);
      }
    }
  });

  it('enforces fail-closed constraints, no_eligible, analysis_invalid, and CSV formula neutralization', () => {
    const pScope = bundle.release.scope_catalog.find((s) => s.track === 'P' && s.scenario === 'composite')!;
    const view = buildFrontierView(bundle, {
      comparison_scope_id: pScope.comparison_scope_id,
      cost_axis: 'cost_ref_usd',
      price_case_id: 'N100_original',
    })!;

    // Invalid constraint fails closed instead of silently disabling the filter.
    expect(computeBudgetRecommendation(view, '0.30', { max_wall_seconds: 'not-a-number' })?.status).toBe('invalid_constraint');
    expect(computeBudgetRecommendation(view, '0.30', { min_success_pct: '120' })?.status).toBe('invalid_constraint');

    // Impossible constraint produces explicit 'no_eligible', not 'no_affordable'.
    expect(computeBudgetRecommendation(view, '999', { max_wall_seconds: '0.0001' })?.status).toBe('no_eligible');

    // Non-monetary axis disables USD budget recommendation.
    const wallView = buildFrontierView(bundle, {
      comparison_scope_id: pScope.comparison_scope_id,
      cost_axis: 'wall_seconds',
      price_case_id: 'N100_original',
    });
    expect(computeBudgetRecommendation(wallView, '0.30')?.status).toBe('non_monetary');

    // analysis_invalid disables frontier groups and recommendations.
    const invalidClone = structuredClone(bundle);
    const k = `${pScope.comparison_scope_id}|cost_ref_usd|N100_original|fixed_suite`;
    invalidClone.slices[k]!.analysis_status = 'analysis_invalid';
    const invalidView = buildFrontierView(invalidClone, {
      comparison_scope_id: pScope.comparison_scope_id,
      cost_axis: 'cost_ref_usd',
      price_case_id: 'N100_original',
    })!;
    expect(invalidView.point_frontier_groups).toEqual([]);
    expect(invalidView.confirmed_frontier_groups).toEqual([]);
    expect(computeBudgetRecommendation(invalidView, '1.00')?.status).toBe('invalid_scope');

    // CSV export includes condition header and neutralizes spreadsheet formula prefixes.
    const formulaView = structuredClone(view);
    (formulaView.rows[0]!.config as Record<string, unknown>).display_name = '=HYPERLINK("http://evil")';
    const csv = exportViewCsv(formulaView);
    expect(csv).toContain(`# release_id=${bundle.release.release_id}`);
    expect(csv).toContain(`data_origin=${bundle.data_origin}`);
    expect(csv).toContain("'=HYPERLINK");
    const dataLines = csv
      .trim()
      .split('\n')
      .filter((l) => !l.startsWith('#'));
    expect(dataLines.length).toBe(pScope.planned_comparators.length + 1);
  });

  it('flips pair contrast direction A - B <-> B - A with exact negation and CI bound swap', () => {
    const pScope = bundle.release.scope_catalog.find((s) => s.track === 'P' && s.scenario === 'composite')!;
    const query = {
      comparison_scope_id: pScope.comparison_scope_id,
      cost_axis: 'cost_ref_usd',
      price_case_id: 'N100_original',
    };
    const key = `${query.comparison_scope_id}|${query.cost_axis}|${query.price_case_id}|fixed_suite`;
    const first = (bundle.contrasts[key] as Array<{ a: string; b: string }>)[0]!;
    expect(first).toBeDefined();

    const fwd = computePairContrast(bundle, query, first.a, first.b)!;
    const rev = computePairContrast(bundle, query, first.b, first.a)!;
    expect(fwd).not.toBeNull();
    expect(rev).not.toBeNull();

    if (fwd.d_cost.estimate !== null && rev.d_cost.estimate !== null) {
      expect(rev.d_cost.estimate).toBeCloseTo(-fwd.d_cost.estimate, 12);
    }
    if (fwd.d_cost.lower !== null && fwd.d_cost.upper !== null) {
      expect(rev.d_cost.lower).toBeCloseTo(-fwd.d_cost.upper, 12);
      expect(rev.d_cost.upper).toBeCloseTo(-fwd.d_cost.lower, 12);
    }
    if (fwd.d_success.estimate !== null && rev.d_success.estimate !== null) {
      expect(rev.d_success.estimate).toBeCloseTo(-fwd.d_success.estimate, 12);
    }
    if (fwd.d_success.lower !== null && fwd.d_success.upper !== null) {
      expect(rev.d_success.lower).toBeCloseTo(-fwd.d_success.upper, 12);
      expect(rev.d_success.upper).toBeCloseTo(-fwd.d_success.lower, 12);
    }
  });

  it('siteExport.ts refuses placeholder rate cards under published_empirical and mismatched rate_card_id', () => {
    const rel = createSyntheticExplorerRelease();
    const rc = createDefaultRateCard(rel.created_at);
    const cp = createDefaultCostPolicy(rc.rate_card_id, rel.created_at);

    // Rejects published_empirical with placeholder rate card entries
    const alignedRel = structuredClone(rel);
    alignedRel.disclosures.cost.rate_card_id = rc.rate_card_id;
    for (const s of alignedRel.scopes) s.result.cost_policy_id = cp.cost_policy_id;
    expect(() => buildSiteBundle({ release: alignedRel, rate_card: rc, cost_policy: cp, data_origin: 'published_empirical' })).toThrow(
      /placeholder rate card/,
    );

    // Rejects mismatched CostPolicy vs RateCard
    const badCp = { ...cp, rate_card_id: 'rc_mismatch' };
    expect(() => buildSiteBundle({ release: rel, rate_card: rc, cost_policy: badCp, data_origin: 'synthetic_pilot_fixture' })).toThrow(
      /does not match RateCard/,
    );

    // Rejects invalid release (I1 violation)
    const badRel = structuredClone(rel);
    badRel.configs = [];
    expect(() => buildSiteBundle({ release: badRel, rate_card: rc, cost_policy: cp, data_origin: 'synthetic_pilot_fixture' })).toThrow(
      /Refusing to export invalid FrontierRelease/,
    );
  });

  it('formats auditable rate card and subscription capacity rows and maps harness brand colours', () => {
    const rcRows = formatRateCardRows(bundle.rate_card);
    expect(rcRows.length).toBe(bundle.rate_card.entries.length);
    for (const row of rcRows) {
      expect(typeof row.source_ref).toBe('string');
      expect(typeof row.source_hash).toBe('string');
      expect(typeof row.is_placeholder).toBe('boolean');
    }

    const subRows = formatSubscriptionRows(bundle.cost_policy);
    expect(subRows.length).toBeGreaterThanOrEqual(1);
    expect(agentColorVar('claude')).toBe('var(--claude)');
    expect(agentColorVar('codex')).toBe('var(--codex)');
    expect(agentColorVar('unknown-agent')).toBe('var(--info)');
  });
});

describe('public Benchmark Explorer pages (EN & zh-TW)', () => {
  it('keep bilingual copy keys in parity and valid HTML/JSON-LD/canonical/hreflang metadata', () => {
    expect(Object.keys(COPY['zh-TW']).sort()).toEqual(Object.keys(COPY.en).sort());

    const pages = [
      { lang: 'en', file: 'site/benchmark/index.html', url: `${SITE}benchmark/`, htmlLang: 'en' },
      { lang: 'zh-TW', file: 'site/zh-TW/benchmark/index.html', url: `${SITE}zh-TW/benchmark/`, htmlLang: 'zh-Hant-TW' },
    ] as const;

    for (const p of pages) {
      const html = read(p.file);
      expect(html.startsWith(`<!doctype html>\n<html lang="${p.htmlLang}">\n`), p.file).toBe(true);
      expect(html, p.file).toContain(`<link rel="canonical" href="${p.url}" />`);
      expect(html, p.file).toContain(`data-benchmark-explorer data-lang="${p.lang}"`);
      expect(html, p.file).toContain('assets/benchmark.css');
      expect(html, p.file).toContain('assets/benchmark.js');
      expect(html, p.file).toContain('<noscript>');
      const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
      expect(ld, p.file).toBeDefined();
      const parsed = JSON.parse(ld!) as Record<string, unknown>;
      expect(parsed.url).toBe(p.url);
      expect(parsed.inLanguage).toBe(p.lang);
    }

    const cssWithoutComments = read('site/assets/benchmark.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(cssWithoutComments).not.toContain('prefers-color-scheme');
  });
});
