# Upstream Harness Relay PR Plan: Telemetry & Retry Persistence (RB1–RB4)

This document specifies the four minimal, backward-compatible upstream changes to **Harness Relay** (`src/shared/`, `src/server/`) identified in **Runner Architecture v0.3 §2.1 / §6** and **Spec v1.1 §8.3**.

> **Implementation Status (2026-12-14)**: **Implemented on `cost-to-outcome-benchmark`**. Because Harness Relay stores scalar `MessageMeta` columns in `messages` (`round`, `duration_ms`, `cost_usd`, `input_tokens`, `output_tokens`), schema migration **79** (`ALTER TABLE messages ADD COLUMN meta_extra TEXT;`) was appended cleanly to `src/server/db.ts` and round-trip persisted in `src/server/store.ts`. `src/shared/turnTelemetry.ts`, `src/server/agents/{types,claude,codex,copilot,acp,acpTurn}.ts`, `src/server/orchestrator.ts`, and `bend/telemetry_routing.bend` implement and formally verify RB1–RB4 end-to-end.

---

## Summary Table

| ID | Goal | Primary Files & Lines | Schema Impact | Backward-Compatible |
| --- | --- | --- | --- | --- |
| **RB1** | Persist Copilot `aiCredits` & raw usage buckets on `MessageMeta` | `src/shared/types.ts`, `src/server/agents/{types,claude,codex,copilot,acp,acpTurn,opencode,pi,antigravity}.ts`, `src/server/orchestrator.ts` | JSON field inside `messages.meta_extra` (Migration 79) | Yes (optional fields) |
| **RB2** | Persist effective `runConfig` (`provider`, `model`, `effort`, `permission`, `account`, `fallbackSwitchCount`) on `MessageMeta` | `src/shared/types.ts`, `src/server/orchestrator.ts` | JSON field inside `messages.meta_extra` (Migration 79) | Yes (optional field) |
| **RB3** | Record chronological attempt snapshots (`meta.attempts[]`) across retries and `freshSessionRetry` resets | `src/shared/types.ts`, `src/shared/turnTelemetry.ts`, `src/server/orchestrator.ts` | JSON array inside `messages.meta_extra` (Migration 79) | Yes (optional field) |
| **RB4** | Mark `AgentRunError.usageComplete: boolean` & `RunResult.usageComplete` so partial failure / un-metered usage is never mistaken for complete usage | `src/server/agents/types.ts`, `src/shared/turnTelemetry.ts`, `src/server/orchestrator.ts`, adapters | In-memory + persisted `meta.usageComplete` in `messages.meta_extra` | Yes (optional boolean) |

---

## RB1 — Persist `aiCredits` & Mutually Exclusive Usage Buckets

### Current Gap
- `RunResult` (`src/server/agents/types.ts:316-331`) already captures `aiCredits?: number` with the explicit comment:
  > *"The AI credits the turn used, as Copilot reports them (its `assistant.usage` events), which are not US dollars; not kept with the reply yet."*
- `MessageMeta` (`src/shared/types.ts:3491-3497`) currently only persists `{ round, durationMs, costUsd, inputTokens, outputTokens }`, dropping `aiCredits`, `cacheReadTokens`, `cacheWriteTokens`, `reasoningTokens`, and `usageRaw`.

### Proposed Change
1. Extend `RunResult` and `RunUsage` in `src/server/agents/types.ts`:
   ```ts
   export interface RunUsage {
     costUsd?: number;
     inputTokens?: number;
     outputTokens?: number;
     cacheReadTokens?: number;
     cacheWriteTokens?: number;
     cacheWriteTtl5mTokens?: number;
     cacheWriteTtl1hTokens?: number;
     reasoningTokens?: number;
     aiCredits?: number;
     usageSemantics?: 'exclusive' | 'codex_inclusive';
   }
   ```
2. Extend `MessageMeta` in `src/shared/types.ts:3491` with optional fields:
   ```ts
   export interface MessageMeta {
     round?: number;
     durationMs?: number;
     costUsd?: number;
     inputTokens?: number;
     outputTokens?: number;
     cacheReadTokens?: number;
     cacheWriteTokens?: number;
     reasoningTokens?: number;
     aiCredits?: number;
     usageComplete?: boolean;
     runConfig?: MessageRunConfig;
     attempts?: MessageAttemptSnapshot[];
   }
   ```
