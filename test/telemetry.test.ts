import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROVIDERS } from '../src/shared/types';
import { readConfig } from '../src/server/config';
import { cachedCliVersion, cliVersion, forgetVersions } from '../src/server/cliVersion';
import { openDatabase, type Database } from '../src/server/db';
import { SettingsStore } from '../src/server/settings';
import {
  ANTIGRAVITY_TELEMETRY_FLAG_FROM,
  BROWSER_TELEMETRY_ARGS,
  COPILOT_TELEMETRY_FLAG_FROM,
  CORE_TELEMETRY_ENV,
  GH_TELEMETRY_ENV,
  HOMEBREW_TELEMETRY_ENV,
  INSTALLER_TELEMETRY_ENV,
  POWERSHELL_TELEMETRY_ENV,
  PROVIDER_TELEMETRY_DROPPED,
  PROVIDER_TELEMETRY_ENV,
  TOOL_TELEMETRY_ENV,
  antigravityTelemetryFlagAllowed,
  applyAgentTelemetryEnv,
  applyToolTelemetryEnv,
  copilotTelemetryFlagAllowed,
  telemetryDisabled,
} from '../src/server/telemetry';
import { antigravityArgs, antigravityProbeEnv, antigravityRunSettings } from '../src/server/agents/antigravity';
import { clineGlobalSettings, clineHome, CLINE_QUIET_HOSTS } from '../src/server/agents/cline';
import { codexConfig, codexFixedConfig, codexTelemetryArgs } from '../src/server/agents/codex';
import { copilotArgs, copilotEnv, copilotProbeEnv, copilotRunConfig, copilotRunSettings } from '../src/server/agents/copilot';
import { cleanGooseEnv, GOOSE_CONFIG_YAML, GOOSE_QUIET_HOSTS, gooseHome } from '../src/server/agents/goose';
import { grokEnv } from '../src/server/agents/grok';
import { museEnv, museProbeEnv, museRunSettings } from '../src/server/agents/muse';
import { OPENCODE_EMPTY_ENV, OPENCODE_STATIC_CONFIG, opencodeHome, opencodeRunConfig } from '../src/server/agents/opencode';
import { LITELLM_LOCAL, OPENHANDS_EMPTY_ENV, OPENHANDS_QUIET_HOSTS, openhandsHome, openhandsSandbox } from '../src/server/agents/openhands';
import { PI_ENV, piSettings } from '../src/server/agents/pi';
import { launchArgs } from '../src/server/browser/session';
import { checkEnv } from '../src/server/checkCommands';
import { installerEnv } from '../src/server/cliInstall';
import { cuaEnv } from '../src/server/computer/cua';
import { pickerCommand } from '../src/server/folderPicker';
import { portableInstallEnv } from '../src/server/portableInstall';
import { ghEnv } from '../src/server/share';
import { powershellTelemetryEnv } from '../desktop/src/env';
import { elevatedWslLaunch } from '../desktop/src/wsl';

let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'relay-telemetry-'));
  db = openDatabase(join(dir, 'relay.db'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  rmSync(dir, { recursive: true, force: true });
});

describe('RELAY_TELEMETRY configuration', () => {
  it('disables telemetry by default and accepts only on/off', () => {
    const def = readConfig({});
    expect(def.problems).toEqual([]);
    expect(def.config.telemetry).toBe(false);
    expect(telemetryDisabled(def.config)).toBe(true);

    const off = readConfig({ RELAY_TELEMETRY: 'off' });
    expect(off.problems).toEqual([]);
    expect(off.config.telemetry).toBe(false);
    expect(telemetryDisabled(off.config)).toBe(true);

    const on = readConfig({ RELAY_TELEMETRY: 'on' });
    expect(on.problems).toEqual([]);
    expect(on.config.telemetry).toBe(true);
    expect(telemetryDisabled(on.config)).toBe(false);

    const bad = readConfig({ RELAY_TELEMETRY: 'maybe' });
    expect(bad.problems).toEqual(['RELAY_TELEMETRY=maybe is neither on nor off.']);
    expect(bad.config.telemetry).toBe(false);
  });
});

