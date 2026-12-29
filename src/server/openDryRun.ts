import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { maskValues } from '../shared/handoffs';
import {
  OPEN_DRY_RUN_ERROR_MAX_CHARS,
  OPEN_DRY_RUN_REPLY_MAX_CHARS,
  clampOpenDryRunTimeout,
  classifyOpenDryRunOutcome,
  isOpenDryRunSuccess,
  openDryRunGate,
  openDryRunPolicy,
} from '../shared/openDryRun';
import {
  NATIVE_OFF_SUPPORT,
  PROVIDER_LABEL,
  isOpenProvider,
  parseBackendModel,
  resolveRunEffort,
  type OpenDryRunRequest,
  type OpenDryRunResult,
  type OpenProvider,
  type Provider,
} from '../shared/types';
import { openAgents, runners as defaultRunners, type AgentRunner, type RunBackends } from './agents/index';
import { belowFullAccessRefusal, defaultOpenDeps, type OpenProcessDeps } from './agents/open';
import { backendLabel, backendRun } from './backends';
import { HttpError } from './errors';
import { t } from './i18n';
import { stripAnsi } from './process';
import { RUN_TMP_PREFIXES, dryRunCwdRoot } from './protect';
import type { ProviderService } from './providers';
import type { SettingsStore } from './settings';

/*
 * Open-source coding agent dry-run model connection test (`POST /api/providers/:provider/dry-run`,
 * `DELETE /api/providers/:provider/dry-run`): verifies end-to-end that an open-source coding agent
 * CLI (`opencode`, `goose`, `cline`, `openhands`, `pi`) can start with its configured model
 * connection (API key or custom endpoint) and receive a real reply from the model.
 *
 * Security & isolation invariants (mechanically proved in `bend/open_dry_run.bend`):
 * - Only implemented open-source agents are admitted, with single-flight locking per provider.
 * - Strictly `read-only` (OS sandboxed below Full access, fail-closed; never `edit` or `full`).
 * - Runs in an ephemeral owner-only empty directory under `<dataDir>/dry-run-cwd/` (readable as a
 *   read-only `cwd` inside macOS Seatbelt / Linux bubblewrap, never writable by any sandboxed run,
 *   and outside `relayTmpDir()` which is read-denied by `protectedReads()`) with an empty `.git`,
 *   never touching the user's working directory or any project folder.
 * - Ephemeral state (`stateKey` omitted), removed immediately on exit — never touches any
 *   conversation's or member's persistent sessions/state.
 * - Zero MCP servers, zero native skills/hooks/memory (`nativeOff`), zero tool approvals
 *   (`requestApproval` omitted), and always runs the saved Settings binary (`settings.bin()`).
 * - All reply/error text is masked against configured backend secrets (`maskValues()`).
 */

/** Minimal system instruction for a zero-tool model connection dry run. */
export const OPEN_DRY_RUN_SYSTEM =
  'Connection dry-run test. Reply with only the word OK. Do not call any tools, read files, or run commands.';

/** Minimal prompt for a zero-tool model connection dry run. */
export const OPEN_DRY_RUN_PROMPT = 'Reply with only the word OK.';

/** Maximum raw characters captured from a dry-run stream before secret masking and clipping. */
const OPEN_DRY_RUN_MAX_CAPTURE_CHARS = 16_384;

export interface OpenDryRunDeps {
  settings: SettingsStore;
  providers: Pick<ProviderService, 'models'>;
  /** Swappable runners for unit tests (defaults to the real `runners` map). */
  runners?: Partial<Record<OpenProvider, AgentRunner>>;
  /** Swappable host platform & sandbox probe for unit tests. */
  here?: Pick<OpenProcessDeps, 'platform' | 'sandboxAvailable'>;
  /** Directory where ephemeral isolated dry-run folders are created (defaults to `dryRunCwdRoot()`). */
  tmpRoot?: string;
  /** Safety timeout in milliseconds (clamped to `[5_000, 180_000]`, default `60_000`). */
  timeoutMs?: number;
}

/**
 * Creates an isolated owner-only empty working directory for one dry run under `root`
 * (`dryRunCwdRoot()`), with an empty `.git` so no CLI walks upward for repository or instruction files.
 */
