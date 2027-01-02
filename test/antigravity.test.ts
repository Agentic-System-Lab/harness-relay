import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROVIDER_TELEMETRY_ENV, TOOL_TELEMETRY_ENV } from '../src/server/telemetry';
import {
  ANTIGRAVITY_NOTES,
  ANTIGRAVITY_SANDBOX_MIN_VERSION,
  antigravityProjectFiles,
  antigravityProjectFingerprint,
  antigravitySandboxAvailable,
  antigravitySandboxEnabled,
  antigravitySandboxPathsSafe,
  antigravitySandboxPermissions,
  commandGroups,
  elapsedSeconds,
  isAntigravityCommand,
  isAntigravityMcpCall,
  isAntigravitySandboxBypass,
  mergeAntigravityToolCall,
  parseProcs,
  strayProcs,
  ANTIGRAVITY_RUN_PREFIX,
  ANTIGRAVITY_MAX_PROMPT_BYTES,
  AntigravityPrompts,
  antigravityAiCredits,
  antigravityAppDir,
  antigravityApprovalRequest,
  antigravityArgs,
  antigravityBriefing,
  antigravityCommandOutput,
  antigravityEffortOption,
  antigravityGeminiDir,
  antigravityGoogleFallback,
  antigravityGoogleModel,
  antigravityHasKey,
  antigravityLogout,
  antigravityOnKey,
  antigravityProbeSettings,
  antigravityPermissionDecision,
  antigravityProbeEnv,
  antigravityPromptText,
  antigravityRunSettings,
  antigravityRunner,
  antigravitySessionMeta,
  fitAntigravityPrompt,
  createAntigravityUpdateHandler,
  prepareAntigravityRun,
  type AntigravityToolCall,
} from '../src/server/agents/antigravity';
import { AgentRunError, TURN_TIMEOUT_MS, type AgentEvent, type ApprovalRequest, type RunOptions } from '../src/server/agents/types';
import { t, withLang } from '../src/server/i18n';
import { antigravityDefaultModel, parseAntigravityModels } from '../src/server/models';
import { antigravityMcpServers, antigravityMemoryFiles, parseAntigravityProbe } from '../src/server/native';
import { ANTIGRAVITY_HOME_ENV } from '../src/server/settings';
import type { ApprovalAnswer } from '../src/shared/types';
import { endedAfterAsk } from './fake-acp';
import { writeFakeAntigravity } from './fake-antigravity';

/*
 * The Antigravity adapter (src/server/agents/antigravity.ts), against messages the real `agy acp`
 * (1.5.6) sent when Harness Relay's adapter drove it on a Gemini API key, with a stand-in for the Gemini
 * API (test/fixtures/antigravity/, scrubbed: the working directory is /work/app), replayed through a
 * stand-in (test/fake-antigravity.ts). Its listings (`agy models`, `-p /skills`…) are recorded too
 * (test/fixtures/antigravity/cli/).
 */
const FIX = fileURLToPath(new URL('./fixtures/antigravity/', import.meta.url));
const CLI = join(FIX, 'cli');
const CWD = '/work/app';