3. In `src/server/orchestrator.ts`, copy `aiCredits` and optional token buckets from `RunResult` into `msg.meta` before calling `store.saveMessage()`.
4. Add unit tests in `test/store.test.ts` and `test/rb1-rb4-routing.test.ts` verifying round-trip serialization of `MessageMeta` via Migration 79 (`messages.meta_extra`) and schema rewind (`UNDO_SCHEMA_79`).

---

## RB2 — Persist Effective `runConfig` Snapshot per Turn

### Current Gap
When `orchestrator.ts` runs a turn, fallback model/account switches (`moveTo()` at `src/server/orchestrator.ts:10605-10624`) or effort coercion (`effortChoice = undefined` at `line 10611`) can change the actual executed `(model, effort, account)` relative to the initial `Conversation.agents[]` configuration. Without persisting the per-turn effective `runConfig`, post-hoc auditing cannot prove which resolved model/effort actually ran.

### Proposed Change
1. Add `MessageRunConfig` to `src/shared/types.ts`:
   ```ts
   export interface MessageRunConfig {
     provider: Provider;
     model?: string;
     modelResolved?: string;
     effort?: string;
     permission: Permission;
     account?: string;
     endpointId?: string;
     fallbackSwitchCount?: number;
   }
   ```
2. Populate `msg.meta.runConfig` inside `orchestrator.ts` right after resolving `modelChoice`, `effortChoice`, and `account` for each attempt.
3. Include `runConfig` in `Conversation` export JSON (`GET /api/conversations/:id`).

---

## RB3 — Pre-Reset Attempt History (`meta.attempts[]`) Before `attempt(true)`

### Current Gap
In `src/server/orchestrator.ts:10674-10695`, when a resumed session fails and `freshSessionRetry(...)` triggers `attempt(true)` (or when `turnRetries` / `modelSwitches` retries a failed attempt), the new attempt overwrites `msg.meta` with the latest attempt's `costUsd` / token counts. Under **Cost Attribution Invariant CI-5** (Spec v1.1 §8.3), discarding earlier attempts' spend undercounts total execution cost.

### Proposed Change
1. Define `MessageAttemptSnapshot` in `src/shared/types.ts`:
   ```ts
   export interface MessageAttemptSnapshot {
     attemptIndex: number;
     startedAt: string;
     endedAt: string;
     outcome: 'ok' | 'error' | 'aborted';
     errorKind?: RunErrorKind;
     errorMessage?: string;
     usage?: RunUsage;
     usageComplete?: boolean;
     runConfig?: MessageRunConfig;
   }
   ```
2. Append every attempt's snapshot chronologically to `attempts[]` before retrying or finalizing `msg.meta` via `buildTurnMessageMeta()`, persisting all attempts in `messages.meta_extra`.
3. Update `test/orchestrator.test.ts` to assert that a `freshSessionRetry` preserves attempt 0's `usage` inside `msg.meta.attempts[0]`.

---

## RB4 — Explicit `AgentRunError.usageComplete` Flag

### Current Gap
`AgentRunError` (`src/server/agents/types.ts:342-356`) carries `public usage?: RunUsage`, representing *"What the turn had spent when it failed or was stopped, as far as its CLI said"*. Downstream cost engines cannot tell whether `usage` reflects a finalized CLI usage summary (`usageComplete: true`, e.g., an error after a completed model turn) or a truncated/unknown stream (`usageComplete: false`, e.g., `SIGKILL` mid-stream, which must be marked `partial` / `unverifiable_incomplete` under CI-5 unless Gateway confirms all requests).

### Proposed Change
1. Add `public usageComplete = false` (5th optional constructor parameter, defaulting to `false`) on `AgentRunError` in `src/server/agents/types.ts:342-356`.
2. In adapters (`claude.ts`, `codex.ts`, `acp.ts`, etc.), pass `usageComplete = true` **only** when the CLI emitted a final terminal usage record for all model requests in the turn; otherwise leave `false`.
3. Persist `msg.meta.usageComplete` alongside `msg.meta.attempts[i].usageComplete` in `orchestrator.ts`.

---

## Verification Checklist (When Implementing Upstream PRs)

- [x] `npm run format:check` passes cleanly
- [x] `npm run typecheck` passes cleanly
- [x] `npm test` passes (including `test/store.test.ts`, `test/rb1-rb4-routing.test.ts` & `test/bend-verify.test.ts`)
- [x] `npm run bend:check` passes (`bend/telemetry_routing.bend`, `ALL PROOFS CHECK`)
- [x] `npm --prefix cost-to-outcome-benchmark test` & `bend:check` pass with RB1–RB4 fields populated end-to-end