export function dryRunDir(root = dryRunCwdRoot()): { cwd: string; remove: () => void } {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const cwd = mkdtempSync(join(root, RUN_TMP_PREFIXES.dryRun));
  chmodSync(cwd, 0o700);
  mkdirSync(join(cwd, '.git'));
  return {
    cwd,
    remove: () => {
      try {
        rmSync(cwd, { recursive: true, force: true });
      } catch (err) {
        console.warn(`[open-dry-run] could not remove ${cwd}:`, (err as Error).message);
      }
    },
  };
}

/** Strips ANSI, masks secret values, collapses extra whitespace, and clips to `maxChars`. */
export function clipDryRunText(raw: string, secrets: readonly string[], maxChars: number): string {
  const clean = stripAnsi(raw);
  const masked = secrets.length ? maskValues(clean, secrets) : clean;
  const trimmed = masked.replace(/\r/g, '').trim();
  if (trimmed.length <= maxChars) return trimmed;
  return trimmed.slice(0, maxChars - 1).trimEnd() + '…';
}

function backendSecrets(backends: RunBackends): string[] {
  const out: string[] = [];
  for (const v of Object.values(backends.apis)) {
    if (typeof v === 'string' && v.trim()) out.push(v);
  }
  for (const ep of backends.endpoints) {
    if (typeof ep.apiKey === 'string' && ep.apiKey.trim()) out.push(ep.apiKey);
  }
  return out;
}

export class OpenDryRunService {
  private readonly inFlight = new Map<OpenProvider, AbortController>();

  constructor(private readonly deps: OpenDryRunDeps) {}

  /** Whether a dry-run connection test is currently running for `provider`. */
  isRunning(provider: OpenProvider): boolean {
    return this.inFlight.has(provider);
  }

  /** Cancels an in-flight dry run for `provider`, returning true if one was running. */
  cancel(provider: Provider): boolean {
    if (!isOpenProvider(provider)) return false;
    const ctrl = this.inFlight.get(provider);
    if (!ctrl) return false;
    ctrl.abort();
    return true;
  }

  /** Aborts every in-flight dry run on server shutdown. */
  shutdown(): void {
    for (const ctrl of this.inFlight.values()) ctrl.abort();
    this.inFlight.clear();
  }

