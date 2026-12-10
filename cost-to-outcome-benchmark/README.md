# Harness Relay Cost-to-Outcome Benchmark (v1)

First-version implementation of the **Harness Relay Cost-to-Outcome Benchmark** system, built directly from the finalized design suite:

- **Spec v1.1** (`spec/cost-to-outcome-eval-spec.md`) — authoritative contract for all evaluation, cost, outcome, frontier, statistical, and execution rulings (§14 Rulings 1–4)
- **Blueprint v1.1** (`design/benchmark-blueprint.md`) — unified contracts (`frontier-release/1`, `bench-l0/1`, `bench-request/1`), Release Builder Invariants `I1–I14`, and `meta`/Track T isolation
- **Runner Architecture v0.3** (`design/runner-architecture.md`) — disposable Trial Pod lifecycle, Metering Gateway, Cost Attribution Invariants `CI-1..CI-6`, CAS + SQLite Catalog
- **Presentation v0.2** (`design/frontier-presentation.md`) — Benchmark Explorer UI, `frontier-view/1`, `budget-recommendation/1`, `PairContrastView`, and U1–U14 safeguards
- **Lead Team Routing v1.2** (`design/lead-team-routing-design.md`) — `bench-l0/1` → `routing-profile/1` compiler, deterministic L2 `LeadDigest`, utility & tie-break router, E0–E6 ladder, P1–P3 priors, and `bench-request/1`

## Authoritative Cross-Document Alignment (Spec v1.1)

Where earlier drafts differed (see Slide Plan #30), this implementation strictly follows **Spec v1.1**:

1. **Start verification (Ruling 1 / D1)**: Pre-send `start_snapshot` (`tree == expected_base_tree`, `parent == snapshot_commit`, clean `git status`, fresh path, `session_start = new`) is the sole start check. Pre-send failures do not dispatch and increment `start_prep_failures`. Post-send crosscheck inspects only the chronologically first `MessageChanges` (`no_changes` remains `valid` and is graded normally on `final_snapshot`); `mismatch` or chain `break` pauses dispatch for host+wave batch audit without single-trial invalidation.
2. **Multi-pool & build keys (Ruling 2 / D2)**: Supports both single-pool conservative `config_build_id` and Spec v1.1 multi-pool merging (`pool_equivalence_id`), always recording `quota_pool_id` per trial and never exposing it in public projections (`pool_ordinal` only).
3. **L0 → RoutingProfile v1.2 (D3)**: `drift_status` directly preserves Spec Appendix A's 4 values (`supported_reproduction | drift_detected | inconclusive | unverified`), `Money.status` includes `capacity_unverified`, CPS distinguishes `finite | no_observed_success | undefined`, and v1.1 provisional flags (`pool_heterogeneity`, `pools=N`, `reference_pool_load_*`, `time_drift_*`, `time_window_unverified`, unknown flags) map to `provisional` + `provisional_reasons[]`.
4. **Guard policy & batch spend (Ruling 4)**: Track P is always `guard_mode: 'posthoc'` (never alters `success` or `terminal_state`, only sets `budget_eligible`) with a batch-level soft dispatch stop; Track H supports verifiable `hard` cold-cost capping via `MeteringGateway`.
5. **Task-set isolation (D5 / I5)**: Only private `frontier` tasks enter official frontier statistics. `anchor` is strictly separate; `smoke`, `dev`, and `meta` (Track T only) are refused from official releases and `bench-request/1`.

## Layout

- `src/contracts/`: `decimal.ts` (exact BigInt `Rational`), `types.ts` (all contracts), `hashing.ts` (canonical hashes, `normalizeModelVersion()`, Relay `endpointEffort()` reuse)
- `src/store/`: `cas.ts` (`cas/sha256/<2>/<62>`), `catalog.ts` (`node:sqlite` WAL catalog, immutable freezes, write-ahead controller log, immutable layered records, deduplicated `bench-request/1`)
- `src/runner/`: `harnessProfiles.ts` (all 12 Relay CLIs + `bench-v1` env), `approvalPolicy.ts` (`approval_policy v1`), `startCheck.ts`, `infraClassifier.ts` (Spec §4.2.1 fixed-order table), `planner.ts` (freeze gates, historical provenance isolation, wave/repeat-block manifest), `scheduler.ts`, `controller.ts`, `fakeEnvironment.ts`
- `src/grading/`: `integrity.ts` (`integrity_scan v1`), `grader.ts` (3-layer grading + immutable human override revisions)
- `src/cost/`: `gateway.ts` (Metering Gateway, Track H hard cold cap, Judge billing separation), `extractors.ts`, `costEngine.ts` (exact buckets, cold counterfactual, identification bounds, N=20/100/300 allocation, `CI-1..CI-6`)
- `src/stats/`: `frontier.ts` (exact Rational Pareto frontier & tie-preserving budget recommendation), `aggregation.ts` (task→scenario→composite means, empirical CDF quantiles, `pass^k`, CPS, `analysis_invalid` gate), `inference.ts` (joint block bootstrap, Clopper-Pearson local guard `K`, simultaneous pair contrasts, cross-case dominance, `time_capped`, reproduction drift)
- `src/release/`: `releaseBuilder.ts` (`I1–I14` validator + `bench-l0/1` exporter), `viewService.ts` (Hono API + `frontier-view/1` + `budget-recommendation/1` + CSV/JSON export)
- `src/routing/`: `profileCompiler.ts` (`bench-l0/1` → `routing-profile/1`), `router.ts` (`StaffingSuggestion` + deterministic L2 `LeadDigest`)
- `src/fixtures/`: `pilotTasks.ts` (`relay-c2o v0.1.0` suite + placeholder rate card/policy), `syntheticRelease.ts` (end-to-end release assembler + Spec §11.7 Example 2 synthetic fixture)
- `src/ui/`: Standalone React 19 Benchmark Explorer (Track P/H/T tabs, SVG scatter plot with separate point/confirmed layers and log-scale zero-cost column, budget recommendation, full results table, A−B contrast drawer, Anchor table, 7-section disclosures)
- `test/`: Unit and integration tests covering Spec §11.7 Examples 1–3, `CI-1..CI-6`, 100+ fake trials with fault injection, `I1–I14`, `analysis_invalid` negative acceptance, RoutingProfile v1.2, and Explorer API `U1–U14`.

## Commands

Run from `cost-to-outcome-benchmark/` (or with `npm --prefix cost-to-outcome-benchmark`):

```bash
npm --prefix cost-to-outcome-benchmark run typecheck
npm --prefix cost-to-outcome-benchmark test
npm --prefix cost-to-outcome-benchmark run build:ui
npm --prefix cost-to-outcome-benchmark run demo
npm --prefix cost-to-outcome-benchmark run serve
```