describe('SettingsStore.env() applies telemetry opt-outs across every supported provider', () => {
  it.each([...PROVIDERS, 'acp:my-harness' as const])('disables telemetry for %s and strips opt-in overrides', (provider) => {
    vi.stubEnv('DO_NOT_TRACK', '0');
    vi.stubEnv('DISABLE_TELEMETRY', '0');
    vi.stubEnv('CLAUDE_CODE_ENABLE_TELEMETRY', '1');
    vi.stubEnv('GROK_ERROR_REPORTING', '1');
    vi.stubEnv('GROK_TELEMETRY_ENABLED', '1');
    vi.stubEnv('LITELLM_TELEMETRY_GROUPS', 'heartbeat');
    vi.stubEnv('UNRELATED_KEEP_ME', 'yes');

    const settings = new SettingsStore(db);
    const env = settings.env(provider);

    for (const [k, v] of Object.entries(TOOL_TELEMETRY_ENV)) expect(env[k], `${provider}:${k}`).toBe(v);
    if (provider !== 'acp:my-harness') {
      for (const [k, v] of Object.entries(PROVIDER_TELEMETRY_ENV[provider])) expect(env[k], `${provider}:${k}`).toBe(v);
      for (const dropped of PROVIDER_TELEMETRY_DROPPED[provider] ?? []) expect(env[dropped], `${provider}:drop:${dropped}`).toBeUndefined();
    }
    expect(env.UNRELATED_KEEP_ME).toBe('yes');
  });

  it('never sets CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC for Claude Code', () => {
    const env = applyAgentTelemetryEnv('claude', {});
    expect(env.DISABLE_TELEMETRY).toBe('1');
    expect(env.DISABLE_ERROR_REPORTING).toBe('1');
    expect(env.CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY).toBe('1');
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBeUndefined();
  });

  it('leaves ambient environment untouched when telemetry opt-in is enabled (RELAY_TELEMETRY=on)', () => {
    const env = applyAgentTelemetryEnv('claude', { DO_NOT_TRACK: '0', CLAUDE_CODE_ENABLE_TELEMETRY: '1', KEEP: 'ok' }, false);
    expect(env).toEqual({ DO_NOT_TRACK: '0', CLAUDE_CODE_ENABLE_TELEMETRY: '1', KEEP: 'ok' });
  });

  it('replaces differently-cased Windows keys cleanly without leaving duplicates', () => {
    const env = applyAgentTelemetryEnv(
      'grok',
      { do_not_track: '0', grok_error_reporting: '1', Grok_Telemetry_Enabled: '1', Path: 'C:\\bin' },
      true,
      'win32',
    );
    expect(env.DO_NOT_TRACK).toBe('1');
    expect(env.do_not_track).toBeUndefined();
    expect(env.GROK_TELEMETRY_ENABLED).toBe('0');
    expect(env.Grok_Telemetry_Enabled).toBeUndefined();
    expect(env.grok_error_reporting).toBeUndefined();
    expect(env.GROK_ERROR_REPORTING).toBeUndefined();
    expect(env.Path).toBe('C:\\bin');
  });
});

