# Harness Relay Cost-to-Outcome Benchmark (Phase 1 + Phase 2 + Phase 3 + Phase 4)

Implementation of the **Harness Relay Cost-to-Outcome Benchmark** system, built directly from the finalized design suite:

- **Spec v1.1** (`spec/cost-to-outcome-eval-spec.md`) — authoritative contract for all evaluation, cost, outcome, frontier, statistical, and execution rulings (§14 Rulings 1–4)
- **Blueprint v1.1** (`design/benchmark-blueprint.md`) — unified contracts (`frontier-release/1`, `bench-l0/1`, `bench-request/1`), Release Builder Invariants `I1–I14`, and `meta`/Track T isolation
- **Runner Architecture v0.3** (`design/runner-architecture.md`) — disposable Trial Pod lifecycle, Metering Gateway, Cost Attribution Invariants `CI-1..CI-6`, CAS + SQLite Catalog
- **Presentation v0.2** (`design/frontier-presentation.md`) — Benchmark Explorer UI, `frontier-view/1`, `budget-recommendation/1`, `PairContrastView`, and U1–U14 safeguards
- **Lead Team Routing v1.2** (`design/lead-team-routing-design.md`) — `bench-l0/1` → `routing-profile/1` compiler, deterministic L2 `LeadDigest`, utility & tie-break router, E0–E6 ladder, P1–P3 priors, and `bench-request/1`

## Phase Status

- **Phase 1 (Offline Skeleton + Explorer)** — Complete: exact BigInt `Rational` arithmetic, CAS + SQLite WAL Catalog, Planner/Scheduler/Controller, `FakeTrialPodDriver` with fault injection, Cost Engine (`CI-1..CI-6`), Frontier/Inference/Bootstrap, Release Builder (`I1–I14`, `bench-l0/1`), Routing Profile v1.2 + `LeadDigest`, and React 19 Benchmark Explorer.
- **Phase 2 (Real Relay Integration + Metering + Calibration)** — Complete:
  - **HTTP Metering Gateway (`src/cost/gatewayServer.ts`)**: real reverse proxy supporting Anthropic `/v1/messages`, OpenAI `/v1/responses`, OpenAI `/v1/chat/completions`, and `/v1/models`, with secret-broker key injection, optional recursive `cache_control` stripping, JSON & SSE usage parsing, rate-limit header capture, Track H HTTP 402 hard cold-cost cap, and immutable `gateway.jsonl` ledger.
  - **Real Harness Relay Pod Driver (`src/runner/relayPodDriver.ts`)**: spawns a real disposable Harness Relay server (`src/server/index.ts`) per trial with short-path `/tmp/c2o-XXXXXX/d` `RELAY_DATA_DIR`, fresh bench `HOME`, `BENCH_RELAY_ENV_V1`, real isolated `GIT_DIR` `start_snapshot`/`final_snapshot`/`final_diff`, HTTP login, `/api/settings` self-check, SQLite `agent_sessions == 0` check, SSE subscription before send, `approval_policy v1` (`{ allow }` only), clarification x1 then `stop`, foreign-chat detection, and full teardown.
  - **HOME Session Harvesters & Empirical Telemetry Coverage Matrix (`src/cost/homeHarvester.ts`, `src/cost/coverageMatrix.ts`)**: parses `claude`, `codex` (inclusive-token subtraction), and open-agent (`goose`/`cline`/`openhands`/`opencode`) session files preserving T5 `null`-vs-`0` semantics, and verifies Gateway-vs-CLI relative diff ≤ 1% against Inventory §2.3 expectations.
  - **Status Page Archiver (`src/runner/statusArchiver.ts`)**: archives Atlassian Statuspage v2 feeds into CAS and parses `StatusPageIncident[]` for Spec §4.2.1 B(a).
  - **File-Based `bench-request/1` Inbox (`src/release/requestInbox.ts`)**: drains `<storeRoot>/requests/inbox/*.json` into SQLite Catalog with deduplication, forbidden-field quarantine, and `status/<request_id>.json` reporting.
  - **Judge & Budget Calibration (`src/stats/calibration.ts`)**: exact Clopper-Pearson one-sided 95% upper confidence bounds (Spec §5.2), quadratic-weighted Cohen's κ, repeat stability, and `smoke`/`dev` nearest-rank P90 budget baseline $b_d$ (Spec §8.8).
  - **Upstream Relay PR Plan (`docs/rb1-rb4-relay-pr-plan.md`)**: concrete line-referenced upstream spec for RB1–RB4 without mutating Relay's core DB schema on this branch.
  - **Phase 3 Suite Decisions (`docs/phase3-suite-decisions.md`)**: finalized Option A (Harness Relay snapshots restricted to `smoke`/`dev` only, never `frontier`) and Option 1 (balanced 4 software engineering + 4 zero-code professional domain scenarios: `legal_contract`, `finance_audit`, `regulatory_compliance`, `business_ops`).
