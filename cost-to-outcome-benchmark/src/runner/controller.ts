/**
 * Execution Controller (Runner Architecture §5.3–5.6, Spec v1.1 §4.2 & §14 Ruling 1).
 *
 * Implements:
 * - Write-ahead event logging before every state transition (`controller_events`).
 * - Crash reconciliation on startup (`reconcileAfterRestart()`).
 * - Pre-send start verification (Spec v1.1 Ruling 1): failing pre-send does NOT
 *   dispatch and does NOT count as a trial; retries prep and increments `start_prep_failures`.
 * - Background-feature settings self-check (`RELAY_LONG_TERM_MEMORY`, `RELAY_SUGGESTIONS`,
 *   `RELAY_BACKGROUND_JOBS`, `RELAY_CHAT_TITLES`, `RELAY_GENERATIVE_UI`, `run_code`, `decision_model`)
 *   and foreign model call guard (Runner §3.3 B2).
 * - Pre-response `approval_snapshot` capture via `approval_policy v1` (Spec §1.5).
 * - Single-shot clarification auto-reply x1, then `unresolved_question` on 2nd question (Spec §1.3).
 * - Post-send `MessageChanges` crosscheck: `no_changes` stays valid; `mismatch`/`break` pauses
 *   dispatch and flags host+wave batch audit without single-trial invalidation (Spec v1.1 §4.2 Note 4).
 * - Infra Classifier integration (Spec §4.2.1) & shared <= 2 replacement execution loop.
 */

import crypto from 'node:crypto';
import type {
  ApprovalSnapshot,
  BatchPlan,
  ConfigBuildSpec,
  ExecutionRecord,
  ExecutionState,
  SlotManifestEntry,
  TaskDefinition,
} from '../contracts/types.ts';
import type { ContentAddressableStore } from '../store/cas.ts';
import type { BenchmarkCatalog } from '../store/catalog.ts';
import { evaluateApprovalPolicy, summarizeApprovals } from './approvalPolicy.ts';
import type { TrialExecutionOutcome, TrialPodDriver } from './fakeEnvironment.ts';
import { CLARIFICATION_AUTOREPLY_V1, HARNESS_PROFILES } from './harnessProfiles.ts';
import { classifyExecutionError, type StatusPageIncident, type WindowTrialSample } from './infraClassifier.ts';
import { BatchScheduler } from './scheduler.ts';
import { evaluatePostSendCrosscheck, verifyPreSendStart } from './startCheck.ts';

export const RUNNER_VERSION = 'c2o-runner/0.1.0';
const MAX_PREP_RETRIES = 3;

export interface BatchAuditAlert {
  host_id: string;
  wave_id: string;
  trigger_execution_id: string;
  reason: string;
  created_at: string;
}

export interface ControllerRunSummary {
  batch_id: string;
  executions: ExecutionRecord[];
  trial_outcomes: Map<string, TrialExecutionOutcome>;
  batch_audit_alerts: BatchAuditAlert[];
  unresolved_slots: string[];
  paused_reason: string | null;
}

export class ExecutionController {
  private readonly catalog: BenchmarkCatalog;
  private readonly cas: ContentAddressableStore;
  private readonly driver: TrialPodDriver;
  private readonly usedWorkspacePaths = new Set<string>();
  private readonly incidents: StatusPageIncident[];
  private readonly windowSamples: WindowTrialSample[] = [];
  private readonly batchAuditAlerts: BatchAuditAlert[] = [];

  constructor(params: {
    catalog: BenchmarkCatalog;
    cas: ContentAddressableStore;
    driver: TrialPodDriver;
    incidents?: StatusPageIncident[];
  }) {
    this.catalog = params.catalog;
    this.cas = params.cas;
    this.driver = params.driver;
    this.incidents = params.incidents ?? [];
  }

