import type { OpenDryRunGate, OpenDryRunOutcome, OpenDryRunPolicy } from './types';

/*
 * Pure admission, policy, outcome-classification, and UI-enablement rules for open-source coding
 * agent dry-run connection tests (`POST /api/providers/:provider/dry-run`).
 *
 * Mechanically verified by `bend/open_dry_run.bend` (`LAWS.bend`, `PROOF.bend`) and cross-checked
 * exhaustively against these TypeScript implementations in `test/bend-verify.test.ts`.
 */

/** Default safety timeout for one dry-run connection test (ms). */
export const OPEN_DRY_RUN_DEFAULT_TIMEOUT_MS = 60_000;
/** Minimum allowed timeout override (for tests or server config). */
export const OPEN_DRY_RUN_MIN_TIMEOUT_MS = 5_000;
/** Maximum allowed timeout override. */
export const OPEN_DRY_RUN_MAX_TIMEOUT_MS = 180_000;
/** Maximum characters kept from the model's dry-run reply preview. */
export const OPEN_DRY_RUN_REPLY_MAX_CHARS = 160;
/** Maximum characters kept from a dry-run error message. */
export const OPEN_DRY_RUN_ERROR_MAX_CHARS = 500;

/**
 * Single pre-flight admission gate applied before spawning an open-agent dry run.
 * Mirrors `open_dry_run_gate` in `bend/open_dry_run.bend`.
 */
export function openDryRunGate(input: { isOpen: boolean; implemented: boolean; busy: boolean }): OpenDryRunGate {
  if (!input.isOpen) return 'not-open';
  if (!input.implemented) return 'not-implemented';
  if (input.busy) return 'busy';
  return 'allowed';
}

/**
 * Immutable least-privilege execution policy for every open-agent dry run:
 * always read-only (OS sandboxed below Full access, fail-closed), isolated empty working directory,
 * ephemeral state folder removed on exit, no MCP servers, no native extensions/skills/hooks,
 * no permission approvals, and always uses the saved Settings binary path.
 * Mirrors `open_dry_run_policy` in `bend/open_dry_run.bend`.
 */
export const OPEN_DRY_RUN_POLICY: OpenDryRunPolicy = Object.freeze({
  permission: 'read-only',
  isolatedCwd: true,
  ephemeralState: true,
  allowMcp: false,
  allowNative: false,
  allowApprovals: false,
  useSavedBinOnly: true,
});

export function openDryRunPolicy(): OpenDryRunPolicy {
  return OPEN_DRY_RUN_POLICY;
}

/**
 * Classifies the final outcome of an admitted dry run.
 * `ok` is ONLY produced when model, backend, sandbox, non-cancellation, non-timeout, CLI success,
 * and a non-empty model reply ALL hold.
 * Mirrors `open_dry_run_outcome` in `bend/open_dry_run.bend`.
 */
export function classifyOpenDryRunOutcome(input: {
  hasModel: boolean;
  hasBackend: boolean;
  sandboxOk: boolean;
  cancelled: boolean;
  timedOut: boolean;
  cliOk: boolean;
  hasReply: boolean;
}): OpenDryRunOutcome {
  if (!input.hasModel) return 'missing-model';
  if (!input.hasBackend) return 'missing-backend';
  if (!input.sandboxOk) return 'sandbox-refused';
  if (input.cancelled) return 'cancelled';
  if (input.timedOut) return 'timeout';
  if (!input.cliOk) return 'cli-error';
  if (!input.hasReply) return 'empty-reply';
  return 'ok';
}

/** Whether a dry-run outcome indicates a verified model connection. Mirrors `is_dry_run_ok` in `bend/open_dry_run.bend`. */
export function isOpenDryRunSuccess(outcome: OpenDryRunOutcome): boolean {
  return outcome === 'ok';
}

/**
 * Whether the Settings UI allows starting a new dry-run test on an open-agent card.
 * Notice `paused` is intentionally NOT a blocker: users can dry-run a paused open agent before resuming it.
 * Mirrors `open_dry_run_button_enabled` in `bend/open_dry_run.bend`.
 */
export function canStartOpenDryRun(input: { installed: boolean; tooOld: boolean; hasBackend: boolean; running: boolean }): boolean {
  return input.installed && !input.tooOld && input.hasBackend && !input.running;
}

/**
 * Resolves which model ID to test when starting a dry run:
 * explicit request / dry-run picker > card default draft > saved default > CLI catalog default > first catalog model.
 */
export function resolveDryRunModelChoice(input: {
  explicit?: string;
  cardModel?: string;
  savedDefault?: string;
  cliDefault?: string;
  firstAvailable?: string;
}): string | undefined {
  for (const raw of [input.explicit, input.cardModel, input.savedDefault, input.cliDefault, input.firstAvailable]) {
    const trimmed = raw?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

/** Clamps a dry-run timeout to `[OPEN_DRY_RUN_MIN_TIMEOUT_MS, OPEN_DRY_RUN_MAX_TIMEOUT_MS]`. */
export function clampOpenDryRunTimeout(ms: number | undefined): number {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return OPEN_DRY_RUN_DEFAULT_TIMEOUT_MS;
  return Math.max(OPEN_DRY_RUN_MIN_TIMEOUT_MS, Math.min(OPEN_DRY_RUN_MAX_TIMEOUT_MS, Math.trunc(ms)));
}