  /**
   * Executes one isolated, read-only, single-flight dry-run model connection test for `provider`.
   * Throws `HttpError` 400/409 for admission gate refusals; returns a structured `OpenDryRunResult`
   * for all runtime outcomes (including missing model/backend, sandbox refusal, timeout, CLI error,
   * cancellation, empty reply, or success).
   */
  async run(provider: Provider, req: OpenDryRunRequest = {}, requestSignal?: AbortSignal): Promise<OpenDryRunResult> {
    const isOpen = isOpenProvider(provider);
    const implemented = isOpen && openAgents[provider].process.implemented;
    const busy = isOpen && this.inFlight.has(provider);
    const gate = openDryRunGate({ isOpen, implemented, busy });
    if (gate === 'not-open') throw new HttpError(400, t().openDryRunNotOpen);
    if (gate === 'not-implemented') throw new HttpError(400, t().openNotImplemented(PROVIDER_LABEL[provider as OpenProvider]));
    if (gate === 'busy') throw new HttpError(409, t().openDryRunBusy(PROVIDER_LABEL[provider as OpenProvider]));

    const openProvider = provider as OpenProvider;
    const label = PROVIDER_LABEL[openProvider];
    const policy = openDryRunPolicy();
    const startedAt = Date.now();
    const elapsed = () => Math.max(0, Date.now() - startedAt);
    const isAborted = () => controller.signal.aborted || Boolean(requestSignal?.aborted);
    const cancelledResult = (extra?: { model?: string; backend?: string; backendLabel?: string; effort?: string }): OpenDryRunResult => {
      const outcome = classifyOpenDryRunOutcome({
        hasModel: true,
        hasBackend: true,
        sandboxOk: true,
        cancelled: true,
        timedOut: false,
        cliOk: false,
        hasReply: false,
      });
      return {
        ok: isOpenDryRunSuccess(outcome),
        outcome,
        provider: openProvider,
        ...(extra?.model ? { model: extra.model } : {}),
        ...(extra?.backend ? { backend: extra.backend } : {}),
        ...(extra?.backendLabel ? { backendLabel: extra.backendLabel } : {}),
        ...(extra?.effort ? { effort: extra.effort } : {}),
        durationMs: elapsed(),
        error: t().openDryRunCancelled(label),
        checkedAt: Date.now(),
      };
    };
    const controller = new AbortController();
    this.inFlight.set(openProvider, controller);

    try {
      const { settings, providers } = this.deps;
      const backends = settings.backendsFor(openProvider);
      const backendsView = settings.backends.view();
      const secrets = backendSecrets(backends);
      const maskErr = (msg: string) => clipDryRunText(msg, secrets, OPEN_DRY_RUN_ERROR_MAX_CHARS);

      const catalog = await providers.models(openProvider).catch(() => undefined);
      if (isAborted()) return cancelledResult();
      const requestedModel = typeof req.model === 'string' ? req.model.trim() : '';
      const savedModel = settings.defaultModel(openProvider).trim();
      const cliDefaultModel = catalog?.cliDefaultModel?.trim() ?? '';
      const resolvedModel = requestedModel || savedModel || cliDefaultModel || '';

      if (!resolvedModel) {
        const outcome = classifyOpenDryRunOutcome({
          hasModel: false,
          hasBackend: false,
          sandboxOk: false,
          cancelled: false,
          timedOut: false,
          cliOk: false,
          hasReply: false,
        });
        return {
          ok: isOpenDryRunSuccess(outcome),
          outcome,
          provider: openProvider,
          durationMs: elapsed(),
          error: t().openDryRunNoModel(label),
          checkedAt: Date.now(),
        };
      }

      const parsed = parseBackendModel(resolvedModel);
      let resolvedRun;
      try {
        resolvedRun = backendRun(
          backends,
          resolvedModel,
          label,
          openAgents[openProvider].process.defaultModel?.({
            bin: settings.bin(openProvider),
            env: settings.env(openProvider),
            prompt: OPEN_DRY_RUN_PROMPT,
            systemPrompt: OPEN_DRY_RUN_SYSTEM,
            cwd: '',
            permission: policy.permission,
            signal: controller.signal,
            onEvent: () => {},
          }),
          Boolean(openAgents[openProvider].process.allBackendKeys),
        );
      } catch (err) {
        const hasModel = Boolean(parsed);
        const outcome = classifyOpenDryRunOutcome({
          hasModel,
          hasBackend: false,
          sandboxOk: false,
          cancelled: false,
          timedOut: false,
          cliOk: false,
          hasReply: false,
        });
        return {
          ok: isOpenDryRunSuccess(outcome),
          outcome,
          provider: openProvider,
          model: resolvedModel,
          ...(parsed ? { backend: parsed.backend, backendLabel: backendLabel(backendsView, parsed.backend) } : {}),
          durationMs: elapsed(),
          error: maskErr((err as Error).message),
          checkedAt: Date.now(),
        };
      }

      const resolvedBackendLabel = backendLabel(backendsView, resolvedRun.backend);
      const requestedEffort = typeof req.effort === 'string' ? req.effort.trim() : '';
      const effort = resolveRunEffort(
        catalog,
        resolvedModel,
        requestedEffort || undefined,
        settings.defaultEffort(openProvider),
        openProvider,
      );

      const here = this.deps.here ?? defaultOpenDeps;
      const sandboxRefused = await belowFullAccessRefusal(openAgents[openProvider].process, {
        platform: here.platform,
        sandboxTerminal: settings.sandboxTerminal(openProvider),
        sandboxAvailable: () => here.sandboxAvailable(),
      }).catch((err: unknown) => (err as Error).message || String(err));
      if (isAborted()) {
        return cancelledResult({
          model: resolvedModel,
          backend: resolvedRun.backend,
          backendLabel: resolvedBackendLabel,
          ...(effort ? { effort } : {}),
        });
      }

      if (sandboxRefused) {
        const outcome = classifyOpenDryRunOutcome({
          hasModel: true,
          hasBackend: true,
          sandboxOk: false,
          cancelled: false,
          timedOut: false,
          cliOk: false,
          hasReply: false,
        });
        return {
          ok: isOpenDryRunSuccess(outcome),
          outcome,
          provider: openProvider,
          model: resolvedModel,
          backend: resolvedRun.backend,
          backendLabel: resolvedBackendLabel,
          ...(effort ? { effort } : {}),
          durationMs: elapsed(),
          error: maskErr(sandboxRefused),
          checkedAt: Date.now(),
        };
      }

      const timeoutMs = clampOpenDryRunTimeout(this.deps.timeoutMs);
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signals: AbortSignal[] = [controller.signal, timeoutSignal];
      if (requestSignal) signals.push(requestSignal);
      const combinedSignal = AbortSignal.any(signals);

      const { cwd, remove } = dryRunDir(this.deps.tmpRoot ?? dryRunCwdRoot());
      const runner = this.deps.runners?.[openProvider] ?? defaultRunners[openProvider];
      let text = '';
      try {
        const result = await runner.run({
          bin: settings.bin(openProvider),
          env: settings.env(openProvider),
          prompt: OPEN_DRY_RUN_PROMPT,
          systemPrompt: OPEN_DRY_RUN_SYSTEM,
          cwd,
          permission: policy.permission,
          model: resolvedModel,
          ...(effort ? { effort } : {}),
          backends,
          sandboxTerminal: settings.sandboxTerminal(openProvider),
          nativeOff: [...NATIVE_OFF_SUPPORT[openProvider]],
          // Leave a small margin above `timeoutSignal` so the dry-run abort signal wins deterministically
          // while still bounding the runner itself as a backstop.
          timeoutMs: timeoutMs + 5_000,
          signal: combinedSignal,
          onEvent: (e) => {
            if (text.length >= OPEN_DRY_RUN_MAX_CAPTURE_CHARS) return;
            if (e.type === 'text') text += e.text.slice(0, OPEN_DRY_RUN_MAX_CAPTURE_CHARS - text.length);
            else if (e.type === 'text_end' && text && !text.endsWith('\n')) text += '\n';
          },
        });

        const cancelled = controller.signal.aborted || Boolean(requestSignal?.aborted);
        const timedOut = timeoutSignal.aborted && !cancelled;
        const reply = clipDryRunText(text, secrets, OPEN_DRY_RUN_REPLY_MAX_CHARS);
        const outcome = classifyOpenDryRunOutcome({
          hasModel: true,
          hasBackend: true,
          sandboxOk: true,
          cancelled,
          timedOut,
          cliOk: true,
          hasReply: reply.length > 0,
        });
        const ok = isOpenDryRunSuccess(outcome);
        return {
          ok,
          outcome,
          provider: openProvider,
          model: resolvedModel,
          backend: resolvedRun.backend,
          backendLabel: resolvedBackendLabel,
          ...(effort ? { effort } : {}),
          durationMs: elapsed(),
          ...(ok ? { reply } : {}),
          ...(result.inputTokens !== undefined ? { inputTokens: result.inputTokens } : {}),
          ...(result.outputTokens !== undefined ? { outputTokens: result.outputTokens } : {}),
          ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
          ...(outcome === 'empty-reply'
            ? { error: t().openDryRunEmptyReply(label) }
            : outcome === 'cancelled'
              ? { error: t().openDryRunCancelled(label) }
              : outcome === 'timeout'
                ? { error: t().openDryRunTimeout(label, Math.round(timeoutMs / 1000)) }
                : {}),
          checkedAt: Date.now(),
        };
      } catch (err) {
        const cancelled = controller.signal.aborted || Boolean(requestSignal?.aborted);
        const timedOut = timeoutSignal.aborted && !cancelled;
        const outcome = classifyOpenDryRunOutcome({
          hasModel: true,
          hasBackend: true,
          sandboxOk: true,
          cancelled,
          timedOut,
          cliOk: false,
          hasReply: false,
        });
        const rawErr = (err as Error)?.message || String(err);
        const error =
          outcome === 'cancelled'
            ? t().openDryRunCancelled(label)
            : outcome === 'timeout'
              ? t().openDryRunTimeout(label, Math.round(timeoutMs / 1000))
              : maskErr(rawErr);
        return {
          ok: false,
          outcome,
          provider: openProvider,
          model: resolvedModel,
          backend: resolvedRun.backend,
          backendLabel: resolvedBackendLabel,
          ...(effort ? { effort } : {}),
          durationMs: elapsed(),
          error,
          checkedAt: Date.now(),
        };
      } finally {
        remove();
      }
    } finally {
      if (this.inFlight.get(openProvider) === controller) this.inFlight.delete(openProvider);
    }
  }
}
