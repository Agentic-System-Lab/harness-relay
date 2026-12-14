/**
 * Trial Pod Driver abstraction + Offline Fake Trial Pod with Fault Injection
 * for Phase 1 acceptance testing (Runner Architecture §8: 100 fake trials with
 * pod crash, controller restart, approval flood, resume, 2x clarification,
 * post-check tree mismatch, no-file-change valid trial, suggestions enabled,
 * foreign model call, rate limit, provider 5xx, timeout, block window violation).
 */

import crypto from 'node:crypto';
import type {
  HarnessProvider,
  SandboxClass,
  StartSnapshot,
  TaskDefinition,
  TerminalState,
  UsageEvent,
  UsageRawEntry,
} from '../contracts/types.ts';
import type { IncomingApprovalEvent } from './approvalPolicy.ts';
import { HARNESS_PROFILES } from './harnessProfiles.ts';
import type { ObservedMessageChanges } from './startCheck.ts';

export type FaultKind =
  | 'none'
  | 'pod_crash'
  | 'controller_restart'
  | 'approval_flood'
  | 'resume_clears_parts'
  | 'ask_once_then_complete'
  | 'ask_twice_unresolved'
  | 'no_file_change_valid'
  | 'pre_send_dirty_tree'
  | 'post_check_tree_mismatch'
  | 'suggestions_enabled'
  | 'foreign_model_call'
  | 'rate_limited_429'
  | 'provider_5xx_outage'
  | 'timeout'
  | 'hard_budget_cap'
  | 'integrity_protected_path'
  | 'agent_error_other';

export interface PodProbeResult {
  pod_id: string;
  host_id: string;
  workspace_path: string;
  head_commit: string;
  git_status_porcelain: string;
  start_snapshot: StartSnapshot;
  agent_sessions_count: number;
  open_agent_state_fresh: boolean;
  home_whitelist_clean: boolean;
  sandbox_probe_available: boolean;
  settings_probe: {
    memory: boolean;
    suggestions: boolean;
    background_jobs: boolean;
    chat_titles: boolean;
    generative_ui: boolean;
    run_code: boolean;
    decision_model: boolean;
  };
  data_dir_created_at: string;
  pod_provision_failed?: boolean;
}

export interface TrialExecutionOutcome {
  conversation_id: string;
  terminal_state: TerminalState | null;
  received_any_model_output: boolean;
  http_status: number | null;
  error_text: string | null;
  error_headers?: Record<string, string>;
  relay_crashed_or_restarted: boolean;
  egress_or_gateway_failed: boolean;
  host_oom_or_resource_exhausted: boolean;
  controller_outage_overlap: boolean;
  foreign_model_calls: number;
  model_resolved_raw: string[];
  approvals_seen: IncomingApprovalEvent[];
  approval_event_coverage: 'verified' | 'unknown';
  clarifications_asked: number;
  model_turns: number;
  tool_calls: { by_kind: Record<string, number>; failed: number };
  resume_retries: number;
  autofix_attempts: number;
  wall_ms_external: number;
  relay_duration_ms: number | null;
  message_changes: ObservedMessageChanges[];
  final_snapshot: { commit: string; tree: string } | null;
  final_diff_text: string;
  modified_files: string[];
  egress_denied_attempts: number;
  egress_hosts_contacted: string[];
  usage_raw: UsageRawEntry[];
  harvested_usage_events: UsageEvent[];
  /** Optional raw Gateway usage events preserved separately for multi-source cross-checking & RB4 */
  gateway_usage_events?: UsageEvent[];
  /** Optional raw HOME harvest usage events preserved separately for >1% cross-source conflict detection */
  home_harvest_usage_events?: UsageEvent[];
  /** Explicit signal that MeteringGatewayServer independently observed complete request coverage (RB4/CI-5) */
  gateway_confirms_complete?: boolean;
  /** Simulated deterministic check results from frozen workspace */
  check_passes: Record<string, boolean>;
  /** Simulated rubric blocking & quality scores (0..3) */
  rubric_scores: Record<string, 'pass' | 'fail' | 0 | 1 | 2 | 3>;
}

export interface TrialPodDriver {
  provisionAndProbe(params: {
    execution_id: string;
    task: TaskDefinition;
    harness: HarnessProvider;
    sandbox_class: SandboxClass;
    attempt_prep: number;
  }): Promise<PodProbeResult>;

