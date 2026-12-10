/**
 * Infra Classifier implementing Spec v1.1 §4.2.1 fixed-order decision table.
 *
 * Fixed order (MUST NOT reorder):
 *   Row 0: Account quota / rate limit priority -> ALWAYS valid + agent_error + failure_class='rate_limited'
 *          (even if overlapping an official status page incident!).
 *   Class A: Eval infrastructure failure (pod crash, sandbox/settings probe fail, Relay crash/restart,
 *          egress/gateway outage, OOM, controller outage overlap, foreign model calls > 0)
 *          -> infra_error (A_eval_infra).
 *   Class B: Provider incident (ONLY when Row 0 does NOT hold AND no model output was received):
 *          (a) Archived official status page incident overlapping trial with explicit outage/overload scope
 *              AND HTTP 5xx (or 429 ONLY if error explicitly proves provider-side capacity shortage with
 *              zero account-quota signal).
 *          (b) Without status page incident: HTTP 5xx ONLY (NEVER 429), AND within the same 30-min window,
 *              at least 2 distinct `quota_pool_id`s on the same billing_provider had no-output 5xx failures
 *              with combined failure rate >= 20%.
 *   Otherwise: valid + agent_error (product failure), cost stays on main axis.
 */

import type { FailureClass, InfraReason, Validity } from '../contracts/types.ts';

export interface StatusPageIncident {
  incident_id: string;
  billing_provider: string;
  scope_text: string;
  is_outage_or_overload: boolean;
  started_at: string;
  ended_at: string | null;
  archive_ref: string;
}

export interface InfraObservation {
  execution_id: string;
  billing_provider: string | null;
  quota_pool_id: string | null;
  dispatched_at: string;
  ended_at: string;
  received_any_model_output: boolean;
  http_status: number | null;
  error_text: string | null;
  error_headers?: Record<string, string>;
  // Class A eval-infra signals
  pod_provision_failed?: boolean;
  sandbox_probe_failed?: boolean;
  settings_probe_failed?: boolean;
  relay_crashed_or_restarted?: boolean;
  egress_or_gateway_failed?: boolean;
  host_oom_or_resource_exhausted?: boolean;
  controller_outage_overlap?: boolean;
  foreign_model_calls?: number;
  /** Whether the trial succeeded/timed-out/etc. without an error */
  had_error: boolean;
}

export interface WindowTrialSample {
  execution_id: string;
  billing_provider: string | null;
  quota_pool_id: string | null;
  dispatched_at: string;
  received_any_model_output: boolean;
  http_status: number | null;
  is_rate_limited: boolean;
}

export interface InfraClassification {
  validity: Validity;
  infra_reason: InfraReason | null;
  failure_class: FailureClass | null;
  explanation: string;
}

const ACCOUNT_QUOTA_PATTERNS = [
  /rate[\s_-]*limit/i,
  /quota/i,
  /usage[\s_-]*limit/i,
  /plan[\s_-]*limit/i,
  /insufficient[\s_-]*credits?/i,
  /billing[\s_-]*limit/i,
  /exceeded your current quota/i,
  /remaining[^0-9]*0\b/i,
];

const PROVIDER_CAPACITY_429_PATTERNS = [
  /provider[\s_-]*capacity/i,
  /server[\s_-]*overloaded/i,
  /global[\s_-]*capacity[\s_-]*exhausted/i,
  /service[\s_-]*capacity[\s_-]*shortage/i,
];

function isAccountQuotaOrRateLimit(obs: InfraObservation, hasStatusPageOverlap: boolean): boolean {
  const text = obs.error_text ?? '';
  const headers = obs.error_headers ?? {};
  const headerRemainingZero = Object.entries(headers).some(([k, v]) => /remaining/i.test(k) && v.trim() === '0');
  const matchesQuotaText = ACCOUNT_QUOTA_PATTERNS.some((re) => re.test(text));
  if (headerRemainingZero || matchesQuotaText) {
    return true;
  }
  if (obs.http_status === 429) {
    // Spec §4.2.1 Row 0: All 429 without official incident, OR any 429 that cannot rule out account quota -> Row 0
    if (!hasStatusPageOverlap) return true;
    const explicitProviderCapacity = PROVIDER_CAPACITY_429_PATTERNS.some((re) => re.test(text));
    if (!explicitProviderCapacity) return true;
  }
  return false;
}

function findOverlappingIncident(obs: InfraObservation, incidents: readonly StatusPageIncident[]): StatusPageIncident | null {
  if (!obs.billing_provider) return null;
  const startMs = Date.parse(obs.dispatched_at);
  const endMs = Date.parse(obs.ended_at);
  for (const inc of incidents) {
    if (inc.billing_provider !== obs.billing_provider || !inc.is_outage_or_overload) continue;
    const incStart = Date.parse(inc.started_at);
    const incEnd = inc.ended_at ? Date.parse(inc.ended_at) : Number.POSITIVE_INFINITY;
    if (startMs <= incEnd && endMs >= incStart) {
      return inc;
    }
  }
  return null;
}