- **Phase 3 (Full 88-Task Pilot Suite v0, Frozen Bases B1–B6, Deterministic Graders, Admission Gate & Relay Runner Bridge)** — Complete:
  - **Deterministic Base Materializer (`src/suite/bases.ts`)**: zero-network, reproducible git repository materializers for all 6 independent private bases (**B1** TypeScript Order/Invoice API runnable via Node 24 `node --test`, **B2** Python 3/Shell Ops CLI, **B3** Frozen Commercial Contracts + Playbook + Order Form + Security Exhibit, **B4** Frozen 3-Statement Financials + Footnotes + Segment Margins + AR Aging + Debt Covenants, **B5** Frozen Clinical/Security/AI Compliance Guidelines + 4 Audit Dossiers, **B6** Frozen Business Ops Pricing/Support/Pipeline/Staffing Corpus) with fixed UTC git timestamps for bit-identical `snapshotCommit` & `expectedBaseTree`.
  - **Pilot Suite v0 Split (`src/suite/tasks.ts`, `src/suite/privateSuite.ts`, `src/suite/scenarios/*.ts`)**: matches `docs/phase3-suite-decisions.md` exact target counts across all 8 scenarios (50% software engineering / 50% zero-code professional), with private `frontier` tasks isolated out of the public repo:
    - **Public `harness-relay` (40 tasks)**: `16 smoke` (`8 × 2`) + `16 dev` (`8 × 2`) + `8 anchor` (`8 × 1`, `public_anchor` strictly capped at `<= 8` total and `<= 1` per scenario). Zero private `frontier` tasks are checked into the public repository.
    - **Private `harness-relay-pro` (`bench-private-suite/1`, 48 `frontier` tasks)**: `8 × 6` = 24 engineering + 24 professional across L2/L3/L4, isolated in `https://github.com/Agentic-System-Lab/harness-relay-pro` (`benchmark/private-suite/`) and loaded via `--private-suite <dir>` or `BENCH_PRIVATE_SUITE_DIR=<dir>` with SHA-256 manifest verification.
    - **Combined total: 88 concrete, runnable tasks** with 88 distinct `task_family_id`s, real prompts, `protected_paths`, hidden deterministic checks (Spec §3.3 #7), and 3/3 verified reference solutions.
  - **Real Deterministic Graders (`src/suite/graders.ts`)**: post-trial hidden Node & Python test injection, regression suites, idempotency verification, `git diff` protected-path enforcement, and zero-code professional domain graders (`schema`, `recall`, `verbatim_quotes` zero-hallucination verification, `numeric_tolerance`), plus `gradeTaskWorkdir`.
  - **Phase 3 Admission & Contamination Gate (`src/suite/admission.ts`)**: enforces Decision 1 Option A (no Harness Relay snapshots in `frontier`), Decision 3 contamination caps, 50/50 8-scenario balance, Spec §3.3 #7 required deterministic checks, and fast cached-template parallel base-fails + 3/3 reference-passes admission verification.
  - **Real Phase 3 Relay Runner Bridge (`src/suite/runnerBridge.ts`)**: connects any materialized `Phase3TaskSpec` directly into the Phase 2 `RelayPodDriver` + `MeteringGatewayServer` + `ExecutionController` + `gradeTaskWorkdir` + `gradeExecution` + `computeExecutionCostRecord` + `assembleLogicalSlotResult` pipeline.
- **Phase 4 (Multi-Config Campaign & Calibration Runner + Real FrontierRelease Pipeline + RB1–RB4 Telemetry Compatibility)** — Complete:
  - **Multi-Config Campaign Runner & FrontierRelease Pipeline (`src/suite/campaignRunner.ts`)**: runs multiple `ConfigBuildSpec` entries side-by-side over real materialized Pilot Suite v0 tasks in `materialized-sim` mode (real B1–B6 git repos + real Phase 3 deterministic graders + simulated config quality/cost profiles) or `relay` mode (live execution through `runMaterializedTaskThroughRelay` against a real spawned Harness Relay server + `MeteringGatewayServer`). Persists all artifacts to CAS + SQLite Catalog, builds and validates a `FrontierRelease` against all 14 Release Builder invariants (`I1–I14`), exports `bench-l0/1`, compiles `routing-profile/1` v1.2, renders `LeadDigest`, and writes `release.json`, `bench-l0.json`, `routing-profile.json`, `lead-digest.md`, and `campaign-summary.json` directly consumable by `serve-explorer --release <path>`.
  - **Empirical Calibration Drivers (`calibrateSuiteBudgets`, `runSuiteJudgeCalibration`)**: converts completed `smoke`/`dev` `LogicalSlotResult`s into `BudgetCalibrationTrajectory[]` (automatically rejecting `frontier`/`anchor` heldout tasks per Spec §8.8) to produce SHA-256 hashed frozen nearest-rank P90 budget baselines $b_d$ (`L1`–`L4`), and evaluates Spec §5.2 judge admission verdicts (Clopper-Pearson 95% upper confidence bounds, quadratic-weighted Cohen's κ, repeat stability).
  - **RB1–RB4 Telemetry Compatibility & CI-5 Verification (`src/suite/telemetryVerify.ts`)**: normalizes both legacy Relay `MessageMeta` (with Gateway/HOME fallback) and enriched RB1–RB4 `MessageMeta` (`aiCredits`, mutually-exclusive token buckets, effective `runConfig` across fallback switches, RB3 `attempts[]` pre-reset spend summation under CI-5, and RB4 `usageComplete: false` partial/incomplete detection with Gateway full-coverage override). Wired directly into `RelayPodDriver`, `extractors.ts`, and `costEngine.ts`.
- **Formal Verification & Upstream Relay Integration** — Complete:
  - **Benchmark Bend 2 Proofs (`cost-to-outcome-benchmark/bend/`)**: 4 Bend 2 model modules (`execution_policy.bend`, `cost_attribution.bend`, `isolation_release.bend`, `routing_frontier.bend`), `bend/LAWS.bend`, `bend/PROOF.bend` (verified with `bend --verdict`), `scripts/bend-check.ts`, and exhaustive TypeScript cross-checks in `test/bend-verify.test.ts`.
  - **Upstream Harness Relay RB1–RB4 (`src/shared/types.ts`, `src/shared/turnTelemetry.ts`, `src/server/db.ts` schema 79, `src/server/store.ts`, `src/server/agents/*`, `src/server/orchestrator.ts`)**: persists RB1 token buckets & `aiCredits`, RB2 `runConfig`, RB3 chronological `attempts[]`, and RB4 `usageComplete` across restarts, verified with zero double-counting against `extractRelayMessageTelemetry()`.
  - **Routing-Profile Integration in Relay (`src/shared/routingProfile.ts`, `src/server/routingProfile.ts`, `src/server/planner.ts`, `src/server/orchestrator.ts`, `src/server/app.ts`)**: content-addressed `/api/routing-profile` store + `RELAY_ROUTING_PROFILE` fallback, fail-closed E6 expiry/budget gating, sanitized `<benchmark_routing>` LeadDigest injection, deterministic `guarded` mode safety filter, and root Bend 2 proofs in `bend/telemetry_routing.bend`.

## Authoritative Cross-Document Alignment (Spec v1.1)

1. **Start verification (Ruling 1 / D1)**: Pre-send `start_snapshot` (`tree == expected_base_tree`, `parent == snapshot_commit`, clean `git status`, fresh path, `session_start = new`) is the sole start check. Pre-send failures do not dispatch and increment `start_prep_failures`. Post-send crosscheck inspects only the chronologically first `MessageChanges` (`no_changes` remains `valid` and is graded normally on `final_snapshot`); `mismatch` or chain `break` pauses dispatch for host+wave batch audit without single-trial invalidation.
2. **Multi-pool & build keys (Ruling 2 / D2)**: Supports both single-pool conservative `config_build_id` and Spec v1.1 multi-pool merging (`pool_equivalence_id`), always recording `quota_pool_id` per trial and never exposing it in public projections (`pool_ordinal` only).
3. **L0 → RoutingProfile v1.2 (D3)**: `drift_status` preserves Spec Appendix A's 4 values (`supported_reproduction | drift_detected | inconclusive | unverified`), `Money.status` includes `capacity_unverified`, CPS distinguishes `finite | no_observed_success | undefined`, and v1.1 provisional flags map to `provisional` + `provisional_reasons[]`.
4. **Guard policy & batch spend (Ruling 4)**: Track P is always `guard_mode: 'posthoc'`; Track H supports verifiable `hard` cold-cost capping via `MeteringGatewayServer` (HTTP 402).
5. **Task-set isolation (D5 / I5)**: Only private `frontier` tasks enter official frontier statistics. `anchor` is strictly separate; `smoke`, `dev`, and `meta` (Track T only) are refused from official releases and `bench-request/1`.

## Layout

- `src/contracts/`: `decimal.ts`, `types.ts`, `hashing.ts`
- `src/store/`: `cas.ts`, `catalog.ts`
- `src/runner/`: `harnessProfiles.ts`, `approvalPolicy.ts`, `startCheck.ts`, `infraClassifier.ts`, `planner.ts`, `scheduler.ts`, `controller.ts`, `fakeEnvironment.ts`, `relayPodDriver.ts`, `statusArchiver.ts`
- `src/grading/`: `integrity.ts`, `grader.ts`
- `src/cost/`: `gateway.ts`, `gatewayServer.ts`, `extractors.ts`, `homeHarvester.ts`, `coverageMatrix.ts`, `costEngine.ts`
- `src/stats/`: `frontier.ts`, `aggregation.ts`, `inference.ts`, `calibration.ts`
- `src/release/`: `releaseBuilder.ts`, `viewService.ts`, `requestInbox.ts`, `siteExport.ts`
- `src/routing/`: `profileCompiler.ts`, `router.ts`
- `src/fixtures/`: `pilotTasks.ts`, `syntheticRelease.ts`
- `src/suite/`: `bases.ts`, `graders.ts`, `taskBuilder.ts`, `tasks.ts`, `privateSuite.ts`, `scenarios/*.ts`, `admission.ts`, `runnerBridge.ts`, `campaignRunner.ts`, `telemetryVerify.ts`
- `src/ui/`: Standalone React 19 Benchmark Explorer (and static bilingual public explorer in `../site/benchmark/` & `../site/zh-TW/benchmark/`)
- `bend/`: Bend 2 formal models (`execution_policy.bend`, `cost_attribution.bend`, `isolation_release.bend`, `routing_frontier.bend`), `LAWS.bend`, and mechanical `PROOF.bend`
- `scripts/`: `bend-check.ts` (checks proofs and compiles Bend models to `.mjs`)
- `docs/`: `phase3-suite-decisions.md`, `rb1-rb4-relay-pr-plan.md`
- `test/`: Unit, integration, and Bend cross-check tests (`bend-verify.test.ts`, Phase 1–4 invariants & real Harness Relay E2E)

## Commands

Run from `cost-to-outcome-benchmark/` (or with `npm --prefix cost-to-outcome-benchmark`):

```bash
npm --prefix cost-to-outcome-benchmark run typecheck
npm --prefix cost-to-outcome-benchmark test
npm --prefix cost-to-outcome-benchmark run bend:check
npm --prefix cost-to-outcome-benchmark run build:ui
npm --prefix cost-to-outcome-benchmark run demo
npm --prefix cost-to-outcome-benchmark run serve
npm --prefix cost-to-outcome-benchmark run gateway -- --upstream http://127.0.0.1:11434/v1
npm --prefix cost-to-outcome-benchmark run drain-inbox -- --store ./bench-store-demo
npm --prefix cost-to-outcome-benchmark run smoke-relay -- --provider claude --bin /path/to/claude
npm --prefix cost-to-outcome-benchmark run materialize-suite -- --out ./materialized-suite
npm --prefix cost-to-outcome-benchmark run verify-admission -- --set all
BENCH_PRIVATE_SUITE_DIR=/path/to/harness-relay-pro/benchmark/private-suite npm --prefix cost-to-outcome-benchmark run verify-admission -- --set all
npm --prefix cost-to-outcome-benchmark run suite-smoke -- --task sm-impl-01 --provider claude --bin /path/to/claude
npm --prefix cost-to-outcome-benchmark run campaign -- --out ./campaign-out --mode materialized-sim --set frontier --private-suite /path/to/harness-relay-pro/benchmark/private-suite
npm --prefix cost-to-outcome-benchmark run serve -- --release ./campaign-out/release.json
npm --prefix cost-to-outcome-benchmark run export-site -- --release ./campaign-out/release.json
npm --prefix cost-to-outcome-benchmark run calibrate-budgets -- --out ./calibration-out
```
