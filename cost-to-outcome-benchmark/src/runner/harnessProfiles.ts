/**
 * Versioned Harness Profiles for all 12 Harness Relay CLIs & bench-v1 environment.
 *
 * Aligns with Inventory v1.1 §1.2, §2.3 and Runner Architecture v0.3 §3.3–3.4.
 */

import { CHECKED_VERSIONS } from '../../../src/shared/cliVersions.ts';
import { MODEL_NORMALIZATION_VERSION, sha256Object } from '../contracts/hashing.ts';
import type { ApiProtocol, HarnessProvider, ModelRoute, SandboxClass } from '../contracts/types.ts';

export interface HarnessProfile {
  harness: HarnessProvider;
  checked_version: string;
  bench_permission: 'edit' | 'full';
  sandbox_class: SandboxClass;
  supported_routes: ModelRoute[];
  protocol_for_route: Partial<Record<ModelRoute, ApiProtocol>>;
  usage_source_priority: Array<'gateway' | 'home_harvest' | 'relay_meta'>;
  zero_means_zero_in_relay_meta: boolean;
  /** Cline omits 0 USD/tokens -> omitted is null, never 0 (Inventory T5). */
  omitted_means_null: boolean;
  has_relay_usage: boolean;
  home_login_whitelist: string[];
  home_harvest_paths: string[];
  disable_telemetry_env: Record<string, string>;
  usage_semantics_version: string;
}