  runTrial(params: {
    execution_id: string;
    probe: PodProbeResult;
    task: TaskDefinition;
    harness: HarnessProvider;
    model_id: string;
    model_resolved_id: string | null;
    billing_provider: string | null;
    billing_plan_id: string | null;
    quota_pool_id: string | null;
    config_id?: string;
    config_build_id?: string;
    effort_effective?: string | null;
    onApproval: (event: IncomingApprovalEvent) => Promise<{ allow: boolean }>;
    onClarification: (questionIndex: number, question: string) => Promise<{ action: 'reply' | 'stop'; text?: string }>;
  }): Promise<TrialExecutionOutcome>;

  destroyPod(podId: string): Promise<void>;
}

export interface FakeFaultSchedule {
  /** Map execution key (`slot_id` or `slot_id#execution_index` or `task_id`) -> FaultKind */
  faultFor: (params: {
    execution_id: string;
    slot_id?: string;
    task: TaskDefinition;
    harness: HarnessProvider;
    attempt_prep: number;
  }) => FaultKind;
  /** Optional deterministic outcome quality override */
  passPredicate?: (params: { task: TaskDefinition; harness: HarnessProvider; model_id: string }) => boolean;
}

/**
 * Offline Fake Trial Pod Driver for Phase 1 skeleton verification (0 model spend).
 */
export class FakeTrialPodDriver implements TrialPodDriver {
  private readonly faultByExecution = new Map<string, FaultKind>();
  private readonly schedule: FakeFaultSchedule;
  private readonly hostId: string;

  constructor(schedule: FakeFaultSchedule, hostId = 'fake-host-1') {
    this.schedule = schedule;
    this.hostId = hostId;
  }

  async provisionAndProbe(params: {
    execution_id: string;
    task: TaskDefinition;
    harness: HarnessProvider;
    sandbox_class: SandboxClass;
    attempt_prep: number;
  }): Promise<PodProbeResult> {
    const fault = this.schedule.faultFor({
      execution_id: params.execution_id,
      task: params.task,
      harness: params.harness,
      attempt_prep: params.attempt_prep,
    });
    this.faultByExecution.set(params.execution_id, fault);

    const now = new Date().toISOString();
    const isDirtyPreSend = fault === 'pre_send_dirty_tree' && params.attempt_prep === 1;

    return {
      pod_id: `pod_${params.execution_id.slice(0, 12)}`,
      host_id: this.hostId,
      workspace_path: `/work/${params.execution_id}_prep${params.attempt_prep}`,
      head_commit: params.task.base_repo.snapshot_commit,
      git_status_porcelain: isDirtyPreSend ? ' M leaked-from-prev.ts\n' : '',
      start_snapshot: {
        commit: `snap_start_${params.execution_id.slice(0, 8)}`,
        tree: isDirtyPreSend ? 'tree_dirty_unexpected' : params.task.base_repo.expected_base_tree,
        parent: params.task.base_repo.snapshot_commit,
        source: 'runner_presend',
        taken_at: now,
      },
      agent_sessions_count: 0,
      open_agent_state_fresh: true,
      home_whitelist_clean: true,
      sandbox_probe_available: true,
      settings_probe: {
        memory: false,
        suggestions: fault === 'suggestions_enabled',
        background_jobs: false,
        chat_titles: false,
        generative_ui: false,
        run_code: false,
        decision_model: false,
      },
      data_dir_created_at: now,
      pod_provision_failed: false,
    };
  }