  /**
   * Crash-recovery reconciliation (Runner §5.3 D6):
   * Inspects write-ahead `controller_events` for any execution that had no terminal
   * ExecutionRecord persisted before a controller crash.
   * - If crash happened BEFORE `dispatched`: eligible to re-plan cleanly (never dispatched).
   * - If crash happened AFTER `dispatched`: classified as Class A `infra_error` (Runner crash)
   *   because approvals could not be answered and wall time is corrupted; never re-dispatches
   *   the same `execution_id`.
   */
  reconcileAfterRestart(batchId: string): {
    requeue_before_dispatch: string[];
    infra_failed_after_dispatch: string[];
  } {
    const events = this.catalog.listControllerEvents(batchId);
    const byExec = new Map<string, { slot_id: string; dispatched: boolean; finalized: boolean }>();
    for (const ev of events) {
      const entry = byExec.get(ev.execution_id) ?? { slot_id: ev.slot_id, dispatched: false, finalized: false };
      if (ev.event_type === 'dispatched') entry.dispatched = true;
      if (ev.event_type === 'finalized') entry.finalized = true;
      byExec.set(ev.execution_id, entry);
    }
    const requeueBeforeDispatch: string[] = [];
    const infraFailedAfterDispatch: string[] = [];
    for (const [execId, st] of byExec.entries()) {
      if (st.finalized || this.catalog.getExecution(execId)) continue;
      if (st.dispatched) infraFailedAfterDispatch.push(execId);
      else requeueBeforeDispatch.push(execId);
    }
    return {
      requeue_before_dispatch: requeueBeforeDispatch,
      infra_failed_after_dispatch: infraFailedAfterDispatch,
    };
  }

  /**
   * Run an entire locked batch using the configured TrialPodDriver.
   */
  async runBatch(params: {
    plan: BatchPlan;
    manifest: SlotManifestEntry[];
    tasksById: ReadonlyMap<string, TaskDefinition>;
    buildsById: ReadonlyMap<string, ConfigBuildSpec>;
    clockForSlot?: (slot: SlotManifestEntry, executionIndex: number) => string;
    pauseOnBatchAudit?: boolean;
  }): Promise<ControllerRunSummary> {
    const scheduler = new BatchScheduler(params.manifest);
    const executions: ExecutionRecord[] = [];
    const trialOutcomes = new Map<string, TrialExecutionOutcome>();
    const unresolvedSlots: string[] = [];
    let actualOrder = 0;

    this.catalog.updateBatchStatus(params.plan.batch_id, 'running');

    while (scheduler.pendingCount() > 0) {
      const peekSlot = params.manifest[0];
      const probeClock = params.clockForSlot ? params.clockForSlot(peekSlot, 1) : params.plan.window.start;
      const dispatched = scheduler.acquireNext(probeClock, 'dispatch_allowed', true);
      if (!dispatched) break;

      const slot = dispatched.slot;
      const nowIso = params.clockForSlot ? params.clockForSlot(slot, dispatched.execution_index) : slot.segment_window_start;
      const winStart = Date.parse(slot.segment_window_start);
      const winEnd = Date.parse(slot.segment_window_end);
      const nowMs = Date.parse(nowIso);
      const blockWindowViolated = nowMs < winStart || nowMs > winEnd;

      const task = params.tasksById.get(slot.task_id);
      const build = params.buildsById.get(slot.config_build_id);
      if (!task || !build) {
        scheduler.releasePool(slot.planned_quota_pool_id);
        throw new Error(`Missing task (${slot.task_id}) or build (${slot.config_build_id})`);
      }

      actualOrder++;
      const execResult = await this.executeOnce({
        plan: params.plan,
        slot,
        task,
        build,
        executionIndex: dispatched.execution_index,
        runOrderActual: actualOrder,
        blockWindowViolated,
        poolConcurrencyAtStart: dispatched.quota_pool_concurrency_at_start,
        nowIso,
      });

      scheduler.releasePool(slot.planned_quota_pool_id);

      executions.push(execResult.record);
      if (execResult.outcome) {
        trialOutcomes.set(execResult.record.execution_id, execResult.outcome);
      }

      // Track consecutive rate limits per pool
      scheduler.recordRateLimit(slot.planned_quota_pool_id, execResult.record.failure_class === 'rate_limited');
      // Resume immediately in offline simulation after recording the cooldown signal
      scheduler.resumePool(slot.planned_quota_pool_id);

      if (execResult.auditAlert) {
        this.batchAuditAlerts.push(execResult.auditAlert);
        if (params.pauseOnBatchAudit) {
          scheduler.pauseAll(`Batch audit required (${execResult.auditAlert.reason})`);
          break;
        }
      }

      // Schedule replacement for infra_error or invalid_contaminated (shared cap <= 2)
      if (execResult.record.validity === 'infra_error' || execResult.record.validity === 'invalid_contaminated') {
        const scheduled = scheduler.scheduleReplacement(slot);
        if (!scheduled) {
          unresolvedSlots.push(slot.slot_id);
        }
      }
    }

    this.catalog.updateBatchStatus(params.plan.batch_id, scheduler.isPaused() ? 'paused' : 'complete');

    return {
      batch_id: params.plan.batch_id,
      executions,
      trial_outcomes: trialOutcomes,
      batch_audit_alerts: [...this.batchAuditAlerts],
      unresolved_slots: unresolvedSlots,
      paused_reason: scheduler.pauseReason(),
    };
  }