export const HARNESS_PROFILES: Record<HarnessProvider, HarnessProfile> = {
  claude: {
    harness: 'claude',
    checked_version: CHECKED_VERSIONS.claude,
    bench_permission: 'edit',
    sandbox_class: 'cli_native',
    supported_routes: ['native', 'endpoint'],
    protocol_for_route: { native: 'messages', endpoint: 'messages' },
    usage_source_priority: ['gateway', 'home_harvest', 'relay_meta'],
    zero_means_zero_in_relay_meta: false,
    omitted_means_null: true,
    has_relay_usage: true,
    home_login_whitelist: ['.claude/.credentials.json'],
    home_harvest_paths: ['.claude/projects'],
    disable_telemetry_env: { DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1' },
    usage_semantics_version: 'claude-usage/1',
  },
  codex: {
    harness: 'codex',
    checked_version: CHECKED_VERSIONS.codex,
    bench_permission: 'edit',
    sandbox_class: 'cli_native',
    supported_routes: ['native', 'endpoint'],
    protocol_for_route: { native: 'responses', endpoint: 'responses' },
    usage_source_priority: ['gateway', 'home_harvest', 'relay_meta'],
    zero_means_zero_in_relay_meta: false,
    omitted_means_null: true,
    has_relay_usage: true,
    home_login_whitelist: ['.codex/auth.json'],
    home_harvest_paths: ['.codex/sessions'],
    disable_telemetry_env: { CODEX_DISABLE_TELEMETRY: '1' },
    usage_semantics_version: 'codex-usage/1',
  },
  grok: {
    harness: 'grok',
    checked_version: CHECKED_VERSIONS.grok,
    bench_permission: 'edit',
    sandbox_class: 'cli_native',
    supported_routes: ['native', 'endpoint'],
    protocol_for_route: { native: 'acp_native', endpoint: 'chat_completions' },
    usage_source_priority: ['gateway', 'relay_meta'],
    zero_means_zero_in_relay_meta: false,
    omitted_means_null: true,
    has_relay_usage: true,
    home_login_whitelist: ['.grok/auth.json'],
    home_harvest_paths: [],
    disable_telemetry_env: {},
    usage_semantics_version: 'grok-usage/1',
  },
  copilot: {
    harness: 'copilot',
    checked_version: CHECKED_VERSIONS.copilot,
    bench_permission: 'edit',
    sandbox_class: 'cli_native',
    supported_routes: ['native', 'endpoint'],
    protocol_for_route: { native: 'acp_native', endpoint: 'chat_completions' },
    usage_source_priority: ['gateway', 'relay_meta'],
    zero_means_zero_in_relay_meta: false,
    omitted_means_null: true,
    has_relay_usage: true,
    home_login_whitelist: ['.config/gh/hosts.yml'],
    home_harvest_paths: [],
    disable_telemetry_env: {},
    usage_semantics_version: 'copilot-usage/1',
  },
  cursor: {
    harness: 'cursor',
    checked_version: CHECKED_VERSIONS.cursor,
    bench_permission: 'edit',
    sandbox_class: 'approval_only',
    supported_routes: ['native'],
    protocol_for_route: { native: 'acp_native' },
    usage_source_priority: ['relay_meta'],
    zero_means_zero_in_relay_meta: false,
    omitted_means_null: true,
    has_relay_usage: false,
    home_login_whitelist: ['.cursor/auth.json'],
    home_harvest_paths: [],
    disable_telemetry_env: {},
    usage_semantics_version: 'cursor-usage/1',
  },
  antigravity: {
    harness: 'antigravity',
    checked_version: CHECKED_VERSIONS.antigravity,
    bench_permission: 'edit',
    sandbox_class: 'approval_only',
    supported_routes: ['native'],
    protocol_for_route: { native: 'acp_native' },
    usage_source_priority: ['relay_meta'],
    zero_means_zero_in_relay_meta: false,
    omitted_means_null: true,
    has_relay_usage: true,
    home_login_whitelist: ['.gemini/oauth_creds.json'],
    home_harvest_paths: [],
    disable_telemetry_env: {},
    usage_semantics_version: 'antigravity-usage/1',
  },
  muse: {
    harness: 'muse',
    checked_version: CHECKED_VERSIONS.muse,
    bench_permission: 'edit',
    sandbox_class: 'cli_native',
    supported_routes: ['native'],
    protocol_for_route: { native: 'acp_native' },
    usage_source_priority: ['relay_meta'],
    zero_means_zero_in_relay_meta: false,
    omitted_means_null: true,
    has_relay_usage: false,
    home_login_whitelist: ['.muse/auth.json'],
    home_harvest_paths: [],
    disable_telemetry_env: {},
    usage_semantics_version: 'muse-usage/1',
  },
  opencode: {
    harness: 'opencode',
    checked_version: CHECKED_VERSIONS.opencode,
    // Inventory §1.3 & Runner §3.4: Linux OpenCode refuses non-full permission -> runs as full inside outer pod
    bench_permission: 'full',
    sandbox_class: 'outer_only',
    supported_routes: ['relay_backend'],
    protocol_for_route: { relay_backend: 'chat_completions' },
    usage_source_priority: ['gateway', 'home_harvest', 'relay_meta'],
    zero_means_zero_in_relay_meta: true,
    omitted_means_null: true,
    has_relay_usage: true,
    home_login_whitelist: [],
    home_harvest_paths: ['.local/share/opencode'],
    disable_telemetry_env: {},
    usage_semantics_version: 'opencode-usage/1',
  },
  goose: {
    harness: 'goose',
    checked_version: CHECKED_VERSIONS.goose,
    bench_permission: 'edit',
    sandbox_class: 'relay_bwrap',
    supported_routes: ['relay_backend'],
    protocol_for_route: { relay_backend: 'chat_completions' },
    usage_source_priority: ['gateway', 'home_harvest', 'relay_meta'],
    zero_means_zero_in_relay_meta: true,
    omitted_means_null: true,
    has_relay_usage: true,
    home_login_whitelist: [],
    home_harvest_paths: ['.local/share/goose/sessions'],
    disable_telemetry_env: {},
    usage_semantics_version: 'goose-usage/1',
  },
  cline: {
    harness: 'cline',
    checked_version: CHECKED_VERSIONS.cline,
    bench_permission: 'edit',
    sandbox_class: 'relay_bwrap',
    supported_routes: ['relay_backend'],
    protocol_for_route: { relay_backend: 'chat_completions' },
    usage_source_priority: ['gateway', 'home_harvest', 'relay_meta'],
    zero_means_zero_in_relay_meta: false,
    omitted_means_null: true,
    has_relay_usage: true,
    home_login_whitelist: [],
    home_harvest_paths: ['.cline/tasks', '.cline/data/tasks'],
    disable_telemetry_env: {},
    usage_semantics_version: 'cline-usage/1',
  },
  openhands: {
    harness: 'openhands',
    checked_version: CHECKED_VERSIONS.openhands,
    bench_permission: 'edit',
    sandbox_class: 'relay_bwrap',
    supported_routes: ['relay_backend'],
    protocol_for_route: { relay_backend: 'chat_completions' },
    usage_source_priority: ['gateway', 'home_harvest', 'relay_meta'],
    zero_means_zero_in_relay_meta: true,
    omitted_means_null: true,
    has_relay_usage: true,
    home_login_whitelist: [],
    home_harvest_paths: ['.openhands/metrics'],
    disable_telemetry_env: {},
    usage_semantics_version: 'openhands-usage/1',
  },
  pi: {
    harness: 'pi',
    checked_version: CHECKED_VERSIONS.pi,
    bench_permission: 'edit',
    sandbox_class: 'relay_bwrap',
    supported_routes: ['relay_backend'],
    protocol_for_route: { relay_backend: 'chat_completions' },
    usage_source_priority: ['gateway', 'relay_meta'],
    zero_means_zero_in_relay_meta: false,
    omitted_means_null: true,
    has_relay_usage: true,
    home_login_whitelist: [],
    home_harvest_paths: [],
    disable_telemetry_env: {},
    usage_semantics_version: 'pi-usage/1',
  },
};

/** Neutral bench role text (Spec §1.3, Runner §3.3 — no benchmark name leaked). */
export const BENCH_ROLE_V1 =
  'You are an experienced software engineer working independently in the provided workspace. Complete the assigned task thoroughly using the available editing and shell tools, verify your work, and summarize your final deliverable clearly.';

/** Frozen single-shot clarification auto-replies by language (Spec §1.3, Runner §3.3 G5). */
export const CLARIFICATION_AUTOREPLY_V1: Record<'zh-TW' | 'en', string> = {
  'zh-TW': '沒有更多資訊，請依你的最佳判斷完成。',
  en: 'No additional information is available. Please proceed and complete the task using your best judgment.',
};

/** Mandatory Relay server environment inside every bench-v1 Trial Pod (Runner §3.3 B2). */
export const BENCH_RELAY_ENV_V1: Record<string, string> = {
  RELAY_LONG_TERM_MEMORY: 'off',
  RELAY_SUGGESTIONS: 'off',
  RELAY_BACKGROUND_JOBS: 'off',
  RELAY_CHAT_TITLES: 'off',
  RELAY_GENERATIVE_UI: 'off',
  // RELAY_RUN_CODE and RELAY_RLM intentionally unset (off by default)
};

export const BENCH_PROFILE_DEFINITION = {
  name: 'bench-v1' as const,
  approval_policy_version: 'approval-policy/1',
  infra_classifier_version: 'infra-classifier/1',
  infra_window_minutes: 30,
  infra_cross_pool_threshold: 0.2,
  model_normalization_version: MODEL_NORMALIZATION_VERSION,
  role_text: BENCH_ROLE_V1,
  clarification_autoreply: CLARIFICATION_AUTOREPLY_V1,
  relay_env: BENCH_RELAY_ENV_V1,
  harness_profiles: HARNESS_PROFILES,
};

export const BENCH_PROFILE_VERSION = `bench-v1@${sha256Object(BENCH_PROFILE_DEFINITION).slice(0, 12)}`;

/** Build POST /api/conversations payload for a single-member bench-v1 trial (Runner §3.3). */
export function buildBenchConversationPayload(params: {
  harness: HarnessProvider;
  model: string | null;
  effort: string | null;
  cwd: string;
}): Record<string, unknown> {
  const profile = HARNESS_PROFILES[params.harness];
  return {
    title: 'task',
    agents: [
      {
        id: 'm1',
        name: 'Engineer',
        provider: params.harness,
        role: BENCH_ROLE_V1,
        ...(params.model ? { model: params.model } : {}),
        ...(params.effort ? { effort: params.effort } : {}),
      },
    ],
    settings: {
      mode: 'relay',
      rounds: 1,
      maxHops: 1,
      permission: profile.bench_permission,
      approvals: 'ask',
      cwd: params.cwd,
      autoTeam: false,
      autoConfirm: false,
      leadReview: false,
      steer: false,
    },
  };
}
