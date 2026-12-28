import { isBuiltinProvider, type BuiltinProvider, type Provider } from '../shared/types';
import { versionBefore } from '../shared/cliVersions';
import { CONFIG, type ServerConfig } from './config';

/*
 * Default-disabled telemetry for all officially supported coding-agent CLIs, custom ACP harnesses,
 * and third-party tools/libraries that Harness Relay runs or exposes to agents.
 *
 * By default (`CONFIG.telemetry === false`, i.e. `RELAY_TELEMETRY` unset or `off`), every entry point
 * applies these opt-out environment variables, strips ambient opt-in overrides that would re-enable
 * reporting, and sets provider-specific config/flag opt-outs where supported. Setting
 * `RELAY_TELEMETRY=on` leaves ambient environment and sign-in CLI telemetry config untouched (open
 * agents' sandbox-critical offline/telemetry guards remain on so below-full-access isolation holds).
 *
 * Modeled in `bend/security.bend` (`telemetry_env_outcome`, `telemetry_cli_flag_emitted`,
 * `telemetry_config_disabled`) and cross-checked in `test/bend-verify.test.ts`.
 */

/** Whether Harness Relay disables telemetry by default for this server configuration (true unless `RELAY_TELEMETRY=on`). */
export function telemetryDisabled(config: Pick<ServerConfig, 'telemetry'> = CONFIG): boolean {
  return !config.telemetry;
}

/**
 * Minimal universal telemetry opt-out variables safe for every spawned process, including narrow
 * isolated environments (`portableInstallEnv`, `ghEnv`, `localDocker`, `cuaEnv`).
 */
export const CORE_TELEMETRY_ENV: Readonly<Record<string, string>> = {
  DO_NOT_TRACK: '1',
  OTEL_SDK_DISABLED: 'true',
};

/** Telemetry opt-outs for PowerShell 7 (`pwsh`) and the .NET runtime/SDK underneath it. */
export const POWERSHELL_TELEMETRY_ENV: Readonly<Record<string, string>> = {
  POWERSHELL_TELEMETRY_OPTOUT: '1',
  DOTNET_CLI_TELEMETRY_OPTOUT: '1',
};

/** Telemetry opt-outs for the GitHub CLI (`gh`). */
export const GH_TELEMETRY_ENV: Readonly<Record<string, string>> = {
  GH_TELEMETRY: 'false',
};

/** Telemetry opt-outs for Homebrew (`brew`). */
export const HOMEBREW_TELEMETRY_ENV: Readonly<Record<string, string>> = {
  HOMEBREW_NO_ANALYTICS: '1',
};

/** Telemetry opt-outs for CLI installers (`npm`, `uv`, PowerShell, Homebrew, Scarf, Expo/EAS, `gh`). */
export const INSTALLER_TELEMETRY_ENV: Readonly<Record<string, string>> = {
  ...POWERSHELL_TELEMETRY_ENV,
  ...GH_TELEMETRY_ENV,
  ...HOMEBREW_TELEMETRY_ENV,
  SCARF_NO_ANALYTICS: 'true',
  EXPO_NO_TELEMETRY: '1',
};

/**
 * Telemetry opt-out environment variables for third-party CLIs, SDKs, and developer libraries that
 * Harness Relay spawns or that agents commonly run in workspaces (Expo/EAS, GitHub CLI, PowerShell,
 * .NET, Homebrew, Hugging Face, Cua, PostHog, Scarf, OpenTelemetry, Bend, Next.js, Astro, Nuxt,
 * Turborepo, Storybook, Gatsby, Angular, Wrangler, Vercel, Supabase, AWS SAM, Azure, gcloud,
 * HashiCorp, Stripe, vcpkg, Gradio, Streamlit, Chroma/LiteLLM ecosystem).
 */
