# Upstream Harness Relay PR Plan: Telemetry & Retry Persistence (RB1–RB4)

This document specifies the four minimal, backward-compatible upstream changes to **Harness Relay** (`src/shared/`, `src/server/`) identified in **Runner Architecture v0.3 §2.1 / §6** and **Spec v1.1 §8.3**.

> **Isolation Note**: In Phase 2, `cost-to-outcome-benchmark/` does **not** mutate Harness Relay's core source files or SQLite `PRAGMA user_version` schema so that Harness Relay's existing `test/store.test.ts` migrations remain untouched on this branch. `RelayPodDriver` (`src/runner/relayPodDriver.ts`) already reads RB1–RB4 fields when present and falls back cleanly to `MeteringGatewayServer` + HOME session harvesters until these upstream PRs land on `main`.

---

## Summary Table

| ID | Goal | Primary Files & Lines | Schema Impact | Backward-Compatible |
| --- | --- | --- | --- | --- |
| **RB1** | Persist Copilot `aiCredits` & raw usage buckets on `MessageMeta` | `src/shared/types.ts:3491-3497`, `src/server/agents/types.ts:316-335`, `src/server/orchestrator.ts` | JSON field inside existing `messages.meta` column (no SQLite migration required) | Yes (optional fields) |
| **RB2** | Persist effective `runConfig` (`provider`, `model`, `effort`, `modelRoute`, `permission`, `account`) on `MessageMeta` | `src/shared/types.ts:3491-3497`, `src/server/orchestrator.ts:10600-10660` | JSON field inside existing `messages.meta` column | Yes (optional field) |
| **RB3** | Record pre-reset attempt snapshots (`meta.attempts[]`) before `attempt(true)` retry resets `msg.meta` | `src/shared/types.ts:3491-3497`, `src/server/orchestrator.ts:10674-10695` | JSON array inside existing `messages.meta` column + SSE event | Yes (optional field) |
| **RB4** | Mark `AgentRunError.usageComplete: boolean` so partial failure usage is never mistaken for complete usage | `src/server/agents/types.ts:342-356`, `src/server/orchestrator.ts`, adapters | In-memory + persisted `meta.usageComplete` | Yes (optional boolean) |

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
4. Add unit tests in `test/store.test.ts` verifying round-trip serialization of `MessageMeta` JSON without bumping `PRAGMA user_version`.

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
2. Right before resetting `msg.meta` for a retry or `attempt(true)`, append the failed attempt's snapshot to `msg.meta.attempts` and emit an SSE `message_attempt` (or updated `message_meta`) event so streaming listeners observe every failed attempt's spend immediately.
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

- [ ] `npm run format:check` passes cleanly
- [ ] `npm run typecheck` passes cleanly
- [ ] `npm test` passes (including `test/store.test.ts` & `test/orchestrator.test.ts`)
- [ ] `npm run bend:check` (if any modeled turn-recovery invariant changes)
- [ ] `npm --prefix cost-to-outcome-benchmark test` passes with RB1–RB4 fields populated end-to-end