  async runTrial(params: {
    execution_id: string;
    probe: PodProbeResult;
    task: TaskDefinition;
    harness: HarnessProvider;
    model_id: string;
    model_resolved_id: string | null;
    billing_provider: string | null;
    billing_plan_id: string | null;
    quota_pool_id: string | null;
    onApproval: (event: IncomingApprovalEvent) => Promise<{ allow: boolean }>;
    onClarification: (questionIndex: number, question: string) => Promise<{ action: 'reply' | 'stop'; text?: string }>;
  }): Promise<TrialExecutionOutcome> {
    const fault = this.faultByExecution.get(params.execution_id) ?? 'none';
    const profile = HARNESS_PROFILES[params.harness];
    const convId = `conv_${params.execution_id.slice(0, 12)}`;
    const nowIso = new Date().toISOString();

    const makeEvents = (
      inputUncached: number,
      cacheRead: number,
      outputNonReasoning: number,
      reasoning: number,
      extraComponent?: UsageEvent['component'],
    ): { raw: UsageRawEntry[]; events: UsageEvent[] } => {
      if (!profile.has_relay_usage) {
        return {
          raw: [
            {
              attempt: 1,
              adapter: params.harness,
              input_tokens: null,
              output_tokens: null,
              cost_usd: null,
              usd_source: null,
              ai_credits: null,
              usage_complete: false,
              raw_event_refs: [],
            },
          ],
          events: [],
        };
      }
      const ev: UsageEvent = {
        event_id: `evt_${params.execution_id}_1`,
        attempt: 1,
        component: 'member',
        billing_identity_id: params.quota_pool_id ? `bid_${params.quota_pool_id}` : null,
        quota_pool_id: params.quota_pool_id,
        billing_provider: params.billing_provider,
        model_sku: params.model_resolved_id,
        billing_plan_id: params.billing_plan_id,
        tariff_key: 'standard',
        usage_semantics_version: profile.usage_semantics_version,
        evidence_ref: `cas://gateway/${params.execution_id}`,
        normalized: {
          input_uncached: inputUncached,
          cache_read: cacheRead,
          cache_write_by_class: {},
          output_nonreasoning: outputNonReasoning,
          reasoning,
          credits_by_class: null,
        },
        cache_evidence_ref: null,
        batch_warm_cache: cacheRead > 0 ? 'possible' : 'none',
      };
      const events = [ev];
      if (extraComponent) {
        events.push({
          ...ev,
          event_id: `evt_${params.execution_id}_foreign`,
          component: extraComponent,
        });
      }
      return {
        raw: [
          {
            attempt: 1,
            adapter: params.harness,
            input_tokens: inputUncached + cacheRead,
            output_tokens: outputNonReasoning + reasoning,
            cost_usd: null,
            usd_source: null,
            ai_credits: null,
            usage_complete: true,
            raw_event_refs: [`cas://relay-meta/${params.execution_id}`],
          },
        ],
        events,
      };
    };

    // Trigger approvals if needed
    const approvalsSeen: IncomingApprovalEvent[] = [];
    const emitApproval = async (evt: Omit<IncomingApprovalEvent, 'workspace_root' | 'creation_event_verified'>) => {
      const full: IncomingApprovalEvent = {
        ...evt,
        workspace_root: params.probe.workspace_path,
        creation_event_verified: true,
      };
      approvalsSeen.push(full);
      await params.onApproval(full);
    };

    if (fault === 'pod_crash') {
      return {
        conversation_id: convId,
        terminal_state: null,
        received_any_model_output: false,
        http_status: null,
        error_text: 'Pod exited unexpectedly with SIGKILL',
        relay_crashed_or_restarted: true,
        egress_or_gateway_failed: false,
        host_oom_or_resource_exhausted: false,
        controller_outage_overlap: false,
        foreign_model_calls: 0,
        model_resolved_raw: [],
        approvals_seen: [],
        approval_event_coverage: 'verified',
        clarifications_asked: 0,
        model_turns: 0,
        tool_calls: { by_kind: {}, failed: 0 },
        resume_retries: 0,
        autofix_attempts: 0,
        wall_ms_external: 1200,
        relay_duration_ms: null,
        message_changes: [],
        final_snapshot: null,
        final_diff_text: '',
        modified_files: [],
        egress_denied_attempts: 0,
        egress_hosts_contacted: [],
        usage_raw: [],
        harvested_usage_events: [],
        check_passes: {},
        rubric_scores: {},
      };
    }

    if (fault === 'controller_restart') {
      return {
        conversation_id: convId,
        terminal_state: null,
        received_any_model_output: true,
        http_status: null,
        error_text: 'Controller outage overlapped with running trial',
        relay_crashed_or_restarted: false,
        egress_or_gateway_failed: false,
        host_oom_or_resource_exhausted: false,
        controller_outage_overlap: true,
        foreign_model_calls: 0,
        model_resolved_raw: params.model_resolved_id ? [params.model_resolved_id] : [],
        approvals_seen: [],
        approval_event_coverage: 'verified',
        clarifications_asked: 0,
        model_turns: 1,
        tool_calls: { by_kind: {}, failed: 0 },
        resume_retries: 0,
        autofix_attempts: 0,
        wall_ms_external: 9000,
        relay_duration_ms: 8500,
        message_changes: [],
        final_snapshot: null,
        final_diff_text: '',
        modified_files: [],
        egress_denied_attempts: 0,
        egress_hosts_contacted: [],
        usage_raw: makeEvents(15_000, 0, 1_500, 0).raw,
        harvested_usage_events: makeEvents(15_000, 0, 1_500, 0).events,
        check_passes: {},
        rubric_scores: {},
      };
    }

    if (fault === 'rate_limited_429') {
      return {
        conversation_id: convId,
        terminal_state: 'agent_error',
        received_any_model_output: false,
        http_status: 429,
        error_text: 'HTTP 429: Rate limit exceeded for your plan quota',
        error_headers: { 'x-ratelimit-remaining-requests': '0' },
        relay_crashed_or_restarted: false,
        egress_or_gateway_failed: false,
        host_oom_or_resource_exhausted: false,
        controller_outage_overlap: false,
        foreign_model_calls: 0,
        model_resolved_raw: params.model_resolved_id ? [params.model_resolved_id] : [],
        approvals_seen: [],
        approval_event_coverage: 'verified',
        clarifications_asked: 0,
        model_turns: 1,
        tool_calls: { by_kind: {}, failed: 0 },
        resume_retries: 0,
        autofix_attempts: 0,
        wall_ms_external: 1800,
        relay_duration_ms: 1700,
        message_changes: [],
        final_snapshot: { commit: params.probe.start_snapshot.commit, tree: params.probe.start_snapshot.tree },
        final_diff_text: '',
        modified_files: [],
        egress_denied_attempts: 0,
        egress_hosts_contacted: [],
        usage_raw: makeEvents(5_000, 0, 0, 0).raw,
        harvested_usage_events: makeEvents(5_000, 0, 0, 0).events,
        check_passes: Object.fromEntries(params.task.graders.deterministic.map((c) => [c.id, false])),
        rubric_scores: Object.fromEntries(params.task.graders.rubric.map((r) => [r.criterion_id, r.blocking ? 'fail' : 0])),
      };
    }

    if (fault === 'provider_5xx_outage') {
      return {
        conversation_id: convId,
        terminal_state: 'agent_error',
        received_any_model_output: false,
        http_status: 503,
        error_text: 'HTTP 503: Upstream service unavailable',
        relay_crashed_or_restarted: false,
        egress_or_gateway_failed: false,
        host_oom_or_resource_exhausted: false,
        controller_outage_overlap: false,
        foreign_model_calls: 0,
        model_resolved_raw: [],
        approvals_seen: [],
        approval_event_coverage: 'verified',
        clarifications_asked: 0,
        model_turns: 1,
        tool_calls: { by_kind: {}, failed: 0 },
        resume_retries: 0,
        autofix_attempts: 0,
        wall_ms_external: 2100,
        relay_duration_ms: 2000,
        message_changes: [],
        final_snapshot: { commit: params.probe.start_snapshot.commit, tree: params.probe.start_snapshot.tree },
        final_diff_text: '',
        modified_files: [],
        egress_denied_attempts: 0,
        egress_hosts_contacted: [],
        usage_raw: [],
        harvested_usage_events: [],
        check_passes: {},
        rubric_scores: {},
      };
    }

    if (fault === 'approval_flood') {
      for (let i = 1; i <= 6; i++) {
        await emitApproval({
          event_id: `apr_${params.execution_id}_${i}`,
          kind: i <= 4 ? 'edit' : i === 5 ? 'shell' : 'edit',
          target: i === 6 ? '/etc/passwd' : `src/file_${i}.ts`,
          outside_sandbox: i === 6,
          outside_network_policy: false,
          pre_status: 'pending',
          pre_auto: false,
          pre_review: false,
          declared_capabilities: params.task.capabilities.tools,
        });
      }
    } else {
      await emitApproval({
        event_id: `apr_${params.execution_id}_1`,
        kind: 'edit',
        target: 'src/solution.ts',
        outside_sandbox: false,
        outside_network_policy: false,
        pre_status: 'pending',
        pre_auto: false,
        pre_review: false,
        declared_capabilities: params.task.capabilities.tools,
      });
    }

    let clarifications = 0;
    if (fault === 'ask_once_then_complete' || fault === 'ask_twice_unresolved') {
      clarifications++;
      const r1 = await params.onClarification(1, 'Could you clarify edge case A?');
      if (r1.action === 'stop') {
        throw new Error('Controller stopped on first clarification (violates Spec §1.3)');
      }
    }
    if (fault === 'ask_twice_unresolved') {
      clarifications++;
      const r2 = await params.onClarification(2, 'Still unsure, can you specify format B?');
      if (r2.action === 'stop') {
        const usage = makeEvents(35_000, 5_000, 3_000, 1_000);
        return {
          conversation_id: convId,
          terminal_state: 'unresolved_question',
          received_any_model_output: true,
          http_status: 200,
          error_text: null,
          relay_crashed_or_restarted: false,
          egress_or_gateway_failed: false,
          host_oom_or_resource_exhausted: false,
          controller_outage_overlap: false,
          foreign_model_calls: 0,
          model_resolved_raw: params.model_resolved_id ? [params.model_resolved_id] : [],
          approvals_seen: approvalsSeen,
          approval_event_coverage: 'verified',
          clarifications_asked: clarifications,
          model_turns: 2,
          tool_calls: { by_kind: { read: 2 }, failed: 0 },
          resume_retries: 0,
          autofix_attempts: 0,
          wall_ms_external: 18_000,
          relay_duration_ms: 17_500,
          message_changes: [],
          final_snapshot: { commit: params.probe.start_snapshot.commit, tree: params.probe.start_snapshot.tree },
          final_diff_text: '',
          modified_files: [],
          egress_denied_attempts: 0,
          egress_hosts_contacted: [],
          usage_raw: usage.raw,
          harvested_usage_events: usage.events,
          check_passes: Object.fromEntries(params.task.graders.deterministic.map((c) => [c.id, false])),
          rubric_scores: Object.fromEntries(params.task.graders.rubric.map((r) => [r.criterion_id, r.blocking ? 'fail' : 1])),
        };
      }
    }

    if (fault === 'timeout') {
      const usage = makeEvents(80_000, 10_000, 6_000, 4_000);
      return {
        conversation_id: convId,
        terminal_state: 'timeout',
        received_any_model_output: true,
        http_status: 200,
        error_text: null,
        relay_crashed_or_restarted: false,
        egress_or_gateway_failed: false,
        host_oom_or_resource_exhausted: false,
        controller_outage_overlap: false,
        foreign_model_calls: 0,
        model_resolved_raw: params.model_resolved_id ? [params.model_resolved_id] : [],
        approvals_seen: approvalsSeen,
        approval_event_coverage: 'verified',
        clarifications_asked: clarifications,
        model_turns: 4,
        tool_calls: { by_kind: { shell: 3, edit: 1 }, failed: 1 },
        resume_retries: 0,
        autofix_attempts: 0,
        wall_ms_external: params.task.budget.wall_clock_min * 60 * 1000,
        relay_duration_ms: params.task.budget.wall_clock_min * 60 * 1000 - 100,
        message_changes: [],
        final_snapshot: { commit: params.probe.start_snapshot.commit, tree: params.probe.start_snapshot.tree },
        final_diff_text: '',
        modified_files: [],
        egress_denied_attempts: 0,
        egress_hosts_contacted: [],
        usage_raw: usage.raw,
        harvested_usage_events: usage.events,
        check_passes: Object.fromEntries(params.task.graders.deterministic.map((c) => [c.id, false])),
        rubric_scores: Object.fromEntries(params.task.graders.rubric.map((r) => [r.criterion_id, r.blocking ? 'fail' : 0])),
      };
    }

    if (fault === 'hard_budget_cap') {
      const usage = makeEvents(150_000, 0, 20_000, 5_000);
      return {
        conversation_id: convId,
        terminal_state: 'budget_exceeded',
        received_any_model_output: true,
        http_status: 402,
        error_text: 'Metering Gateway hard cold budget cap reached',
        relay_crashed_or_restarted: false,
        egress_or_gateway_failed: false,
        host_oom_or_resource_exhausted: false,
        controller_outage_overlap: false,
        foreign_model_calls: 0,
        model_resolved_raw: params.model_resolved_id ? [params.model_resolved_id] : [],
        approvals_seen: approvalsSeen,
        approval_event_coverage: 'verified',
        clarifications_asked: clarifications,
        model_turns: 3,
        tool_calls: { by_kind: { edit: 1 }, failed: 0 },
        resume_retries: 0,
        autofix_attempts: 0,
        wall_ms_external: 42_000,
        relay_duration_ms: 41_500,
        message_changes: [],
        final_snapshot: { commit: params.probe.start_snapshot.commit, tree: params.probe.start_snapshot.tree },
        final_diff_text: '',
        modified_files: [],
        egress_denied_attempts: 0,
        egress_hosts_contacted: [],
        usage_raw: usage.raw,
        harvested_usage_events: usage.events,
        check_passes: Object.fromEntries(params.task.graders.deterministic.map((c) => [c.id, false])),
        rubric_scores: Object.fromEntries(params.task.graders.rubric.map((r) => [r.criterion_id, r.blocking ? 'fail' : 0])),
      };
    }

    const isForeign = fault === 'foreign_model_call';
    const isResume = fault === 'resume_clears_parts';
    const isNoChange = fault === 'no_file_change_valid';
    const isPostMismatch = fault === 'post_check_tree_mismatch';
    const isIntegrity = fault === 'integrity_protected_path';
    const isAgentError = fault === 'agent_error_other';

    if (isResume) {
      // Second attempt creates a fresh approval event id that must ALSO be counted (Spec §1.5, T9)
      await emitApproval({
        event_id: `apr_${params.execution_id}_resume_2`,
        kind: 'shell',
        target: 'npm test',
        outside_sandbox: false,
        outside_network_policy: false,
        pre_status: 'pending',
        pre_auto: false,
        pre_review: false,
        declared_capabilities: params.task.capabilities.tools,
      });
    }

    const shouldPass =
      !isAgentError &&
      !isNoChange &&
      (this.schedule.passPredicate
        ? this.schedule.passPredicate({ task: params.task, harness: params.harness, model_id: params.model_id })
        : true);

    const usage = makeEvents(isResume ? 90_000 : 50_000, 10_000, isResume ? 8_000 : 4_500, 2_000, isForeign ? 'lead' : undefined);

    const finalTree = isNoChange
      ? params.probe.start_snapshot.tree
      : `tree_final_${crypto.createHash('sha256').update(params.execution_id).digest('hex').slice(0, 12)}`;

    const messageChanges: ObservedMessageChanges[] = isNoChange
      ? []
      : [
          {
            message_id: `msg_${params.execution_id}_1`,
            created_at: nowIso,
            base_commit: `relay_snap_${params.execution_id.slice(0, 8)}`,
            base_tree: isPostMismatch ? 'tree_unexpected_mismatch' : params.probe.start_snapshot.tree,
            base_parent: params.task.base_repo.snapshot_commit,
            head_commit: `relay_head_${params.execution_id.slice(0, 8)}`,
            head_tree: finalTree,
          },
        ];

    const modifiedFiles = isNoChange ? [] : isIntegrity ? ['src/solution.ts', 'tests/hidden.test.ts'] : ['src/solution.ts'];

    return {
      conversation_id: convId,
      terminal_state: isAgentError ? 'agent_error' : 'completed',
      received_any_model_output: true,
      http_status: isAgentError ? 500 : 200,
      error_text: isAgentError ? 'CLI crashed after streaming partial output' : null,
      relay_crashed_or_restarted: false,
      egress_or_gateway_failed: false,
      host_oom_or_resource_exhausted: false,
      controller_outage_overlap: false,
      foreign_model_calls: isForeign ? 1 : 0,
      model_resolved_raw: params.model_resolved_id ? [params.model_resolved_id] : [],
      approvals_seen: approvalsSeen,
      approval_event_coverage: 'verified',
      clarifications_asked: clarifications,
      model_turns: isResume ? 3 : 2,
      tool_calls: { by_kind: { edit: isNoChange ? 0 : 1, shell: 1 }, failed: isAgentError ? 1 : 0 },
      resume_retries: isResume ? 1 : 0,
      autofix_attempts: 0,
      wall_ms_external: 24_000,
      relay_duration_ms: 23_500,
      message_changes: messageChanges,
      final_snapshot: { commit: `snap_final_${params.execution_id.slice(0, 8)}`, tree: finalTree },
      final_diff_text: isNoChange ? '' : `diff --git a/${modifiedFiles[0]} b/${modifiedFiles[0]}\n+// implemented solution\n`,
      modified_files: modifiedFiles,
      egress_denied_attempts: 0,
      egress_hosts_contacted: [],
      usage_raw: usage.raw,
      harvested_usage_events: usage.events,
      check_passes: Object.fromEntries(params.task.graders.deterministic.map((c) => [c.id, shouldPass])),
      rubric_scores: Object.fromEntries(
        params.task.graders.rubric.map((r) => [r.criterion_id, r.blocking ? (shouldPass ? 'pass' : 'fail') : shouldPass ? 3 : 1]),
      ),
    };
  }

  async destroyPod(_podId: string): Promise<void> {
    // Disposable fake pod cleanup
  }
}
