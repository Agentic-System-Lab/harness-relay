import { describe, expect, it } from 'vitest';
import {
  EMPTY_CUSTOM_ACP_DRAFT,
  buildCustomAcpEmailReport,
  customAcpDraftFingerprint,
  customAcpDraftProblem,
  customAcpPreviewSlug,
  formatArgsInput,
  groupCustomAcpChecks,
  parseArgsInput,
} from '../src/web/customAcp';
import { REPORT_EMAIL } from '../src/web/report';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import { categoryOf, routeFromHash, sectionId, settingsHref } from '../src/web/route';
import { settingsEntries } from '../src/web/settingsSearch';
import type { CustomAcpHarnessView, CustomAcpProbeReport } from '../src/shared/types';

function sampleReport(overrides: Partial<CustomAcpProbeReport> = {}): CustomAcpProbeReport {
  return {
    checkedAt: 1_700_000_000_000,
    verdict: 'blocked',
    checks: [
      {
        id: 'binary-found',
        category: 'protocol',
        severity: 'blocker',
        status: 'pass',
        title: 'Executable found',
      },
      {
        id: 'jsonrpc-stdio',
        category: 'protocol',
        severity: 'blocker',
        status: 'fail',
        title: 'Clean JSON-RPC on stdio',
        reason: 'Non-JSON stdout lines appeared before the handshake.',
        suggestion: 'Move startup banners to stderr.',
        detail: 'First non-JSON line: Banner from /Users/alice/my-agent/cli.js',
      },
      {
        id: 'safety-own-credentials',
        category: 'safety',
        severity: 'warning',
        status: 'warn',
        title: 'Uses its own ambient credentials',
        reason: 'Runs with host environment credentials.',
        suggestion: 'Support Relay model backends.',
      },
    ],
    capabilities: {
      agentName: 'AcmeAgent',
      agentVersion: '0.4.2',
      modes: [],
      models: [],
      efforts: [],
      sessionResume: false,
      loadSession: false,
      mcpHttp: false,
      imagePrompt: false,
      sandboxOk: false,
      modelVia: 'none',
    },
    diagnostics: {
      platform: 'darwin',
      stderrTail: 'Traceback in /home/bob/agent.py and C:\\Users\\carol\\run.ps1',
    },
    ...overrides,
  };
}