  private async executeOnce(params: {
    plan: BatchPlan;
    slot: SlotManifestEntry;
    task: TaskDefinition;
    build: ConfigBuildSpec;
    executionIndex: number;
    runOrderActual: number;
    blockWindowViolated: boolean;
    poolConcurrencyAtStart: number;
    nowIso: string;
  }): Promise<{
    record: ExecutionRecord;
    outcome: TrialExecutionOutcome | null;
    auditAlert: BatchAuditAlert | null;
  }> {
    const executionId = `exec_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const stateHistory: Array<{ state: ExecutionState; at: string }> = [];
    const transition = (state: ExecutionState, payload: Record<string, unknown> = {}) => {
      const at = new Date().toISOString();
      stateHistory.push({ state, at });
      this.catalog.appendControllerEvent({
        execution_id: executionId,
        slot_id: params.slot.slot_id,
        batch_id: params.plan.batch_id,
        event_type: state,
        payload,
        created_at: at,
      });
    };

    const profile = HARNESS_PROFILES[params.build.config.harness];
    transition('planned', { slot_id: params.slot.slot_id, execution_index: params.executionIndex });

    // Spec v1.1 §4.2 Ruling 1: pre-send verification retries prep without counting as a trial
    let startPrepFailures = 0;
    let probe = null as Awaited<ReturnType<TrialPodDriver['provisionAndProbe']>> | null;
    let preCheck = null as ReturnType<typeof verifyPreSendStart> | null;

    for (let prepAttempt = 1; prepAttempt <= MAX_PREP_RETRIES; prepAttempt++) {
      transition('provisioning', { prep_attempt: prepAttempt });
      const candidateProbe = await this.driver.provisionAndProbe({
        execution_id: executionId,
        task: params.task,
        harness: params.build.config.harness,
        sandbox_class: profile.sandbox_class,
        attempt_prep: prepAttempt,
      });

      if (candidateProbe.pod_provision_failed) {
        probe = candidateProbe;
        break;
      }

      transition('start_check', { prep_attempt: prepAttempt });
      const checkRes = verifyPreSendStart({
        workspace_path: candidateProbe.workspace_path,
        previously_used_paths: this.usedWorkspacePaths,
        head_commit: candidateProbe.head_commit,
        expected_snapshot_commit: params.task.base_repo.snapshot_commit,
        git_status_porcelain: candidateProbe.git_status_porcelain,
        expected_base_tree: params.task.base_repo.expected_base_tree,
        start_snapshot: candidateProbe.start_snapshot,
        cli_session_id_passed: false,
        agent_sessions_count: candidateProbe.agent_sessions_count,
        open_agent_state_fresh: candidateProbe.open_agent_state_fresh,
        home_whitelist_clean: candidateProbe.home_whitelist_clean,
        worktree_mode: 'shared',
      });

      if (checkRes.passed) {
        probe = candidateProbe;
        preCheck = checkRes;
        this.usedWorkspacePaths.add(candidateProbe.workspace_path);
        break;
      } else {
        startPrepFailures++;
        await this.driver.destroyPod(candidateProbe.pod_id);
        probe = candidateProbe;
        preCheck = checkRes;
      }
    }

    if (!probe) {
      throw new Error('Failed to provision pod');
    }

    const sandboxProbeRef = this.cas.putJson({
      expected: profile.sandbox_class,
      available: probe.sandbox_probe_available,
    }).ref;
    const settingsProbeRef = this.cas.putJson(probe.settings_probe).ref;
    const startEvidenceRef = this.cas.putJson({
      pre_check: preCheck,
      start_snapshot: probe.start_snapshot,
      start_prep_failures: startPrepFailures,
    }).ref;

    const anyBackgroundFeatureEnabled =
      probe.settings_probe.memory ||
      probe.settings_probe.suggestions ||
      probe.settings_probe.background_jobs ||
      probe.settings_probe.chat_titles ||
      probe.settings_probe.generative_ui ||
      probe.settings_probe.run_code ||
      probe.settings_probe.decision_model;

    // Pre-dispatch Class A eval-infra failures (pod provision / sandbox probe / settings probe)
    if (probe.pod_provision_failed || !probe.sandbox_probe_available || anyBackgroundFeatureEnabled || !preCheck?.passed) {
      const isInfra = probe.pod_provision_failed || !probe.sandbox_probe_available || anyBackgroundFeatureEnabled;
      transition(isInfra ? 'infra_failed' : 'contaminated');
      await this.driver.destroyPod(probe.pod_id);

      const record: ExecutionRecord = {
        execution_id: executionId,
        slot_id: params.slot.slot_id,
        batch_id: params.plan.batch_id,
        task_id: params.task.task_id,
        task_set: params.task.set,
        scenario: params.task.scenario,
        difficulty: params.task.difficulty,
        trial_index: params.slot.trial_index,
        execution_index: params.executionIndex,
        run_order: params.slot.run_order,
        run_order_actual: params.runOrderActual,
        profile: params.plan.track === 'T' ? 'bench-team-v1' : 'bench-v1',
        config_id: params.build.config_id,
        config_build_id: params.build.config_build_id,
        config: params.build.config,
        config_build: {
          harness_version: params.build.harness_version,
          bin_path: params.build.bin_path,
          bin_sha256: params.build.bin_sha256,
          model_resolved_id: params.build.model_resolved_id,
          model_is_alias: params.build.model_is_alias,
          model_family: params.build.model_family,
          relay_commit: params.build.relay_commit,
          bench_profile_version: params.build.bench_profile_version,
          account_class: params.build.account_class,
          sandbox_class: params.build.sandbox_class,
          effort_requested: params.build.effort_requested,
          billing_provider: params.build.billing_provider,
          billing_plan_id: params.build.billing_plan_id,
          quota_pool_id: params.build.quota_pool_id,
          pool_equivalence_id: params.build.pool_equivalence_id,
        },
        wave_id: params.slot.wave_id,
        inference_block_id: params.slot.inference_block_id,
        planned_quota_pool_id: params.slot.planned_quota_pool_id,
        start_check: {
          workspace_start: preCheck?.workspace_start ?? 'unknown',
          worktree_mode: 'shared',
          expected_base_tree: params.task.base_repo.expected_base_tree,
          start_snapshot: preCheck?.passed ? probe.start_snapshot : null,
          start_prep_failures: startPrepFailures,
          session_start: preCheck?.session_start ?? 'unknown',
          evidence_ref: startEvidenceRef,
        },
        relay_base_crosscheck: 'no_changes',
        relay_chain_check: 'not_applicable',
        final_snapshot: null,
        validity: isInfra ? 'infra_error' : 'invalid_contaminated',
        terminal_state: null,
        infra_reason: isInfra ? 'A_eval_infra' : null,
        failure_class: null,
        quota_pool_concurrency_at_start: params.poolConcurrencyAtStart,
        error_evidence_ref: settingsProbeRef,
        process: {
          model_turns: 0,
          tool_calls: { by_kind: {}, failed: 0 },
          approvals: { total: 0, human_required: 0, auto: 0, lead_reviewed: 0, outside_sandbox: 0, denied: 0, unclassified: 0 },
          approval_event_coverage: 'verified',
          approval_snapshots: [],
          clarifications: 0,
          autofix_attempts: 0,
          resume_retries: 0,
          infra_reruns: params.executionIndex > 1 ? 1 : 0,
          contaminated_reruns: 0,
        },
        timing: { wall_ms_external: 0, relay_duration_ms: null },
        usage_raw: [],
        harvested_usage_events: [],
        runner: {
          runner_version: RUNNER_VERSION,
          state: isInfra ? 'infra_failed' : 'contaminated',
          state_history: stateHistory,
          pod: {
            pod_id: probe.pod_id,
            runtime: params.plan.pod_spec.runtime,
            host_id: probe.host_id,
            cpu: params.plan.pod_spec.cpu,
            memory_gb: params.plan.pod_spec.memory_gb,
            created_at: probe.data_dir_created_at,
            destroyed_at: new Date().toISOString(),
            exit_reason: isInfra ? 'pre_dispatch_infra_check_failed' : 'pre_send_start_check_exhausted',
          },
          relay: { conversation_id: null, data_dir_created_at: probe.data_dir_created_at, server_restarts: 0 },
          clocks: { dispatch_at: null, first_output_at: null, end_signal_at: null, frozen_at: null },
          sandbox_probe: {
            expected: profile.sandbox_class,
            available: probe.sandbox_probe_available,
            evidence_ref: sandboxProbeRef,
          },
          settings_probe: { ...probe.settings_probe, evidence_ref: settingsProbeRef },
          foreign_model_calls: 0,
          model_resolved_raw: [],
          schedule_block: {
            segment: params.slot.repeat_block_segment,
            window_start: params.slot.segment_window_start,
            window_end: params.slot.segment_window_end,
            violated: params.blockWindowViolated,
          },
          network: {
            policy: params.task.capabilities.network,
            allow_hosts_ref: this.cas.putJson([]).ref,
            egress_log_ref: this.cas.putJson([]).ref,
            denied_attempts: 0,
          },
          home: { overlay_manifest_hash: this.cas.putJson(profile.home_login_whitelist).hash, harvest_ref: null },
          evidence: {
            events_ref: this.cas.putJson([]).ref,
            approvals_ref: this.cas.putJson([]).ref,
            gateway_ledger_ref: null,
            conversation_export_ref: this.cas.putJson({}).ref,
            cli_logs_ref: null,
            host_load_ref: this.cas.putJson({ cpu: 0.2 }).ref,
            workspace_frozen_tree: null,
            workspace_tar_ref: null,
            final_diff_ref: null,
          },
          controller_outage_overlap: false,
          cache_control_applied: { method: null, verified: false },
        },
      };

      this.catalog.appendControllerEvent({
        execution_id: executionId,
        slot_id: params.slot.slot_id,
        batch_id: params.plan.batch_id,
        event_type: 'finalized',
        payload: { validity: record.validity },
        created_at: new Date().toISOString(),
      });
      this.catalog.saveExecution(record);
      return { record, outcome: null, auditAlert: null };
    }

    // Write-ahead dispatch marker (start_snapshot is already verified and saved to CAS!)
    this.catalog.appendControllerEvent({
      execution_id: executionId,
      slot_id: params.slot.slot_id,
      batch_id: params.plan.batch_id,
      event_type: 'dispatched',
      payload: { start_snapshot: probe.start_snapshot },
      created_at: params.nowIso,
    });
    transition('running');

    const approvalSnapshots: ApprovalSnapshot[] = [];
    const seenApprovalIds = new Set<string>();

    const outcome = await this.driver.runTrial({
      execution_id: executionId,
      probe,
      task: params.task,
      harness: params.build.config.harness,
      model_id: params.build.config.model_id,
      model_resolved_id: params.build.model_resolved_id,
      billing_provider: params.build.billing_provider,
      billing_plan_id: params.build.billing_plan_id,
      quota_pool_id: params.build.quota_pool_id,
      config_id: params.build.config_id,
      config_build_id: params.build.config_build_id,
      effort_effective: params.build.config.effort_effective,
      onApproval: async (evt) => {
        const decision = evaluateApprovalPolicy(evt);
        if (!seenApprovalIds.has(evt.event_id)) {
          seenApprovalIds.add(evt.event_id);
          approvalSnapshots.push(decision.snapshot);
        }
        return decision.api_body;
      },
      onClarification: async (questionIndex) => {
        if (questionIndex === 1) {
          transition('awaiting_clarification', { question_index: 1 });
          const lang = params.task.languages.includes('zh-TW') ? 'zh-TW' : 'en';
          transition('running', { clarification_replied: true });
          return { action: 'reply', text: CLARIFICATION_AUTOREPLY_V1[lang] };
        }
        return { action: 'stop' };
      },
    });

    const endedIso = new Date(Date.parse(params.nowIso) + outcome.wall_ms_external).toISOString();
    transition('ending', { terminal_state: outcome.terminal_state });
    transition('frozen', { final_snapshot: outcome.final_snapshot });
    transition('collected');

    // Post-send MessageChanges crosscheck (Spec v1.1 §4.2 Note 4)
    const postCheck = evaluatePostSendCrosscheck({
      start_snapshot: probe.start_snapshot,
      expected_snapshot_commit: params.task.base_repo.snapshot_commit,
      message_changes: outcome.message_changes,
    });

    let auditAlert: BatchAuditAlert | null = null;
    if (postCheck.requires_batch_audit) {
      auditAlert = {
        host_id: probe.host_id,
        wave_id: params.slot.wave_id,
        trigger_execution_id: executionId,
        reason: postCheck.audit_reason ?? 'Post-send MessageChanges crosscheck failed',
        created_at: endedIso,
      };
    }

    // Record sample for B(b) cross-pool 5xx window before classification
    const errorEvidenceRef = outcome.error_text
      ? this.cas.putJson({
          http_status: outcome.http_status,
          error_text: outcome.error_text,
          error_headers: outcome.error_headers ?? {},
        }).ref
      : null;

    const prelimRateLimited = outcome.http_status === 429 && /rate[\s_-]*limit|quota|plan[\s_-]*limit/i.test(outcome.error_text ?? '');
    this.windowSamples.push({
      execution_id: executionId,
      billing_provider: params.build.billing_provider,
      quota_pool_id: params.build.quota_pool_id,
      dispatched_at: params.nowIso,
      received_any_model_output: outcome.received_any_model_output,
      http_status: outcome.http_status,
      is_rate_limited: prelimRateLimited,
    });

    const classification = classifyExecutionError(
      {
        execution_id: executionId,
        billing_provider: params.build.billing_provider,
        quota_pool_id: params.build.quota_pool_id,
        dispatched_at: params.nowIso,
        ended_at: endedIso,
        received_any_model_output: outcome.received_any_model_output,
        http_status: outcome.http_status,
        error_text: outcome.error_text,
        error_headers: outcome.error_headers,
        pod_provision_failed: false,
        sandbox_probe_failed: !probe.sandbox_probe_available,
        settings_probe_failed: anyBackgroundFeatureEnabled,
        relay_crashed_or_restarted: outcome.relay_crashed_or_restarted,
        egress_or_gateway_failed: outcome.egress_or_gateway_failed,
        host_oom_or_resource_exhausted: outcome.host_oom_or_resource_exhausted,
        controller_outage_overlap: outcome.controller_outage_overlap,
        foreign_model_calls: outcome.foreign_model_calls,
        had_error:
          outcome.terminal_state === 'agent_error' ||
          outcome.terminal_state === null ||
          outcome.relay_crashed_or_restarted ||
          outcome.controller_outage_overlap ||
          outcome.foreign_model_calls > 0,
      },
      this.incidents,
      this.windowSamples,
    );

    transition('classified', {
      validity: classification.validity,
      infra_reason: classification.infra_reason,
      failure_class: classification.failure_class,
    });

    await this.driver.destroyPod(probe.pod_id);

    const approvalSummary = summarizeApprovals(approvalSnapshots, outcome.approval_event_coverage);
    const eventsRef = this.cas.putJson({ conversation_id: outcome.conversation_id, turns: outcome.model_turns }).ref;
    const approvalsRef = this.cas.putJson(approvalSnapshots).ref;
    const gatewayLedgerRef = outcome.harvested_usage_events.length > 0 ? this.cas.putJson(outcome.harvested_usage_events).ref : null;
    const finalDiffRef = this.cas.putText(outcome.final_diff_text).ref;

    const finalState: ExecutionState = classification.validity === 'valid' ? 'done' : 'replaced';
    transition(finalState);

    const record: ExecutionRecord = {
      execution_id: executionId,
      slot_id: params.slot.slot_id,
      batch_id: params.plan.batch_id,
      task_id: params.task.task_id,
      task_set: params.task.set,
      scenario: params.task.scenario,
      difficulty: params.task.difficulty,
      trial_index: params.slot.trial_index,
      execution_index: params.executionIndex,
      run_order: params.slot.run_order,
      run_order_actual: params.runOrderActual,
      profile: params.plan.track === 'T' ? 'bench-team-v1' : 'bench-v1',
      config_id: params.build.config_id,
      config_build_id: params.build.config_build_id,
      config: params.build.config,
      config_build: {
        harness_version: params.build.harness_version,
        bin_path: params.build.bin_path,
        bin_sha256: params.build.bin_sha256,
        model_resolved_id: params.build.model_resolved_id,
        model_is_alias: params.build.model_is_alias,
        model_family: params.build.model_family,
        relay_commit: params.build.relay_commit,
        bench_profile_version: params.build.bench_profile_version,
        account_class: params.build.account_class,
        sandbox_class: params.build.sandbox_class,
        effort_requested: params.build.effort_requested,
        billing_provider: params.build.billing_provider,
        billing_plan_id: params.build.billing_plan_id,
        quota_pool_id: params.build.quota_pool_id,
        pool_equivalence_id: params.build.pool_equivalence_id,
      },
      wave_id: params.slot.wave_id,
      inference_block_id: params.slot.inference_block_id,
      planned_quota_pool_id: params.slot.planned_quota_pool_id,
      start_check: {
        workspace_start: 'fresh_snapshot',
        worktree_mode: 'shared',
        expected_base_tree: params.task.base_repo.expected_base_tree,
        start_snapshot: probe.start_snapshot,
        start_prep_failures: startPrepFailures,
        session_start: 'new',
        evidence_ref: startEvidenceRef,
      },
      relay_base_crosscheck: postCheck.relay_base_crosscheck,
      relay_chain_check: postCheck.relay_chain_check,
      final_snapshot: outcome.final_snapshot,
      validity: classification.validity,
      terminal_state: classification.validity === 'valid' ? outcome.terminal_state : null,
      infra_reason: classification.infra_reason,
      failure_class: classification.failure_class,
      quota_pool_concurrency_at_start: params.poolConcurrencyAtStart,
      error_evidence_ref: errorEvidenceRef,
      process: {
        model_turns: outcome.model_turns,
        tool_calls: outcome.tool_calls,
        approvals: {
          total: approvalSummary.total,
          human_required: approvalSummary.human_required,
          auto: approvalSummary.auto,
          lead_reviewed: approvalSummary.lead_reviewed,
          outside_sandbox: approvalSummary.outside_sandbox,
          denied: approvalSummary.denied,
          unclassified: approvalSummary.unclassified,
        },
        approval_event_coverage: outcome.approval_event_coverage,
        approval_snapshots: approvalSnapshots,
        clarifications: outcome.clarifications_asked,
        autofix_attempts: outcome.autofix_attempts,
        resume_retries: outcome.resume_retries,
        infra_reruns: params.executionIndex > 1 ? 1 : 0,
        contaminated_reruns: 0,
      },
      timing: {
        wall_ms_external: outcome.wall_ms_external,
        relay_duration_ms: outcome.relay_duration_ms,
      },
      usage_raw: outcome.usage_raw,
      harvested_usage_events: outcome.harvested_usage_events,
      runner: {
        runner_version: RUNNER_VERSION,
        state: finalState,
        state_history: stateHistory,
        pod: {
          pod_id: probe.pod_id,
          runtime: params.plan.pod_spec.runtime,
          host_id: probe.host_id,
          cpu: params.plan.pod_spec.cpu,
          memory_gb: params.plan.pod_spec.memory_gb,
          created_at: probe.data_dir_created_at,
          destroyed_at: new Date().toISOString(),
          exit_reason: outcome.terminal_state,
        },
        relay: {
          conversation_id: outcome.conversation_id,
          data_dir_created_at: probe.data_dir_created_at,
          server_restarts: outcome.relay_crashed_or_restarted ? 1 : 0,
        },
        clocks: {
          dispatch_at: params.nowIso,
          first_output_at: outcome.received_any_model_output ? params.nowIso : null,
          end_signal_at: endedIso,
          frozen_at: endedIso,
        },
        sandbox_probe: {
          expected: profile.sandbox_class,
          available: probe.sandbox_probe_available,
          evidence_ref: sandboxProbeRef,
        },
        settings_probe: { ...probe.settings_probe, evidence_ref: settingsProbeRef },
        foreign_model_calls: outcome.foreign_model_calls,
        model_resolved_raw: outcome.model_resolved_raw,
        schedule_block: {
          segment: params.slot.repeat_block_segment,
          window_start: params.slot.segment_window_start,
          window_end: params.slot.segment_window_end,
          violated: params.blockWindowViolated,
        },
        network: {
          policy: params.task.capabilities.network,
          allow_hosts_ref: this.cas.putJson([]).ref,
          egress_log_ref: this.cas.putJson(outcome.egress_hosts_contacted).ref,
          denied_attempts: outcome.egress_denied_attempts,
        },
        home: {
          overlay_manifest_hash: this.cas.putJson(profile.home_login_whitelist).hash,
          harvest_ref: null,
        },
        evidence: {
          events_ref: eventsRef,
          approvals_ref: approvalsRef,
          gateway_ledger_ref: gatewayLedgerRef,
          conversation_export_ref: this.cas.putJson({ conversation_id: outcome.conversation_id }).ref,
          cli_logs_ref: null,
          host_load_ref: this.cas.putJson({ load1m: 0.4 }).ref,
          workspace_frozen_tree: outcome.final_snapshot?.tree ?? null,
          workspace_tar_ref: outcome.final_snapshot ? this.cas.putText(`tar:${outcome.final_snapshot.tree}`).ref : null,
          final_diff_ref: finalDiffRef,
        },
        controller_outage_overlap: outcome.controller_outage_overlap,
        cache_control_applied: { method: null, verified: false },
        ...(auditAlert ? { batch_audit_flagged: true } : {}),
      },
    };

    this.catalog.appendControllerEvent({
      execution_id: executionId,
      slot_id: params.slot.slot_id,
      batch_id: params.plan.batch_id,
      event_type: 'finalized',
      payload: { validity: record.validity, terminal_state: record.terminal_state },
      created_at: new Date().toISOString(),
    });
    this.catalog.saveExecution(record);

    return { record, outcome, auditAlert };
  }
}
