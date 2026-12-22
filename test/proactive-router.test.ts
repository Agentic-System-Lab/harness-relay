import { describe, expect, it } from 'vitest';
import type { AccountUsage, ProviderStatus } from '../src/shared/types';
import type { NativeProbe } from '../src/server/native';
import { ProactiveRouter, remainingQuotaPercent, resolveSafeCwd } from '../src/server/proactiveRouter';

function makeStatus(provider: ProviderStatus['provider'], loggedIn = true): ProviderStatus {
  return {
    provider,
    installed: true,
    bin: provider,
    auth: { loggedIn },
    usingStoredApiKey: false,
    accounts: [{ id: '', label: 'Default', auth: { loggedIn }, usingStoredApiKey: false }],
  };
}

describe('ProactiveRouter live-capability orchestration', () => {
  it('resolves cwdHint strictly against known user folders and never trusts arbitrary screenshot paths', () => {
    const convs = [{ cwd: '/Users/dev/harness-relay', updatedAt: 200, agents: [{ name: 'Claude', provider: 'claude' as const }] }];
    const isDir = (p: string) => p === '/Users/dev/harness-relay' || p === '/Users/dev';

    expect(resolveSafeCwd('harness-relay — proactive.ts', convs, '/Users/dev', isDir)).toEqual({
      cwd: '/Users/dev/harness-relay',
      matchedKnown: true,
    });
    expect(resolveSafeCwd('/etc/passwd', convs, '/Users/dev', isDir)).toEqual({
      cwd: '/Users/dev',
      matchedKnown: false,
    });
  });

  it('prefers accounts with healthy quota, matching MCP/skills, and folder habits, while clamping permissions safely', () => {
    const usages: Record<string, AccountUsage> = {
      claude: { provider: 'claude', account: '', limits: [{ minutes: 300, usedPercent: 95 }], checkedAt: 1 }, // 5% left -> deprioritized
      codex: { provider: 'codex', account: '', limits: [{ minutes: 300, usedPercent: 20 }], checkedAt: 1 }, // 80% left
    };
    expect(remainingQuotaPercent(usages.claude)).toBe(5);
    expect(remainingQuotaPercent(usages.codex)).toBe(80);

    const probes: Record<string, NativeProbe> = {
      codex: {
        provider: 'codex',
        checkedAt: 1,
        cwd: '/Users/dev/harness-relay',
        skills: [{ name: 'github-review', description: 'Review PRs' }],
        mcpServers: [{ name: 'github', status: 'connected' }],
        hooks: [],
        memory: [],
        plugins: [],
        agents: [],
        memoryFromFiles: false,
        nativeOff: [],
        nativeItems: {},
        asRun: true,
        problems: [],
      },
    };

    const router = new ProactiveRouter({
      settings: {
        lead: { provider: 'claude', model: '', effort: '' },
        defaultCwd: '/Users/dev',
        defaultExtraCwds: [],
        backends: {} as never,
      },
      providers: {
        peekStatuses: () => [makeStatus('claude'), makeStatus('codex')],
        peekUsage: (p) => usages[p],
      },
      native: {
        peekKnown: (p) => probes[p],
      },
      recentConversations: () => [{ cwd: '/Users/dev/harness-relay', updatedAt: 500, agents: [{ name: 'Codex', provider: 'codex' }] }],
      isEditAllowed: (cwd) => cwd === '/Users/dev/harness-relay',
      isDirectory: () => true,
    });

    const quick = router.route({
      intent: 'code_debug',
      complexity: 'quick',
      needsWrite: true,
      cwdHint: 'harness-relay',
      capabilityHints: ['mcp:github'],
    });
    expect(quick.strategy).toBe('single');
    expect(quick.provider).toBe('codex');
    expect(quick.permission).toBe('worktree-ask');
    expect(quick.matchedTools).toContain('mcp:github');

    // Deep multi-step task escalates to Auto-team; unknown folder clamps to read-only.
    const deep = router.route({
      intent: 'research',
      complexity: 'deep',
      needsWrite: true,
      cwdHint: '/untrusted/random/folder',
      capabilityHints: ['browser', 'web_search'],
    });
    expect(deep.strategy).toBe('auto-team');
    expect(deep.permission).toBe('read-only');
  });
});
