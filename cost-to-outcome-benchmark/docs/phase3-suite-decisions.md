# Phase 3 Suite Design Decisions (Pilot Suite v0)

This document records the finalized architectural decisions for the **Pilot Suite v0 (`relay-c2o`)** task bank before entering Phase 3 authoring.

---

## Decision 1 — Base Repo Policy: **Option A (Harness Relay Snapshots Only in `smoke` / `dev`)**

- **Harness Relay codebase snapshots** may ONLY be used in **`smoke`** and **`dev`** task sets (pipeline verification, L3/L4 timeout-doubling disclosure runs, rubric/judge calibration, and Spec §8.8 budget baseline $b_d$ calibration).
- **Harness Relay codebase snapshots MUST NEVER enter `frontier`**.
  - **Rationale**:
    1. *Authoring & Style Bias*: Codebases developed heavily with specific CLI/model families systematically favor those same families.
    2. *Public Repo Contamination*: Once commits land on public `main`, future model pretraining can memorize them.
    3. *Self-Reference Interference*: Agent adapter/sandbox code and `AGENTS.md` instructions risk confusing models under test.
    4. *Cluster Sample Shrinkage*: Concentrating L3/L4 tasks under one `task_family_id` reduces independent bootstrap units and widens confidence intervals (Spec §11.2).
- **`frontier` (48 tasks)** will be built exclusively on **independent, private, non-public bases** with distinct `task_family_id`s.

---

## Decision 2 — Balanced 8-Scenario Taxonomy: **Option 1 (4 Software Engineering + 4 Non-Code Professional Domains)**

Because Harness Relay is a general local task assistant (not exclusively a coding IDE), Pilot Suite v0 balances **50% software engineering** and **50% zero-code professional domains** across 8 scenarios (`8 × 6 = 48` `frontier` tasks; `16` `smoke`; `16` `dev`; `≤ 8` `anchor`):

### Software Engineering Scenarios (4)

| Scenario ID | Name | Primary Deliverable | Base Repo / Stack | Deterministic Checks |
| --- | --- | --- | --- | --- |
| `impl` | Feature Implementation | Code diff + tests | B1 (Private TS Web/API) | Hidden acceptance tests + regression suite |
| `debug` | Debugging & Root-Cause Fix | Code diff + root-cause note | B1 (Private TS Web/API) | Repro test turns green + zero regressions |
| `refactor_review` | Refactoring & Code Review | Behavior-preserving diff or structured PR findings | B1 (Private TS Web/API) | Behavior-equivalence tests / AST checks or seeded defect recall |
| `automation` | Automation Scripts & Ops | Shell/Python script + end state | B2 (Private Python/Shell CLI) | Hidden-input execution, end-state assertions, idempotency |

### Zero-Code Professional Domain Scenarios (4)

All source documents live in **frozen, closed local corpora** (zero live web drift). Every task still enforces **Spec §3.3 #7** (at least one `required` objective deterministic check alongside domain rubrics):

| Scenario ID | Domain | Primary Deliverable (Zero Code) | Base Corpus | Deterministic Checks | External Reference Benchmarks (Method & `anchor` only) |
| --- | --- | --- | --- | --- | --- |
| `legal_contract` | Legal / Contract Review | Structured redline risk list, clause-conflict table, proposed fallback wording | B3 (Synthetic commercial contracts + legal playbook) | Seeded clause-conflict recall by clause ID, verbatim quote existence, output schema | **CUAD**, **LegalBench**, **Vals Legal Index** |
| `finance_audit` | Financial Analysis & Audit | Financial ratios, footnote reconciliation discrepancy log, investment memo | B4 (Synthetic 3-statement financials + footnotes + CSV/tables) | Numerical tolerance checks, seeded footnote reconciliation discrepancy recall, schema | **Vals Finance Agent Benchmark (v1.1/v2)**, **FinanceBench** |
| `regulatory_compliance` | Regulatory / Clinical / Security Compliance | Case audit report, violation matrix, remediation plan | B5 (Closed regulatory / ISO / clinical guidelines + case files) | Seeded violation recall, exact regulation/guideline clause & verbatim quote check, severity schema | **HealthBench / HealthBench Professional**, **LegalBench (rule application)** |
| `business_ops` | Business Strategy, Ops & Multi-Doc Synthesis | Executive memo, competitive/pricing decision pack, or operational SOP | B6 (Synthetic customer interviews, tickets, market reports, pricing tables) | Source citation & quote verification, numeric rollup/consistency checks, required decision criteria | **GDPval / GDPval-AA**, **OfficeBench**, **TheAgentCompany** |

### Weight Presets (`WEIGHT_PRESETS`)

- **`equal`** (default): `0.125` each across all 8 scenarios (exact 50% engineering / 50% zero-code professional domains).
- **`engineer`**: weights toward the 4 software engineering scenarios (`0.80` total engineering / `0.20` professional).
- **`professional`**: weights toward the 4 zero-code professional domain scenarios (`0.90` total professional / `0.10` engineering).

---

## Decision 3 — Contamination-Safe Use of Public Benchmarks

- Public benchmark questions (CUAD, FinanceBench, HealthBench, OfficeBench, GDPval, etc.) **MUST NEVER** enter `frontier`.
- **Two-track adaptation & repository isolation**:
  1. **`smoke` (16), `dev` (16), `anchor` (≤ 8 tasks, ≤ 1 per scenario)**: Kept in the public `harness-relay` repository for transparent pipeline verification, calibration, and external contamination-gap detection (Spec §3.1).
  2. **`frontier` (48 private tasks)**: Authored from scratch on original synthetic companies, contracts, financial statements, compliance cases, and operational corpora, and **isolated in the private repository `https://github.com/Agentic-System-Lab/harness-relay-pro` (`benchmark/private-suite/`, schema `bench-private-suite/1`)**. Loaded at evaluation time via `--private-suite <dir>` or `BENCH_PRIVATE_SUITE_DIR` with SHA-256 verification, and never checked into public `harness-relay` or exported into `site/assets/benchmark-release.json`.