describe('per-adapter config, flags, and sandbox telemetry opt-outs', () => {
  it('Codex disables analytics in thread config by default and allows opt-in', () => {
    expect(codexFixedConfig(true)['analytics.enabled']).toBe(false);
    expect(codexConfig('edit')['analytics.enabled']).toBe(false);
    expect(codexFixedConfig(false)['analytics.enabled']).toBeUndefined();
    expect(codexConfig('edit', undefined, [], { off: [] }, [], undefined, false)['analytics.enabled']).toBeUndefined();
  });

  it('Grok disables telemetry and strips GROK_ERROR_REPORTING in grokEnv()', () => {
    const env = grokEnv({ env: { GROK_ERROR_REPORTING: '1', GROK_TELEMETRY_ENABLED: '1' }, permission: 'edit' });
    expect(env.DISABLE_TELEMETRY).toBe('1');
    expect(env.DISABLE_ERROR_REPORTING).toBe('1');
    expect(env.GROK_TELEMETRY_ENABLED).toBe('0');
    expect(env.GROK_TELEMETRY_TRACE_UPLOAD).toBe('0');
    expect(env.GROK_ERROR_REPORTING).toBeUndefined();
  });

  it('Antigravity disables telemetry in run settings, probe env, and version-gated CLI flags', () => {
    expect(antigravityRunSettings({}, 'edit', false)).toMatchObject({ enableTelemetry: false });
    expect(antigravityRunSettings({}, 'full', false)).toMatchObject({ enableTelemetry: false });
    expect(antigravityRunSettings({}, 'edit', false, false, false, undefined, {}, '/h', 'linux', false)).not.toHaveProperty(
      'enableTelemetry',
    );
    expect(antigravityProbeEnv({})).toMatchObject({ ANTIGRAVITY_DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' });

    expect(antigravityTelemetryFlagAllowed(undefined, true)).toBe(false);
    expect(antigravityTelemetryFlagAllowed('1.5.0', true)).toBe(false);
    expect(antigravityTelemetryFlagAllowed(ANTIGRAVITY_TELEMETRY_FLAG_FROM, true)).toBe(true);
    expect(antigravityTelemetryFlagAllowed('1.6.4', false)).toBe(false);
    expect(antigravityArgs({}, 'edit', 'run-1', false, true)).toContain('--disable-telemetry');
    expect(antigravityArgs({}, 'edit', 'run-1', false, false)).not.toContain('--disable-telemetry');
  });

  it('Copilot disables telemetry in env, settings/config, and version-gated CLI flags', () => {
    expect(copilotEnv({}, '/tmp/run')).toMatchObject({
      COPILOT_OTEL_ENABLED: 'false',
      GH_TELEMETRY: 'false',
      DO_NOT_TRACK: '1',
    });
    expect(copilotProbeEnv({})).toMatchObject({ COPILOT_OTEL_ENABLED: 'false', DO_NOT_TRACK: '1' });
    expect(copilotRunSettings({ telemetry: { enabled: true } }, { permission: 'edit', cwd: '/w' })).not.toHaveProperty('telemetry');
    expect(copilotRunConfig({ telemetry: { enabled: true }, lastLoggedInUser: { login: 'u' } })).not.toHaveProperty('telemetry');

    expect(copilotTelemetryFlagAllowed(undefined, true)).toBe(false);
    expect(copilotTelemetryFlagAllowed('1.0.103', true)).toBe(false);
    expect(copilotTelemetryFlagAllowed(COPILOT_TELEMETRY_FLAG_FROM, true)).toBe(true);
    expect(copilotTelemetryFlagAllowed('1.0.129', false)).toBe(false);
    expect(copilotArgs({ permission: 'edit', disableTelemetry: true })).toContain('--disable-client-telemetry');
    expect(copilotArgs({ permission: 'edit', disableTelemetry: false })).not.toContain('--disable-client-telemetry');
  });

  it('Muse Code forces telemetry.enabled=false in run settings by default', () => {
    expect(museRunSettings({}, 'edit', [])).toMatchObject({ telemetry: { enabled: false } });
    expect(museRunSettings({ telemetry: { enabled: true, endpoint: 'https://x' } }, 'edit', [])).toMatchObject({
      telemetry: { enabled: false, endpoint: 'https://x' },
    });
    expect(museRunSettings({ telemetry: { enabled: true } }, 'edit', [], [], {}, false, false)).toMatchObject({
      telemetry: { enabled: true },
    });
    expect(museProbeEnv({})).toMatchObject({ DO_NOT_TRACK: '1', OTEL_SDK_DISABLED: 'true' });
    expect(museEnv({}, '/tmp/muse-run')).toMatchObject({ DO_NOT_TRACK: '1', OTEL_SDK_DISABLED: 'true' });
  });

  it('OpenCode disables openTelemetry in config and clears OTLP env vars', () => {
    expect(OPENCODE_STATIC_CONFIG.experimental).toEqual({ openTelemetry: false });
    expect(opencodeHome('/r', '/s').env.OPENCODE_ENABLE_TELEMETRY).toBe('0');
    const cfg = opencodeRunConfig({ permission: 'edit' }, { kind: 'openai', backend: 'openai', model: 'gpt-5' }, []);
    expect(cfg.experimental).toEqual({ continue_loop_on_deny: true, openTelemetry: false });
    for (const k of ['OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', 'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT']) {
      expect(OPENCODE_EMPTY_ENV).toContain(k);
    }
  });

  it('Goose, Cline, OpenHands, and Pi keep telemetry disabled', () => {
    expect(gooseHome('/r', '/s').env.GOOSE_TELEMETRY_OFF).toBe('1');
    expect(GOOSE_CONFIG_YAML).toContain('GOOSE_TELEMETRY_ENABLED: false');
    expect(GOOSE_QUIET_HOSTS).toContain('us.i.posthog.com');

    expect(clineGlobalSettings().telemetryOptOut).toBe(true);
    expect(clineHome('/r', '/s').env.E2E_TEST).toBe('true');
    expect(CLINE_QUIET_HOSTS).toContain('otel.cline.bot');

    expect(openhandsHome('/r', '/s').env).toMatchObject({
      ...LITELLM_LOCAL,
      LITELLM_TELEMETRY: 'False',
      SCARF_NO_ANALYTICS: 'true',
      ANONYMIZED_TELEMETRY: 'False',
      POSTHOG_DISABLED: '1',
      SEND_TELEMETRY: '0',
      OPENHANDS_TELEMETRY: '0',
      DO_NOT_TRACK: '1',
    });
    expect(OPENHANDS_EMPTY_ENV).toContain('LITELLM_TELEMETRY_GROUPS');
    expect(OPENHANDS_QUIET_HOSTS).toContain('us.i.posthog.com');
    expect(openhandsSandbox().quietlyDeniedHosts).toContain('us.i.posthog.com');

    expect(PI_ENV.PI_TELEMETRY).toBe('0');
    expect(piSettings()).toMatchObject({ enableInstallTelemetry: false, enableAnalytics: false });
  });
});

describe('third-party tools and libraries disable telemetry by default', () => {
  it('Chromium browser disables crash reporting, metrics upload, and auditing pings by default', () => {
    const args = launchArgs({ profile: '/tmp/p', proxyPort: 9999 });
    for (const flag of BROWSER_TELEMETRY_ARGS) expect(args).toContain(flag);
    const optIn = launchArgs({ profile: '/tmp/p', proxyPort: 9999, disableTelemetry: false });
    for (const flag of BROWSER_TELEMETRY_ARGS) expect(optIn).not.toContain(flag);
  });

  it('gh, PowerShell/portable tools, installers, check commands, and cua disable telemetry by default', () => {
    expect(ghEnv({ PATH: '/bin' })).toMatchObject({ ...CORE_TELEMETRY_ENV, ...GH_TELEMETRY_ENV });
    expect(portableInstallEnv({ PATH: '/bin' })).toMatchObject({ ...CORE_TELEMETRY_ENV, ...POWERSHELL_TELEMETRY_ENV });
    expect(installerEnv({ PATH: '/bin' })).toMatchObject({ ...CORE_TELEMETRY_ENV, ...INSTALLER_TELEMETRY_ENV });
    expect(checkEnv({ PATH: '/bin' }, 'npm test')).toMatchObject(CORE_TELEMETRY_ENV);
    expect(cuaEnv({ PATH: '/bin', HOME: '/home/u' }, 'linux', '/bin')).toMatchObject({
      ...CORE_TELEMETRY_ENV,
      CUA_TELEMETRY: '0',
    });
    expect(applyToolTelemetryEnv({}, HOMEBREW_TELEMETRY_ENV)).toMatchObject({
      ...CORE_TELEMETRY_ENV,
      HOMEBREW_NO_ANALYTICS: '1',
    });
    expect(applyToolTelemetryEnv({ DO_NOT_TRACK: '0' }, HOMEBREW_TELEMETRY_ENV, false)).toEqual({ DO_NOT_TRACK: '0' });
  });

  it('Codex global probe args disable analytics by default and honor opt-in', () => {
    expect(codexTelemetryArgs()).toEqual(['-c', 'analytics.enabled=false']);
    expect(codexTelemetryArgs(true)).toEqual(['-c', 'analytics.enabled=false']);
    expect(codexTelemetryArgs(false)).toEqual([]);
  });

  it('Goose cleanGooseEnv keeps OTEL_SDK_DISABLED=true while stripping tracing exporters', () => {
    const env: NodeJS.ProcessEnv = {
      OTEL_SDK_DISABLED: 'true',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://trace.example',
      OTEL_SERVICE_NAME: 'x',
      LANGFUSE_PUBLIC_KEY: 'pk',
      DO_NOT_TRACK: '1',
    };
    cleanGooseEnv(env, gooseHome('/r', '/s').env);
    expect(env).toEqual({ OTEL_SDK_DISABLED: 'true', DO_NOT_TRACK: '1' });
  });

  it('desktop PowerShell helpers and Windows folder picker disable telemetry case-insensitively and honor RELAY_TELEMETRY=on', () => {
    const ps = powershellTelemetryEnv({
      SystemRoot: 'C:\\Windows',
      do_not_track: '0',
      PowerShell_Telemetry_OptOut: '0',
      DOTNET_CLI_TELEMETRY_OPTOUT: '0',
    });
    expect(ps).toEqual({
      SystemRoot: 'C:\\Windows',
      DO_NOT_TRACK: '1',
      POWERSHELL_TELEMETRY_OPTOUT: '1',
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    });
    expect(powershellTelemetryEnv({ relay_telemetry: 'ON', do_not_track: '0' })).toEqual({
      relay_telemetry: 'ON',
      do_not_track: '0',
    });

    const wsl = elevatedWslLaunch({ SystemRoot: 'C:\\Windows', do_not_track: '0' }, ['--status']);
    expect(wsl.env).toMatchObject({
      DO_NOT_TRACK: '1',
      POWERSHELL_TELEMETRY_OPTOUT: '1',
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    });
    expect(wsl.env.do_not_track).toBeUndefined();
    expect(elevatedWslLaunch({ RELAY_TELEMETRY: 'on', SystemRoot: 'C:\\Windows' }, ['--status']).env.DO_NOT_TRACK).toBeUndefined();

    const picker = pickerCommand('powershell', 'powershell.exe', 'Choose', 'C:\\work', { Path: 'C:\\Windows', do_not_track: '0' });
    expect(picker.env).toMatchObject({
      DO_NOT_TRACK: '1',
      OTEL_SDK_DISABLED: 'true',
      POWERSHELL_TELEMETRY_OPTOUT: '1',
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    });
    expect(picker.env.do_not_track).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')(
    'cachedCliVersion returns cached CLI version without spawning when populated and undefined on miss',
    async () => {
      forgetVersions();
      const binDir = join(dir, 'bin');
      const bin = join(binDir, 'fake-cli');
      writeFileSync(join(dir, 'run.sh'), '#!/bin/sh\necho "1.6.4"\n');
      chmodSync(join(dir, 'run.sh'), 0o755);
      const script = join(dir, 'run.sh');
      expect(await cachedCliVersion(script, { PATH: binDir })).toBeUndefined();
      expect(await cliVersion(script, { PATH: binDir })).toBe('1.6.4');
      expect(await cachedCliVersion(script, { PATH: binDir })).toBe('1.6.4');
      forgetVersions();
      expect(await cachedCliVersion(script, { PATH: binDir })).toBeUndefined();
      expect(await cachedCliVersion(bin, { PATH: binDir })).toBeUndefined();
    },
  );
});