describe('customAcp web helpers', () => {
  it('parses and formats CLI arguments with quotes, escapes, and Windows paths without a shell', () => {
    expect(parseArgsInput('')).toEqual([]);
    expect(parseArgsInput('   ')).toEqual([]);
    expect(parseArgsInput('acp --stdio')).toEqual(['acp', '--stdio']);
    expect(parseArgsInput('acp --config "/path/with spaces/cfg.json" --flag \'a b\'')).toEqual([
      'acp',
      '--config',
      '/path/with spaces/cfg.json',
      '--flag',
      'a b',
    ]);
    expect(parseArgsInput('--msg "say \\"hi\\"" --esc a\\ b')).toEqual(['--msg', 'say "hi"', '--esc', 'a b']);

    // Windows paths (unquoted, quoted with spaces, UNC paths, trailing backslash) keep their backslashes intact.
    expect(parseArgsInput('C:\\Users\\runneradmin\\AppData\\Local\\Temp\\acp.mjs')).toEqual([
      'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\acp.mjs',
    ]);
    expect(parseArgsInput('"C:\\Users\\runneradmin\\AppData\\Local\\Temp\\relay-e2e\\minimal-acp.mjs"')).toEqual([
      'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\relay-e2e\\minimal-acp.mjs',
    ]);
    expect(parseArgsInput('"C:\\Program Files\\My Agent\\acp.mjs" --dir "C:\\My Dir\\\\"')).toEqual([
      'C:\\Program Files\\My Agent\\acp.mjs',
      '--dir',
      'C:\\My Dir\\',
    ]);
    expect(parseArgsInput('"\\\\server\\share\\my folder\\agent.mjs" \\\\server\\share\\plain.mjs')).toEqual([
      '\\\\server\\share\\my folder\\agent.mjs',
      '\\\\server\\share\\plain.mjs',
    ]);

    const cases = [
      ['acp', '--dir', '/my dir/a', '--empty', '', '--quote', 'a"b'],
      ['C:\\Users\\alice\\agent.mjs', 'C:\\Program Files\\My App\\agent.mjs', 'C:\\My Dir\\', 'a\\"b', "it's ok"],
      ['\\\\server\\share\\agent.mjs', '\\\\server\\share\\my folder\\agent.mjs'],
    ];
    for (const argv of cases) {
      expect(parseArgsInput(formatArgsInput(argv))).toEqual(argv);
    }
  });

  it('computes stable draft fingerprints and validates draft inputs', () => {
    const a = customAcpDraftFingerprint({ bin: ' my-agent ', argsText: 'acp --stdio', authMode: 'own' });
    const b = customAcpDraftFingerprint({ bin: 'my-agent', argsText: '  acp   --stdio  ', authMode: 'own' });
    const c = customAcpDraftFingerprint({ bin: 'my-agent', argsText: 'acp --stdio', authMode: 'backend' });
    expect(a).toBe(b);
    expect(a).not.toBe(c);

    expect(customAcpDraftProblem(EMPTY_CUSTOM_ACP_DRAFT, false)).toBe('needBin');
    expect(customAcpDraftProblem({ ...EMPTY_CUSTOM_ACP_DRAFT, bin: 'my-cli' }, true)).toBe('needName');
    expect(customAcpDraftProblem({ ...EMPTY_CUSTOM_ACP_DRAFT, name: 'My CLI', bin: 'my-cli' }, true)).toBeUndefined();
    expect(customAcpPreviewSlug('My Cool Agent!')).toBe('my-cool-agent');
  });

  it('groups probe checks into blockers, warnings, and passed checks', () => {
    const grouped = groupCustomAcpChecks(sampleReport().checks);
    expect(grouped.blockers.map((c) => c.id)).toEqual(['jsonrpc-stdio']);
    expect(grouped.warnings.map((c) => c.id)).toEqual(['safety-own-credentials']);
    expect(grouped.passed.map((c) => c.id)).toEqual(['binary-found']);
  });

  it('builds one-click email reports in both locales with home paths scrubbed and mailto/Gmail links fitted', () => {
    const payloadEn = buildCustomAcpEmailReport(
      {
        name: 'Acme Agent',
        bin: '/Users/alice/bin/acme-acp',
        args: ['--stdio'],
        authMode: 'own',
        report: sampleReport(),
        about: { version: '1.2.3', desktop: false, os: 'macOS 26', node: 'v24.11.0' },
        lang: 'en',
      },
      en,
    );
    expect(payloadEn.to).toBe(REPORT_EMAIL);
    expect(payloadEn.subject).toContain('Acme Agent');
    expect(payloadEn.body).toContain('[jsonrpc-stdio]');
    expect(payloadEn.body).toContain('Move startup banners to stderr.');
    expect(payloadEn.body).toContain('[safety-own-credentials]');
    expect(payloadEn.body).toContain('/Users/<user>/bin/acme-acp');
    expect(payloadEn.body).toContain('/Users/<user>/my-agent/cli.js');
    expect(payloadEn.body).toContain('/home/<user>/agent.py');
    expect(payloadEn.body).toContain('C:\\Users\\<user>\\run.ps1');
    expect(payloadEn.body).not.toContain('alice');
    expect(payloadEn.body).not.toContain('bob');
    expect(payloadEn.body).not.toContain('carol');
    expect(payloadEn.mailto.url).toMatch(/^mailto:/);
    expect(payloadEn.gmail.url).toMatch(/^https:\/\/mail\.google\.com\//);

    // Very long stderr/detail triggers mailto length fitting (`cut: true`) while preserving fullText.
    const longDetail = 'x'.repeat(3000);
    const longPayload = buildCustomAcpEmailReport(
      {
        name: 'Huge',
        bin: 'huge-acp',
        args: [],
        authMode: 'own',
        report: sampleReport({
          checks: [
            {
              id: 'acp-initialize',
              category: 'protocol',
              severity: 'blocker',
              status: 'fail',
              title: 'ACP initialize',
              reason: 'Failed',
              suggestion: longDetail,
            },
          ],
        }),
        lang: 'zh-TW',
      },
      zhTW,
    );
    expect(longPayload.mailto.cut).toBe(true);
    expect(longPayload.mailto.url.length).toBeLessThanOrEqual(2000);
    expect(longPayload.fullText).toContain(longDetail);
  });

  it('routes custom ACP providers to individual member cards and indexes them in Settings search', () => {
    expect(settingsHref('acp:my-agent')).toBe('#/settings/acp:my-agent');
    expect(sectionId('acp:my-agent')).toBe('settings-acp-my-agent');
    expect(routeFromHash('#/settings/acp:my-agent')).toEqual({ page: 'settings', section: 'acp:my-agent' });
    expect(categoryOf('acp:my-agent')).toBe('members');
    // Invalid / reserved custom ACP slugs fall back to Settings root cleanly.
    expect(routeFromHash('#/settings/acp:claude')).toEqual({ page: 'settings' });
    expect(routeFromHash('#/settings/acp:bad slug!')).toEqual({ page: 'settings' });
    expect(routeFromHash('#/settings/custom-acp')).toEqual({ page: 'settings', section: 'custom-acp' });

    const sampleHarness: CustomAcpHarnessView = {
      id: 'qwen-code',
      provider: 'acp:qwen-code',
      name: 'Qwen Code',
      bin: 'qwen',
      args: ['--acp'],
      authMode: 'backend',
      probe: sampleReport({ verdict: 'pass', checks: [] }),
      warningsAcknowledged: false,
      createdAt: 1,
      updatedAt: 1,
    };

    const enEntries = settingsEntries(en, [sampleHarness]);
    const zhEntries = settingsEntries(zhTW, [sampleHarness]);
    const enCustomCard = enEntries.find((e) => e.id === 'custom-acp');
    const zhCustomCard = zhEntries.find((e) => e.id === 'custom-acp');
    expect(enCustomCard?.section).toBe('custom-acp');
    expect(categoryOf(enCustomCard!.section)).toBe('members');
    expect(zhCustomCard?.section).toBe('custom-acp');

    const enMember = enEntries.find((e) => e.id === 'acp:qwen-code');
    const zhMember = zhEntries.find((e) => e.id === 'acp:qwen-code');
    expect(enMember?.section).toBe('acp:qwen-code');
    expect(enMember?.title).toBe('Qwen Code');
    expect(categoryOf(enMember!.section)).toBe('members');
    expect(zhMember?.section).toBe('acp:qwen-code');
    expect(zhMember?.title).toBe('Qwen Code');
  });
});