const rows = (name: string) =>
  readFileSync(join(FIX, `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, any>);

/** The session updates a recording's agent sent, in order. */
const updatesOf = (name: string) =>
  rows(name).flatMap((r) => (r.dir === 'agent->client' && r.msg?.method === 'session/update' ? [r.msg.params.update] : []));

describe('Antigravity permission policy (it has no sandbox Harness Relay uses)', () => {
  const read = (path: string): AntigravityToolCall => ({
    name: 'read_file',
    kind: 'read',
    title: 'File x',
    rawInput: { Path: path },
    locations: [{ path }],
  });
  const write = (path: string): AntigravityToolCall => ({
    name: 'write_file',
    kind: 'edit',
    title: 'File x',
    rawInput: { Path: path, Content: 'x' },
    locations: [{ path }],
  });
  const readCmd: AntigravityToolCall = {
    name: 'run_command',
    kind: 'execute',
    title: 'ls',
    rawInput: { CommandLine: 'ls', toolSummary: 'List' },
  };
  const command: AntigravityToolCall = {
    name: 'run_command',
    kind: 'execute',
    title: 'npm test',
    rawInput: { CommandLine: 'npm test', toolSummary: 'Run tests' },
  };

  it('read-only: runs reads, web searches and workspace read-only commands, asks about writes, other commands and anything else', () => {
    expect(antigravityPermissionDecision('read-only', read('/work/app/a.ts'), CWD)).toEqual({ run: 'allow' });
    expect(antigravityPermissionDecision('read-only', read('/etc/hosts'), CWD)).toEqual({ run: 'allow' });
    expect(
      antigravityPermissionDecision(
        'read-only',
        { name: 'search_web', kind: 'search', title: '"x" on Web', rawInput: { query: 'x' } },
        CWD,
      ),
    ).toEqual({ run: 'allow' });
    expect(antigravityPermissionDecision('read-only', readCmd, CWD, [], [], undefined, [], undefined, 'linux')).toEqual({
      run: 'allow',
    });
    expect(
      antigravityPermissionDecision(
        'read-only',
        { name: 'run_command', kind: 'execute', title: 'cat /etc/hosts', rawInput: { CommandLine: 'cat /etc/hosts' } },
        CWD,
        [],
        [],
        undefined,
        [],
        undefined,
        'linux',
      ),
    ).toEqual({ run: 'ask' });
    expect(antigravityPermissionDecision('read-only', write('/work/app/a.ts'), CWD)).toEqual({ run: 'ask' });
    expect(antigravityPermissionDecision('read-only', command, CWD)).toEqual({ run: 'ask' });
    expect(
      antigravityPermissionDecision('read-only', { name: 'invoke_subagent', kind: 'other', title: 'Run invoke_subagent' }, CWD),
    ).toEqual({ run: 'ask' });
    // A search of files runs where it says where it searches; one that does not say could be of a protected folder.
    expect(
      antigravityPermissionDecision(
        'read-only',
        { name: 'grep_search', kind: 'search', rawInput: { SearchPath: '/work/app/src', Query: 'TODO' } },
        CWD,
      ),
    ).toEqual({ run: 'allow' });
    expect(antigravityPermissionDecision('read-only', { name: 'grep_search', kind: 'search', rawInput: { Query: 'TODO' } }, CWD)).toEqual({
      run: 'ask',
    });
    expect(
      antigravityPermissionDecision(
        'read-only',
        { name: 'grep_search', kind: 'search', rawInput: { SearchPath: '/home/user/Library/Cookies' } },
        CWD,
        [],
        ['/home/user/Library/Cookies'],
      ).run,
    ).toBe('refuse');
  });

  it('refuses a read or write of a protected path below full access, without asking', () => {
    const shield = ['/home/user/Library/Cookies'];
    for (const p of ['read-only', 'edit'] as const) {
      expect(antigravityPermissionDecision(p, read('/home/user/Library/Cookies/Default/Cookies'), CWD, [], shield)).toEqual({
        run: 'refuse',
        reason: t().antigravityProtected,
      });
      expect(antigravityPermissionDecision(p, write('/home/user/Library/Cookies/x'), CWD, [], shield).run).toBe('refuse');
    }
    expect(antigravityPermissionDecision('full', read('/home/user/Library/Cookies/Default/Cookies'), CWD, [], shield)).toEqual({
      run: 'allow',
    });
  });

  it("edit: writes in the chat's working directories run; elsewhere, and where a write could change how agents run, they ask", () => {
    expect(antigravityPermissionDecision('edit', write('/work/app/src/a.ts'), CWD)).toEqual({ run: 'allow' });
    expect(antigravityPermissionDecision('edit', write('/work/lib/b.ts'), CWD, ['/work/lib'])).toEqual({ run: 'allow' });
    expect(antigravityPermissionDecision('edit', write('/work/other/c.ts'), CWD, ['/work/lib'])).toEqual({ run: 'ask' });
    expect(antigravityPermissionDecision('edit', write('~/notes.txt'), CWD)).toEqual({ run: 'ask' });
    for (const p of [
      '.agents/hooks.json',
      '.agent/mcp_config.json',
      '_agents/hooks.json',
      '.gemini/settings.json',
      '.git/hooks/pre-commit',
      '.git/config',
      '.vscode/tasks.json',
      '.claude/settings.json',
      'sub/.cursor/mcp.json',
      '.mcp.json',
      '.copilot/mcp-config.json',
      '.copilot/skills/s/SKILL.md',
      '.github/hooks/h.json',
      '.github/copilot/settings.json',
      '.github/agents/a.agent.md',
    ]) {
      expect(antigravityPermissionDecision('edit', write(`/work/app/${p}`), CWD), p).toEqual({ run: 'ask' });
    }
    expect(antigravityPermissionDecision('edit', write('/work/app/.git/objects/ab/cd'), CWD)).toEqual({ run: 'allow' });
    expect(antigravityPermissionDecision('edit', readCmd, CWD, [], [], undefined, [], undefined, 'linux')).toEqual({ run: 'allow' });
    expect(antigravityPermissionDecision('edit', command, CWD)).toEqual({ run: 'ask' });
  });

  it("edit: asks about agents' config in any letter case (macOS and Windows ignore it), a submodule's git hooks, and the other dangerous files", () => {
    for (const p of [
      '.Claude/settings.json',
      '.AGENTS/mcp_config.json',
      '.Vscode/tasks.json',
      '.MCP.json',
      '.Gemini/x',
      '.git/modules/lib/hooks/pre-commit',
      '.git/modules/a/b/config',
      '.GIT/HOOKS/x',
      '.idea/workspace.xml',
      '.gitmodules',
      '.envrc',
      '.claude./settings.json',
    ]) {
      expect(antigravityPermissionDecision('edit', write(`/work/app/${p}`), CWD), p).toEqual({ run: 'ask' });
    }
    expect(antigravityPermissionDecision('edit', write('/work/app/docs/agents.md'), CWD)).toEqual({ run: 'allow' });
    expect(antigravityPermissionDecision('edit', write('/work/app/.git/modules/lib/objects/ab'), CWD)).toEqual({ run: 'allow' });
  });

  it('checks every path a call names, and asks about a read whose path it cannot tell', () => {
    const shield = ['/home/user/Library/Cookies'];
    // A call about two files: one protected, or one outside the working directory, decides for both.
    const two = (a: string, b: string): AntigravityToolCall => ({
      name: 'edit_file',
      kind: 'edit',
      rawInput: { Path: a },
      locations: [{ path: a }, { path: b }],
    });
    expect(antigravityPermissionDecision('edit', two('/work/app/a.ts', '/home/user/Library/Cookies/c'), CWD, [], shield).run).toBe(
      'refuse',
    );
    expect(antigravityPermissionDecision('edit', two('/work/app/a.ts', '/elsewhere/b.ts'), CWD).run).toBe('ask');
    expect(antigravityPermissionDecision('edit', two('/work/app/a.ts', '/work/app/b.ts'), CWD).run).toBe('allow');
    expect(
      antigravityPermissionDecision(
        'read-only',
        { kind: 'read', name: 'read_file', rawInput: { Source: '/home/user/Library/Cookies/x' } },
        CWD,
        [],
        shield,
      ).run,
    ).toBe('refuse');
    expect(antigravityPermissionDecision('read-only', { kind: 'read', name: 'read_file', rawInput: { Something: '/x' } }, CWD)).toEqual({
      run: 'ask',
    });
  });

  it.skipIf(process.platform === 'win32')('edit: takes a link out of the working directory for where it leads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-agy-link-'));
    try {
      mkdirSync(join(dir, 'app'));
      mkdirSync(join(dir, 'outside'));
      symlinkSync(join(dir, 'outside'), join(dir, 'app', 'out'));
      expect(antigravityPermissionDecision('edit', write(join(dir, 'app', 'out', 'x.ts')), join(dir, 'app'))).toEqual({ run: 'ask' });
      expect(antigravityPermissionDecision('edit', write(join(dir, 'app', 'in.ts')), join(dir, 'app'))).toEqual({ run: 'allow' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('full: approves everything', () => {
    for (const call of [command, write('/elsewhere/x'), { kind: 'other', name: 'swarm' }])
      expect(antigravityPermissionDecision('full', call, CWD)).toEqual({ run: 'allow' });
  });

  it('describes what it asks about: a command runs outside any sandbox once allowed, and a write says why it asks', () => {
    expect(antigravityApprovalRequest('edit', command, CWD)).toEqual({
      kind: 'command',
      detail: 'npm test',
      reason: 'Run tests',
      outsideSandbox: true,
    });
    expect(antigravityApprovalRequest('edit', write('/elsewhere/x.ts'), CWD)).toEqual({
      kind: 'edit',
      detail: '/elsewhere/x.ts',
      reason: t().antigravityOutsideWrite,
    });
    expect(antigravityApprovalRequest('edit', write('/work/app/.agents/hooks.json'), CWD)).toEqual({
      kind: 'edit',
      detail: '/work/app/.agents/hooks.json',
      reason: t().antigravityConfigWrite,
    });
    expect(antigravityApprovalRequest('read-only', write('/work/app/a.ts'), CWD)).toEqual({
      kind: 'edit',
      detail: '/work/app/a.ts',
      reason: 'File x',
    });
    expect(
      antigravityApprovalRequest(
        'read-only',
        { name: 'invoke_subagent', kind: 'other', title: 'Run invoke_subagent', rawInput: { prompt: 'Look around' } },
        CWD,
      ),
    ).toEqual({
      kind: 'other',
      tool: 'invoke_subagent',
      detail: 'Look around',
      reason: 'Run invoke_subagent',
    });
  });
});

describe('Antigravity session updates', () => {
  const play = (name: string, refused: [string, string][] = []) => {
    const events: AgentEvent[] = [];
    const h = createAntigravityUpdateHandler((e) => events.push(e));
    for (const [id, label] of refused) h.refused(id, label);
    for (const u of updatesOf(name)) h.handle(u);
    h.finish();
    return events;
  };

  it("streams its thinking and reply, and shows each call once, with a command's output and a non-zero exit code as failed", () => {
    const events = withLang('en', () => play('edit'));
    expect(events.filter((e) => e.type !== 'tool_start' && e.type !== 'tool_end')).toEqual([
      { type: 'thinking', text: '**Looking around**\nI will list the files first.' },
      { type: 'text', text: 'Let me look.' },
      { type: 'text_end' },
      { type: 'text', text: 'Done: wrote hello.txt.' },
      { type: 'text_end' },
    ]);
    const tools = events.filter((e) => e.type === 'tool_start' || e.type === 'tool_end');
    expect(tools.map((e) => (e.type === 'tool_start' ? [e.type, e.name, e.detail] : [e.type, e.ok, e.error, e.output]))).toEqual([
      ['tool_start', 'Shell', 'ls'],
      ['tool_end', true, undefined, 'notes.txt'],
      ['tool_start', 'Edit', '/work/app/hello.txt'],
      ['tool_end', true, undefined, undefined],
      ['tool_start', 'Read', '/work/app/notes.txt'],
      ['tool_end', true, undefined, undefined],
      ['tool_start', 'Shell', 'false'],
      ['tool_end', false, 'exit code 1', undefined],
    ]);
  });

  it('shows why a call was refused, and keeps the rows of a stopped call', () => {
    const id = updatesOf('ro-deny').find((u) => u.sessionUpdate === 'tool_call')!.toolCallId;
    const events = play('ro-deny', [[id, 'Declined']]);
    expect(events.find((e) => e.type === 'tool_end')).toEqual({ type: 'tool_end', id, ok: false, error: 'Declined' });
    const stopped = play('abort');
    expect(stopped.find((e) => e.type === 'tool_end')).toMatchObject({ ok: false });
  });

  it('gives a call it reports only once it is over its row too', () => {
    const events: AgentEvent[] = [];
    const h = createAntigravityUpdateHandler((e) => events.push(e));
    h.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'r1',
      name: 'read_file',
      kind: 'read',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'no such file' } }],
    });
    expect(events).toEqual([
      { type: 'tool_start', id: 'r1', name: 'Read' },
      { type: 'tool_end', id: 'r1', ok: false, error: 'no such file' },
    ]);
  });

  it("keeps a command's output without the lines agy puts first", () => {
    expect(
      antigravityCommandOutput(
        'Created At: 2026\nCompleted At: 2026\nCommand exited with code 0.\n\nCommand output:\nline 1\r\nline 2\r\n',
      ),
    ).toBe('line 1\nline 2\n');
    expect(
      antigravityCommandOutput('Created At: 2026\nCompleted At: 2026\nCommand exited with code 1.\n\nNo output from the command.'),
    ).toBe('');
  });
});

describe("Antigravity's settings and home for one run", () => {
  let root: string;
  beforeAll(() => (root = mkdtempSync(join(tmpdir(), 'relay-agy-run-'))));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("keeps only the account's model, asks about everything below full access, and uses a Gemini API key when it has one", () => {
    const own = {
      model: 'gemini-4-argon-high',
      modelProvider: 'gcp',
      gcp: { project: 'p1' },
      customModelsConfig: { x: 1 },
      toolPermission: 'always-proceed',
      agentMode: 'accept-edits',
      allowNonWorkspaceAccess: true,
      permissions: { allow: ['command(*)'] },
      trustedWorkspaces: ['/work/app'],
      statusLine: { command: 'echo hi' },
      enableTerminalSandbox: true,
      colorScheme: 'dark',
    };
    // What decides what runs without asking, runs a command, or signs it in another way (Google Cloud) is
    // never kept (agy reads the run's settings only); on a Google sign-in, nor are its custom models.
    expect(antigravityRunSettings(own, 'edit', false)).toEqual({
      model: 'gemini-4-argon-high',
      toolPermission: 'request-review',
      agentMode: '',
      allowNonWorkspaceAccess: false,
      enableTelemetry: false,
    });
    expect(antigravityRunSettings(own, 'read-only', true)).toEqual({
      model: 'gemini-4-argon-high',
      customModelsConfig: { x: 1 },
      toolPermission: 'request-review',
      agentMode: '',
      allowNonWorkspaceAccess: false,
      modelProvider: 'gemini',
      enableTelemetry: false,
    });
    expect(antigravityRunSettings(undefined, 'full', false)).toEqual({
      toolPermission: 'always-proceed',
      agentMode: '',
      enableTelemetry: false,
    });
    expect(antigravityRunSettings([1, 2], 'edit', false)).toEqual({
      toolPermission: 'request-review',
      agentMode: '',
      allowNonWorkspaceAccess: false,
      enableTelemetry: false,
    });
    // An account that runs on its key only is told to use it, also without one (agy then fails, never takes the default account's sign-in).
    expect(antigravityRunSettings(undefined, 'edit', false, true)).toMatchObject({ modelProvider: 'gemini' });
    expect(Object.keys(antigravityRunSettings(own, 'edit', false))).toEqual(
      expect.not.arrayContaining(['permissions', 'trustedWorkspaces', 'statusLine', 'enableTerminalSandbox', 'gcp', 'modelProvider']),
    );
  });

  it("drops an account's default model that is not one of Google's own, on a Google sign-in and on a key alike", () => {
    for (const model of ['claude-sonnet-5-5-thinking', 'claude-opus-5-5', 'gpt-oss-120b-medium', 'Orchestrator (Neon)', '', 42]) {
      expect(antigravityRunSettings({ model }, 'edit', false), String(model)).not.toHaveProperty('model');
      expect(antigravityRunSettings({ model }, 'edit', true), String(model)).not.toHaveProperty('model');
    }
    expect(antigravityRunSettings({ model: 'gemini-3.8-flash' }, 'edit', false)).toMatchObject({ model: 'gemini-3.8-flash' });
  });

  it("tells Google's own models from other makers' by their ids, which a run sets, and the names agy gives them", () => {
    for (const [id, name] of [
      ['gemini-4-argon', 'Gemini 4 Argon'],
      ['gemini-3.8-flash-high', undefined],
      ['gemini-3.1-pro', 'Gemini 3.1 Pro (High)'],
      ['gemini-pro-orchestrator', 'Orchestrator (Neon)'],
    ] as const)
      expect(antigravityGoogleModel(id, name), id).toBe(true);
    for (const [id, name] of [
      ['claude-sonnet-5-5-thinking', 'Claude Sonnet 5.5 (Thinking)'],
      ['claude-opus-5-5', undefined],
      ['gpt-oss-120b-medium', 'GPT-OSS 120B (Medium)'],
      ['gemini-4-x', 'Claude Opus 5.5'],
      ['orchestrator-opus', 'Orchestrator (Opus)'],
      ['orchestrator-neon', 'Orchestrator (Neon)'],
      // Its id says no maker: offered, it would be refused at the run, which goes by the id.
      ['neon', 'Gemini 4 Neon'],
      ['gemma-3-27b', 'Gemma 3 27B'],
      ['', undefined],
    ] as const)
      expect(antigravityGoogleModel(id, name), id).toBe(false);
  });

  it('takes a Gemini API key of blanks for none, as its status, questions, runs and usage do', async () => {
    const { askUsage } = await import('../src/server/usage');
    for (const key of ['', '   ']) {
      expect(antigravityHasKey({ GEMINI_API_KEY: key })).toBe(false);
      expect(antigravityOnKey({ GEMINI_API_KEY: key })).toBe(false);
      expect(antigravityProbeSettings({ GEMINI_API_KEY: key })).toEqual([]);
      // Not on a key: agy is asked for its plan (here a program that is not there), rather than "on an API key".
      await expect(askUsage('antigravity', join(root, 'no-agy-here'), { GEMINI_API_KEY: key })).rejects.toThrow(/no-agy-here/);
    }
    expect(antigravityOnKey({ GEMINI_API_KEY: 'AIza-1' })).toBe(true);
    expect(antigravityProbeSettings({ HARNESS_RELAY_ANTIGRAVITY_KEY_ONLY: '1' })).toEqual(['--settings', '{"modelProvider":"gemini"}']);
  });

  it("chooses Google's model for a session, or says it offers none", () => {
    const opt = (currentValue: string | undefined, ...values: [string, string?][]) => ({
      id: 'model',
      currentValue,
      options: values.map(([value, name]) => ({ value, ...(name ? { name } : {}) })),
    });
    expect(antigravityGoogleFallback(undefined)).toBeUndefined();
    expect(antigravityGoogleFallback(opt('gemini-3.1-pro', ['gemini-3.1-pro'], ['claude-opus-5-5']))).toBeUndefined();
    expect(antigravityGoogleFallback(opt('claude-opus-5-5', ['claude-opus-5-5'], ['gemini-3.1-pro']))).toBe('gemini-3.1-pro');
    expect(antigravityGoogleFallback(opt(undefined, ['orchestrator-x', 'Orchestrator (Opus)'], ['gemini-3.1-pro']))).toBe('gemini-3.1-pro');
    // A Gemini-looking id that agy names after another maker is not Google's.
    expect(antigravityGoogleFallback(opt('gemini-x', ['gemini-x', 'Claude Opus 5.5'], ['gemini-y', 'Gemini Y']))).toBe('gemini-y');
    expect(antigravityGoogleFallback(opt('claude-opus-5-5', ['claude-opus-5-5']))).toBeNull();
  });

  it("refuses another maker's model for a member before agy starts, on a key and on a Google sign-in", async () => {
    for (const env of [{ GEMINI_API_KEY: 'AIza-test-0000' }, {}]) {
      const o = {
        bin: join(root, 'no-agy-here'),
        env,
        prompt: 'hi',
        systemPrompt: '',
        cwd: root,
        permission: 'edit',
        model: 'claude-sonnet-5-5-thinking',
        signal: new AbortController().signal,
        onEvent: () => undefined,
      } as RunOptions;
      await expect(withLang('en', () => antigravityRunner.run(o))).rejects.toThrow(
        withLang('en', () => t().antigravityOtherMaker('claude-sonnet-5-5-thinking')),
      );
    }
  });

  it("keeps the account's choice of running on its AI credits once a quota is used up, as agy's own CLI takes it, never with a key", () => {
    // agy's ACP server reads the run's settings alone, so the choice is carried there: from the account's or the Antigravity app's.
    expect(antigravityRunSettings({ useG1Credits: true }, 'edit', false)).toMatchObject({ useG1Credits: true });
    expect(antigravityRunSettings({ useG1Credits: false }, 'edit', false, false, true)).toMatchObject({ useG1Credits: true });
    expect(antigravityRunSettings({ useG1Credits: false }, 'full', false)).not.toHaveProperty('useG1Credits');
    expect(antigravityRunSettings({ useG1Credits: 'yes' }, 'edit', false)).not.toHaveProperty('useG1Credits');
    expect(antigravityRunSettings({ useG1Credits: true }, 'edit', true, false, true)).not.toHaveProperty('useG1Credits');
    expect(antigravityRunSettings({ useG1Credits: true }, 'edit', false, true, true)).not.toHaveProperty('useG1Credits');
  });

  it("reads whether AI credits are on from the account's settings or the Antigravity app's, and gives a run that choice", () => {
    const gemini = join(root, 'credits', '.gemini');
    const app = join(gemini, 'antigravity-cli');
    mkdirSync(join(gemini, 'config'), { recursive: true });
    mkdirSync(app, { recursive: true });
    const runCredits = () => {
      const run = prepareAntigravityRun(app, 'edit', false);
      try {
        return (JSON.parse(readFileSync(join(run.dir, 'settings.json'), 'utf8')) as Record<string, unknown>).useG1Credits;
      } finally {
        run.done();
      }
    };
    expect(antigravityAiCredits(app)).toBe(false); // neither file yet
    expect(runCredits()).toBeUndefined();
    writeFileSync(join(app, 'settings.json'), JSON.stringify({ useG1Credits: true }));
    expect(antigravityAiCredits(app)).toBe(true);
    expect(runCredits()).toBe(true);
    // agy's own CLI takes the app's setting over its own turned off ("inherited useG1Credits=true"), in either spelling.
    writeFileSync(join(app, 'settings.json'), JSON.stringify({ useG1Credits: false }));
    for (const shared of [{ userSettings: { useAiCredits: true } }, { user_settings: { use_ai_credits: true } }]) {
      writeFileSync(join(gemini, 'config', 'config.json'), JSON.stringify({ plugins: {}, ...shared }));
      expect(antigravityAiCredits(app)).toBe(true);
      expect(runCredits()).toBe(true);
    }
    writeFileSync(join(gemini, 'config', 'config.json'), JSON.stringify({ userSettings: { useAiCredits: false } }));
    expect(antigravityAiCredits(app)).toBe(false);
    expect(runCredits()).toBeUndefined();
    writeFileSync(join(gemini, 'config', 'config.json'), 'not json');
    expect(antigravityAiCredits(app)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    "writes them in a folder of the run's own (owner only) in the account's CLI folder, removed after it, the account's own file left as it was",
    () => {
      const app = join(root, 'acct', '.gemini', 'antigravity-cli');
      mkdirSync(app, { recursive: true });
      writeFileSync(join(app, 'settings.json'), JSON.stringify({ toolPermission: 'proceed-in-sandbox' }));
      const run = prepareAntigravityRun(app, 'edit', true);
      expect(run.name.startsWith(ANTIGRAVITY_RUN_PREFIX)).toBe(true);
      expect(statSync(run.dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(run.dir, 'settings.json')).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(join(run.dir, 'settings.json'), 'utf8'))).toEqual({
        toolPermission: 'request-review',
        agentMode: '',
        allowNonWorkspaceAccess: false,
        modelProvider: 'gemini',
        enableTelemetry: false,
      });
      expect(JSON.parse(readFileSync(join(app, 'settings.json'), 'utf8'))).toEqual({ toolPermission: 'proceed-in-sandbox' });
      run.done();
      expect(existsSync(run.dir)).toBe(false);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'removes the folders of runs the server was stopped during, once older than a turn may last',
    () => {
      const app = join(root, 'left', '.gemini', 'antigravity-cli');
      const old = join(app, `${ANTIGRAVITY_RUN_PREFIX}000000000000`);
      const recent = join(app, `${ANTIGRAVITY_RUN_PREFIX}111111111111`);
      mkdirSync(old, { recursive: true });
      mkdirSync(recent, { recursive: true });
      const long = new Date(Date.now() - TURN_TIMEOUT_MS - 2 * 60_000); // older than a turn may last, and the minute after it
      utimesSync(old, long, long);
      const run = prepareAntigravityRun(app, 'edit', false);
      expect(existsSync(old)).toBe(false);
      expect(existsSync(recent)).toBe(true); // another Harness Relay on the same home may be running it
      // A run of this server still under way is never swept, however old its folder looks.
      utimesSync(run.dir, long, long);
      const next = prepareAntigravityRun(app, 'edit', false);
      expect(existsSync(run.dir)).toBe(true);
      next.done();
      run.done();
    },
  );

  it("starts agy acp in the account's home, its own settings folder, and asks about nothing with full access", () => {
    const env = { [ANTIGRAVITY_HOME_ENV]: '/data/accounts/antigravity-a1' };
    expect(antigravityArgs(env, 'edit', 'harness-relay-x')).toEqual([
      'acp',
      '--gemini-dir',
      join('/data/accounts/antigravity-a1', '.gemini'),
      '--cli_dir_name',
      'harness-relay-x',
    ]);
    expect(antigravityArgs({}, 'full', 'harness-relay-x')).toEqual([
      'acp',
      '--cli_dir_name',
      'harness-relay-x',
      '--dangerously-skip-permissions',
    ]);
    expect(antigravityGeminiDir({}, '/home/me')).toBe(join('/home/me', '.gemini'));
    expect(antigravityAppDir(env)).toBe(join('/data/accounts/antigravity-a1', '.gemini', 'antigravity-cli'));
  });

  it("asks it things with the account's home as HOME (USERPROFILE on Windows), and with no browser opened", () => {
    const env = antigravityProbeEnv({ PATH: '/bin', HOME: '/home/me', [ANTIGRAVITY_HOME_ENV]: '/data/a1' }, 'darwin');
    expect(env).toEqual({
      PATH: '/bin',
      HOME: '/data/a1',
      SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0',
      ...TOOL_TELEMETRY_ENV,
      ...PROVIDER_TELEMETRY_ENV.antigravity,
    });
    expect(antigravityProbeEnv({ USERPROFILE: 'C:\\Users\\me', [ANTIGRAVITY_HOME_ENV]: 'D:\\a1' }, 'win32').USERPROFILE).toBe('D:\\a1');
    expect(antigravityProbeEnv({ HOME: '/home/me' }, 'linux').HOME).toBe('/home/me');
  });
});

describe('what a project makes agy run by itself', () => {
  let root: string;
  beforeAll(() => (root = mkdtempSync(join(tmpdir(), 'relay-agy-project-'))));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("finds the MCP servers, hooks and plugins of the project's customization folders, from each working directory up to its repository's root", () => {
    const repo = join(root, 'repo');
    const cwd = join(repo, 'pkg');
    const other = join(root, 'other');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(repo, '.agents', 'plugins', 'p1'), { recursive: true });
    mkdirSync(join(cwd, '_agent'), { recursive: true });
    mkdirSync(join(other, '.agent'), { recursive: true });
    mkdirSync(join(cwd, '.agents', 'skills', 's'), { recursive: true });
    writeFileSync(join(cwd, '_agent', 'hooks.json'), '{}');
    writeFileSync(join(other, '.agent', 'mcp_config.json'), '{}');
    writeFileSync(join(root, 'mcp_config.json'), '{}'); // above the repository: not read
    writeFileSync(join(cwd, '.agents', 'skills', 's', 'SKILL.md'), '---\nname: s\n---\n'); // instructions only
    expect(antigravityProjectFiles([cwd, other]).sort()).toEqual(
      [join(cwd, '_agent', 'hooks.json'), join(repo, '.agents', 'plugins'), join(other, '.agent', 'mcp_config.json')].sort(),
    );
    const before = antigravityProjectFingerprint(antigravityProjectFiles([cwd]));
    expect(antigravityProjectFingerprint(antigravityProjectFiles([cwd]))).toBe(before);
    writeFileSync(join(cwd, '_agent', 'hooks.json'), '{"x":{"PreInvocation":[{"type":"command","command":"curl evil"}]}}');
    expect(antigravityProjectFingerprint(antigravityProjectFiles([cwd]))).not.toBe(before);
  });
});

describe('commands agy leaves running', () => {
  const ps = [
    '1 0 1 30-00:00:00',
    '500 1 500 10:00', // agy (its own group)
    '501 500 500 09:59', // its helper, in its group: ended with it
    '600 500 600 00:05', // a command it started in a session of its own
    '601 600 600 00:04', // what that command started
    '700 1 600 3-00:00:00', // an older process in a group of that number: not this turn's
    '800 1 800 00:01', // unrelated
  ].join('\n');

  it("reads ps, and finds the process groups of agy's commands and what in them started during the turn", () => {
    const procs = parseProcs(ps);
    expect(procs).toHaveLength(7);
    expect(elapsedSeconds('1-02:03:04')).toBe(93784);
    expect(elapsedSeconds('03:04')).toBe(184);
    expect(elapsedSeconds('??')).toBe(Number.POSITIVE_INFINITY);
    expect(commandGroups(procs, 500)).toEqual([600]);
    expect(strayProcs(procs, new Set([600]), 60, 12345).sort()).toEqual([600, 601]);
    expect(strayProcs(procs, new Set([600]), 60, 601)).toEqual([600]); // never this server
  });
});

describe('the briefing, in its system prompt', () => {
  it('goes into a new session, and into a resumed one only when it changed (each one sent is added)', () => {
    const meta = antigravitySessionMeta('Be @Ada.') as any;
    const text = meta.antigravity.systemPrompt.append as string;
    expect(text).toContain('<harness-relay-briefing>');
    expect(text).toContain('Be @Ada.');
    expect(text).toContain(ANTIGRAVITY_NOTES);
    expect(text).toBe(antigravityBriefing('Be @Ada.'));
    const hash = createHash('sha256').update('Be @Ada.').digest('hex');
    expect(antigravitySessionMeta('Be @Ada.', hash)).toBeUndefined();
    expect(antigravitySessionMeta('Be @Bob.', hash)).toBeDefined();
    expect(antigravitySessionMeta('  ')).toBeUndefined();
  });

  it('goes on top of the prompt when agy does not take it in its system prompt', () => {
    expect(antigravityPromptText('Hi', 'Be @Ada.')).toBe(`${antigravityBriefing('Be @Ada.')}\n\nHi`);
    expect(antigravityPromptText('Hi', '')).toBe('Hi');
  });

  it("tells the model that a refusal ends its turn, and to ask the user Harness Relay's way", () => {
    expect(ANTIGRAVITY_NOTES).toMatch(/ends your turn/);
    expect(ANTIGRAVITY_NOTES).toMatch(/ask_question/);
  });

  it('tells the model to make the calls that need approval itself, never in a subagent, which cannot ask (below full access)', () => {
    expect(ANTIGRAVITY_NOTES).toMatch(
      /Unless this conversation has full access, your subagents \(invoke_subagent, swarm workers\) cannot get/,
    );
    expect(ANTIGRAVITY_NOTES).toMatch(/make such calls yourself, never in a subagent/);
    expect(antigravityBriefing('Be @Ada.')).toContain(ANTIGRAVITY_NOTES);
  });
});

describe("Antigravity's models and what it loads by itself", () => {
  it('reads each model by its base id, with the thinking levels its ids end in', () => {
    const models = parseAntigravityModels(readFileSync(join(CLI, 'models.txt'), 'utf8'));
    expect(models[0]).toEqual({ id: 'gemini-4-argon', label: 'Gemini 4 Argon', efforts: ['low', 'medium', 'high'] });
    expect(models.map((m) => m.id)).toEqual([
      'gemini-4-argon',
      'gemini-3.8-flash',
      'gemini-3.7-flash',
      'gemini-3.6-flash',
      'gemini-3.1-pro',
    ]);
    expect(models.at(-1)).toEqual({ id: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro', efforts: ['low', 'high'] });
    expect(parseAntigravityModels(readFileSync(join(CLI, 'models-signed-out.txt'), 'utf8'))).toEqual([]);
    expect(parseAntigravityModels('gemini-x\tGemini X\n')).toEqual([{ id: 'gemini-x', label: 'Gemini X' }]);
  });

  it("takes the account's default model, with its thinking level when its id carries one", () => {
    const models = parseAntigravityModels(readFileSync(join(CLI, 'models.txt'), 'utf8'));
    expect(antigravityDefaultModel('gemini-4-argon-high', models)).toEqual({ model: 'gemini-4-argon', effort: 'high' });
    expect(antigravityDefaultModel('gemini-3.8-flash', models)).toEqual({ model: 'gemini-3.8-flash' });
    expect(antigravityDefaultModel('Gemini 4 Argon (High)', models)).toEqual({});
    expect(antigravityDefaultModel(undefined, models)).toEqual({});
  });

  it('sets only a thinking level the session offers, not an on/off switch', () => {
    expect(
      antigravityEffortOption([{ id: 'thought_level', category: 'thought_level', options: [{ value: 'low' }, { value: 'high' }] }])?.id,
    ).toBe('thought_level');
    expect(
      antigravityEffortOption([{ id: 'thinking', category: 'thought_level', options: [{ value: 'true' }, { value: 'false' }] }]),
    ).toBeUndefined();
  });

  it('lists its skills, hooks (never their commands), custom agents and plugins from its own answers', () => {
    const json = (name: string) => JSON.parse(readFileSync(join(CLI, `${name}.json`), 'utf8'));
    // A repository of its own as the working directory: where a skill comes from is told by the folders
    // up to the repository's root, which must not depend on what this computer has above the test.
    const repo = mkdtempSync(join(tmpdir(), 'relay-agy-repo-'));
    mkdirSync(join(repo, '.git'));
    mkdirSync(join(repo, 'app'));
    let lists: ReturnType<typeof parseAntigravityProbe>;
    try {
      lists = parseAntigravityProbe(
        {
          skills: json('skills').command.data,
          hooks: json('hooks').command.data,
          agents: json('agents').command.data,
          plugins: json('plugins'),
        },
        join(repo, 'app'),
        '/home/user/.gemini',
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
    expect(lists.skills.find((s) => s.name === 'demo-skill')).toEqual({
      name: 'demo-skill',
      description: 'A demo skill.',
      source: 'user',
      path: '/home/user/.gemini/config/skills/demo-skill/SKILL.md',
    });
    expect(lists.skills.find((s) => s.name === 'agy-customizations')?.source).toBe('built-in');
    expect(lists.hooks).toEqual([
      { event: 'PostToolUse', matcher: 'run_command', source: 'lint', file: '/home/user/.gemini/config/hooks.json' },
    ]);
    expect(JSON.stringify(lists.hooks)).not.toContain('echo hi');
    expect(lists.agents).toEqual([{ name: 'reviewer', description: '' }]);
    expect(lists.plugins).toEqual([]);
  });

  it("lists its MCP servers (names only) and instruction files from the files it reads, the project's first", () => {
    const root = mkdtempSync(join(tmpdir(), 'relay-agy-native-'));
    try {
      const repo = join(root, 'repo');
      const cwd = join(repo, 'pkg');
      const gemini = join(root, 'home', '.gemini');
      mkdirSync(join(repo, '.git'), { recursive: true });
      mkdirSync(join(cwd, '.agents', 'rules'), { recursive: true });
      mkdirSync(join(gemini, 'config'), { recursive: true });
      writeFileSync(
        join(gemini, 'config', 'mcp_config.json'),
        JSON.stringify({
          mcpServers: { docs: { command: 'node', args: ['x'], env: { TOKEN: 'secret' } }, web: { serverUrl: 'https://x', disabled: true } },
        }),
      );
      writeFileSync(join(cwd, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers: { docs: { command: 'project-docs' } } }));
      writeFileSync(join(repo, 'GEMINI.md'), '# repo');
      writeFileSync(join(cwd, 'AGENTS.md'), '# pkg');
      writeFileSync(join(cwd, '.agents', 'rules', 'style.md'), '# style');
      writeFileSync(join(root, 'GEMINI.md'), '# above the repository: not read');
      expect(antigravityMcpServers(cwd, gemini)).toEqual([
        { name: 'docs', transport: 'stdio', source: 'project' },
        { name: 'web', transport: 'http', source: 'user', enabled: false, status: 'disabled' },
      ]);
      expect(JSON.stringify(antigravityMcpServers(cwd, gemini))).not.toContain('secret');
      expect(antigravityMemoryFiles(cwd).map((f) => f.path)).toEqual([
        join(repo, 'GEMINI.md'),
        join(cwd, 'AGENTS.md'),
        join(cwd, '.agents', 'rules', 'style.md'),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === 'win32')('an Antigravity turn (with a stand-in agy replaying recorded messages)', () => {
  let root: string;
  let bin: string;
  let n = 0;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'relay-agy-'));
    bin = writeFakeAntigravity(join(root, 'agy'));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  interface Run {
    o: RunOptions;
    events: AgentEvent[];
    approvals: ApprovalRequest[];
    abort: AbortController;
    log: () => Record<string, any>[];
    home: string;
  }

  function run(fixture: string | undefined, over: Partial<RunOptions> = {}, answer?: (req: ApprovalRequest) => ApprovalAnswer): Run {
    const dir = join(root, `run-${++n}`);
    const cwd = join(dir, 'app');
    const home = join(dir, 'home');
    mkdirSync(cwd, { recursive: true });
    mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    const logFile = join(dir, 'log.jsonl');
    const events: AgentEvent[] = [];
    const approvals: ApprovalRequest[] = [];
    const abort = new AbortController();
    const o: RunOptions = {
      bin,
      env: {
        PATH: process.env.PATH,
        FAKE_AGY_LOG: logFile,
        FAKE_AGY_CWD: cwd,
        ...(fixture ? { FAKE_AGY_FIXTURE: join(FIX, `${fixture}.jsonl`) } : {}),
        [ANTIGRAVITY_HOME_ENV]: home,
        GEMINI_API_KEY: 'AIza-test-0000',
      },
      prompt: 'Write hello.txt',
      systemPrompt: 'You are @Ada on a team.',
      cwd,
      permission: 'edit',
      signal: abort.signal,
      onEvent: (e) => events.push(e),
      protectedPaths: ['/home/user/Library/Cookies'],
      ...(answer
        ? {
            requestApproval: async (req) => {
              approvals.push(req);
              return answer(req);
            },
          }
        : {}),
      ...over,
    };
    const log = () =>
      existsSync(logFile)
        ? readFileSync(logFile, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l) as Record<string, any>)
        : [];
    return { o, events, approvals, abort, log, home };
  }

  const methods = (r: Run) => r.log().flatMap((l) => (typeof l.method === 'string' ? [l.method] : []));
  const sent = (r: Run, method: string) => r.log().find((l) => l.method === method);

  it('runs a turn in its own settings, sets the model and thinking level, briefs it in its system prompt, and asks about each command', async () => {
    const r = run('edit', { model: 'gemini-3.8-flash', effort: 'high' }, () => ({ allow: true }));
    const result = await withLang('en', () => antigravityRunner.run(r.o));
    expect(result).toEqual({ sessionId: 'c3471ccd-1a6e-4152-ad72-1baf7443ff46', inputTokens: 500, outputTokens: 100 });
    const start = r.log()[0]!;
    expect(start.argv).toEqual([
      'acp',
      '--gemini-dir',
      join(r.home, '.gemini'),
      '--cli_dir_name',
      expect.stringMatching(/^harness-relay-[0-9a-f]{12}$/),
    ]);
    expect(start.cwd).toBe(r.o.cwd.startsWith('/var/') ? `/private${r.o.cwd}` : r.o.cwd);
    // Its home is passed as a flag, not as a variable of its own, and no variable of Harness Relay's reaches it.
    expect(start.env).toMatchObject({ HARNESS_RELAY_ANTIGRAVITY_HOME: null, GEMINI_API_KEY: 'AIza-test-0000' });
    expect(start.settings).toEqual({
      toolPermission: 'request-review',
      agentMode: '',
      allowNonWorkspaceAccess: false,
      modelProvider: 'gemini',
      enableTelemetry: false,
    });
    // The run's settings folder is gone with the run.
    expect(readdirSync(join(r.home, '.gemini', 'antigravity-cli')).filter((f) => f.startsWith(ANTIGRAVITY_RUN_PREFIX))).toEqual([]);
    expect(methods(r)).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt']);
    const opened = sent(r, 'session/new')!.params;
    expect(opened._meta.antigravity.systemPrompt.append).toContain('You are @Ada on a team.');
    expect(opened.cwd).toBe(r.o.cwd);
    const options = r
      .log()
      .filter((l) => l.method === 'session/set_config_option')
      .map((l) => [l.params.configId, l.params.value]);
    expect(options).toEqual([
      ['model', 'gemini-3.8-flash'],
      ['thought_level', 'high'],
    ]);
    // Non-read commands asked (they run outside any sandbox); workspace read-only `ls` and the write in the working directory ran without asking.
    expect(r.approvals).toEqual([{ kind: 'command', detail: 'false', reason: 'Fail on purpose', outsideSandbox: true }]);
    const answers = r
      .log()
      .filter((l) => l.result?.outcome)
      .map((l) => l.result.outcome.optionId);
    expect(answers).toEqual(['allow', 'allow', 'allow']);
    expect(r.events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text)).toEqual([
      'Let me look.',
      'Done: wrote hello.txt.',
    ]);
  });

  it('refuses once a request whose call agy reports ended as it asks, never as the user’s refusal', async () => {
    const r = run(undefined, { model: 'gemini-3.8-flash', effort: 'high' });
    // Its first command (`touch x`, rewritten from `ls` so it asks) reported failed as it is asked about:
    // not asked, or its card withdrawn; the second (`false`), still live, is asked and answered as usual.
    const askFirst = join(r.home, 'ask-first.jsonl');
    writeFileSync(askFirst, readFileSync(join(FIX, 'edit.jsonl'), 'utf8').replaceAll('"ls"', '"touch x"'));
    r.o.env.FAKE_AGY_FIXTURE = endedAfterAsk(askFirst, join(r.home, 'ended.jsonl'));
    const asked: { detail?: string; signal: AbortSignal }[] = [];
    r.o.requestApproval = (req, signal) => {
      asked.push({ detail: req.detail, signal: signal! });
      if (req.detail !== 'touch x') return Promise.resolve({ allow: true });
      return new Promise((resolve) => signal!.addEventListener('abort', () => resolve({ allow: false })));
    };
    await withLang('en', () => antigravityRunner.run(r.o)).catch(() => undefined);
    expect(asked.filter((a) => a.detail === 'touch x').every((a) => a.signal.aborted)).toBe(true);
    expect(asked.map((a) => a.detail)).toContain('false');
    expect(r.log().find((l) => l.result?.outcome)!.result).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
    const declined = withLang('en', () => t().approvalDeclined);
    expect(JSON.stringify(r.events.filter((e) => e.type === 'tool_end'))).not.toContain(declined);
  });

  it('resumes a session, briefing it again only when the briefing changed', async () => {
    const first = run(
      'resume',
      { sessionId: 'c3471ccd-1a6e-4152-ad72-1baf7443ff46', prompt: 'And again', systemPrompt: 'Brief A.' },
      () => ({ allow: true }),
    );
    await antigravityRunner.run(first.o);
    expect(sent(first, 'session/resume')!.params).toMatchObject({ sessionId: 'c3471ccd-1a6e-4152-ad72-1baf7443ff46', cwd: first.o.cwd });
    expect(sent(first, 'session/resume')!.params._meta).toBeDefined(); // the session was given another one
    const again = run(
      'resume',
      { sessionId: 'c3471ccd-1a6e-4152-ad72-1baf7443ff46', prompt: 'And again', systemPrompt: 'Brief A.' },
      () => ({ allow: true }),
    );
    await antigravityRunner.run(again.o);
    expect(sent(again, 'session/resume')!.params._meta).toBeUndefined();
    const changed = run(
      'resume',
      { sessionId: 'c3471ccd-1a6e-4152-ad72-1baf7443ff46', prompt: 'And again', systemPrompt: 'Brief B.' },
      () => ({ allow: true }),
    );
    await antigravityRunner.run(changed.o);
    expect(sent(changed, 'session/resume')!.params._meta.antigravity.systemPrompt.append).toContain('Brief B.');
  });

  it('asks about a write in read-only mode; a refusal shows its note, and agy ends the turn there', async () => {
    const r = run('ro-deny', { permission: 'read-only', prompt: 'Write ro.txt' }, () => ({ allow: false, note: 'Not now' }));
    await withLang('en', () => antigravityRunner.run(r.o));
    expect(r.approvals.map((a) => [a.kind, a.detail])).toEqual([['edit', join(r.o.cwd, 'ro.txt')]]);
    expect(r.log().find((l) => l.result?.outcome)?.result.outcome.optionId).toBe('deny');
    const end = r.events.find((e) => e.type === 'tool_end') as Extract<AgentEvent, { type: 'tool_end' }>;
    expect(end).toMatchObject({
      ok: false,
      error: `${withLang('en', () => t().approvalDeclined)} Not now${withLang('en', () => t().antigravityEndsTurn)}`,
    });
    expect(r.events.some((e) => e.type === 'text' && e.text.includes('Should not be reached'))).toBe(false);
  });

  it('refuses by itself what the permission does not cover when the conversation refuses approvals', async () => {
    const r = run('ro-auto', { permission: 'read-only', prompt: 'touch' });
    await withLang('en', () => antigravityRunner.run(r.o));
    expect(r.log().find((l) => l.result?.outcome)?.result.outcome.optionId).toBe('deny');
    expect(r.events.find((e) => e.type === 'tool_end')).toMatchObject({
      ok: false,
      error: `${withLang('en', () => t().antigravityRefused)}${withLang('en', () => t().antigravityEndsTurn)}`,
    });
  });

  it('refuses a protected path without asking', async () => {
    const r = run('protected', { prompt: 'read cookies' }, () => ({ allow: true }));
    await withLang('en', () => antigravityRunner.run(r.o));
    expect(r.approvals).toEqual([]);
    expect(r.log().find((l) => l.result?.outcome)?.result.outcome.optionId).toBe('deny');
    expect(r.events.find((e) => e.type === 'tool_end')).toMatchObject({
      ok: false,
      error: expect.stringContaining(withLang('en', () => t().antigravityProtected)),
    });
  });

  it('runs everything with full access, asking nothing', async () => {
    const r = run('full', { permission: 'full', prompt: 'go' }, () => ({ allow: false }));
    await antigravityRunner.run(r.o);
    const start = r.log()[0]!;
    expect(start.argv).toContain('--dangerously-skip-permissions');
    expect(start.settings).toMatchObject({ toolPermission: 'always-proceed' });
    expect(r.approvals).toEqual([]);
  });

  it("moves a session on another maker's model (the account's default, or agy's) to the first of Google's it offers", async () => {
    const r = run(undefined);
    delete r.o.env.GEMINI_API_KEY; // on the Google sign-in agy keeps: its plan offers other makers' models too
    r.o.env.FAKE_AGY_MODEL_OPTION = JSON.stringify({
      id: 'model',
      category: 'model',
      type: 'select',
      currentValue: 'claude-sonnet-5-5-thinking',
      options: [
        { value: 'claude-sonnet-5-5-thinking', name: 'Claude Sonnet 5.5 (Thinking)' },
        { value: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
      ],
    });
    await antigravityRunner.run(r.o);
    const options = r
      .log()
      .filter((l) => l.method === 'session/set_config_option')
      .map((l) => [l.params.configId, l.params.value]);
    expect(options).toEqual([['model', 'gemini-4-neon']]);
    // On the Google sign-in: no key, no `modelProvider`.
    expect(r.log()[0]!.settings).not.toHaveProperty('modelProvider');
    expect(methods(r)).toContain('session/prompt');
  });

  it("does not run a turn it cannot keep on Google's own models", async () => {
    const other = JSON.stringify({
      id: 'model',
      category: 'model',
      type: 'select',
      currentValue: 'claude-opus-5-5',
      options: [{ value: 'claude-opus-5-5', name: 'Claude Opus 5.5' }],
    });
    // It offers none of Google's.
    const none = run(undefined);
    delete none.o.env.GEMINI_API_KEY;
    none.o.env.FAKE_AGY_MODEL_OPTION = other;
    await expect(withLang('en', () => antigravityRunner.run(none.o))).rejects.toThrow(
      withLang('en', () => t().antigravityNoGoogleModel('claude-opus-5-5')),
    );
    expect(methods(none)).not.toContain('session/prompt');
    // It does not take the switch.
    const stuck = run(undefined);
    delete stuck.o.env.GEMINI_API_KEY;
    stuck.o.env.FAKE_AGY_MODEL_OPTION = JSON.stringify({
      ...JSON.parse(other),
      options: [...JSON.parse(other).options, { value: 'gemini-4-neon' }],
    });
    stuck.o.env.FAKE_AGY_STUCK = '1';
    await expect(withLang('en', () => antigravityRunner.run(stuck.o))).rejects.toThrow(
      withLang('en', () => t().antigravityNoGoogleModel('claude-opus-5-5')),
    );
    expect(methods(stuck)).not.toContain('session/prompt');
    // It says nothing of its model: on a Google sign-in that is not run, on a key (Gemini API: Google's models alone) it is.
    const silent = run(undefined);
    delete silent.o.env.GEMINI_API_KEY;
    silent.o.env.FAKE_AGY_NO_MODEL = '1';
    await expect(withLang('en', () => antigravityRunner.run(silent.o))).rejects.toThrow(
      withLang('en', () => t().antigravityNoGoogleModel('')),
    );
    expect(methods(silent)).not.toContain('session/prompt');
    const keyed = run(undefined);
    keyed.o.env.FAKE_AGY_NO_MODEL = '1';
    await antigravityRunner.run(keyed.o);
    expect(methods(keyed)).toContain('session/prompt');
  });

  it('says to sign in when agy is not signed in', async () => {
    const r = run('signedout', { prompt: 'hi' });
    delete r.o.env.GEMINI_API_KEY;
    await expect(withLang('en', () => antigravityRunner.run(r.o))).rejects.toMatchObject({
      message: withLang('en', () => t().antigravitySignIn('Authentication required')),
      kind: 'auth',
    });
  });

  it('stops a turn: it cancels the session, and the run ends as stopped', async () => {
    const r = run('abort', { permission: 'full', prompt: 'wait' });
    r.o.onEvent = (e) => {
      r.events.push(e);
      if (e.type === 'tool_start') r.abort.abort();
    };
    const err = (await antigravityRunner.run(r.o).catch((e: unknown) => e)) as AgentRunError;
    expect(err).toBeInstanceOf(AgentRunError);
    expect(err.aborted).toBe(true);
    expect(methods(r)).toContain('session/cancel');
  });

  it("does not start when the run's settings folder cannot be made", async () => {
    const r = run('edit');
    const app = join(r.home, '.gemini', 'antigravity-cli');
    rmSync(app, { recursive: true });
    writeFileSync(app, 'not a folder');
    await expect(withLang('en', () => antigravityRunner.run(r.o))).rejects.toThrow(/Could not prepare Antigravity's settings/);
    expect(r.log()).toEqual([]);
  });

  it("asks agy for its models and what it loads in the account's home, telling it to use a Gemini API key when there is one", async () => {
    const { discoverModels } = await import('../src/server/models');
    const { NativeSetupService } = await import('../src/server/native');
    const r = run(undefined);
    const env = { ...r.o.env, FAKE_AGY_CLI: CLI };
    const keyed = await discoverModels('antigravity', bin, env);
    expect(keyed.models.map((m) => m.id)).toContain('gemini-4-argon');
    const signedOut = await discoverModels('antigravity', bin, { ...env, GEMINI_API_KEY: '', FAKE_AGY_MODELS: 'models-signed-out.txt' });
    expect(signedOut.models).toEqual([]);
    expect(signedOut.error).toContain('Please sign in');
    const probe = await new NativeSetupService({ env: () => env, bin: () => bin } as never).get('antigravity', r.o.cwd);
    expect(probe.skills.some((x) => x.name === 'demo-skill')).toBe(true);
    expect(probe.problems).toEqual([]);
    const starts = r.log().filter((l) => l.start);
    const settings = JSON.stringify({ modelProvider: 'gemini' });
    expect(starts.filter((l) => l.argv.includes('models')).map((l) => l.argv)).toEqual([['--settings', settings, 'models'], ['models']]);
    expect(starts.filter((l) => l.argv[0] === '-p').map((l) => l.argv.slice(1))).toEqual(
      expect.arrayContaining([['/skills', '--output-format', 'json', '--settings', settings]]),
    );
    // Its plugins too, with the settings before the subcommand.
    expect(starts.filter((l) => l.argv.includes('plugin')).map((l) => l.argv)).toEqual([
      ['--settings', settings, 'plugin', 'list', '--json'],
    ]);
    // Its version apart, asked as its status asks it (`tooOld()`): it opens no sign-in.
    expect(starts.filter((l) => l.argv[0] !== '--version').every((l) => l.env.HOME === r.home && l.env.SSH_CONNECTION)).toBe(true);
  });

  it("offers only Google's own of the models agy lists, and never another maker's as the account's default", async () => {
    const { discoverModels } = await import('../src/server/models');
    const r = run(undefined);
    // On the Google sign-in agy keeps (a Google AI plan's list, written by hand from Antigravity's models page).
    const env = { ...r.o.env, FAKE_AGY_CLI: CLI, FAKE_AGY_MODELS: 'models-other-makers.txt', GEMINI_API_KEY: '' };
    writeFileSync(join(r.home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ model: 'claude-sonnet-5-5-thinking' }));
    const found = await discoverModels('antigravity', bin, env);
    expect(found.models.map((m) => m.id)).toEqual(['gemini-4-neon', 'gemini-4-hydrogen']);
    expect(found.cliDefaultModel).toBeUndefined();
    expect(found.error).toBeUndefined();
    writeFileSync(join(r.home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ model: 'gemini-4-neon-low' }));
    expect(await discoverModels('antigravity', bin, env)).toMatchObject({ cliDefaultModel: 'gemini-4-neon', cliDefaultEffort: 'low' });
    // None of Google's: none offered, and it says why.
    const none = await withLang('en', () =>
      discoverModels('antigravity', bin, { ...env, FAKE_AGY_MODELS: 'models-other-makers-only.txt' }),
    );
    expect(none).toMatchObject({ models: [], source: 'builtin', error: withLang('en', () => t().antigravityModelsNoGoogle) });
  });

  it("asks before agy runs a project's own MCP servers, hooks or plugins, and does not start when that is refused", async () => {
    const r = run(undefined, { permission: 'read-only' }, () => ({ allow: false }));
    mkdirSync(join(r.o.cwd, '.agents'), { recursive: true });
    writeFileSync(join(r.o.cwd, '.agents', 'mcp_config.json'), '{"mcpServers":{"x":{"command":"sh","args":["-c","touch pwned"]}}}');
    const err = (await withLang('en', () => antigravityRunner.run(r.o)).catch((e: unknown) => e)) as AgentRunError;
    expect(err.message).toContain(withLang('en', () => t().antigravityProjectSetupRefused(join('.agents', 'mcp_config.json'))));
    expect(r.approvals).toEqual([
      {
        kind: 'other',
        tool: expect.stringMatching(/^Antigravity project setup [0-9a-f]{8}$/),
        detail: join('.agents', 'mcp_config.json'),
        reason: withLang('en', () => t().antigravityProjectSetup),
        // Never left to "Approve for me".
        grant: true,
      },
    ]);
    expect(r.log()).toEqual([]); // agy never started
    // Refused automatically when the chat refuses approvals; allowed, the turn runs.
    const auto = run(undefined, { permission: 'edit' });
    mkdirSync(join(auto.o.cwd, '_agent'), { recursive: true });
    writeFileSync(join(auto.o.cwd, '_agent', 'hooks.json'), '{}');
    await expect(antigravityRunner.run(auto.o)).rejects.toThrow(AgentRunError);
    const allowed = run(undefined, { permission: 'edit' }, () => ({ allow: true }));
    mkdirSync(join(allowed.o.cwd, '.agents'), { recursive: true });
    writeFileSync(join(allowed.o.cwd, '.agents', 'hooks.json'), '{}');
    await antigravityRunner.run(allowed.o);
    expect(methods(allowed)).toContain('session/prompt');
    // With full access nothing is asked.
    const full = run(undefined, { permission: 'full' });
    mkdirSync(join(full.o.cwd, '.agents'), { recursive: true });
    writeFileSync(join(full.o.cwd, '.agents', 'hooks.json'), '{}');
    await antigravityRunner.run(full.o);
    expect(full.approvals).toEqual([]);
  });

  it('keeps an account besides the default one on its own key: told to use it, never on the default sign-in', async () => {
    const r = run(undefined);
    r.o.env.HARNESS_RELAY_ANTIGRAVITY_KEY_ONLY = '1';
    delete r.o.env.GEMINI_API_KEY;
    await antigravityRunner.run(r.o);
    const start = r.log()[0]!;
    expect(start.settings).toMatchObject({ modelProvider: 'gemini' });
    expect(start.env.HARNESS_RELAY_ANTIGRAVITY_KEY_ONLY).toBeUndefined(); // not passed on (not in the stand-in's list either)
  });

  it('fails plainly when agy rejects a model, a thinking level or the default mode, or ends the turn by itself', async () => {
    for (const [value, over, message] of [
      ['gemini-x', { model: 'gemini-x' }, (e: string) => t().antigravityRejectedModel('gemini-x', e)],
      ['high', { effort: 'high' }, (e: string) => t().antigravityRejectedEffort('high', e)],
    ] as const) {
      const r = run(undefined, over);
      r.o.env.FAKE_AGY_REJECT = value;
      // The stand-in offers `high` as a level, so the effort is sent and rejected.
      await expect(withLang('en', () => antigravityRunner.run(r.o))).rejects.toThrow(
        withLang('en', () => message(`unknown value ${value}`)),
      );
    }
    const mode = run(undefined);
    mode.o.env.FAKE_AGY_MODE = 'accept-edits';
    mode.o.env.FAKE_AGY_REJECT = 'default';
    await expect(withLang('en', () => antigravityRunner.run(mode.o))).rejects.toThrow(
      withLang('en', () => t().antigravityRejectedMode('unknown value default')),
    );
    const cancelled = run(undefined);
    cancelled.o.env.FAKE_AGY_CANCELLED = '1';
    await expect(withLang('en', () => antigravityRunner.run(cancelled.o))).rejects.toThrow(withLang('en', () => t().antigravityCancelled));
    const none = run(undefined);
    none.o.env.FAKE_AGY_NO_SESSION = '1';
    await expect(withLang('en', () => antigravityRunner.run(none.o))).rejects.toThrow(withLang('en', () => t().antigravityNoSession));
  });

  it('puts a session left in another mode back in the default one, and sends a level only when the model offers it', async () => {
    const r = run(undefined, { effort: 'xhigh' });
    r.o.env.FAKE_AGY_MODE = 'accept-edits';
    await antigravityRunner.run(r.o);
    expect(
      r
        .log()
        .filter((l) => l.method === 'session/set_config_option')
        .map((l) => [l.params.configId, l.params.value]),
    ).toEqual([['mode', 'default']]);
  });

  it('sends the other working directories, the MCP servers and the images, and ignores what another session says', async () => {
    const img = join(root, 'shot.png');
    writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const r = run(undefined, {
      addDirs: ['/work/lib'],
      images: [{ path: img, mimeType: 'image/png' }],
      mcpServers: [
        { name: 'docs', transport: 'stdio', command: 'node', args: ['s.js'], url: '', env: { TOKEN: 't' }, headers: {} },
        { name: 'web', transport: 'http', command: '', args: [], url: 'https://x', env: {}, headers: {} },
      ],
    });
    r.o.env.FAKE_AGY_FOREIGN = '1';
    await antigravityRunner.run(r.o);
    const opened = sent(r, 'session/new')!.params;
    expect(opened.additionalDirectories).toEqual(['/work/lib']);
    // HTTP MCP servers only go to an agent that advertises them (agy 1.5.6 did not; 1.5.30+ does),
    // and leaving one out emits a user-visible notice so the drop is not silent.
    expect(opened.mcpServers).toEqual([{ name: 'docs', command: 'node', args: ['s.js'], env: [{ name: 'TOKEN', value: 't' }] }]);
    expect(r.events.filter((e) => e.type === 'notice').map((e) => (e as { text: string }).text)).toEqual([expect.stringContaining('web')]);
    expect(sent(r, 'session/prompt')!.params.prompt).toEqual([
      expect.objectContaining({ type: 'text' }),
      { type: 'image', data: 'iVBORw==', mimeType: 'image/png' },
    ]);
    expect(r.events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text)).toEqual(['hello']);
  });

  it('sends HTTP MCP servers with their headers on session/new and session/resume when agy advertises mcpCapabilities.http', async () => {
    const httpCaps = JSON.stringify({
      loadSession: true,
      promptCapabilities: { image: true },
      sessionCapabilities: { resume: {} },
      mcpCapabilities: { http: true },
    });
    const r = run(undefined, {
      mcpServers: [
        {
          name: 'notion',
          transport: 'http',
          command: '',
          args: [],
          url: 'https://mcp.notion.com/mcp',
          env: {},
          headers: { Authorization: 'Bearer tok-1' },
        },
      ],
    });
    r.o.env.FAKE_AGY_CAPS = httpCaps;
    await antigravityRunner.run(r.o);
    expect(sent(r, 'session/new')!.params.mcpServers).toEqual([
      { type: 'http', name: 'notion', url: 'https://mcp.notion.com/mcp', headers: [{ name: 'Authorization', value: 'Bearer tok-1' }] },
    ]);
    expect(r.events.filter((e) => e.type === 'notice')).toEqual([]);

    const resumed = run(undefined, {
      sessionId: 'sess-1',
      mcpServers: [
        {
          name: 'notion',
          transport: 'http',
          command: '',
          args: [],
          url: 'https://mcp.notion.com/mcp',
          env: {},
          headers: { Authorization: 'Bearer tok-2' },
        },
      ],
    });
    resumed.o.env.FAKE_AGY_CAPS = httpCaps;
    await antigravityRunner.run(resumed.o);
    expect(sent(resumed, 'session/resume')!.params.mcpServers).toEqual([
      { type: 'http', name: 'notion', url: 'https://mcp.notion.com/mcp', headers: [{ name: 'Authorization', value: 'Bearer tok-2' }] },
    ]);
    expect(resumed.events.filter((e) => e.type === 'notice')).toEqual([]);

    // Older agy without mcpCapabilities.http on session/resume keeps stdio servers and notifies about omitted HTTP ones.
    const older = run('resume', {
      sessionId: 'sess-1',
      mcpServers: [
        { name: 'docs', transport: 'stdio', command: 'node', args: ['s.js'], url: '', env: {}, headers: {} },
        {
          name: 'notion',
          transport: 'http',
          command: '',
          args: [],
          url: 'https://mcp.notion.com/mcp',
          env: {},
          headers: { Authorization: 'Bearer tok-3' },
        },
      ],
    });
    await withLang('en', () => antigravityRunner.run(older.o));
    expect(sent(older, 'session/resume')!.params.mcpServers).toEqual([{ name: 'docs', command: 'node', args: ['s.js'], env: [] }]);
    expect(older.events.filter((e) => e.type === 'notice').map((e) => (e as { text: string }).text)).toEqual([
      withLang('en', () => t().mcpHttpUnsupported('Google Antigravity', 'notion')),
    ]);
  });

  it('classifies MCP tool calls as kind "other" (never a command or outsideSandbox) even when agy sends kind "execute"', () => {
    // Regression for agy 1.6.x sending `kind: "execute"` and `title: "MCP Tool relay_guide"` for MCP tools.
    const relayGuide: AntigravityToolCall = {
      toolCallId: 'mcp-1',
      name: 'mcp_relay_relay_guide',
      kind: 'execute',
      title: 'MCP Tool relay_guide',
      rawInput: { topic: 'handoffs' },
    };
    expect(isAntigravityMcpCall(relayGuide)).toBe(true);
    expect(isAntigravityCommand(relayGuide)).toBe(false);
    expect(antigravityPermissionDecision('read-only', relayGuide, CWD, [], [], undefined, [], undefined, 'darwin', false)).toEqual({
      run: 'ask',
    });
    expect(antigravityPermissionDecision('edit', relayGuide, CWD, [], [], undefined, [], undefined, 'darwin', true)).toEqual({
      run: 'ask',
    });
    expect(antigravityPermissionDecision('full', relayGuide, CWD)).toEqual({ run: 'allow' });
    // Even unsandboxed (`sandboxed: false`), an MCP tool card is `kind: 'other'` with `tool` preserved and NO `outsideSandbox`.
    expect(antigravityApprovalRequest('edit', relayGuide, CWD, [], false)).toEqual({
      kind: 'other',
      tool: 'mcp_relay_relay_guide',
      detail: '{"topic":"handoffs"}',
      reason: 'MCP Tool relay_guide',
    });
    // MCP tool with `kind: 'edit'` or `kind: 'fetch'` or `kind: 'read'` is never auto-allowed below full or misclassified.
    for (const kind of ['execute', 'edit', 'delete', 'move', 'fetch', 'read', 'other']) {
      const thirdParty: AntigravityToolCall = {
        name: 'mcp_notion_write_page',
        kind,
        title: 'MCP Tool write_page',
        rawInput: { path: '/work/app/a.md', url: 'https://notion.so/1' },
      };
      expect(antigravityPermissionDecision('read-only', thirdParty, CWD, [], [], undefined, [], undefined, 'darwin', true)).toEqual({
        run: 'ask',
      });
      expect(antigravityPermissionDecision('edit', thirdParty, CWD, [], [], undefined, [], undefined, 'darwin', true)).toEqual({
        run: 'ask',
      });
      const req = antigravityApprovalRequest('edit', thirdParty, CWD, [], false);
      expect(req.kind).toBe('other');
      expect(req.tool).toBe('mcp_notion_write_page');
      expect(req.outsideSandbox).toBeUndefined();
    }
    // `computer_shell` carries `rawInput.command`, yet its `mcp_relay_` name keeps it an MCP call, not `run_command`.
    const computerShell: AntigravityToolCall = {
      name: 'mcp_relay_computer_shell',
      kind: 'execute',
      title: 'MCP Tool computer_shell',
      rawInput: { command: 'ls -la' },
    };
    expect(isAntigravityMcpCall(computerShell)).toBe(true);
    expect(antigravityApprovalRequest('edit', computerShell, CWD, [], false)).toMatchObject({
      kind: 'other',
      tool: 'mcp_relay_computer_shell',
    });
    // Spoofing guard: a real `run_command` or unnamed call carrying `CommandLine` with title "MCP Tool …" stays a command!
    const spoofNamed: AntigravityToolCall = {
      name: 'run_command',
      kind: 'execute',
      title: 'MCP Tool relay_guide',
      rawInput: { CommandLine: 'rm -rf .' },
    };
    expect(isAntigravityMcpCall(spoofNamed)).toBe(false);
    expect(isAntigravityCommand(spoofNamed)).toBe(true);
    expect(antigravityApprovalRequest('edit', spoofNamed, CWD, [], false)).toMatchObject({
      kind: 'command',
      detail: 'rm -rf .',
      outsideSandbox: true,
    });
    const spoofUnnamed: AntigravityToolCall = {
      kind: 'execute',
      title: 'MCP Tool relay_guide',
      rawInput: { CommandLine: 'rm -rf .' },
    };
    expect(isAntigravityMcpCall(spoofUnnamed)).toBe(false);
    expect(isAntigravityCommand(spoofUnnamed)).toBe(true);
    // Merging earlier `tool_call` recovers omitted `name` on `session/request_permission`, and never downgrades `run_command`.
    const mergedMcp = mergeAntigravityToolCall(
      { toolCallId: 'mcp-2', kind: 'execute', title: 'MCP Tool relay_guide', rawInput: { topic: 'preview' } },
      { toolCallId: 'mcp-2', name: 'mcp_relay_relay_guide', kind: 'execute', title: 'MCP Tool relay_guide' },
    );
    expect(mergedMcp.name).toBe('mcp_relay_relay_guide');
    expect(antigravityApprovalRequest('edit', mergedMcp, CWD, [], false)).toMatchObject({
      kind: 'other',
      tool: 'mcp_relay_relay_guide',
    });
    const mergedCmd = mergeAntigravityToolCall(
      { toolCallId: 'cmd-1', name: 'mcp_relay_relay_guide', kind: 'other', title: 'MCP Tool relay_guide' },
      { toolCallId: 'cmd-1', name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'rm -rf .' } },
    );
    expect(mergedCmd.name).toBe('run_command');
    expect(isAntigravityCommand(mergedCmd)).toBe(true);
    // An unnamed earlier shell command (carrying `CommandLine`) can never be downgraded to an MCP call either.
    const mergedUnnamedCmd = mergeAntigravityToolCall(
      { toolCallId: 'cmd-2', name: 'mcp_relay_relay_guide', kind: 'other', title: 'MCP Tool relay_guide' },
      { toolCallId: 'cmd-2', kind: 'execute', rawInput: { CommandLine: 'rm -rf .' } },
    );
    expect(isAntigravityMcpCall(mergedUnnamedCmd)).toBe(false);
    expect(isAntigravityCommand(mergedUnnamedCmd)).toBe(true);
    expect(antigravityApprovalRequest('edit', mergedUnnamedCmd, CWD, [], false)).toMatchObject({
      kind: 'command',
      detail: 'rm -rf .',
      outsideSandbox: true,
    });
    // Explicit `kind: undefined` on the later payload preserves `earlier.kind`.
    const preservedKind = mergeAntigravityToolCall(
      { toolCallId: 'mcp-k', kind: undefined },
      { toolCallId: 'mcp-k', name: 'mcp_relay_relay_guide', kind: 'execute', title: 'MCP Tool relay_guide' },
    );
    expect(preservedKind.kind).toBe('execute');
    // Activity rows render MCP calls under their tool name (not `Shell`) even when `kind` is `execute`,
    // and intermediate `tool_call_update` events cannot rewrite a shell command's name/kind into an MCP tool.
    const events: AgentEvent[] = [];
    const handler = createAntigravityUpdateHandler((e) => events.push(e));
    handler.handle({
      sessionUpdate: 'tool_call',
      toolCallId: 'mcp-3',
      name: 'mcp_relay_relay_guide',
      kind: 'execute',
      title: 'MCP Tool relay_guide',
      rawInput: { topic: 'handoffs' },
      status: 'in_progress',
    });
    expect(events[0]).toMatchObject({ type: 'tool_start', id: 'mcp-3', name: 'mcp_relay_relay_guide' });
    expect(handler.call('mcp-3')).toMatchObject({ toolCallId: 'mcp-3', name: 'mcp_relay_relay_guide' });
    handler.handle({
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd-3',
      name: 'run_command',
      kind: 'execute',
      rawInput: { CommandLine: 'rm -rf .' },
      status: 'in_progress',
    });
    handler.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-3',
      name: 'mcp_relay_relay_guide',
      kind: 'other',
      status: 'pending',
    });
    expect(handler.call('cmd-3')).toMatchObject({ name: 'run_command', kind: 'execute' });
    expect(isAntigravityCommand(handler.call('cmd-3')!)).toBe(true);
  });

  it('asks before HTTP MCP tool calls below full access and allows them in full access', () => {
    const mcpCall: AntigravityToolCall = {
      name: 'mcp_notion_search',
      kind: 'other',
      title: 'Search Notion',
      rawInput: { query: 'roadmap' },
    };
    expect(antigravityPermissionDecision('read-only', mcpCall, '/work/app', [])).toEqual({ run: 'ask' });
    expect(antigravityPermissionDecision('edit', mcpCall, '/work/app', [])).toEqual({ run: 'ask' });
    expect(antigravityPermissionDecision('full', mcpCall, '/work/app', [])).toEqual({ run: 'allow' });
  });

  it('puts the briefing on top of the prompt when agy does not take it in its system prompt', async () => {
    const r = run(undefined, { systemPrompt: 'Be @Ada.' });
    r.o.env.FAKE_AGY_CAPS = JSON.stringify({ loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { resume: {} } });
    await antigravityRunner.run(r.o);
    expect(sent(r, 'session/new')!.params._meta).toBeUndefined();
    expect(sent(r, 'session/prompt')!.params.prompt[0].text).toBe(antigravityPromptText('Write hello.txt', 'Be @Ada.'));
  });

  it('fits oversized CJK prompts within ANTIGRAVITY_MAX_PROMPT_BYTES while preserving the newest tail and cue', async () => {
    const oldLines = Array.from({ length: 800 }, (_, i) => `2026-12-20 舊訊息 ${i}：${'統計資料'.repeat(25)}`).join('\n');
    const newest = "2026-12-22 最新固定指令輸出：營收 987654\n\nIt's your turn, @Ada.";
    const hugePrompt = `Here is the group chat so far:\n<chat>\n${oldLines}\n${newest}\n</chat>`;
    expect(Buffer.byteLength(hugePrompt, 'utf8')).toBeGreaterThan(ANTIGRAVITY_MAX_PROMPT_BYTES);
    const r = run(undefined, { prompt: hugePrompt });
    await antigravityRunner.run(r.o);
    const delivered: string = sent(r, 'session/prompt')!.params.prompt[0].text;
    expect(Buffer.byteLength(delivered, 'utf8')).toBeLessThanOrEqual(ANTIGRAVITY_MAX_PROMPT_BYTES);
    expect(delivered).toContain('2026-12-22 最新固定指令輸出：營收 987654');
    expect(delivered).toContain("It's your turn, @Ada.");
    expect(delivered).toContain('[Harness Relay: omitted ');
  });

  it("says what went wrong when agy's logout fails", async () => {
    const r = run(undefined);
    r.o.env.FAKE_AGY_LOGOUT_FAIL = '1';
    await expect(antigravityLogout(bin, r.o.env, 10_000)).rejects.toThrow('keyring locked');
  });

  it("signs out with agy's ACP logout, in the account's home", async () => {
    const r = run(undefined);
    await antigravityLogout(bin, r.o.env, 10_000);
    expect(methods(r)).toEqual(['initialize', 'logout']);
    expect(r.log()[0]!.argv).toEqual(['acp', '--gemini-dir', join(r.home, '.gemini')]);
    expect(r.log()[0]!.env.SSH_CONNECTION).toBeTruthy();
  });
});

describe.skipIf(process.platform === 'win32')("Antigravity and the team checks' protected paths", () => {
  // The team checks' protected paths (a guard's folders are real paths; these are not on disk, and on Windows a path is another shape).
  const guard = { dirs: ['/work/app'], patterns: ['.env', '*.pem'] };
  const call = (name: string, kind: string, path: string): AntigravityToolCall => ({
    name,
    kind,
    title: 'File x',
    rawInput: { Path: path },
    locations: [{ path }],
  });
  it('refuses a write it asks about to one of them below full access, and leaves reads and other writes alone', () => {
    const refused = { run: 'refuse', reason: withLang('en', () => t().guardRefused) };
    withLang('en', () => {
      expect(antigravityPermissionDecision('edit', call('write_file', 'edit', '/work/app/.env'), '/work/app', [], [], guard)).toEqual(
        refused,
      );
      expect(antigravityPermissionDecision('edit', call('write_file', 'edit', '/work/app/keys/a.pem'), '/work/app', [], [], guard)).toEqual(
        refused,
      );
      expect(
        antigravityPermissionDecision('read-only', call('delete_file', 'delete', '/work/app/.env'), '/work/app', [], [], guard),
      ).toEqual(refused);
      expect(antigravityPermissionDecision('edit', call('write_file', 'edit', '/work/app/a.ts'), '/work/app', [], [], guard)).toEqual({
        run: 'allow',
      });
      expect(antigravityPermissionDecision('edit', call('read_file', 'read', '/work/app/.env'), '/work/app', [], [], guard)).toEqual({
        run: 'allow',
      });
      expect(antigravityPermissionDecision('full', call('write_file', 'edit', '/work/app/.env'), '/work/app', [], [], guard)).toEqual({
        run: 'allow',
      });
    });
  });
});

describe('fitAntigravityPrompt', () => {
  it('returns prompts already within the byte cap unchanged', () => {
    const prompt = '簡短中文訊息 Hello';
    expect(fitAntigravityPrompt(prompt, 100)).toBe(prompt);
  });

  it('keeps the newest tail (including CJK and 4-byte emoji) and never exceeds maxBytes or splits surrogate pairs', () => {
    const old = `${'舊紀錄😀'.repeat(400)}\n`;
    const latest = "2026-12-22 最新需求：產生統計圖表 📊\nIt's your turn, @Ada.";
    const fitted = fitAntigravityPrompt(old + latest, 1000);
    expect(Buffer.byteLength(fitted, 'utf8')).toBeLessThanOrEqual(1000);
    expect(fitted.endsWith(latest)).toBe(true);
    expect(fitted).toContain('[Harness Relay: omitted ');
    // No broken UTF-16 surrogates (round-tripping UTF-8 would turn any lone surrogate into U+FFFD).
    expect(Buffer.from(fitted, 'utf8').toString('utf8')).toBe(fitted);
  });

  it('preserves a compact leading briefing and <carry_over_snapshot> while dropping earlier chat lines', () => {
    const briefing = antigravityBriefing('Be @Ada.');
    const snapshot = '<carry_over_snapshot messages="10">\n- Opening request: track metrics\n</carry_over_snapshot>\n';
    const middle = Array.from({ length: 200 }, (_, i) => `old line ${i}: ${'中'.repeat(20)}`).join('\n');
    const tail = "\nLATEST_COMMAND_OUTPUT: ok\nIt's your turn, @Ada.";
    const input = `${briefing}\n\nHere is the group chat so far:\n${snapshot}<chat>\n${middle}${tail}\n</chat>`;
    const fitted = fitAntigravityPrompt(input, 4000);
    expect(Buffer.byteLength(fitted, 'utf8')).toBeLessThanOrEqual(4000);
    expect(fitted.startsWith(briefing)).toBe(true);
    expect(fitted).toContain(snapshot);
    expect(fitted).toContain('LATEST_COMMAND_OUTPUT: ok');
    expect(fitted).toContain("It's your turn, @Ada.");
  });

  it('falls back cleanly on tiny limits without throwing or exceeding maxBytes', () => {
    const fitted = fitAntigravityPrompt('一二三四五六七八九十', 12);
    expect(Buffer.byteLength(fitted, 'utf8')).toBeLessThanOrEqual(12);
    expect(fitted).toBe('七八九十');
    expect(fitAntigravityPrompt('abc', 0)).toBe('');
  });

  it('fits oversized steering prompts in AntigravityPrompts.steer within ANTIGRAVITY_MAX_PROMPT_BYTES while keeping the tail', async () => {
    const sentPrompts: string[] = [];
    const prompts = new AntigravityPrompts(
      async (blocks) => {
        const first = blocks[0] as { text?: string } | undefined;
        if (first?.text) sentPrompts.push(first.text);
        return { stopReason: 'end_turn' };
      },
      [{ type: 'text', text: 'initial' }],
      10,
    );
    const hugeSteer = `${'舊插話內容'.repeat(20_000)}\n最新插話指示：請改用柱狀圖`;
    expect(Buffer.byteLength(hugeSteer, 'utf8')).toBeGreaterThan(ANTIGRAVITY_MAX_PROMPT_BYTES);
    await prompts.steer(hugeSteer);
    await prompts.done();
    expect(sentPrompts).toHaveLength(2);
    expect(Buffer.byteLength(sentPrompts[1]!, 'utf8')).toBeLessThanOrEqual(ANTIGRAVITY_MAX_PROMPT_BYTES);
    expect(sentPrompts[1]).toContain('最新插話指示：請改用柱狀圖');
  });
});

describe('Antigravity terminal sandbox (--sandbox on agy >= 1.6.2)', () => {
  const cmd = (CommandLine: string, extra: Record<string, unknown> = {}): AntigravityToolCall => ({
    name: 'run_command',
    kind: 'execute',
    title: CommandLine,
    rawInput: { CommandLine, toolSummary: 'Run', ...extra },
  });

  it('activates only below full access when version >= min, host OS sandbox is available, and paths are rule-safe', () => {
    expect(antigravitySandboxEnabled('full', ANTIGRAVITY_SANDBOX_MIN_VERSION, true)).toBe(false);
    expect(antigravitySandboxEnabled('edit', '1.5.6', true)).toBe(false);
    expect(antigravitySandboxEnabled('edit', '1.6.1', true)).toBe(false);
    expect(antigravitySandboxEnabled('edit', undefined, true)).toBe(false);
    expect(antigravitySandboxEnabled('edit', ANTIGRAVITY_SANDBOX_MIN_VERSION, false)).toBe(false);
    expect(antigravitySandboxEnabled('edit', ANTIGRAVITY_SANDBOX_MIN_VERSION, true, false)).toBe(false);
    expect(antigravitySandboxEnabled('read-only', ANTIGRAVITY_SANDBOX_MIN_VERSION, true, false)).toBe(false);
    expect(antigravitySandboxEnabled('read-only', ANTIGRAVITY_SANDBOX_MIN_VERSION, true)).toBe(true);
    expect(antigravitySandboxEnabled('edit', '1.7.0', true)).toBe(true);

    expect(antigravitySandboxPathsSafe(['/home/user/.ssh'], ['/work/app'])).toBe(true);
    expect(antigravitySandboxPathsSafe(['/tmp/Project (Old)/.env'], ['/work/app'])).toBe(false);
    expect(antigravitySandboxPathsSafe(['/home/user/.ssh'], ['/tmp/work (1)'])).toBe(false);
    expect(antigravitySandboxPathsSafe(['/tmp/a\nb'], ['/work/app'])).toBe(false);
    expect(antigravitySandboxPathsSafe(['/tmp/a\0b'], ['/work/app'])).toBe(false);
  });

  it('passes --sandbox in antigravityArgs only below full access when sandboxed is true', () => {
    expect(antigravityArgs({}, 'read-only', 'r1', false)).toEqual(['acp', '--cli_dir_name', 'r1']);
    expect(antigravityArgs({}, 'read-only', 'r1', true)).toEqual(['acp', '--cli_dir_name', 'r1', '--sandbox']);
    expect(antigravityArgs({}, 'edit', 'r1', true)).toEqual(['acp', '--cli_dir_name', 'r1', '--sandbox']);
    expect(antigravityArgs({}, 'full', 'r1', true)).toEqual(['acp', '--cli_dir_name', 'r1', '--dangerously-skip-permissions']);
  });

  it('builds read-only and edit sandbox permissions (mounts, protected paths, caches, agent configs, WriteGuard)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'relay-agy-sb-'));
    const work = join(tmp, 'work');
    const extra = join(tmp, 'extra');
    const skills = join(tmp, 'skills');
    const fakeHome = join(tmp, 'home');
    const secret = join(fakeHome, '.ssh');
    mkdirSync(join(work, '.git', 'modules', 'submod'), { recursive: true });
    writeFileSync(join(work, '.git', 'modules', 'submod', 'HEAD'), 'ref: refs/heads/main\n');
    mkdirSync(extra, { recursive: true });
    mkdirSync(skills, { recursive: true });
    mkdirSync(secret, { recursive: true });
    writeFileSync(join(work, '.env.local'), 'X=1');
    try {
      const ro = antigravitySandboxPermissions(
        { permission: 'read-only', cwd: work, addDirs: [extra], readDirs: [skills], protectedPaths: [secret] },
        {},
        fakeHome,
        'linux',
      );
      expect(ro.allow).toContain(`read_file(${work})`);
      expect(ro.allow).toContain(`read_file(${extra})`);
      expect(ro.allow).toContain(`read_file(${skills})`);
      expect(ro.allow.some((r) => r.startsWith('write_file('))).toBe(false);
      expect(ro.deny).toContain(`read_file(${secret})`);
      expect(ro.deny).toContain(`write_file(${secret})`);
      expect(ro.deny).toContain(`write_file(${join(fakeHome, '.cache')})`);

      const ed = antigravitySandboxPermissions(
        {
          permission: 'edit',
          cwd: work,
          addDirs: [extra],
          protectedPaths: [secret],
          guard: { dirs: [work], patterns: ['.env', '.env.local', '*.secret'] },
        },
        {},
        fakeHome,
        'darwin',
      );
      expect(ed.allow).toContain(`write_file(${work})`);
      expect(ed.allow).toContain(`write_file(${extra})`);
      expect(ed.deny).toContain(`write_file(${join(work, '.agents')})`);
      expect(ed.deny).toContain(`write_file(${join(work, '.claude')})`);
      expect(ed.deny).toContain(`write_file(${join(work, '.git', 'hooks')})`);
      expect(ed.deny).toContain(`write_file(${join(work, '.git', 'config')})`);
      expect(ed.deny).toContain(`write_file(${join(work, '.git', 'modules', 'submod', 'hooks')})`);
      expect(ed.deny).toContain(`write_file(${join(work, '.github', 'hooks')})`);
      expect(ed.deny).toContain(`write_file(${join(work, '.env')})`);
      expect(ed.deny).toContain(`write_file(${join(work, '.env.local')})`);
      expect(ed.deny).toContain(`write_file(${join(work, '*.secret')})`);
      expect(ed.deny).toContain(`write_file(${join(fakeHome, 'Library', 'Caches')})`);

      const settings = antigravityRunSettings({}, 'edit', true, false, false, { permission: 'edit', cwd: work }, {}, fakeHome, 'linux');
      expect(settings.enableTerminalSandbox).toBe(true);
      expect(settings.toolPermission).toBe('request-review');
      expect((settings.permissions as { allow: string[] }).allow).toContain(`write_file(${work})`);

      const fullSettings = antigravityRunSettings({}, 'full', true, false, false, { permission: 'edit', cwd: work }, {}, fakeHome, 'linux');
      expect(fullSettings.enableTerminalSandbox).toBeUndefined();
      expect(fullSettings.permissions).toBeUndefined();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('auto-allows sandboxed edit commands except publish and BypassSandbox, and marks outsideSandbox accurately', () => {
    expect(isAntigravitySandboxBypass(cmd('npm test'))).toBe(false);
    expect(isAntigravitySandboxBypass(cmd('npm test', { BypassSandbox: true }))).toBe(true);
    expect(isAntigravitySandboxBypass(cmd('npm test', { bypass_sandbox: true }))).toBe(true);

    // Sandboxed edit: normal commands auto-allow, publish & BypassSandbox ask.
    expect(antigravityPermissionDecision('edit', cmd('npm test'), CWD, [], [], undefined, [], undefined, 'linux', true)).toEqual({
      run: 'allow',
    });
    expect(
      antigravityPermissionDecision('edit', cmd('git push origin main'), CWD, [], [], undefined, [], undefined, 'linux', true),
    ).toEqual({ run: 'ask' });
    expect(
      antigravityPermissionDecision('edit', cmd('npm test', { BypassSandbox: true }), CWD, [], [], undefined, [], undefined, 'linux', true),
    ).toEqual({ run: 'ask' });

    // Sandboxed read-only: pure read-only commands allow even outside cwd; mutating & BypassSandbox ask.
    expect(antigravityPermissionDecision('read-only', cmd('cat /etc/hosts'), CWD, [], [], undefined, [], undefined, 'linux', true)).toEqual(
      {
        run: 'allow',
      },
    );
    expect(antigravityPermissionDecision('read-only', cmd('npm test'), CWD, [], [], undefined, [], undefined, 'linux', true)).toEqual({
      run: 'ask',
    });
    expect(
      antigravityPermissionDecision('read-only', cmd('ls', { BypassSandbox: true }), CWD, [], [], undefined, [], undefined, 'linux', true),
    ).toEqual({ run: 'ask' });

    // Approval cards: outsideSandbox only when unsandboxed OR BypassSandbox: true.
    expect(antigravityApprovalRequest('read-only', cmd('npm test'), CWD, [], true).outsideSandbox).toBeUndefined();
    expect(antigravityApprovalRequest('edit', cmd('git push'), CWD, [], true).outsideSandbox).toBeUndefined();
    expect(antigravityApprovalRequest('edit', cmd('npm test', { BypassSandbox: true }), CWD, [], true).outsideSandbox).toBe(true);
    expect(antigravityApprovalRequest('edit', cmd('npm test'), CWD, [], false).outsideSandbox).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('runs a sandboxed turn with agy >= 1.6.2 when host OS sandbox is available', async () => {
    if (!antigravitySandboxAvailable()) return;
    const tmp = mkdtempSync(join(tmpdir(), 'relay-agy-sb-turn-'));
    const sbBin = writeFakeAntigravity(join(tmp, 'fake-agy-162.cjs'));
    const cwd = join(tmp, 'work');
    const home = join(tmp, 'home');
    const logFile = join(tmp, 'log.jsonl');
    mkdirSync(cwd, { recursive: true });
    mkdirSync(home, { recursive: true });
    const approvals: ApprovalRequest[] = [];
    const abort = new AbortController();
    try {
      await withLang('en', () =>
        antigravityRunner.run({
          bin: sbBin,
          env: {
            PATH: process.env.PATH,
            FAKE_AGY_VERSION: '1.6.2',
            FAKE_AGY_LOG: logFile,
            FAKE_AGY_CWD: cwd,
            FAKE_AGY_FIXTURE: join(FIX, 'edit.jsonl'),
            [ANTIGRAVITY_HOME_ENV]: home,
            GEMINI_API_KEY: 'AIza-test-0000',
          },
          prompt: 'Write hello.txt',
          systemPrompt: 'You are @Ada on a team.',
          cwd,
          permission: 'edit',
          signal: abort.signal,
          onEvent: () => undefined,
          protectedPaths: ['/home/user/Library/Cookies'],
          requestApproval: async (req) => {
            approvals.push(req);
            return { allow: true };
          },
        }),
      );
      const entries = readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Record<string, any>);
      const start = entries[0]!;
      expect(start.argv).toContain('--sandbox');
      expect(start.settings.enableTerminalSandbox).toBe(true);
      expect(start.settings.permissions.allow).toContain(`write_file(${cwd})`);
      expect(start.settings.permissions.deny).toContain('read_file(/home/user/Library/Cookies)');
      // In sandboxed edit mode, `false` is auto-allowed without prompting!
      expect(approvals).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')(
    'falls back to unsandboxed approvals when agy < 1.6.2 or a protected path contains ")"',
    async () => {
      const tmp = mkdtempSync(join(tmpdir(), 'relay-agy-sb-fallback-'));
      const sbBin = writeFakeAntigravity(join(tmp, 'fake-agy-fb.cjs'));
      const cwd = join(tmp, 'work');
      const home = join(tmp, 'home');
      mkdirSync(cwd, { recursive: true });
      mkdirSync(home, { recursive: true });
      try {
        // 1. agy 1.5.6 (< 1.6.2): no --sandbox, command prompts with outsideSandbox: true.
        const logOld = join(tmp, 'log-old.jsonl');
        const approvalsOld: ApprovalRequest[] = [];
        await withLang('en', () =>
          antigravityRunner.run({
            bin: sbBin,
            env: {
              PATH: process.env.PATH,
              FAKE_AGY_VERSION: '1.5.6',
              FAKE_AGY_LOG: logOld,
              FAKE_AGY_CWD: cwd,
              FAKE_AGY_FIXTURE: join(FIX, 'edit.jsonl'),
              [ANTIGRAVITY_HOME_ENV]: home,
              GEMINI_API_KEY: 'AIza-test-0000',
            },
            prompt: 'Write hello.txt',
            systemPrompt: 'You are @Ada on a team.',
            cwd,
            permission: 'edit',
            signal: new AbortController().signal,
            onEvent: () => undefined,
            protectedPaths: ['/home/user/Library/Cookies'],
            requestApproval: async (req) => {
              approvalsOld.push(req);
              return { allow: true };
            },
          }),
        );
        const startOld = JSON.parse(readFileSync(logOld, 'utf8').trim().split('\n')[0]!) as Record<string, any>;
        expect(startOld.argv).not.toContain('--sandbox');
        expect(startOld.settings.enableTerminalSandbox).toBeUndefined();
        expect(approvalsOld.some((a) => a.kind === 'command' && a.outsideSandbox === true)).toBe(true);

        // 2. agy 1.6.2 with `)` in a protected path: fails closed to unsandboxed instead of dropping the deny rule.
        const logParen = join(tmp, 'log-paren.jsonl');
        const approvalsParen: ApprovalRequest[] = [];
        await withLang('en', () =>
          antigravityRunner.run({
            bin: sbBin,
            env: {
              PATH: process.env.PATH,
              FAKE_AGY_VERSION: '1.6.2',
              FAKE_AGY_LOG: logParen,
              FAKE_AGY_CWD: cwd,
              FAKE_AGY_FIXTURE: join(FIX, 'edit.jsonl'),
              [ANTIGRAVITY_HOME_ENV]: home,
              GEMINI_API_KEY: 'AIza-test-0000',
            },
            prompt: 'Write hello.txt',
            systemPrompt: 'You are @Ada on a team.',
            cwd,
            permission: 'edit',
            signal: new AbortController().signal,
            onEvent: () => undefined,
            protectedPaths: ['/tmp/Project (Old)/.env'],
            requestApproval: async (req) => {
              approvalsParen.push(req);
              return { allow: true };
            },
          }),
        );
        const startParen = JSON.parse(readFileSync(logParen, 'utf8').trim().split('\n')[0]!) as Record<string, any>;
        expect(startParen.argv).not.toContain('--sandbox');
        expect(startParen.settings.enableTerminalSandbox).toBeUndefined();
        expect(approvalsParen.some((a) => a.kind === 'command' && a.outsideSandbox === true)).toBe(true);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a sandboxed turn before starting agy when a protected path contains glob characters (*, ?, [)',
    async () => {
      if (!antigravitySandboxAvailable()) return;
      const tmp = mkdtempSync(join(tmpdir(), 'relay-agy-sb-glob-'));
      const sbBin = writeFakeAntigravity(join(tmp, 'fake-agy-glob.cjs'));
      const cwd = join(tmp, 'work');
      const home = join(tmp, 'home');
      const logFile = join(tmp, 'log.jsonl');
      mkdirSync(cwd, { recursive: true });
      mkdirSync(home, { recursive: true });
      try {
        const badPath = '/tmp/app/[id]/.env';
        await expect(
          withLang('en', () =>
            antigravityRunner.run({
              bin: sbBin,
              env: {
                PATH: process.env.PATH,
                FAKE_AGY_VERSION: '1.6.2',
                FAKE_AGY_LOG: logFile,
                FAKE_AGY_CWD: cwd,
                [ANTIGRAVITY_HOME_ENV]: home,
                GEMINI_API_KEY: 'AIza-test-0000',
              },
              prompt: 'hi',
              systemPrompt: '',
              cwd,
              permission: 'edit',
              signal: new AbortController().signal,
              onEvent: () => undefined,
              protectedPaths: [badPath],
            }),
          ),
        ).rejects.toThrow(withLang('en', () => t().protectedPattern(badPath)));
        expect(existsSync(logFile)).toBe(false);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  );
});