export function classifyExecutionError(
  obs: InfraObservation,
  incidents: readonly StatusPageIncident[],
  windowSamples: readonly WindowTrialSample[],
  options: { windowMinutes?: number; crossPoolThreshold?: number } = {},
): InfraClassification {
  const windowMinutes = options.windowMinutes ?? 30;
  const threshold = options.crossPoolThreshold ?? 0.2;

  // Class A eval-infra failures apply even if no CLI error string was emitted (e.g. pod crash / foreign model calls)
  const evalInfraReasons: string[] = [];
  if (obs.pod_provision_failed) evalInfraReasons.push('pod_provision_failed');
  if (obs.sandbox_probe_failed) evalInfraReasons.push('sandbox_probe_failed');
  if (obs.settings_probe_failed) evalInfraReasons.push('settings_probe_failed');
  if (obs.relay_crashed_or_restarted) evalInfraReasons.push('relay_crashed_or_restarted');
  if (obs.egress_or_gateway_failed) evalInfraReasons.push('egress_or_gateway_failed');
  if (obs.host_oom_or_resource_exhausted) evalInfraReasons.push('host_oom_or_resource_exhausted');
  if (obs.controller_outage_overlap) evalInfraReasons.push('controller_outage_overlap');
  if ((obs.foreign_model_calls ?? 0) > 0) evalInfraReasons.push(`foreign_model_calls=${obs.foreign_model_calls}`);

  if (evalInfraReasons.length > 0) {
    return {
      validity: 'infra_error',
      infra_reason: 'A_eval_infra',
      failure_class: null,
      explanation: `Eval infrastructure failure (Class A): ${evalInfraReasons.join(', ')}`,
    };
  }

  if (!obs.had_error) {
    return {
      validity: 'valid',
      infra_reason: null,
      failure_class: null,
      explanation: 'No error occurred',
    };
  }

  const incident = findOverlappingIncident(obs, incidents);

  // Row 0: Quota and rate limit ALWAYS takes precedence (even over overlapping status page incident!)
  if (isAccountQuotaOrRateLimit(obs, incident !== null)) {
    return {
      validity: 'valid',
      infra_reason: null,
      failure_class: 'rate_limited',
      explanation: 'Row 0: Account quota/rate limit is a product failure; cost remains on main axis',
    };
  }

  const is5xx = obs.http_status !== null && obs.http_status >= 500 && obs.http_status < 600;
  const isProviderCapacity429 =
    obs.http_status === 429 && incident !== null && PROVIDER_CAPACITY_429_PATTERNS.some((re) => re.test(obs.error_text ?? ''));

  // Class B requires: Row 0 did NOT match AND no model output received before failure
  if (!obs.received_any_model_output) {
    // B(a): Archived official status page outage/overload overlapping trial
    if (incident && (is5xx || isProviderCapacity429)) {
      return {
        validity: 'infra_error',
        infra_reason: 'B_provider_status_page',
        failure_class: null,
        explanation: `Class B(a): Provider incident ${incident.incident_id} (${obs.http_status}) before any model output`,
      };
    }

    // B(b): No official incident -> HTTP 5xx ONLY (never 429), >= 2 distinct quota_pool_ids on same billing_provider, >= 20% failure rate in 30m window
    if (is5xx && obs.billing_provider && obs.quota_pool_id) {
      const obsMs = Date.parse(obs.dispatched_at);
      const halfWindowMs = (windowMinutes * 60 * 1000) / 2;
      const inWindow = windowSamples.filter((s) => {
        if (s.billing_provider !== obs.billing_provider) return false;
        const t = Date.parse(s.dispatched_at);
        return Math.abs(t - obsMs) <= halfWindowMs;
      });
      const failing5xxNoOutput = inWindow.filter(
        (s) =>
          !s.received_any_model_output &&
          !s.is_rate_limited &&
          s.http_status !== null &&
          s.http_status >= 500 &&
          s.http_status < 600 &&
          Boolean(s.quota_pool_id),
      );
      const distinctFailingPools = new Set(failing5xxNoOutput.map((s) => s.quota_pool_id as string));
      if (distinctFailingPools.size >= 2) {
        const affectedSamples = inWindow.filter((s) => s.quota_pool_id && distinctFailingPools.has(s.quota_pool_id));
        const failRate = affectedSamples.length > 0 ? failing5xxNoOutput.length / affectedSamples.length : 0;
        if (failRate >= threshold) {
          return {
            validity: 'infra_error',
            infra_reason: 'B_provider_cross_pool_5xx',
            failure_class: null,
            explanation: `Class B(b): ${distinctFailingPools.size} distinct pools had no-output 5xx (${(failRate * 100).toFixed(1)}% >= ${threshold * 100}%) in ${windowMinutes}m window`,
          };
        }
      }
    }
  }

  // Not infra -> product failure (valid + agent_error)
  const failureClass: FailureClass = is5xx ? 'provider_5xx' : obs.error_text ? 'other' : 'unknown';
  return {
    validity: 'valid',
    infra_reason: null,
    failure_class: failureClass,
    explanation: `Product failure (${failureClass}); does not meet Spec §4.2.1 infra criteria`,
  };
}