export const TOOL_TELEMETRY_ENV: Readonly<Record<string, string>> = {
  ...CORE_TELEMETRY_ENV,
  ...POWERSHELL_TELEMETRY_ENV,
  ...GH_TELEMETRY_ENV,
  ...HOMEBREW_TELEMETRY_ENV,
  HF_HUB_DISABLE_TELEMETRY: '1',
  EXPO_NO_TELEMETRY: '1',
  CUA_TELEMETRY: '0',
  POSTHOG_DISABLED: '1',
  SCARF_NO_ANALYTICS: 'true',
  ANONYMIZED_TELEMETRY: 'False',
  BEND_NO_TELEMETRY: '1',
  NEXT_TELEMETRY_DISABLED: '1',
  ASTRO_TELEMETRY_DISABLED: '1',
  NUXT_TELEMETRY_DISABLED: '1',
  TURBO_TELEMETRY_DISABLED: '1',
  STORYBOOK_DISABLE_TELEMETRY: '1',
  GATSBY_TELEMETRY_DISABLED: '1',
  ANGULAR_CLI_ANALYTICS: 'false',
  WRANGLER_SEND_METRICS: 'false',
  VERCEL_TELEMETRY_DISABLED: '1',
  SUPABASE_TELEMETRY_DISABLED: '1',
  SAM_CLI_TELEMETRY: '0',
  AZURE_CORE_COLLECT_TELEMETRY: 'false',
  CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: 'true',
  CHECKPOINT_DISABLE: '1',
  STRIPE_CLI_TELEMETRY_OPTOUT: '1',
  VCPKG_DISABLE_METRICS: '1',
  GRADIO_ANALYTICS_ENABLED: 'False',
  STREAMLIT_BROWSER_GATHER_USAGE_STATS: 'false',
  QWEN_TELEMETRY_ENABLED: 'false',
  MCODE_DISABLE_TELEMETRY: '1',
};

/**
 * Verified per-coding-agent telemetry opt-out environment variables:
 * - Claude Code: `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY`
 *   (deliberately NOT `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, which also disables plugins/cloud features).
 * - Codex: configured via `'analytics.enabled': false` (`CODEX_FIXED_CONFIG` and `-c analytics.enabled=false`).
 * - Grok: `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `GROK_TELEMETRY_ENABLED=0`, `GROK_TELEMETRY_TRACE_UPLOAD=0`.
 * - Antigravity (`agy`): `ANTIGRAVITY_DISABLE_TELEMETRY=1` (plus `enableTelemetry: false` in run settings and `--disable-telemetry`).
 * - Copilot: `COPILOT_OTEL_ENABLED=false` (plus `DO_NOT_TRACK=1`, `GH_TELEMETRY=false`, settings omission, and `--disable-client-telemetry`).
 * - Muse Code: configured via `telemetry: { enabled: false }` in run settings.
 * - OpenCode: `OPENCODE_ENABLE_TELEMETRY=0` (plus `experimental.openTelemetry: false` and cleared OTLP env vars).
 * - Goose: `GOOSE_TELEMETRY_OFF=1` (plus `GOOSE_TELEMETRY_ENABLED: false` in `config.yaml`, stripped `OTEL_*`/`LANGFUSE_*`).
 * - Cline: configured via `telemetryOptOut: true` in `global-settings.json` and `E2E_TEST=true`.
 * - OpenHands: `SEND_TELEMETRY=0`, `OPENHANDS_TELEMETRY=0`, `LITELLM_TELEMETRY=False` (plus `POSTHOG_DISABLED=1`, `SCARF_NO_ANALYTICS=true`, cleared OTLP/LiteLLM tracing vars, and `us.i.posthog.com` quietly denied).
 * - Pi: `PI_TELEMETRY=0` (plus `enableInstallTelemetry: false` and `enableAnalytics: false` in `settings.json`).
 */
export const PROVIDER_TELEMETRY_ENV: Record<BuiltinProvider, Readonly<Record<string, string>>> = {
  claude: {
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
  },
  codex: {},
  grok: {
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    GROK_TELEMETRY_ENABLED: '0',
    GROK_TELEMETRY_TRACE_UPLOAD: '0',
  },
  antigravity: {
    ANTIGRAVITY_DISABLE_TELEMETRY: '1',
  },
  copilot: {
    COPILOT_OTEL_ENABLED: 'false',
  },
  muse: {},
  opencode: {
    OPENCODE_ENABLE_TELEMETRY: '0',
  },
  goose: {
    GOOSE_TELEMETRY_OFF: '1',
  },
  cline: {},
  openhands: {
    SEND_TELEMETRY: '0',
    OPENHANDS_TELEMETRY: '0',
    LITELLM_TELEMETRY: 'False',
  },
  pi: {
    PI_TELEMETRY: '0',
  },
};

/**
 * Ambient opt-in variables that would re-enable telemetry or crash reporting even when the opt-out
 * variables above are set (dropped case-insensitively on Windows when telemetry is disabled):
 * - Claude Code: `CLAUDE_CODE_ENABLE_TELEMETRY` turns OpenTelemetry export on independently of `DISABLE_TELEMETRY`.
 * - Grok: `GROK_ERROR_REPORTING=1` turns crash reports back on after `DISABLE_TELEMETRY=1`.
 * - OpenHands / LiteLLM: `LITELLM_TELEMETRY_GROUPS` enables LiteLLM telemetry groups.
 */
export const PROVIDER_TELEMETRY_DROPPED: Partial<Record<BuiltinProvider, readonly string[]>> = {
  claude: ['CLAUDE_CODE_ENABLE_TELEMETRY'],
  grok: ['GROK_ERROR_REPORTING'],
  openhands: ['LITELLM_TELEMETRY_GROUPS'],
};

/**
 * Chromium / Chrome / Edge flags that disable crash reporting, UMA metrics uploading, and `<a ping>`
 * auditing pings (`src/server/browser/session.ts`).
 */
export const BROWSER_TELEMETRY_ARGS: readonly string[] = ['--disable-crash-reporter', '--metrics-recording-only', '--no-pings'];

/** Earliest checked Copilot CLI version verified in `test/fixtures/cli-check/copilot/probe.json` to accept `--disable-client-telemetry`. */
export const COPILOT_TELEMETRY_FLAG_FROM = '1.0.109';

/** Earliest checked Antigravity CLI version verified in `test/fixtures/cli-check/antigravity/probe.json` to accept `--disable-telemetry`. */
export const ANTIGRAVITY_TELEMETRY_FLAG_FROM = '1.6.1';

/**
 * Whether a version-gated CLI telemetry opt-out flag may be passed: only when telemetry is disabled
 * AND the CLI's version is known and at least `minVersion` (older or unknown versions still receive
 * environment and settings-file opt-outs without risking an unknown-flag exit).
 */
export function cliTelemetryFlagAllowed(version: string | undefined, minVersion: string, disabled: boolean = telemetryDisabled()): boolean {
  if (!disabled || !version) return false;
  return versionBefore(version, minVersion) === false;
}

/** Whether `copilot` should be passed `--disable-client-telemetry`. */
export function copilotTelemetryFlagAllowed(version: string | undefined, disabled: boolean = telemetryDisabled()): boolean {
  return cliTelemetryFlagAllowed(version, COPILOT_TELEMETRY_FLAG_FROM, disabled);
}

/** Whether `agy acp` should be passed `--disable-telemetry`. */
export function antigravityTelemetryFlagAllowed(version: string | undefined, disabled: boolean = telemetryDisabled()): boolean {
  return cliTelemetryFlagAllowed(version, ANTIGRAVITY_TELEMETRY_FLAG_FROM, disabled);
}

/** Sets `vars` on `env`, replacing any differently-cased key on Windows so no stale duplicate survives. */
function setEnvVars(env: NodeJS.ProcessEnv, vars: Readonly<Record<string, string>>, platform: NodeJS.Platform): void {
  if (platform === 'win32') {
    const names = new Set(Object.keys(vars).map((k) => k.toUpperCase()));
    for (const k of Object.keys(env)) if (names.has(k.toUpperCase()) && !(k in vars)) delete env[k];
  }
  Object.assign(env, vars);
}

/** Deletes `names` from `env` (case-insensitively on Windows). */
function dropEnvVars(env: NodeJS.ProcessEnv, names: readonly string[], platform: NodeJS.Platform): void {
  if (!names.length) return;
  const set = new Set(platform === 'win32' ? names.map((n) => n.toUpperCase()) : names);
  for (const k of Object.keys(env)) if (set.has(platform === 'win32' ? k.toUpperCase() : k)) delete env[k];
}

/**
 * Applies default telemetry opt-outs for a coding agent CLI (built-in or custom ACP) to `env`
 * (mutating and returning it). When `disabled` is false (`RELAY_TELEMETRY=on`), returns `env`
 * unchanged.
 */
export function applyAgentTelemetryEnv(
  provider: Provider,
  env: NodeJS.ProcessEnv,
  disabled: boolean = telemetryDisabled(),
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (!disabled) return env;
  if (isBuiltinProvider(provider)) {
    const dropped = PROVIDER_TELEMETRY_DROPPED[provider];
    if (dropped) dropEnvVars(env, dropped, platform);
  }
  setEnvVars(env, TOOL_TELEMETRY_ENV, platform);
  if (isBuiltinProvider(provider)) setEnvVars(env, PROVIDER_TELEMETRY_ENV[provider], platform);
  return env;
}

/**
 * Applies default telemetry opt-outs (`CORE_TELEMETRY_ENV` plus any tool-specific `extra` variables)
 * to a third-party tool's environment (mutating and returning it). When `disabled` is false
 * (`RELAY_TELEMETRY=on`), returns `env` unchanged.
 */
export function applyToolTelemetryEnv(
  env: NodeJS.ProcessEnv,
  extra: Readonly<Record<string, string>> = {},
  disabled: boolean = telemetryDisabled(),
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (!disabled) return env;
  setEnvVars(env, CORE_TELEMETRY_ENV, platform);
  if (Object.keys(extra).length) setEnvVars(env, extra, platform);
  return env;
}
