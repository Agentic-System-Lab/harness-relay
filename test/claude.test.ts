import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extractStreamingJsonAnswer } from '../src/server/workspaceAsk';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// A data folder of its own: a turn's --settings and --mcp-config files go in its tmp folder.
const dataDir = await vi.hoisted(async () => {
  const { mkdtempSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  process.env.RELAY_DATA_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-data-')));
  return process.env.RELAY_DATA_DIR;
});
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

import {
  claudeAgentDenyRules,
  claudeAgents,
  claudeAgentsGate,
  claudeAllowedInput,
  claudeAllowedTools,
  claudeOutsideSandbox,
  claudeManagedSettings,
  claudeReopening,
  claudeApprovalRequest,
  claudeArgs,
  claudeEndpointEnv,
  claudeEndpointProcessEnv,
  claudeEndpointUrl,
  claudeMcpConfig,
  claudeModelTokens,
  addModelUsage,
  claudeExcludePattern,
  claudeItemsBesideLibrary,
  claudeMcpName,
  CLAUDE_BG_WAIT_MARGIN_MS,
  CLAUDE_BG_WAIT_DEFAULT_MS,
  CLAUDE_FOLLOW_UP_MS,
  ClaudeInputHold,
  claudeBackgroundHoldMs,
  claudeFeatureEnv,
  claudeTimedOut,
  claudeNativeEnv,
  claudeNativeSettings,
  claudeReadRule,
  claudeRunSettings,
  claudeProjectRules,
  claudeProjectSetup,
  claudeHookFiles,
  claudeGuardRules,
  claudeDenyReadRules,
  claudeRunner,
  claudeSandboxSettings,
  claudeSandboxWrites,
  claudeSessionFile,
  claudeSessionTally,
  claudeToolless,
  forgetToollessPlugins,
  claudeTurnUsage,
  createClaudeParser,
  parseClaudePluginList,
  type ClaudeControlRequest,
  CLAUDE_HOOK_IDS,
  claudeHookAnswer,
  claudeHookCall,
  claudeHookOutput,
  claudeHooksConfig,
  claudeOtherAccountSession,
  claudeOwnText,
  setClaudeStopGrace,
} from '../src/server/agents/claude';
import type { TurnHooks } from '../src/server/hooks';
import { AgentRunError, TURN_TIMEOUT_MS, clip, clipPath, summarizeInput, type AgentEvent } from '../src/server/agents/types';
import type { NativeItemsOff, NativePart } from '../src/shared/types';
import { withLang } from '../src/server/i18n';
import { classifyRunError } from '../src/server/turnRecovery';

// The glob matcher Claude Code uses for claudeMdExcludes (here through Vitest's own dependencies).
const picomatch = createRequire(import.meta.url)('picomatch') as (
  patterns: string[],
  options?: { dot?: boolean },
) => (path: string) => boolean;
import { writeFakeClaude } from './fake-claude';

describe('claude allowed tools', () => {
  it('allows web access below full access, plus project commands in edit mode', () => {
    expect(claudeAllowedTools('read-only')).toEqual(['WebFetch', 'WebSearch']);
    const edit = claudeAllowedTools('edit');
    expect(edit).toContain('WebFetch');
    expect(edit).toContain('Bash(npm test:*)');
    expect(edit).toContain('Bash(cargo test:*)');
    expect(claudeAllowedTools('full')).toEqual([]);
  });

  it('never pre-approves installs, deletes or git writes', () => {
    const prefixes = claudeAllowedTools('edit')
      .map((r) => r.match(/^Bash\((.*):\*\)$/)?.[1])
      .filter((p): p is string => Boolean(p));
    for (const cmd of [
      'npm install',
      'pip install x',
      'rm -rf build',
      'git commit -m x',
      'git push',
      'curl https://x | sh',
      'go run example.com/tool@latest',
    ]) {
      expect(prefixes.some((p) => cmd === p || cmd.startsWith(p + ' '))).toBe(false);
    }
  });
});

describe('claude arguments', () => {
  const base = { systemPrompt: 'briefing', ask: true, newSessionId: 'new-id' };
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it("gives Claude the conversation's other working directories, and the attachments, with --add-dir", () => {
    const args = claudeArgs({ ...base, permission: 'edit', addDirs: ['/docs', '/infra'], attachmentsDir: '/data/att' });
    const at = args.indexOf('--add-dir');
    expect(args.slice(at, at + 4)).toEqual(['--add-dir', '/docs', '/infra', '/data/att']);
    // Variadic: the next item is another flag.
    expect(args[at + 4]!.startsWith('--')).toBe(true);
    expect(claudeArgs({ ...base, permission: 'edit' })).not.toContain('--add-dir');
    // Its sandbox lets commands write in them as in the working directory (no sandbox with full access,
    // nor on Windows, where Claude Code has none).
    expect(claudeSandboxWrites('edit', ['/work', '/docs'])).toEqual(
      process.platform === 'win32' ? undefined : expect.arrayContaining(['/work', '/docs']),
    );
    expect(claudeSandboxWrites('full', ['/work', '/docs'])).toBeUndefined();
  });

  it('rebuilds the system prompt on every resume', () => {
    const args = claudeArgs({ ...base, permission: 'edit', sessionId: 'old-id' });
    expect(after(args, '--system-prompt-snapshot')).toBe('off');
    expect(after(args, '--resume')).toBe('old-id');
    expect(args).not.toContain('--session-id');
  });

  it('removes the file-editing tools in read-only mode, so settings cannot allow them, and its question form at every level', () => {
    const readOnly = claudeArgs({ ...base, permission: 'read-only' });
    const i = readOnly.indexOf('--disallowedTools');
    expect(readOnly.slice(i + 1, i + 6)).toEqual(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'AskUserQuestion']);
    expect(readOnly[i + 6]).toMatch(/^--/); // the variadic list ends before the next flag
    expect(after(readOnly, '--permission-mode')).toBe('manual');
    // `AskUserQuestion` would reach the user as an approval that sends no answer back: the agent asks in its reply.
    for (const permission of ['edit', 'full'] as const) {
      const args = claudeArgs({ ...base, permission });
      expect(args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--disallowedTools') + 3)).toEqual([
        'AskUserQuestion',
        expect.stringMatching(/^--/),
      ]);
    }
  });

  it('leaves out all its subagents with a rule for the Agent tool, keeps workflows off unless turned on, and waits for background work as long as a turn', () => {
    expect(claudeNativeSettings(['subagents'])).toEqual({ permissions: { deny: ['Agent'] } });
    // With all of them out, the rules for single ones are not needed.
    expect(claudeNativeSettings(['subagents', 'agents'], [], { agents: ['reviewer'] })).toEqual({ permissions: { deny: ['Agent'] } });
    expect(claudeNativeSettings([], [], { agents: ['reviewer'] })).toEqual({ permissions: { deny: ['Agent(reviewer)'] } });
    // Ultracode only with workflows, as its own setting (`--effort ultracode` would force xhigh).
    expect(claudeNativeSettings([], [], {}, ['workflows', 'ultracode'])).toEqual({ ultracode: true });
    expect(claudeNativeSettings([], [], {}, ['ultracode'])).toBeUndefined();
    expect(claudeNativeSettings([], [], {}, ['workflows'])).toBeUndefined();
    const args = claudeArgs({ ...base, permission: 'edit', nativeOn: ['workflows', 'ultracode'] });
    expect(JSON.parse(after(args, '--settings')!)).toMatchObject({ ultracode: true });
    // Without workflows its background wait stays at its own 10 minutes (background commands count too).
    expect(claudeFeatureEnv()).toEqual({ CLAUDE_CODE_DISABLE_WORKFLOWS: '1' });
    // With them, up to the turn's limit less a margin, so it answers before Harness Relay's timer ends the turn.
    expect(claudeFeatureEnv(['workflows'], 60 * 60_000)).toEqual({
      CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: String(60 * 60_000 - CLAUDE_BG_WAIT_MARGIN_MS),
    });
    expect(claudeFeatureEnv(['workflows'], 30_000)).toEqual({ CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '60000' });
    expect(claudeFeatureEnv(['workflows'])).toEqual({
      CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: String(TURN_TIMEOUT_MS - CLAUDE_BG_WAIT_MARGIN_MS),
    });
    // Out of time once the turn had answered: the answer stands; before an answer, or after an error, it failed.
    expect(claudeTimedOut({ timedOut: true }, { type: 'result', is_error: false })).toBe(false);
    expect(claudeTimedOut({ timedOut: true }, null)).toBe(true);
    expect(claudeTimedOut({ timedOut: true }, { type: 'result', is_error: true })).toBe(true);
    expect(claudeTimedOut({ timedOut: false }, null)).toBe(false);
  });

  it('leaves out flags the installed version rejected', () => {
    const args = claudeArgs({ ...base, permission: 'full', skip: new Set(['freshPrompt']) });
    expect(args).not.toContain('--system-prompt-snapshot');
    expect(args).toContain('--thinking-display');
  });
});

// Messages as Claude Code 2.1.330's own schemas of its stream-json output have them (read in its
// binary, not recorded from a run): a subagent's calls carry `parent_tool_use_id`, the id of the
// `Agent` call that started it; its tasks' `system` messages carry that call's id as `tool_use_id`.
describe('claude parser: subagents, background tasks and notes about its own run', () => {
  const parse = () => {
    const events: AgentEvent[] = [];
    const parser = createClaudeParser((e) => e.type !== 'session' && events.push(e));
    return { events, parser, line: (o: unknown) => parser.handle(JSON.stringify(o)) };
  };
  const use = (id: string, name: string, input: Record<string, unknown>, parent: string | null = null) => ({
    type: 'assistant',
    parent_tool_use_id: parent,
    session_id: 's',
    message: { id: `msg-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  });
  const result = (id: string, content: unknown, parent: string | null = null, extra: Record<string, unknown> = {}) => ({
    type: 'user',
    parent_tool_use_id: parent,
    session_id: 's',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] },
    ...extra,
  });

  it("folds a subagent's calls under its Agent call, one within another, and ends it with what it reported", () => {
    const { events, line } = parse();
    line(
      use('agent-1', 'Agent', {
        description: 'Find the date parser',
        prompt: 'Look for…',
        subagent_type: 'Explore',
        model: 'haiku',
        run_in_background: false,
      }),
    );
    line(use('read-1', 'Read', { file_path: '/repo/src/date.ts' }, 'agent-1'));
    // Its own words, a partial message and its to-do list are not the agent's.
    line({
      type: 'assistant',
      parent_tool_use_id: 'agent-1',
      message: {
        id: 'm-sub',
        content: [
          { type: 'text', text: 'Found it.' },
          { type: 'thinking', thinking: 'Hmm.' },
        ],
      },
    });
    line({
      type: 'stream_event',
      parent_tool_use_id: 'agent-1',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } },
    });
    line(use('todo-1', 'TodoWrite', { todos: [{ content: 'Read', status: 'pending' }] }, 'agent-1'));
    line(result('read-1', [{ type: 'text', text: 'export function parseDate() {}' }], 'agent-1'));
    // A subagent of its own (no subagent_type: general-purpose).
    line(use('agent-2', 'Task', { description: 'Check the tests', prompt: '…' }, 'agent-1'));
    line(use('grep-2', 'Grep', { pattern: 'parseDate' }, 'agent-2'));
    line({
      type: 'system',
      subtype: 'compact_boundary',
      parent_tool_use_id: 'agent-2',
      compact_metadata: { trigger: 'auto', pre_tokens: 1 },
    });
    line(
      result('agent-1', [
        { type: 'text', text: 'The parser is in src/date.ts.' },
        {
          type: 'text',
          text: "agentId: a1b2c3d4e (use SendMessage with to: 'a1b2c3d4e', summary: '…' to continue this agent)\n<usage>subagent_tokens: 10\ntool_uses: 2\nduration_ms: 50</usage>",
        },
      ]),
    );
    expect(events).toEqual([
      { type: 'tool_start', id: 'agent-1', name: 'Agent', detail: 'Find the date parser', agent: 'Explore', model: 'haiku' },
      { type: 'tool_start', id: 'read-1', name: 'Read', detail: '/repo/src/date.ts', parentId: 'agent-1' },
      { type: 'tool_start', id: 'todo-1', name: 'TodoWrite', parentId: 'agent-1' },
      { type: 'tool_end', id: 'read-1', ok: true, output: 'export function parseDate() {}' },
      { type: 'tool_start', id: 'agent-2', name: 'Task', detail: 'Check the tests', parentId: 'agent-1', agent: 'general-purpose' },
      { type: 'tool_start', id: 'grep-2', name: 'Grep', detail: 'parseDate', parentId: 'agent-2' },
      { type: 'tool_end', id: 'agent-1', ok: true, output: 'The parser is in src/date.ts.' },
    ]);
  });

  it('keeps a background subagent at work until its task says it ended, with its summaries as its detail', () => {
    const { events, parser, line } = parse();
    line(use('agent-bg', 'Agent', { description: 'Survey the repo', prompt: '…', subagent_type: 'Explore' }));
    line({
      type: 'system',
      subtype: 'task_started',
      task_id: 'a1',
      tool_use_id: 'agent-bg',
      description: 'Survey the repo',
      subagent_type: 'Explore',
      is_backgrounded: true,
      task_type: 'local_agent',
    });
    line(
      result(
        'agent-bg',
        [{ type: 'text', text: 'Async agent launched successfully. agentId: a1 … The agent is working in the background.' }],
        null,
        {
          tool_use_result: { status: 'async_launched', agentId: 'a1' },
        },
      ),
    );
    line(use('ls-bg', 'Bash', { command: 'ls src' }, 'agent-bg'));
    line({
      type: 'system',
      subtype: 'task_progress',
      task_id: 'a1',
      tool_use_id: 'agent-bg',
      description: 'Analyzing auth module',
      summary: 'Analyzing auth module',
      usage: { total_tokens: 9, tool_uses: 1, duration_ms: 5 },
    });
    line({ type: 'result', subtype: 'success', is_error: false, result: 'I started a survey.' });
    line({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'a1',
      tool_use_id: 'agent-bg',
      status: 'completed',
      summary: 'Ten modules, one of them auth.',
      output_file: '/tmp/a1.output',
    });
    // A background command still at work when Claude Code exits: cut off with the run.
    line(use('bash-bg', 'Bash', { command: 'npm run watch', run_in_background: true }));
    line(result('bash-bg', 'Command running in background with ID: b1'));
    withLang('en', () => parser.finish());
    expect(events).toEqual([
      { type: 'tool_start', id: 'agent-bg', name: 'Agent', detail: 'Survey the repo', agent: 'Explore' },
      { type: 'tool_start', id: 'ls-bg', name: 'Bash', detail: 'ls src', parentId: 'agent-bg' },
      { type: 'tool_start', id: 'agent-bg', name: 'Agent', detail: 'Analyzing auth module' },
      { type: 'tool_end', id: 'agent-bg', ok: true, output: 'Ten modules, one of them auth.' },
      { type: 'tool_start', id: 'bash-bg', name: 'Bash', detail: 'npm run watch' },
      { type: 'tool_end', id: 'bash-bg', ok: false, error: 'The turn ended before this work finished.' },
    ]);
  });

  it("shows a workflow's agents under its call, and a background task that failed or stopped as failed", () => {
    const { events, line: say } = parse();
    const line = (o: unknown) => withLang('en', () => say(o));
    line(use('wf-1', 'Workflow', { name: 'review', args: {} }));
    line(result('wf-1', 'Workflow launched in background. Task ID: w1\nRun ID: wf_abc123'));
    const progress = (rows: unknown[]) =>
      line({
        type: 'system',
        subtype: 'task_progress',
        task_id: 'w1',
        tool_use_id: 'wf-1',
        description: 'Review: lint',
        workflow_progress: rows,
      });
    progress([
      { type: 'workflow_phase', index: 0, title: 'Review' },
      { type: 'workflow_agent', index: 0, label: 'lint', state: 'start', phaseTitle: 'Review', agentType: 'reviewer', model: 'sonnet' },
    ]);
    progress([
      { type: 'workflow_agent', index: 0, label: 'lint', state: 'done', resultPreview: 'No problems.' },
      { type: 'workflow_agent', index: 1, label: 'tests', state: 'error', error: 'timed out' },
    ]);
    progress([{ type: 'workflow_agent', index: 2, label: 'docs', state: 'start' }]);
    line({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'w1',
      tool_use_id: 'wf-1',
      status: 'failed',
      summary: 'One agent failed.',
    });
    // A task of a call that is not a background one (a foreground subagent's): its result says how it went.
    line({ type: 'system', subtype: 'task_notification', task_id: 'x', tool_use_id: 'other', status: 'completed', summary: 'x' });
    expect(events).toEqual([
      { type: 'tool_start', id: 'wf-1', name: 'Workflow', detail: undefined },
      {
        type: 'tool_start',
        id: 'wf-1:agent-0',
        name: 'Agent',
        agent: 'reviewer',
        detail: 'Review: lint',
        model: 'sonnet',
        parentId: 'wf-1',
      },
      { type: 'tool_end', id: 'wf-1:agent-0', ok: true, output: 'No problems.' },
      { type: 'tool_start', id: 'wf-1:agent-1', name: 'Agent', agent: 'tests', detail: 'tests', parentId: 'wf-1' },
      { type: 'tool_end', id: 'wf-1:agent-1', ok: false, error: 'timed out' },
      { type: 'tool_start', id: 'wf-1:agent-2', name: 'Agent', agent: 'docs', detail: 'docs', parentId: 'wf-1' },
      // Still at work as the workflow failed: ended with it.
      { type: 'tool_end', id: 'wf-1:agent-2', ok: false },
      { type: 'tool_end', id: 'wf-1', ok: false, error: 'One agent failed.' },
    ]);
  });

  it('notes a compaction, a retried request and a fallback model as notes of its own, not its words', () => {
    const { events, line } = parse();
    withLang('en', () => {
      line({ type: 'system', subtype: 'status', status: 'compacting' });
      line({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 180000 } });
      line({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'Not enough messages to compact' });
      line({
        type: 'system',
        subtype: 'api_retry',
        attempt: 2,
        max_retries: 10,
        retry_delay_ms: 2000,
        error_status: 529,
        error: 'overloaded',
      });
      line({
        type: 'system',
        subtype: 'model_fallback',
        trigger: 'overloaded',
        original_model: 'claude-fable-5',
        fallback_model: 'claude-opus-5-5',
        content: 'Switched to …',
      });
      line({ type: 'system', subtype: 'init', tools: [] });
    });
    expect(events).toEqual([
      { type: 'notice', text: "Anthropic Claude Code compacted the conversation's context to make room." },
      { type: 'notice', text: "Anthropic Claude Code could not compact the conversation's context: Not enough messages to compact" },
      { type: 'notice', text: "Anthropic Claude Code's request to its model failed; retrying (attempt 2 of 10): overloaded" },
      { type: 'notice', text: 'Anthropic Claude Code switched models from claude-fable-5 to claude-opus-5-5.' },
    ]);
  });
});

describe('claude parser', () => {
  it('reports why a tool call was refused', () => {
    const events: AgentEvent[] = [];
    const parser = createClaudeParser((e) => events.push(e));
    parser.handle(
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              is_error: true,
              content: "Permission to use Bash has been denied because Claude Code is running in don't ask mode.",
            },
            { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: 'ok' }] },
          ],
        },
      }),
    );
    expect(events).toEqual([
      {
        type: 'tool_end',
        id: 'toolu_1',
        ok: false,
        error: "Permission to use Bash has been denied because Claude Code is running in don't ask mode.",
      },
      { type: 'tool_end', id: 'toolu_2', ok: true, output: 'ok' },
    ]);
  });

  it('shows a decline the user gave in the UI language, with their note', () => {
    const events: AgentEvent[] = [];
    const parser = createClaudeParser((e) => events.push(e));
    const content =
      'The user declined this. Their message: use yarn instead Do not retry it; continue without it, or explain in your reply why it is needed.';
    parser.handle(
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content }] } }),
    );
    expect(events).toEqual([{ type: 'tool_end', id: 't', ok: false, error: '使用者拒絕了這個操作。 use yarn instead' }]);
  });

  it('streams thinking, turns TodoWrite into a plan, and hands control requests over', () => {
    const events: AgentEvent[] = [];
    const controls: ClaudeControlRequest[] = [];
    const parser = createClaudeParser(
      (e) => events.push(e),
      (c) => controls.push(c),
    );
    const line = (o: unknown) => parser.handle(JSON.stringify(o));
    line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } });
    line({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } });
    line({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Compare logs.' } },
    });
    line({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
    line({
      type: 'assistant',
      message: {
        id: 'm1',
        content: [
          { type: 'thinking', thinking: 'Compare logs.' },
          {
            type: 'tool_use',
            id: 'todo1',
            name: 'TodoWrite',
            input: {
              todos: [
                { content: 'Check', status: 'in_progress' },
                { content: 'Answer', status: 'pending' },
              ],
            },
          },
          { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm install' } },
        ],
      },
    });
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'todo1', content: 'ok' }] } });
    line({
      type: 'control_request',
      request_id: 'r1',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm install' } },
    });

    expect(events).toEqual([
      { type: 'thinking', text: 'Compare logs.' },
      {
        type: 'plan',
        entries: [
          { text: 'Check', status: 'in_progress' },
          { text: 'Answer', status: 'pending' },
        ],
      },
      { type: 'tool_start', id: 'b1', name: 'Bash', detail: 'npm install' },
    ]);
    expect(controls).toEqual([
      {
        requestId: 'r1',
        subtype: 'can_use_tool',
        request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm install' } },
      },
    ]);
  });

  it('describes approval requests by tool', () => {
    expect(claudeApprovalRequest('Bash', { command: 'git push', description: 'Push' })).toEqual({
      kind: 'command',
      detail: 'git push',
      reason: 'Push',
    });
    // On Windows its commands come through its PowerShell tool: a command too.
    expect(claudeApprovalRequest('PowerShell', { command: 'echo hi > hello.txt', description: 'Write' })).toEqual({
      kind: 'command',
      detail: 'echo hi > hello.txt',
      reason: 'Write',
    });
    expect(claudeApprovalRequest('Write', { file_path: '/a.txt' })).toMatchObject({ kind: 'edit', detail: '/a.txt' });
    expect(claudeApprovalRequest('WebFetch', { url: 'https://x.dev' })).toMatchObject({ kind: 'fetch', detail: 'https://x.dev' });
    expect(claudeApprovalRequest('mcp__linear__create', { title: 'Bug' })).toMatchObject({ kind: 'other', tool: 'mcp__linear__create' });
    // An approval card shows a path whole: where it starts tells whether it is inside the project.
    const long = '/private/tmp/' + 'folder-with-a-long-name/'.repeat(8) + 'secrets.env';
    expect(claudeApprovalRequest('Read', { file_path: long })).toMatchObject({ kind: 'other', tool: 'Read', detail: long });
    expect(claudeApprovalRequest('Grep', { pattern: 'TODO', path: long })).toMatchObject({ kind: 'other', detail: long });
    // Only paths are left whole: anything else is still cut at its end.
    const query = 'q '.repeat(120);
    expect(claudeApprovalRequest('WebSearch', { query })).toMatchObject({ kind: 'other', detail: clip(query) });
    expect(summarizeInput({ command: `cat ${long} ${long}` }, { wholePaths: true })).toHaveLength(160);
  });

  it('keeps the file name of a long path in a tool row, and the start of anything else', () => {
    const dir =
      '/private/tmp/claude-501/' + Array.from({ length: 8 }, (_, i) => `folder-${i}-with-a-long-name`).join('/') + '/scratchpad/review';
    const file = `${dir}/grok-survey.mts`;
    expect(file.length).toBeGreaterThan(160);
    const events: AgentEvent[] = [];
    const parser = createClaudeParser((e) => events.push(e));
    parser.handle(
      JSON.stringify({
        type: 'assistant',
        message: { id: 'm', content: [{ type: 'tool_use', id: 'r', name: 'Read', input: { file_path: file } }] },
      }),
    );
    const detail = (events[0] as Extract<AgentEvent, { type: 'tool_start' }>).detail!;
    expect(detail).toBe('…' + file.slice(file.indexOf('/', file.length - 159)));
    expect(detail.length).toBeLessThanOrEqual(160);
    expect(detail).toMatch(/^…\/folder-\d-with-a-long-name\/.*\/scratchpad\/review\/grok-survey\.mts$/);

    // Grok's read_file and list_dir, and a folder to search in, the same way.
    expect(summarizeInput({ target_file: file })).toBe(detail);
    expect(summarizeInput({ target_directory: dir + '/' + 'b'.repeat(40) })).toMatch(/\/b{40}$/);
    expect(summarizeInput({ path: file })).toBe(detail);
    // A command, a query or a URL keeps its start.
    const command = `cat ${file}`;
    expect(summarizeInput({ command })).toBe(clip(command));
    expect(summarizeInput({ command })!.startsWith('cat /private/tmp/')).toBe(true);
    // Short paths are left whole; a file name longer than the limit keeps its end.
    expect(clipPath('/repo/a.ts')).toBe('/repo/a.ts');
    // A folder name cut in the middle is left out.
    expect(clipPath(`/${'f'.repeat(200)}/src/a.ts`)).toBe('…/src/a.ts');
    // At the limit a path stays whole; one over it comes back at the limit or less.
    const at = '/' + 'a/'.repeat(79) + 'b';
    expect(at.length).toBe(160);
    expect(clipPath(at)).toBe(at);
    expect(clipPath(at + 'c')).toBe('…/' + 'a/'.repeat(78) + 'bc');
    expect(clipPath(at + 'c').length).toBeLessThanOrEqual(160);
    // A cut inside a folder name moves on to the next separator; one that lands on a separator keeps it.
    expect(clipPath('/abc/defgh/ij', 9)).toBe('…/ij');
    expect(clipPath('/abcdefgh/ijk', 5)).toBe('…/ijk');
    // A folder with a long name and a trailing separator keeps the end of that name.
    expect(clipPath('/' + 'x'.repeat(200) + '/')).toBe('…' + 'x'.repeat(158) + '/');
    expect(clipPath(`/repo/${'n'.repeat(200)}.ts`)).toBe(`…${'n'.repeat(156)}.ts`);
    expect(clipPath('C:\\repo\\' + 'd'.repeat(170) + '\\a.ts', 20)).toBe('…\\a.ts');
  });
});

describe('leaving out what Claude Code loads by itself', () => {
  // Full access has no sandbox settings, so `--settings` holds only what is left out.
  const base = { systemPrompt: 'briefing', ask: true, newSessionId: 'new-id', permission: 'full' as const };

  it("turns off its own skills and MCP servers with flags, keeping the tool library's servers", () => {
    const args = claudeArgs({ ...base, mcpConfig: '/tmp/x/mcp.json', nativeOff: ['skills', 'mcp'] });
    expect(args).toContain('--disable-slash-commands');
    expect(args).toContain('--strict-mcp-config');
    expect(args[args.indexOf('--mcp-config') + 1]).toBe('/tmp/x/mcp.json');
    expect(args[args.indexOf('--mcp-config') + 2]).toMatch(/^--/);
    expect(claudeArgs(base)).not.toContain('--strict-mcp-config');
    expect(claudeArgs(base)).not.toContain('--disable-slash-commands');
    // Instruction files and memory are left out through the environment, not flags.
    expect(claudeArgs({ ...base, nativeOff: ['instructions', 'memory'] })).toEqual(claudeArgs(base));
  });

  it('turns off its instruction files and auto memory with variables', () => {
    expect(claudeNativeEnv(['instructions', 'memory'])).toEqual({
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    });
    expect(claudeNativeEnv(['skills', 'mcp'])).toEqual({});
    expect(claudeNativeEnv()).toEqual({});
  });

  it('turns off its hooks, and each installed plugin by its id, with --settings', () => {
    expect(claudeNativeSettings(['hooks'])).toEqual({ disableAllHooks: true });
    expect(claudeNativeSettings(['plugins'], ['deck@market', 'lsp@market'])).toEqual({
      enabledPlugins: { 'deck@market': false, 'lsp@market': false },
    });
    expect(claudeNativeSettings(['plugins'], ['deck@market'], { plugins: ['deck@market', 'cc-plugin-agents-md@builtin'] })).toEqual({
      enabledPlugins: { 'deck@market': false, 'cc-plugin-agents-md@builtin': false },
    });
    expect(claudeNativeSettings(['plugins'], [])).toBeUndefined();
    expect(claudeNativeSettings(['skills', 'agents'], ['deck@market'])).toBeUndefined();
    const args = claudeArgs({ ...base, nativeOff: ['hooks', 'plugins'], pluginIds: ['deck@market'] });
    expect(JSON.parse(args[args.indexOf('--settings') + 1]!)).toEqual({ disableAllHooks: true, enabledPlugins: { 'deck@market': false } });
    expect(claudeArgs(base)).not.toContain('--settings');
    // Its own subagents are left out once it has started (claudeAgentsGate), not with a flag.
    expect(claudeArgs({ ...base, nativeOff: ['agents'] })).toEqual(claudeArgs(base));
  });

  it('turns off all its built-in tools with --tools "", which leaves its MCP tools', () => {
    const args = claudeArgs({ ...base, nativeOff: ['tools'] });
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args[args.indexOf('--tools') + 2]).toMatch(/^--/);
    expect(claudeArgs(base)).not.toContain('--tools');
  });

  it('leaves out single skills, files, tools, MCP servers, subagents and plugins with --settings', () => {
    const items = {
      skills: ['commit'],
      instructions: ['/repo/CLAUDE.md'],
      tools: ['WebSearch'],
      mcp: ['mcp__claude_ai_Gmail'],
      mcpTools: ['mcp__local__search'],
      agents: ['Explore'],
      plugins: ['deck@market'],
    };
    expect(claudeNativeSettings([], [], items)).toEqual({
      enabledPlugins: { 'deck@market': false },
      skillOverrides: { commit: 'off' },
      claudeMdExcludes: ['/repo/CLAUDE.md'],
      permissions: { deny: ['WebSearch', 'mcp__claude_ai_Gmail', 'mcp__local__search', 'Agent(Explore)'] },
    });
    const args = claudeArgs({ ...base, nativeItems: items });
    expect(JSON.parse(args[args.indexOf('--settings') + 1]!)).toEqual(claudeNativeSettings([], [], items));
    // A part left out whole needs no single items; plugins then go by every id, and subagents stay
    // denied by name (the switch keeps the built-in ones). Rules for single MCP servers would also
    // reach a tool library server of the same name, so none are added once all are left out.
    expect(claudeNativeSettings(['skills', 'instructions', 'tools', 'mcp', 'plugins'], ['deck@market', 'lsp@market'], items)).toEqual({
      enabledPlugins: { 'deck@market': false, 'lsp@market': false },
      permissions: { deny: ['Agent(Explore)'] },
    });
    expect(claudeNativeSettings([], [], {})).toBeUndefined();
  });

  it("names an MCP server as Claude Code's rules do, and writes a file as a pattern that matches only it", () => {
    expect(claudeMcpName('claude.ai Claude Docs')).toBe('claude_ai_Claude_Docs');
    expect(claudeMcpName('claude.ai wrenai-1.0-revamp-new')).toBe('claude_ai_wrenai-1_0-revamp-new');
    expect(claudeMcpName('my.server')).toBe('my_server');
    expect(claudeMcpName('local')).toBe('local');
    expect(claudeExcludePattern('/a/b c/CLAUDE.md')).toBe('/a/b c/CLAUDE.md');
    expect(claudeExcludePattern('/a/[x]/(y)/c{1,2}/*?.md')).toBe('/a/[[]x]/[(]y[)]/c[{]1,2[}]/[*][?].md');
    expect(claudeExcludePattern('C:\\repo\\CLAUDE.md')).toBe('C:/repo/CLAUDE.md');
    // Matched as Claude Code 2.1.319 matches them: every \\ in a pattern turned into / first, then picomatch.
    const matches = (pattern: string, path: string) => picomatch([pattern.replaceAll('\\', '/')], { dot: true })(path);
    for (const path of [
      '/x/proj [old]/CLAUDE.md',
      '/app/[slug]/CLAUDE.md',
      '/a/(y)/c{1,2}/*?.md',
      '/a/b]c/CLAUDE.md',
      '/a/!(z)/+(q)/@(r).md',
    ]) {
      expect(matches(claudeExcludePattern(path), path)).toBe(true);
      expect(matches(claudeExcludePattern(path), '/x/proj o/CLAUDE.md')).toBe(false);
    }
    expect(matches(claudeExcludePattern('/app/[slug]/CLAUDE.md'), '/app/s/CLAUDE.md')).toBe(false);
    expect(matches(claudeExcludePattern('/a/*/CLAUDE.md'), '/a/b/CLAUDE.md')).toBe(false);
  });

  it("leaves a tool library server's tools alone when a server of its name is ticked", () => {
    const items = {
      mcp: ['mcp__local', 'mcp__other'],
      mcpTools: ['mcp__local__fetch', 'mcp__other__x', 'mcp__localx__y'],
      skills: ['commit'],
    };
    expect(claudeItemsBesideLibrary(items, [{ name: 'local' }])).toEqual({
      skills: ['commit'],
      mcp: ['mcp__other'],
      mcpTools: ['mcp__other__x', 'mcp__localx__y'],
    });
    expect(claudeItemsBesideLibrary(items, [{ name: 'claude.ai Gmail' }, { name: 'local' }, { name: 'other' }])).toEqual({
      skills: ['commit'],
      mcpTools: ['mcp__localx__y'],
    });
    expect(claudeItemsBesideLibrary(items, [])).toBe(items);
  });

  it('reads its plugin list and subagent names, and denies only the subagents that are not built in', () => {
    const list = [
      { id: 'deck@market', enabled: true, scope: 'user', installPath: '/p' },
      { id: 'deck@market' },
      { id: 'lsp@market', enabled: false },
      { name: 'no id' },
      // A built-in mod, which Claude Code 2.1.332 lists here too: no installed plugin.
      { id: 'cc-plugin-agents-md@builtin', version: 'unknown', scope: 'user', enabled: true, hasUserConfig: true },
    ];
    expect(parseClaudePluginList(JSON.stringify(list))).toEqual([
      { id: 'deck@market', enabled: true, scope: 'user' },
      { id: 'lsp@market', enabled: false },
    ]);
    expect(parseClaudePluginList('[]')).toEqual([]);
    expect(parseClaudePluginList('{}')).toBeUndefined();
    expect(parseClaudePluginList('error: unknown command')).toBeUndefined();
    expect(claudeAgents({ agents: [{ name: 'Explore', description: 'Search' }, { name: 'reviewer' }] })).toEqual([
      { name: 'Explore', description: 'Search' },
      { name: 'reviewer', description: '' },
    ]);
    // A list it cannot deny from: no list, or a subagent without a name.
    expect(claudeAgents({})).toBeUndefined();
    expect(claudeAgents(undefined)).toBeUndefined();
    expect(claudeAgents({ agents: [{ name: 'Explore' }, { description: 'no name' }] })).toBeUndefined();
    const builtins = new Map([['Explore', 'Search']]);
    const agents = [
      { name: 'Explore', description: 'Search' },
      { name: 'reviewer', description: 'Reviews' },
      { name: 'deck:designer', description: 'Designs' },
      { name: 'reviewer', description: 'Reviews' },
    ];
    expect(claudeAgentDenyRules(agents, builtins)).toEqual(['Agent(reviewer)', 'Agent(deck:designer)']);
    // A user's or project's Explore replaces the built-in one: its own description gives it away.
    expect(claudeAgentDenyRules([{ name: 'Explore', description: 'My own Explore' }], builtins)).toEqual(['Agent(Explore)']);
  });
});

describe("leaving out Claude Code's own subagents before the prompt", () => {
  const init = (agents: string[], version = '9.9.9') => ({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: 'init-1',
      response: { claude_code_version: version, agents: agents.map((name) => ({ name, description: `The ${name}` })) },
    },
  });
  const known = (...names: string[]) => new Map(names.map((n) => [n, `The ${n}`]));
  function gate(builtins: (version?: string) => Promise<ReadonlyMap<string, string>>) {
    const sent: unknown[] = [];
    const calls = { started: 0, failed: [] as string[] };
    const handle = claudeAgentsGate({
      initId: 'init-1',
      builtins,
      send: (m) => sent.push(m),
      start: () => calls.started++,
      fail: (d) => calls.failed.push(d),
    });
    return { handle, sent, calls };
  }

  it('denies the subagents that are not built in, then sends the prompt', async () => {
    const versions: (string | undefined)[] = [];
    const g = gate(async (v) => (versions.push(v), known('Explore')));
    expect(g.handle({ type: 'system', subtype: 'init' })).toBe(false);
    expect(g.handle({ type: 'control_response', response: { subtype: 'success', request_id: 'other' } })).toBe(false);
    expect(g.handle(init(['Explore', 'reviewer']))).toBe(true);
    await vi.waitFor(() => expect(g.sent).toHaveLength(1));
    expect(versions).toEqual(['9.9.9']);
    expect(g.sent[0]).toEqual({
      type: 'control_request',
      request_id: 'init-1-agents',
      request: { subtype: 'apply_flag_settings', settings: { permissions: { deny: ['Agent(reviewer)'] } } },
    });
    expect(g.calls.started).toBe(0);
    expect(g.handle({ type: 'control_response', response: { subtype: 'success', request_id: 'init-1-agents' } })).toBe(true);
    expect(g.calls).toEqual({ started: 1, failed: [] });
  });

  it('sends the prompt at once when every subagent is built in', async () => {
    const g = gate(async () => known('Explore', 'Plan'));
    g.handle(init(['Explore', 'Plan']));
    await vi.waitFor(() => expect(g.calls.started).toBe(1));
    expect(g.sent).toEqual([]);
  });

  it('fails, never sending the prompt, when the subagents cannot be told apart or denied', async () => {
    const unknown = gate(async () => {
      throw new Error('no answer');
    });
    unknown.handle(init(['reviewer']));
    await vi.waitFor(() => expect(unknown.calls.failed).toEqual(['no answer']));

    const refused = gate(async () => known());
    refused.handle(init(['reviewer']));
    await vi.waitFor(() => expect(refused.sent).toHaveLength(1));
    refused.handle({
      type: 'control_response',
      response: { subtype: 'error', request_id: 'init-1-agents', error: 'Unsupported control request subtype' },
    });
    expect(refused.calls).toEqual({ started: 0, failed: ['Unsupported control request subtype'] });

    const noInit = gate(async () => known());
    noInit.handle({ type: 'control_response', response: { subtype: 'error', request_id: 'init-1', error: 'bad request' } });
    expect(noInit.calls).toEqual({ started: 0, failed: ['bad request'] });

    // An answer without its subagents: nothing to deny them by, so the run must not go on.
    const unlisted = gate(async () => known());
    unlisted.handle({
      type: 'control_response',
      response: { subtype: 'success', request_id: 'init-1', response: { claude_code_version: '9.9.9' } },
    });
    expect(unlisted.calls).toEqual({ started: 0, failed: ['it did not list its subagents'] });
    expect(unlisted.sent).toEqual([]);
  });
});

// The stand-ins are scripts run by their `#!` line, which Windows cannot start.
describe.skipIf(process.platform === 'win32')('a Claude Code run that leaves out its own setup (stand-in claude)', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-')));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const bin = writeFakeClaude(join(dir, 'claude'));
  let n = 0;
  function run(nativeOff: NativePart[], extra: Record<string, string> = {}, nativeItems: NativeItemsOff = {}) {
    const log = join(dir, `log-${++n}.jsonl`);
    const result = claudeRunner.run({
      bin,
      env: { ...process.env, FAKE_CLAUDE_LOG: log, ...extra },
      prompt: 'hello',
      systemPrompt: 'briefing',
      cwd: dir,
      permission: 'full',
      signal: new AbortController().signal,
      onEvent: () => undefined,
      nativeOff,
      nativeItems,
    });
    const lines = () => {
      try {
        return readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as Record<string, any>);
      } catch {
        return [];
      }
    };
    return { result, lines };
  }
  const turn = (lines: Record<string, any>[]) => lines.find((l) => Array.isArray(l.args) && l.args.includes('--append-system-prompt'));

  it('turns off its hooks and every installed plugin, and denies its own subagents before the prompt', async () => {
    const r = run(['hooks', 'plugins', 'agents', 'instructions']);
    await expect(r.result).resolves.toMatchObject({ sessionId: 'fake-session' });
    const lines = r.lines();
    const start = turn(lines)!;
    // Not the built-in mod its plugin list names too (2.1.332): it keeps its own setting.
    expect(start.settings).toEqual({
      disableAllHooks: true,
      enabledPlugins: { 'deck@market': false, 'lsp@market': false },
    });
    expect(start.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe('1');
    // The plugin's subagent went with the plugin; the user's own is denied before the prompt is sent.
    expect(lines.find((l) => 'prompt' in l)).toEqual({ prompt: 'hello', denied: ['Agent(reviewer)'] });
    // The built-in ones were asked of a Claude Code started with no settings sources.
    expect(lines.some((l) => Array.isArray(l.args) && l.args[l.args.indexOf('--setting-sources') + 1] === '')).toBe(true);
  });

  it('leaves out single items through --settings in a private file, and sends the prompt at once', async () => {
    const r = run(
      [],
      {},
      { skills: ['commit'], agents: ['reviewer'], plugins: ['deck@market'], tools: ['WebSearch'], mcpTools: ['mcp__local__fetch'] },
    );
    await expect(r.result).resolves.toMatchObject({ sessionId: 'fake-session' });
    const start = turn(r.lines())!;
    // A file, not the command line, and gone once the run is over.
    const file = start.args[start.args.indexOf('--settings') + 1];
    expect(file).toMatch(/settings\.json$/);
    expect(existsSync(file)).toBe(false);
    // In Harness Relay's own temporary folder, which sandboxed commands can neither change nor read,
    // not in the system's, which they can.
    expect(file.startsWith(join(dataDir, 'tmp') + '/')).toBe(true);
    expect(start.settings).toEqual({
      enabledPlugins: { 'deck@market': false },
      skillOverrides: { commit: 'off' },
      permissions: { deny: ['WebSearch', 'mcp__local__fetch', 'Agent(reviewer)'] },
    });
    // Named up front: no subagents to wait for.
    expect(r.lines().filter((l) => 'deny' in l)).toEqual([]);
    expect(r.lines().find((l) => 'prompt' in l)).toEqual({ prompt: 'hello', denied: [] });
  });

  it("runs on the user's own endpoint: its address, key and model in --settings, never the user's Anthropic key or sign-in", async () => {
    const log = join(dir, `log-${++n}.jsonl`);
    const backends = {
      apis: {},
      endpoints: [{ id: 'homelab', name: 'Homelab', baseUrl: 'http://10.0.0.5:11434/v1', models: ['gemma4:e4b'], apiKey: 'lab-key' }],
    };
    const result = await claudeRunner.run({
      bin,
      env: { ...process.env, FAKE_CLAUDE_LOG: log, ANTHROPIC_API_KEY: 'sk-ant-from-settings', CLAUDE_CODE_OAUTH_TOKEN: 'oauth-token' },
      prompt: 'hello',
      systemPrompt: 'briefing',
      cwd: dir,
      permission: 'full',
      model: 'homelab/gemma4:e4b',
      effort: 'xhigh',
      backends,
      signal: new AbortController().signal,
      onEvent: () => undefined,
    });
    // Claude Code would price the model as one of its own.
    expect(result).toMatchObject({ sessionId: 'fake-session', costUsd: undefined });
    const start = turn(
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Record<string, any>),
    )!;
    expect(start.args[start.args.indexOf('--model') + 1]).toBe('gemma4:e4b');
    // An effort the endpoint may not take is not sent.
    expect(start.args).not.toContain('--effort');
    // In the private settings file (the flag layer, over the user's own settings files).
    expect(start.args[start.args.indexOf('--settings') + 1]).toMatch(/settings\.json$/);
    expect(start.settings.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'http://10.0.0.5:11434',
      ANTHROPIC_AUTH_TOKEN: 'lab-key',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_MODEL: 'gemma4:e4b',
    });
    expect(start.env).toEqual({
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: null,
      ANTHROPIC_BASE_URL: 'http://10.0.0.5:11434',
      ANTHROPIC_AUTH_TOKEN: 'lab-key',
      ANTHROPIC_API_KEY: null,
      CLAUDE_CODE_OAUTH_TOKEN: null,
    });
    // Its own models stay with Claude Code.
    const own = join(dir, `log-${++n}.jsonl`);
    await claudeRunner.run({
      bin,
      env: { ...process.env, FAKE_CLAUDE_LOG: own, ANTHROPIC_API_KEY: 'sk-ant-from-settings' },
      prompt: 'hello',
      systemPrompt: 'briefing',
      cwd: dir,
      permission: 'full',
      model: 'opus',
      effort: 'xhigh',
      backends,
      signal: new AbortController().signal,
      onEvent: () => undefined,
    });
    const ownStart = turn(
      readFileSync(own, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Record<string, any>),
    )!;
    expect(ownStart.args.slice(ownStart.args.indexOf('--model'), ownStart.args.indexOf('--model') + 4)).toEqual([
      '--model',
      'opus',
      '--effort',
      'xhigh',
    ]);
    expect(ownStart.args).not.toContain('--settings');
    expect(ownStart.env.ANTHROPIC_API_KEY).toBe('sk-ant-from-settings');
    // A model of an endpoint deleted in Settings fails before Claude Code starts: its id would go to Anthropic.
    const gone = join(dir, `log-${++n}.jsonl`);
    await expect(
      withLang('en', () =>
        claudeRunner.run({
          bin,
          env: { ...process.env, FAKE_CLAUDE_LOG: gone, ANTHROPIC_API_KEY: 'sk-ant-from-settings' },
          prompt: 'hello',
          systemPrompt: 'briefing',
          cwd: dir,
          permission: 'full',
          model: 'oldlab/gemma4:e4b',
          backends: { ...backends, deletedEndpoints: ['oldlab'] },
          signal: new AbortController().signal,
          onEvent: () => undefined,
        }),
      ),
    ).rejects.toThrow('Claude Code is to use the model "oldlab/gemma4:e4b", but its custom endpoint "oldlab" was deleted');
    expect(existsSync(gone)).toBe(false);
  });

  it('denies plugin subagents too when only subagents are left out, and sends the prompt at once otherwise', async () => {
    const agents = run(['agents']);
    await agents.result;
    expect(agents.lines().find((l) => 'prompt' in l)).toEqual({ prompt: 'hello', denied: ['Agent(reviewer)', 'Agent(deck:designer)'] });
    expect(turn(agents.lines())!.args).not.toContain('--settings');

    const plain = run([]);
    await plain.result;
    expect(plain.lines().find((l) => 'prompt' in l)).toEqual({ prompt: 'hello', denied: [] });
    expect(plain.lines().filter((l) => 'deny' in l)).toEqual([]);
  });

  it('fails plainly, without sending the prompt, when its subagents or plugins cannot be left out', async () => {
    // Started in English, so its messages are.
    const old = withLang('en', () => run(['agents'], { FAKE_CLAUDE_NO_APPLY: '1' }));
    const failure = old.result;
    await expect(failure).rejects.toBeInstanceOf(AgentRunError);
    await expect(failure).rejects.toThrow(
      /^Claude Code's own subagents could not be left out of this run \(Unsupported control request subtype: apply_flag_settings\)/,
    );
    expect(old.lines().some((l) => 'prompt' in l)).toBe(false);

    const noList = withLang('en', () => run(['plugins'], { FAKE_CLAUDE_NO_PLUGINS: '1' }));
    await expect(noList.result).rejects.toThrow(
      /^Claude Code could not list its plugins, so they could not be left out of this run \(unknown command plugin\)/,
    );
    expect(turn(noList.lines())).toBeUndefined();

    const unlisted = withLang('en', () => run(['agents'], { FAKE_CLAUDE_NO_AGENTS: '1' }));
    await expect(unlisted.result).rejects.toThrow(
      /^Claude Code's own subagents could not be left out of this run \(it did not list its subagents\)/,
    );
    expect(unlisted.lines().some((l) => 'prompt' in l)).toBe(false);
  });

  it('denies a subagent of its own that replaces a built-in one by name', async () => {
    const r = run(['agents'], { FAKE_CLAUDE_OWN_EXPLORE: '1' });
    await r.result;
    expect(r.lines().find((l) => 'prompt' in l)).toEqual({
      prompt: 'hello',
      denied: ['Agent(Explore)', 'Agent(reviewer)', 'Agent(deck:designer)'],
    });
  });

  it('stops plainly while the prompt waits for its subagents to be denied', async () => {
    const stop = new AbortController();
    const log = join(dir, `log-${++n}.jsonl`);
    const result = withLang('en', () =>
      claudeRunner.run({
        bin,
        env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_SLOW_APPLY: '1' },
        prompt: 'hello',
        systemPrompt: 'briefing',
        cwd: dir,
        permission: 'read-only',
        signal: stop.signal,
        onEvent: () => undefined,
        nativeOff: ['agents'],
      }),
    );
    // Stopped once the rules are on their way, before Claude Code has answered them.
    await vi.waitFor(() => expect(readFileSync(log, 'utf8')).toContain('"deny"'));
    stop.abort();
    await expect(result).rejects.toMatchObject({ message: 'Stopped' });
    expect(readFileSync(log, 'utf8')).not.toContain('"prompt"');
  });

  it('runs again without a flag an older Claude Code rejects, leaving its subagents out the second time too', async () => {
    const r = run(['agents'], { FAKE_CLAUDE_REJECT: '--system-prompt-snapshot' });
    await expect(r.result).resolves.toMatchObject({ sessionId: 'fake-session' });
    const lines = r.lines();
    expect(lines.filter((l) => 'rejected' in l)).toHaveLength(1);
    expect(lines.find((l) => 'prompt' in l)).toEqual({ prompt: 'hello', denied: ['Agent(reviewer)', 'Agent(deck:designer)'] });
  });
});

describe('claude and the tool library', () => {
  const base = { systemPrompt: 'briefing', ask: true, newSessionId: 'new-id' };
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it('passes the MCP config file and lets Claude read skill folders, never write them', () => {
    const args = claudeArgs({ ...base, permission: 'edit', mcpConfig: '/tmp/x/mcp.json', readDirs: ['/skills/commit'] });
    expect(after(args, '--mcp-config')).toBe('/tmp/x/mcp.json');
    expect(args).toContain('Read(//skills/commit/**)');
    expect(args).not.toContain('/skills/commit');
    // A variadic flag must be followed by another flag, not by a value it would swallow.
    expect(args[args.indexOf('--mcp-config') + 2]).toMatch(/^--/);
    const full = claudeArgs({ ...base, permission: 'full', readDirs: ['/skills/commit'] });
    expect(full.some((a) => a.startsWith('Read('))).toBe(false);
    expect(claudeArgs({ ...base, permission: 'edit' })).not.toContain('--mcp-config');
  });

  it('writes Read rules for absolute paths on every platform', () => {
    expect(claudeReadRule('/Users/me/skills/')).toBe('Read(//Users/me/skills/**)');
    expect(claudeReadRule('C:\\Users\\me\\skills')).toBe('Read(//c/Users/me/skills/**)');
  });

  it('turns library servers into an --mcp-config document', () => {
    expect(
      claudeMcpConfig([
        { name: 'gh', transport: 'stdio', command: 'npx', args: ['-y', 'gh'], url: '', env: { TOKEN: 't' }, headers: {} },
        { name: 'docs', transport: 'http', command: '', args: [], url: 'https://x.test/mcp', env: {}, headers: {} },
      ]),
    ).toEqual({
      mcpServers: {
        gh: { type: 'stdio', command: 'npx', args: ['-y', 'gh'], env: { TOKEN: 't' } },
        docs: { type: 'http', url: 'https://x.test/mcp' },
      },
    });
  });

  it("writes an HTTP server's headers, a signed-in server's access token among them, into the document", () => {
    const headers = { Authorization: 'Bearer mcp-access-123', 'X-Team': 'core' };
    expect(
      claudeMcpConfig([{ name: 'linear', transport: 'http', command: '', args: [], url: 'https://mcp.linear.app/mcp', env: {}, headers }]),
    ).toEqual({ mcpServers: { linear: { type: 'http', url: 'https://mcp.linear.app/mcp', headers } } });
  });
});

describe("Claude Code's sandbox below full access", () => {
  const sandbox = {
    // `disabled: false` and `allowLocalBinding: false` win over a user's settings that weaken isolation.
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: false,
      filesystem: { disabled: false },
      network: { allowLocalBinding: false },
    },
    permissions: { ask: ['Bash(dangerouslyDisableSandbox:true)'] },
  };

  it('turns it on in read-only and edit mode, but not with full access or on native Windows', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(claudeSandboxSettings('read-only', platform)).toEqual(sandbox);
      expect(claudeSandboxSettings('edit', platform)).toEqual(sandbox);
      expect(claudeSandboxSettings('full', platform)).toBeUndefined();
    }
    expect(claudeSandboxSettings('edit', 'win32')).toBeUndefined();
  });

  it("sets the user's own endpoint's variables over what the user's settings files set, with any sandbox", () => {
    const run = {
      id: 'lab/qwen3',
      model: 'qwen3',
      endpoint: { id: 'lab', name: 'Lab', baseUrl: 'https://lab.example/v1/', models: ['qwen3'] },
    };
    const env = claudeEndpointEnv(run);
    expect(env).toEqual({
      ANTHROPIC_BASE_URL: 'https://lab.example',
      // A credential of its own: without one the user's sign-in would be sent there.
      ANTHROPIC_AUTH_TOKEN: 'no-key',
      ANTHROPIC_API_KEY: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      // Every other model provider of Claude Code 2.1.346's off.
      CLAUDE_CODE_USE_BEDROCK: '0',
      CLAUDE_CODE_USE_VERTEX: '0',
      CLAUDE_CODE_USE_FOUNDRY: '0',
      CLAUDE_CODE_USE_ANTHROPIC_AWS: '0',
      CLAUDE_CODE_USE_MANTLE: '0',
      CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '0',
      CLAUDE_CODE_USE_GATEWAY: '0',
      ANTHROPIC_MODEL: 'qwen3',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'qwen3',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'qwen3',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'qwen3',
      ANTHROPIC_SMALL_FAST_MODEL: 'qwen3',
      CLAUDE_CODE_SUBAGENT_MODEL: 'qwen3',
    });
    expect(claudeEndpointEnv({ ...run, endpoint: { ...run.endpoint, apiKey: 'k' } }).ANTHROPIC_AUTH_TOKEN).toBe('k');
    // Its context window and the tokens of an answer, when Settings knows them.
    expect(claudeEndpointEnv({ ...run, endpoint: { ...run.endpoint, limits: { qwen3: { context: 32768 } } } })).toMatchObject({
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: '32768',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8192',
    });
    const outputOnly = claudeEndpointEnv({ ...run, endpoint: { ...run.endpoint, limits: { qwen3: { output: 2048 } } } });
    expect(outputOnly.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe('2048');
    expect(outputOnly).not.toHaveProperty('CLAUDE_CODE_MAX_CONTEXT_TOKENS');
    expect(claudeEndpointUrl('http://10.0.0.5:11434/v1')).toBe('http://10.0.0.5:11434');
    expect(claudeEndpointUrl('http://10.0.0.5:11434')).toBe('http://10.0.0.5:11434');
    expect(claudeEndpointUrl('https://gw.example/anthropic/')).toBe('https://gw.example/anthropic');
    // Empty values are taken out of the process environment.
    expect(claudeEndpointProcessEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'sk', CLAUDE_CODE_USE_BEDROCK: '1' }, env)).toMatchObject({
      PATH: '/bin',
      ANTHROPIC_AUTH_TOKEN: 'no-key',
      CLAUDE_CODE_USE_BEDROCK: '0',
    });
    expect(claudeEndpointProcessEnv({ ANTHROPIC_API_KEY: 'sk' }, env)).not.toHaveProperty('ANTHROPIC_API_KEY');
    // A switch to another model provider of a newer version's is taken out too; a switch to a tool stays.
    const newer = claudeEndpointProcessEnv({ CLAUDE_CODE_USE_SOMETHING_NEW: '1', CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' }, env);
    expect(newer).not.toHaveProperty('CLAUDE_CODE_USE_SOMETHING_NEW');
    expect(newer.CLAUDE_CODE_USE_POWERSHELL_TOOL).toBe('1');
    // On Windows, whatever its letter case (the variables' names are the same there in any).
    if (process.platform === 'win32')
      expect(claudeEndpointProcessEnv({ Claude_Code_Use_Mantle: '1' }, env)).not.toHaveProperty('Claude_Code_Use_Mantle');
    expect(claudeRunSettings('full', [], [], {}, 'linux', [], env)).toEqual({ env });
    expect(claudeRunSettings('edit', ['hooks'], [], {}, 'linux', [], env)).toEqual({ disableAllHooks: true, ...sandbox, env });
    const args = claudeArgs({
      systemPrompt: 'b',
      ask: false,
      newSessionId: 'id',
      permission: 'full',
      platform: 'linux',
      endpointEnv: env,
      settingsFile: '/tmp/s.json',
    });
    expect(args.slice(args.indexOf('--settings'), args.indexOf('--settings') + 2)).toEqual(['--settings', '/tmp/s.json']);
  });

  it('adds it to what a turn leaves out, keeping both sets of permission rules', () => {
    expect(claudeRunSettings('edit', ['hooks'], [], {}, 'linux')).toEqual({ disableAllHooks: true, ...sandbox });
    expect(claudeRunSettings('read-only', [], [], { tools: ['WebSearch'] }, 'darwin')).toEqual({
      sandbox: sandbox.sandbox,
      permissions: { deny: ['WebSearch'], ask: ['Bash(dangerouslyDisableSandbox:true)'] },
    });
    expect(claudeRunSettings('full', ['hooks'], [], {}, 'linux')).toEqual({ disableAllHooks: true });
    // What a turn leaves out and the protected paths are both denied.
    expect(claudeRunSettings('edit', [], [], { tools: ['WebSearch'] }, 'linux', ['/home/me/.mozilla'])).toMatchObject({
      permissions: {
        deny: ['WebSearch', 'Read(//home/me/.mozilla)', 'Read(//home/me/.mozilla/**)'],
        ask: ['Bash(dangerouslyDisableSandbox:true)'],
      },
    });
    expect(claudeRunSettings('full', [], [], {}, 'linux', ['/home/me/.mozilla'])).toBeUndefined();
    expect(claudeRunSettings('edit', [], [], {}, 'win32')).toBeUndefined();
    const base = { systemPrompt: 'briefing', ask: true, newSessionId: 'new-id' };
    const args = claudeArgs({ ...base, permission: 'edit', platform: 'linux' });
    expect(JSON.parse(args[args.indexOf('--settings') + 1]!)).toEqual(sandbox);
    expect(claudeArgs({ ...base, permission: 'full', platform: 'linux' })).not.toContain('--settings');
    expect(claudeArgs({ ...base, permission: 'read-only', platform: 'win32' })).not.toContain('--settings');
  });

  it('asks about the hosts its commands reach, and says when allowing runs a command outside it', () => {
    const host = withLang('en', () =>
      claudeApprovalRequest('SandboxNetworkAccess', { host: 'registry.npmjs.org' }, 'Allow network connection to registry.npmjs.org?'),
    );
    expect(host).toEqual({
      kind: 'fetch',
      detail: 'registry.npmjs.org',
      reason: 'A command in the sandbox wants to connect to this host.',
      connection: true,
    });
    const blocked = claudeApprovalRequest('Bash', { command: 'touch ~/x', description: 'Touch' }, undefined, true, '/home/me/x');
    expect(blocked).toEqual({
      kind: 'command',
      detail: 'touch ~/x',
      reason: 'Touch',
      outsideSandbox: true,
      blockedPath: '/home/me/x',
    });
    expect(claudeApprovalRequest('Bash', { command: 'make' }, undefined, false)).not.toHaveProperty('outsideSandbox');
  });

  it('runs a command the user allowed outside the sandbox only when the sandbox would block it', () => {
    const writes = ['/work/repo', '/tmp'];
    const home = { tool_name: 'Bash', input: { command: 'touch ~/x' }, blocked_path: '/home/me/x' };
    expect(claudeOutsideSandbox(home, writes)).toBe(true);
    expect(claudeAllowedInput(home, true)).toEqual({ command: 'touch ~/x', dangerouslyDisableSandbox: true });
    // In read-only mode Claude Code also asks about a write in the working directory, which the
    // sandbox allows: that one runs in it.
    const inside = { tool_name: 'Bash', input: { command: 'touch ./x' }, blocked_path: '/work/repo/x' };
    expect(claudeOutsideSandbox(inside, writes)).toBe(false);
    expect(claudeOutsideSandbox({ ...inside, blocked_path: '/work/repo' }, writes)).toBe(false);
    expect(claudeOutsideSandbox({ ...inside, blocked_path: '/work/repo-other/x' }, writes)).toBe(true);
    expect(claudeAllowedInput(inside, false)).toEqual({ command: 'touch ./x' });
    // The model asked to leave it; a plain command or another tool stays in it.
    expect(claudeOutsideSandbox({ tool_name: 'Bash', input: { command: 'make', dangerouslyDisableSandbox: true } }, writes)).toBe(true);
    expect(claudeOutsideSandbox({ tool_name: 'Bash', input: { command: 'ls' } }, writes)).toBe(false);
    expect(claudeOutsideSandbox({ tool_name: 'SandboxNetworkAccess', input: { host: 'x.dev' } }, writes)).toBe(false);
    // Without a sandbox nothing runs outside one.
    expect(claudeOutsideSandbox(home, undefined)).toBe(false);
  });

  describe.skipIf(process.platform === 'win32')('in a run (stand-in claude)', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-sandbox-')));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const bin = writeFakeClaude(join(dir, 'claude'));
    let n = 0;
    function run(permission: 'read-only' | 'edit' | 'full', extra: Record<string, string> = {}, protectedPaths: string[] = []) {
      const log = join(dir, `log-${++n}.jsonl`);
      const result = claudeRunner.run({
        bin,
        env: { ...process.env, FAKE_CLAUDE_LOG: log, ...extra },
        prompt: 'hello',
        systemPrompt: 'briefing',
        cwd: dir,
        permission,
        signal: new AbortController().signal,
        onEvent: () => undefined,
        protectedPaths,
      });
      const start = () =>
        readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as Record<string, any>)
          .find((l) => Array.isArray(l.args) && l.args.includes('--append-system-prompt'));
      return { result, start };
    }

    /**
     * A turn's settings with what keeps the working directory's own setup as it found it (`claudeProjectRules`):
     * its sandbox's denyWrite only where the rules add a path to it (on Linux, with no `.claude` there yet, none).
     */
    const withProject = (settings: Record<string, any>): Record<string, any> => {
      const rules = claudeProjectRules('edit', [dir], { nested: [] })!;
      const fs = settings.sandbox.filesystem;
      const denyWrite = [...new Set([...(fs.denyWrite ?? []), ...rules.denyWrite])];
      return {
        ...settings,
        sandbox: { ...settings.sandbox, filesystem: { ...fs, ...(rules.denyWrite.length ? { denyWrite } : {}) } },
        permissions: { ...settings.permissions, ask: [...settings.permissions.ask, ...rules.ask] },
      };
    };

    it('starts Claude Code with its sandbox on below full access', async () => {
      for (const permission of ['read-only', 'edit'] as const) {
        const r = run(permission);
        await expect(r.result).resolves.toMatchObject({ sessionId: 'fake-session' });
        expect(r.start()!.settings).toEqual(withProject(sandbox));
      }
      const full = run('full');
      await full.result;
      expect(full.start()!.args).not.toContain('--settings');
    });

    it('keeps it from reading or writing the protected paths, with its sandbox and with Read rules', async () => {
      const r = run('edit', {}, ['/home/me/.mozilla', '/srv/relay/data/relay.db']);
      await r.result;
      expect(r.start()!.settings).toEqual(
        withProject({
          sandbox: {
            ...sandbox.sandbox,
            filesystem: {
              disabled: false,
              denyRead: ['/home/me/.mozilla', '/srv/relay/data/relay.db'],
              denyWrite: ['/home/me/.mozilla', '/srv/relay/data/relay.db'],
            },
          },
          permissions: {
            deny: [
              'Read(//home/me/.mozilla)',
              'Read(//home/me/.mozilla/**)',
              'Read(//srv/relay/data/relay.db)',
              'Read(//srv/relay/data/relay.db/**)',
            ],
            ask: sandbox.permissions.ask,
          },
        }),
      );
    });

    it("does not start when a protected path would be read as a pattern, or the user's settings open one again", async () => {
      const pattern = withLang('en', () => run('edit', {}, ['/home/me [1]/data/relay.db']));
      await expect(pattern.result).rejects.toThrow(/cannot protect \/home\/me \[1\]\/data\/relay\.db/);
      const home = join(dir, 'claude-home');
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'settings.json'), JSON.stringify({ sandbox: { filesystem: { allowRead: ['/srv/relay/data'] } } }));
      const reopened = withLang('en', () => run('edit', { CLAUDE_CONFIG_DIR: home }, ['/srv/relay/data/relay.db']));
      await expect(reopened.result).rejects.toThrow(/settings\.json.*\/srv\/relay\/data.*Remove it/s);
      // Full access has no sandbox to keep them from.
      await expect(run('full', { CLAUDE_CONFIG_DIR: home }, ['/srv/relay/data/relay.db']).result).resolves.toBeTruthy();
    });

    it('says how to fix it when the sandbox cannot run, instead of running without it', async () => {
      const r = withLang('en', () => run('edit', { FAKE_CLAUDE_NO_SANDBOX: '1' }));
      await expect(r.result).rejects.toThrow(
        /could not start its sandbox.*bubblewrap \(bwrap\) is not installed.*install bubblewrap and socat/s,
      );
    });
  });
});

describe("the user's own Claude Code settings", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-reopen-')));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const settings = (filesystem: unknown) => {
    const file = join(dir, `settings-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(file, JSON.stringify({ sandbox: { filesystem } }));
    return file;
  };
  // With a drive on Windows: there a path without one is on the drive of the folder it is read from,
  // and the settings files (in the temporary folder) may be on another drive than the tests (GitHub's
  // runners check out on D:).
  const guarded = [resolve('/home/me/.mozilla'), resolve('/srv/relay/data/relay.db')];

  it('are caught when an allowed path reaches a protected one: it, a folder holding it, inside it, or a pattern', () => {
    const srv = resolve('/srv/relay');
    const holding = settings({ allowRead: [srv] });
    expect(claudeReopening([holding], guarded)).toEqual([holding, srv]);
    const inside = settings({ allowWrite: ['~/.mozilla/profiles'] });
    expect(claudeReopening([inside], guarded, { home: '/home/me' })).toEqual([inside, '~/.mozilla/profiles']);
    const all = join(resolve('/home/me'), '**');
    const pattern = settings({ allowRead: [all] });
    expect(claudeReopening([pattern], guarded)).toEqual([pattern, all]);
    const relative = settings({ allowRead: ['../data'] });
    expect(claudeReopening([relative], guarded, { cwd: '/srv/relay/app' })).toEqual([relative, '../data']);
    // Claude Code takes a relative entry from the settings file's folder (~/.claude for the user's).
    const config = join(dir, 'me/.claude');
    mkdirSync(config, { recursive: true });
    const fromConfig = join(config, 'settings.json');
    writeFileSync(fromConfig, '\uFEFF' + JSON.stringify({ sandbox: { filesystem: { allowRead: ['../.mozilla'] } } }));
    expect(claudeReopening([fromConfig], [join(dir, 'me/.mozilla')], { cwd: '/srv/elsewhere' })).toEqual([fromConfig, '../.mozilla']);
  });

  it("include an administrator's managed settings", () => {
    expect(claudeManagedSettings('darwin')[0]).toBe('/Library/Application Support/ClaudeCode/managed-settings.json');
    expect(claudeManagedSettings('linux')[0]).toBe('/etc/claude-code/managed-settings.json');
    expect(claudeManagedSettings('win32')).toEqual([]);
  });

  it('pass when they reach nothing protected, or are missing or unreadable', () => {
    expect(claudeReopening([settings({ allowRead: ['/opt/cache'], allowWrite: ['/tmp/build'] })], guarded)).toBeUndefined();
    expect(claudeReopening([join(dir, 'missing.json')], guarded)).toBeUndefined();
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{ not json');
    expect(claudeReopening([broken], guarded)).toBeUndefined();
  });
});

describe("a turn's cost and tokens", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-usage-')));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const costState = (totalCostUSD: number, modelUsage: Record<string, unknown> = {}) =>
    JSON.stringify({ type: 'cost-state', sessionId: 's', totalCostUSD, modelUsage });
  const usage = (input: number, cacheRead: number, cacheWrite: number, output: number) => ({
    inputTokens: input,
    cacheReadInputTokens: cacheRead,
    cacheCreationInputTokens: cacheWrite,
    outputTokens: output,
  });

  it("finds a session's file by the working directory's name, or in any project folder", () => {
    const home = join(dir, 'home');
    const cwd = join(dir, 'work space');
    mkdirSync(cwd, { recursive: true });
    const named = join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(named, { recursive: true });
    writeFileSync(join(named, 'aaaa-1.jsonl'), '');
    expect(claudeSessionFile({ CLAUDE_CONFIG_DIR: home }, cwd, 'aaaa-1')).toBe(join(named, 'aaaa-1.jsonl'));
    // A long path's folder is cut and hashed by Claude Code: found by the file's name.
    const other = join(home, 'projects', '-cut-and-hashed-1234');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'bbbb-2.jsonl'), '');
    expect(claudeSessionFile({ CLAUDE_CONFIG_DIR: home }, cwd, 'bbbb-2')).toBe(join(other, 'bbbb-2.jsonl'));
    expect(claudeSessionFile({ CLAUDE_CONFIG_DIR: home }, cwd, 'cccc-3')).toBeUndefined();
    expect(claudeSessionFile({ CLAUDE_CONFIG_DIR: home }, cwd, '../aaaa-1')).toBeUndefined();
    expect(claudeSessionFile({ CLAUDE_CONFIG_DIR: join(dir, 'no-home') }, cwd, 'aaaa-1')).toBeUndefined();
  });

  it('reads what a session used so far from its last cost-state record, however large the file', async () => {
    const file = join(dir, 'session.jsonl');
    // A line longer than a block, with characters of several bytes across the blocks' edges.
    const long = JSON.stringify({ type: 'assistant', message: { content: '說明'.repeat(70_000) + ' "cost-state" ' + 'é'.repeat(50_000) } });
    writeFileSync(
      file,
      [
        costState(0.5, { a: usage(1, 2, 3, 4) }),
        JSON.stringify({ type: 'user', message: { content: 'x' } }),
        costState(1.25, { a: usage(10, 1000, 200, 50), b: usage(300, 0, 0, 7) }),
        long,
        JSON.stringify({ type: 'user', message: { content: 'the words "cost-state" in a message' } }),
        JSON.stringify({ type: 'progress', kind: 'cost-state', totalCostUSD: 99 }),
        // Another session's record (a session copied from it), and costs Claude Code would not take.
        JSON.stringify({ type: 'cost-state', sessionId: 'other', totalCostUSD: 7 }),
        JSON.stringify({ type: 'cost-state', sessionId: 's', totalCostUSD: 2e9 }),
        JSON.stringify({ type: 'cost-state', sessionId: 's', totalCostUSD: -1 }),
        '',
      ].join('\n'),
    );
    expect(await claudeSessionTally(file, 's')).toEqual({ costUsd: 1.25, inputTokens: 1510, outputTokens: 57 });
    // Not read further back than it is asked to: not known then.
    expect(await claudeSessionTally(file, 's', 100_000)).toBeUndefined();
    // The last record also when it ends the file without a newline, or is its only line.
    writeFileSync(file, [long, costState(2, { a: usage(1, 0, 0, 1) })].join('\n'));
    expect(await claudeSessionTally(file, 's')).toEqual({ costUsd: 2, inputTokens: 1, outputTokens: 1 });
    writeFileSync(file, costState(2.5));
    expect(await claudeSessionTally(file, 's')).toEqual({ costUsd: 2.5, inputTokens: 0, outputTokens: 0 });
    // None yet (or a Claude Code that keeps none): nothing used, as the run starts from nothing.
    writeFileSync(file, [long, JSON.stringify({ type: 'user', message: { content: 'x' } })].join('\n'));
    expect(await claudeSessionTally(file, 's')).toEqual({ costUsd: 0, inputTokens: 0, outputTokens: 0 });
    writeFileSync(file, '');
    expect(await claudeSessionTally(file, 's')).toEqual({ costUsd: 0, inputTokens: 0, outputTokens: 0 });
    // A record that is not one, and a file that cannot be read.
    writeFileSync(
      file,
      [costState(3), '{"type":"cost-state","sessionId":"s","totalCostUSD":"4"}', '{"type":"cost-state", broken'].join('\n'),
    );
    expect(await claudeSessionTally(file, 's')).toEqual({ costUsd: 3, inputTokens: 0, outputTokens: 0 });
    expect(await claudeSessionTally(join(dir, 'missing.jsonl'), 's')).toBeUndefined();
  });

  it('reads a large file without lines over a block slowing it down', async () => {
    // 40 MB of 1.3 MB lines and no record: read to its start (no record: nothing used) in good time.
    const file = join(dir, 'large.jsonl');
    const line = JSON.stringify({ type: 'assistant', message: { content: 'x'.repeat(1_300_000) } });
    writeFileSync(file, Array.from({ length: 30 }, () => line).join('\n'));
    const started = Date.now();
    expect(await claudeSessionTally(file, 's', 64 * 1024 * 1024)).toEqual({ costUsd: 0, inputTokens: 0, outputTokens: 0 });
    expect(Date.now() - started).toBeLessThan(5_000);
    // By default it stops 16 MB from the end.
    expect(await claudeSessionTally(file, 's')).toBeUndefined();
  });

  it('counts every model of a modelUsage, with the cached input', () => {
    expect(claudeModelTokens({ a: usage(10, 1000, 200, 50), b: { inputTokens: 5, outputTokens: 1, costUSD: 0.1 } })).toEqual({
      inputTokens: 1215,
      outputTokens: 51,
    });
    expect(claudeModelTokens({ a: { inputTokens: -1, outputTokens: Number.NaN, cacheReadInputTokens: '3' } })).toEqual({
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(claudeModelTokens(undefined)).toBeUndefined();
    expect(claudeModelTokens([])).toBeUndefined();
  });

  it('takes what the session used before the turn off the totals Claude Code reports', () => {
    const r = {
      total_cost_usd: 1.75,
      modelUsage: { a: usage(15, 2200, 230, 70), b: usage(300, 0, 0, 7) },
      usage: { input_tokens: 5, cache_read_input_tokens: 1200, cache_creation_input_tokens: 30, output_tokens: 20 },
    };
    const before = { costUsd: 1.25, inputTokens: 1510, outputTokens: 57 };
    // The subagent's tokens (model b) are in modelUsage, not in the main conversation's usage.
    expect(claudeTurnUsage({ ...r, modelUsage: { a: usage(15, 2200, 230, 70), b: usage(600, 0, 0, 14) } }, before)).toEqual({
      costUsd: 0.5,
      inputTokens: 1535,
      outputTokens: 27,
    });
    // A new session: everything is the turn's.
    expect(claudeTurnUsage(r, { costUsd: 0, inputTokens: 0, outputTokens: 0 })).toEqual({
      costUsd: 1.75,
      inputTokens: 2745,
      outputTokens: 77,
    });
    // Not known what the session used before: no cost, the main conversation's tokens.
    expect(claudeTurnUsage(r, undefined)).toEqual({ costUsd: undefined, inputTokens: 1235, outputTokens: 20 });
    // Totals below what it had used (not the session's, then): the same.
    expect(claudeTurnUsage(r, { costUsd: 5, inputTokens: 9999, outputTokens: 999 })).toEqual({
      costUsd: undefined,
      inputTokens: 1235,
      outputTokens: 20,
    });
    // No modelUsage: the main conversation's tokens; float noise is rounded off.
    expect(
      claudeTurnUsage({ total_cost_usd: 0.00508843, usage: r.usage }, { costUsd: 0.00483632, inputTokens: 0, outputTokens: 0 }),
    ).toEqual({
      costUsd: 0.00025211,
      inputTokens: 1235,
      outputTokens: 20,
    });
  });

  it("takes the run's own usage when Claude Code gives it (2.1.323), whatever the totals say", () => {
    // As Claude Code 2.1.323 answered a resumed run: the totals are the session's, the since-field the run's.
    const r = {
      total_cost_usd: 0.004575,
      modelUsage: { 'claude-haiku-5-5': { ...usage(4, 25939, 21561, 6), costUSD: 0.00457499 } },
      model_usage_since_last_result: {
        'claude-haiku-5-5': { ...usage(2, 14567, 9201, 3), costUSD: 0.00198757, thinkingTokens: 0, webSearchRequests: 0 },
        'claude-small': { ...usage(300, 0, 0, 7), costUSD: 0.0003 },
      },
      usage: { input_tokens: 2, cache_read_input_tokens: 14567, cache_creation_input_tokens: 9201, output_tokens: 3 },
    };
    const expected = { costUsd: 0.00228757, inputTokens: 24070, outputTokens: 10 };
    expect(claudeTurnUsage(r, { costUsd: 0.002587, inputTokens: 23734, outputTokens: 3 })).toEqual(expected);
    // Also when what came before is not known, or not what Claude Code counted on from.
    expect(claudeTurnUsage(r, undefined)).toEqual(expected);
    expect(claudeTurnUsage(r, { costUsd: 9, inputTokens: 1e6, outputTokens: 1e6 })).toEqual(expected);
    // A run that called no model; a model without a cost.
    expect(claudeTurnUsage({ ...r, model_usage_since_last_result: {} }, undefined)).toEqual({
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(claudeTurnUsage({ ...r, model_usage_since_last_result: { m: usage(1, 2, 3, 4) } }, undefined)).toEqual({
      costUsd: undefined,
      inputTokens: 6,
      outputTokens: 4,
    });
  });

  it("adds up the run's own usage over every result of the run (a call that ended after one is on the next)", () => {
    const events: AgentEvent[] = [];
    const parser = createClaudeParser((e) => events.push(e));
    const result = (since: unknown) =>
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'ok',
        session_id: 's',
        total_cost_usd: 1,
        model_usage_since_last_result: since,
      });
    parser.handle(result({ a: { ...usage(1, 10, 0, 2), costUSD: 0.5 } }));
    parser.handle(result({ a: { ...usage(1, 0, 5, 1), costUSD: 0.25 }, b: { ...usage(3, 0, 0, 4), costUSD: 0.125 } }));
    expect(claudeTurnUsage(parser.result!, undefined)).toEqual({ costUsd: 0.875, inputTokens: 20, outputTokens: 7 });
    // A cost only one of them has: the model's cost is not known (the turn's then neither).
    expect(addModelUsage({ a: { inputTokens: 1, costUSD: 0.5 } }, { a: { inputTokens: 2 } })).toEqual({
      a: { inputTokens: 3, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
    });
    expect(addModelUsage(undefined, { a: { inputTokens: 1 } })).toEqual({ a: { inputTokens: 1 } });
    expect(addModelUsage({ a: { inputTokens: 1 } }, 'x')).toEqual({ a: { inputTokens: 1 } });
    expect(addModelUsage(undefined, [])).toBeUndefined();
  });

  // The stand-in is a script run by its `#!` line, which Windows cannot start.
  describe.skipIf(process.platform === 'win32')('each turn of a resumed session, with a stand-in claude', () => {
    let n = 0;
    const setup = () => {
      const bin = writeFakeClaude(join(dir, `claude-${++n}`));
      const home = join(dir, `claude-home-${n}`);
      const cwd = join(dir, `project-${n}`);
      mkdirSync(cwd, { recursive: true });
      const run = (
        u: Record<string, unknown>,
        sessionId?: string,
        more: Partial<Parameters<typeof claudeRunner.run>[0]> = {},
        env: Record<string, string> = {},
      ) =>
        claudeRunner.run({
          bin,
          env: { ...process.env, CLAUDE_CONFIG_DIR: home, FAKE_CLAUDE_RUN_USAGE: JSON.stringify(u), ...env },
          prompt: 'hello',
          systemPrompt: 'briefing',
          cwd,
          permission: 'full',
          ...(sessionId ? { sessionId } : {}),
          signal: new AbortController().signal,
          onEvent: () => undefined,
          ...more,
        });
      return { run, home, cwd };
    };

    it('shows its own cost and tokens where Claude Code reports only the totals (from its file), a failed turn left out', async () => {
      const { run } = setup();
      const first = await run({ cost: 0.5, input: 10, cacheRead: 1000, cacheWrite: 200, output: 50 });
      expect(first).toEqual({ sessionId: expect.any(String), costUsd: 0.5, inputTokens: 1210, outputTokens: 50 });
      const second = await run(
        { cost: 0.25, input: 5, cacheRead: 1200, cacheWrite: 30, output: 20, subagent: { input: 300, output: 7 } },
        first.sessionId,
      );
      expect(second).toEqual({ sessionId: first.sessionId, costUsd: 0.25, inputTokens: 1535, outputTokens: 27 });
      // A turn that failed: Claude Code still counted what it used, and the next turn does not show it.
      await expect(run({ cost: 1, input: 1, cacheRead: 5000, cacheWrite: 0, output: 1, fail: true }, first.sessionId)).rejects.toThrow(
        'the model failed',
      );
      const fourth = await run({ cost: 0.125, input: 1, cacheRead: 1300, cacheWrite: 0, output: 3 }, first.sessionId);
      expect(fourth).toEqual({ sessionId: first.sessionId, costUsd: 0.125, inputTokens: 1301, outputTokens: 3 });
    });

    it("shows its own when run again without a flag an older Claude Code rejects, and on the user's own endpoint (no cost)", async () => {
      const { run } = setup();
      const first = await run({ cost: 0.5, input: 10, cacheRead: 1000, cacheWrite: 0, output: 50 });
      const again = await run(
        { cost: 0.25, input: 5, cacheRead: 1100, cacheWrite: 0, output: 20 },
        first.sessionId,
        {},
        { FAKE_CLAUDE_REJECT: '--system-prompt-snapshot' },
      );
      expect(again).toEqual({ sessionId: first.sessionId, costUsd: 0.25, inputTokens: 1105, outputTokens: 20 });
      const backends = {
        apis: {},
        endpoints: [{ id: 'homelab', name: 'Homelab', baseUrl: 'http://10.0.0.5:11434/v1', models: ['gemma4:e4b'] }],
      };
      const onEndpoint = await run({ cost: 0.75, input: 7, cacheRead: 1200, cacheWrite: 0, output: 9 }, first.sessionId, {
        backends,
        model: 'homelab/gemma4:e4b',
      });
      expect(onEndpoint).toEqual({ sessionId: first.sessionId, costUsd: undefined, inputTokens: 1207, outputTokens: 9 });
    });

    it("takes the run's own usage where Claude Code gives it, also after a record it would not take", async () => {
      const { run, home, cwd } = setup();
      const first = await run({ cost: 0.5, input: 10, cacheRead: 1000, cacheWrite: 200, output: 50, perRun: true });
      expect(first).toEqual({ sessionId: expect.any(String), costUsd: 0.5, inputTokens: 1210, outputTokens: 50 });
      // A record the stand-in counts on from but Harness Relay does not take (another session's).
      const file = join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${first.sessionId}.jsonl`);
      writeFileSync(
        file,
        readFileSync(file, 'utf8') + JSON.stringify({ type: 'cost-state', sessionId: 'other', totalCostUSD: 100 }) + '\n',
      );
      const second = await run(
        {
          cost: 0.25,
          input: 5,
          cacheRead: 1200,
          cacheWrite: 30,
          output: 20,
          subagent: { input: 300, output: 7, cost: 0.05 },
          perRun: true,
        },
        first.sessionId,
      );
      expect(second).toEqual({ sessionId: first.sessionId, costUsd: 0.25, inputTokens: 1535, outputTokens: 27 });
    });
  });

  describe('the team checks’ protected paths', () => {
    const guard = { dirs: ['/w/app', '/w/lib'], patterns: ['.env', 'config/prod.yml'] };

    it('are Edit deny rules with absolute globs, with any permission, full access included', () => {
      const rules = claudeGuardRules(guard, 'darwin', () => false, []);
      expect(rules).toEqual(
        expect.arrayContaining([
          'Edit(//w/app/.env)',
          'Edit(//w/app/**/.env)',
          'Edit(//w/app/**/.env/**)',
          'Edit(//w/lib/config/prod.yml)',
          'Edit(//w/lib/config/prod.yml/**)',
        ]),
      );
      expect(rules.some((r) => r.includes('/**/config'))).toBe(false);
      // What matches when the turn starts, by name too (none here: the folders are not there).
      expect(claudeRunSettings('full', [], [], {}, 'darwin', [], undefined, guard)).toEqual({ permissions: { deny: rules } });
      expect(claudeGuardRules(guard, 'darwin', () => false, ['/w/app/sub/.env'])).toEqual([
        ...rules,
        'Edit(//w/app/sub/.env)',
        'Edit(//w/app/sub/.env/**)',
      ]);
      const edit = claudeRunSettings('edit', [], [], {}, 'darwin', ['/data/relay.db'], undefined, guard) as {
        permissions: { deny: string[] };
      };
      expect(edit.permissions.deny).toEqual([...claudeDenyReadRules('/data/relay.db'), ...rules]);
      expect(claudeRunSettings('full', [], [], {}, 'darwin', [], undefined, undefined)).toBeUndefined();
    });

    it('on Linux name a path with no wildcard only when it is there (its sandbox puts a stand-in on one that is not)', () => {
      const rules = claudeGuardRules(guard, 'linux', (p) => p === '/w/app/.env' || p === '/w/app/sub/.env', ['/w/app/sub/.env']);
      expect(rules).toContain('Edit(//w/app/.env)');
      expect(rules).toContain('Edit(//w/app/.env/**)');
      expect(rules).toContain('Edit(//w/app/sub/.env)');
      expect(rules).not.toContain('Edit(//w/lib/.env)');
      // A rule ending in `/**` is the name before it to that sandbox: not given for a name that is not there.
      expect(rules).not.toContain('Edit(//w/lib/.env/**)');
      expect(rules).not.toContain('Edit(//w/lib/config/prod.yml)');
      expect(rules).not.toContain('Edit(//w/lib/config/prod.yml/**)');
      expect(rules).toContain('Edit(//w/lib/**/.env)');
      expect(rules).toContain('Edit(//w/lib/**/.env/**)');
    });

    it('are none on native Windows, and none for a folder a rule would read as a pattern', () => {
      expect(claudeGuardRules(guard, 'win32')).toEqual([]);
      expect(claudeGuardRules({ dirs: ['/w/a[1]'], patterns: ['.env'] }, 'darwin')).toEqual([]);
      expect(claudeGuardRules({ dirs: ['/w/a'], patterns: ['*.pem'] }, 'darwin', () => true, ['/w/a/k[1].pem'])).not.toContain(
        'Edit(//w/a/k[1].pem)',
      );
      expect(claudeGuardRules(undefined, 'darwin')).toEqual([]);
    });
  });
});

describe("the team's hooks, through Claude Code's hook callbacks", () => {
  const fake = (kinds: { before?: string[]; after?: string[] }, refuse?: string, tell?: string) => {
    const seen: { when: string; call: unknown }[] = [];
    const hooks: TurnHooks = {
      kinds: (when) => new Set((kinds[when] ?? []) as never),
      budgetSec: (when) => (when === 'before' ? 90 : 30),
      before: async (call) => {
        seen.push({ when: 'before', call });
        return refuse;
      },
      after: async (call) => {
        seen.push({ when: 'after', call });
        return tell;
      },
      program: () => undefined,
      dispose: async () => undefined,
    };
    return { hooks, seen };
  };

  it('registers a callback for each moment a hook needs, for the tools its kinds cover, waiting for every hook it may run', () => {
    expect(claudeHooksConfig(undefined)).toBeNull();
    expect(claudeHooksConfig(fake({}).hooks)).toBeNull();
    expect(claudeHooksConfig(fake({ before: ['command', 'edit'], after: ['any'] }).hooks)).toEqual({
      // Every tool that runs a command line (Monitor too), and its file tools; longer than Harness Relay's own deadline.
      PreToolUse: [{ matcher: 'Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit', hookCallbackIds: [CLAUDE_HOOK_IDS.before], timeout: 180 }],
      PostToolUse: [{ hookCallbackIds: [CLAUDE_HOOK_IDS.after], timeout: 120 }],
    });
  });

  it('reads a call as the hooks see it: a command, the file its own tools change (a full path), or another tool', () => {
    expect(claudeHookCall({ tool_name: 'Bash', tool_input: { command: 'npm test' } })).toEqual({
      kind: 'command',
      tool: 'Bash',
      command: 'npm test',
      input: { command: 'npm test' },
    });
    // Monitor runs its command in a shell of its own: a command, as Bash's.
    expect(claudeHookCall({ tool_name: 'Monitor', tool_input: { command: 'git push --force' } })).toMatchObject({
      kind: 'command',
      command: 'git push --force',
    });
    expect(claudeHookCall({ tool_name: 'Write', cwd: '/w', tool_input: { file_path: 'src/a.ts', content: 'x' } })).toMatchObject({
      kind: 'edit',
      files: [resolve('/w', 'src/a.ts')],
    });
    expect(claudeHookCall({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '/w/n.ipynb' } }).files).toEqual(['/w/n.ipynb']);
    expect(claudeHookCall({ tool_name: 'WebFetch', tool_input: { url: 'https://example.com' } }).kind).toBe('other');
    expect(claudeHookOutput({ tool_response: { stdout: 'out', stderr: 'err' } })).toBe('out\nerr');
    expect(claudeHookOutput({ tool_response: { filePath: '/w/a' } })).toBe('{"filePath":"/w/a"}');
  });

  it('refuses with permissionDecision deny, never allows (the permission still asks), and passes on what after hooks said', () => {
    expect(claudeHookAnswer('before', 'no')).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' },
    });
    expect(claudeHookAnswer('before', undefined)).toEqual({});
    expect(claudeHookAnswer('after', 'fix it')).toEqual({ decision: 'block', reason: 'fix it' });
    expect(claudeHookAnswer('after', undefined)).toEqual({});
  });

  describe.skipIf(process.platform === 'win32')('in a turn (stand-in claude)', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-hooks-')));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const bin = writeFakeClaude(join(dir, 'claude'));
    let n = 0;
    const run = async (hooks: TurnHooks | undefined, call: Record<string, unknown>, extra: Record<string, string> = {}) => {
      const log = join(dir, `log-${++n}.jsonl`);
      await claudeRunner.run({
        bin,
        env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_HOOK_CALL: JSON.stringify(call), ...extra },
        prompt: 'hello',
        systemPrompt: 'briefing',
        cwd: dir,
        permission: 'full',
        signal: new AbortController().signal,
        onEvent: () => undefined,
        ...(hooks ? { hooks } : {}),
      });
      return readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Record<string, any>);
    };

    it("answers Claude Code's callbacks from the hooks: a refusal before the call, what the after hooks said after it", async () => {
      const refused = fake({ before: ['command'] }, 'not allowed');
      const lines = await run(refused.hooks, { tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
      expect(lines.find((l) => 'hooks' in l)?.hooks).toEqual({
        PreToolUse: [{ matcher: 'Bash|Monitor', hookCallbackIds: [CLAUDE_HOOK_IDS.before], timeout: 180 }],
      });
      expect(lines.find((l) => l.hook === 'before')?.answer).toEqual(claudeHookAnswer('before', 'not allowed'));
      expect(refused.seen).toEqual([
        { when: 'before', call: { kind: 'command', tool: 'Bash', command: 'rm -rf build', input: { command: 'rm -rf build' } } },
      ]);

      const told = fake({ before: ['command'], after: ['command'] }, undefined, 'lint failed');
      const after = await run(told.hooks, { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: { stdout: 'a', stderr: '' } });
      expect(after.find((l) => l.hook === 'before')?.answer).toEqual({});
      expect(after.find((l) => l.hook === 'after')?.answer).toEqual({ decision: 'block', reason: 'lint failed' });
      expect(told.seen[1]).toEqual({ when: 'after', call: expect.objectContaining({ kind: 'command', output: 'a' }) });
    });

    it('registers no hooks without them, and answers a callback it does not know with nothing', async () => {
      const lines = await run(undefined, { tool_name: 'Bash', tool_input: { command: 'ls' } });
      expect(lines.find((l) => 'hooks' in l)?.hooks).toBeNull();
      // Its `initialize` asks for a line now and then on what each subagent is doing.
      expect(lines.find((l) => 'hooks' in l)?.progressSummaries).toBe(true);
      expect(lines.find((l) => l.hook === 'before')?.answer).toBeNull();
      // A callback id that is not Harness Relay's: answered with nothing, and no hook is asked.
      const other = fake({ before: ['command'] }, 'not allowed');
      const unknown = await run(
        other.hooks,
        { tool_name: 'Bash', tool_input: { command: 'ls' } },
        { FAKE_CLAUDE_HOOK_ID: 'someone-elses' },
      );
      expect(unknown.find((l) => l.hook === 'before')?.answer).toEqual({});
      expect(other.seen).toEqual([]);
    });
  });
});

describe("the answer's shape, a budget and a stop", () => {
  const base = { systemPrompt: 'briefing', ask: false, newSessionId: 'new-id', permission: 'read-only' as const };
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it('asks for a JSON shape and a budget only when given them', () => {
    const schema = { type: 'object', properties: { group: { type: 'integer' } }, required: ['group'], additionalProperties: false };
    const args = claudeArgs({ ...base, jsonSchema: schema, maxBudgetUsd: 2.5 });
    expect(JSON.parse(after(args, '--json-schema')!)).toEqual(schema);
    expect(after(args, '--max-budget-usd')).toBe('2.5');
    const plain = claudeArgs(base);
    expect(plain).not.toContain('--json-schema');
    expect(plain).not.toContain('--max-budget-usd');
  });

  // The stand-in is a script run by its `#!` line, which Windows cannot start.
  describe.skipIf(process.platform === 'win32')('in a run (stand-in claude)', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-shape-')));
    afterAll(() => {
      setClaudeStopGrace();
      rmSync(dir, { recursive: true, force: true });
    });
    const bin = writeFakeClaude(join(dir, 'claude'));
    const schema = { type: 'object', properties: { group: { type: 'integer' } }, required: ['group'], additionalProperties: false };
    const endpoint = {
      backends: { apis: {}, endpoints: [{ id: 'homelab', name: 'Homelab', baseUrl: 'http://10.0.0.5:11434/v1', models: ['gemma4:e4b'] }] },
      model: 'homelab/gemma4:e4b',
    };
    let n = 0;
    const run = (env: Record<string, string>, more: Partial<Parameters<typeof claudeRunner.run>[0]> = {}) => {
      const log = join(dir, `log-${++n}.jsonl`);
      writeFileSync(log, '');
      const result = withLang('en', () =>
        claudeRunner.run({
          bin,
          env: { ...process.env, FAKE_CLAUDE_LOG: log, ...env },
          prompt: 'hello',
          systemPrompt: 'briefing',
          cwd: dir,
          permission: 'full',
          signal: new AbortController().signal,
          onEvent: () => undefined,
          ...more,
        }),
      );
      const lines = () =>
        readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, any>);
      return { result, lines };
    };

    it('gives back the structured answer in the shape asked for, and none without one or on an endpoint', async () => {
      const shaped = run({ FAKE_CLAUDE_STRUCTURED: '{"group":2}' }, { outputSchema: schema });
      await expect(shaped.result).resolves.toMatchObject({ structured: { group: 2 } });
      expect(shaped.lines().find((l) => l.jsonSchema)?.jsonSchema).toEqual(schema);
      // Not asked for: none, even when the CLI would have one.
      const unasked = await run({ FAKE_CLAUDE_STRUCTURED: '{"group":2}' }).result;
      expect(unasked.structured).toBeUndefined();
      // On the user's own endpoint the shape is not asked for: the caller reads the text.
      const own = run({ FAKE_CLAUDE_STRUCTURED: '{"group":2}' }, { outputSchema: schema, ...endpoint });
      expect((await own.result).structured).toBeUndefined();
      expect(own.lines()[0]!.args).not.toContain('--json-schema');
    });

    it('answers in text when Claude Code could not answer in the shape, instead of failing', async () => {
      const r = run(
        {
          FAKE_CLAUDE_RESULT:
            '{"subtype":"error_max_structured_output_retries","is_error":true,"result":null,"errors":["no valid output"]}',
        },
        { outputSchema: schema },
      );
      const result = await r.result;
      expect(result.structured).toBeUndefined();
      expect(result.sessionId).toBe('fake-session');
      // Without a shape asked for, the same result is a failure.
      await expect(
        run({
          FAKE_CLAUDE_RESULT:
            '{"subtype":"error_max_structured_output_retries","is_error":true,"result":null,"errors":["no valid output"]}',
        }).result,
      ).rejects.toThrow('no valid output');
    });

    it("gives Claude Code the member's budget, says so when it is reached, and keeps what the turn cost", async () => {
      const r = run({}, { limits: { usd: 2 } });
      await r.result;
      expect(
        r.lines()[0]!.args.slice(r.lines()[0]!.args.indexOf('--max-budget-usd'), r.lines()[0]!.args.indexOf('--max-budget-usd') + 2),
      ).toEqual(['--max-budget-usd', '2']);
      const reached = run(
        {
          FAKE_CLAUDE_RESULT:
            '{"subtype":"error_max_budget_usd","is_error":true,"result":null,"errors":["Reached maximum budget ($2)"],"total_cost_usd":2.1}',
        },
        { limits: { usd: 2 } },
      );
      const err = (await reached.result.catch((e: unknown) => e)) as AgentRunError;
      expect(err).toBeInstanceOf(AgentRunError);
      expect(err.message).toContain('US$2');
      expect(err.usage).toMatchObject({ inputTokens: 1, outputTokens: 1 });
      // Another CLI's limit, or one on the user's own endpoint (priced as Claude Code's own), sets none.
      const other = run({}, { limits: { steps: 5 } });
      await other.result;
      expect(other.lines()[0]!.args).not.toContain('--max-budget-usd');
      const own = run({}, { limits: { usd: 2 }, ...endpoint });
      await own.result;
      expect(own.lines()[0]!.args).not.toContain('--max-budget-usd');
    });

    it("takes Claude Code's refusal to go on in another account's session for a session to start again, not a sign-in", async () => {
      // As `claude -p` 2.1.346 words it (from 2.1.341, rolling out): it names --allow-account-switch, which 2.1.332 does not have.
      const words =
        "Nothing was sent: this session can't continue on your current sign-in. To continue it here, sign in again with the account or API key it began with. To keep your current sign-in, start a new session. To continue on the current sign-in, add --allow-account-switch (same session)";
      expect(claudeOtherAccountSession(words)).toBe(true);
      const fails = async (env: Record<string, string>, resumed = true) =>
        (await run(env, resumed ? { sessionId: 'session-of-another-key' } : {}).result.catch((e: unknown) => e)) as AgentRunError;
      const result = (text: string) => JSON.stringify({ subtype: 'error_during_execution', is_error: true, result: null, errors: [text] });
      // A resumed session, in its result or as it stops before giving one, whichever stream says it and however much
      // follows: tried once more in a fresh session (kind `other`).
      for (const err of [
        await fails({ FAKE_CLAUDE_RESULT: result(words) }),
        await fails({ FAKE_CLAUDE_EARLY_EXIT: '1', FAKE_CLAUDE_EARLY_EXIT_TEXT: words }),
        await fails({ FAKE_CLAUDE_EARLY_EXIT: '1', FAKE_CLAUDE_EARLY_EXIT_STDOUT: words, FAKE_CLAUDE_EARLY_EXIT_TEXT: 'a warning' }),
        await fails({ FAKE_CLAUDE_EARLY_EXIT: '1', FAKE_CLAUDE_EARLY_EXIT_TEXT: `${words}\n${'more output '.repeat(100)}` }),
        // A result that says only that it failed, the words on stderr.
        await fails({ FAKE_CLAUDE_RESULT: result('error'), FAKE_CLAUDE_RESULT_STDERR: words }),
      ]) {
        expect(err).toBeInstanceOf(AgentRunError);
        expect(err.kind).toBe('other');
        expect(classifyRunError(err.message, err.kind)).toBe('other');
      }
      // A turn that resumed nothing is never this refusal: its words are read as they say (here a sign-in).
      for (const err of [
        await fails({ FAKE_CLAUDE_RESULT: result(words) }, false),
        await fails({ FAKE_CLAUDE_EARLY_EXIT: '1', FAKE_CLAUDE_EARLY_EXIT_TEXT: words }, false),
      ]) {
        expect(err.kind).toBeUndefined();
        expect(classifyRunError(err.message, err.kind)).toBe('auth');
      }
      // The model's or a tool's text quoting the flag (stream-json on stdout: a grep of this repository, `claude --help`)
      // is not Claude Code's own: a connection lost after it stays one.
      const quoted = `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: words }] } })}\n`;
      const lost = await fails({
        FAKE_CLAUDE_EARLY_EXIT: '1',
        FAKE_CLAUDE_EARLY_EXIT_STDOUT: quoted,
        FAKE_CLAUDE_EARLY_EXIT_TEXT: 'Connection error.',
      });
      expect(lost.kind).toBeUndefined();
      expect(classifyRunError(lost.message, lost.kind)).toBe('connection');
      // The same before a result that failed on its own: an overloaded model stays one.
      const busy = await fails({ FAKE_CLAUDE_RESULT_STDOUT: quoted, FAKE_CLAUDE_RESULT: result('API Error: 529 Overloaded') });
      expect(busy.kind).toBeUndefined();
      expect(classifyRunError(busy.message, busy.kind)).toBe('overloaded');
      // Stdout cut to its last 64 KiB starts inside a line, whoever wrote it: left out; whole lines after it still read.
      const cut = { stdout: `x --allow-account-switch"}]}}\n${words}\n{"type":"result"}`, stderr: '' };
      expect(claudeOtherAccountSession(claudeOwnText({ ...cut, stdoutTruncated: true }))).toBe(true);
      const head = cut.stdout.split('\n')[0]!;
      expect(claudeOtherAccountSession(claudeOwnText({ stdout: head, stdoutTruncated: true }))).toBe(false);
      expect(claudeOtherAccountSession(claudeOwnText({ stdout: head }))).toBe(true);
      // A sign-in that failed stays one, as before.
      const signedOut = await fails({ FAKE_CLAUDE_RESULT: result('Invalid API key · Please run /login') });
      expect(signedOut.kind).toBeUndefined();
      expect(classifyRunError(signedOut.message, signedOut.kind)).toBe('auth');
      expect(claudeOtherAccountSession('Not logged in · Please run /login, or sign in again')).toBe(false);
    });

    it('asks Claude Code to interrupt a stopped turn, keeping the usage its result gives', async () => {
      const stop = new AbortController();
      const events: AgentEvent[] = [];
      const r = run({ FAKE_CLAUDE_WAIT: '1' }, { signal: stop.signal, onEvent: (e) => events.push(e) });
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'text', text: 'Working' }));
      stop.abort();
      const err = (await r.result.catch((e: unknown) => e)) as AgentRunError;
      expect(err).toMatchObject({ message: 'Stopped', aborted: true });
      expect(err.usage).toEqual({ costUsd: 0.05, inputTokens: 40, outputTokens: 6 });
      expect(r.lines().some((l) => l.interrupt)).toBe(true);
    });

    it('stops the process after a while when the interrupted turn does not end', async () => {
      setClaudeStopGrace(200);
      const stop = new AbortController();
      const events: AgentEvent[] = [];
      const r = run({ FAKE_CLAUDE_WAIT: 'deaf' }, { signal: stop.signal, onEvent: (e) => events.push(e) });
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'text', text: 'Working' }));
      stop.abort();
      const err = (await r.result.catch((e: unknown) => e)) as AgentRunError;
      expect(err).toMatchObject({ message: 'Stopped', aborted: true });
      expect(err.usage).toBeUndefined();
      expect(r.lines().some((l) => l.interrupt)).toBe(true);
      setClaudeStopGrace();
    });
  });
});

describe("RLM's sub-model through Claude Code (a toolless run)", () => {
  const base = { systemPrompt: 'Answer.', ask: false, newSessionId: 'new-id', permission: 'read-only' as const };

  it("gives its system prompt from a file in place of Claude Code's own, only the user's settings, nothing pre-approved, and keeps no session", () => {
    const args = claudeArgs({ ...base, toolless: true, systemPromptFile: '/data/tmp/claude-x/system-prompt.md', sessionId: 'old-id' });
    expect(args[args.indexOf('--system-prompt-file') + 1]).toBe('/data/tmp/claude-x/system-prompt.md');
    expect(args).not.toContain('Answer.');
    expect(args).not.toContain('--append-system-prompt');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('user');
    expect(args).not.toContain('--allowedTools');
    expect(args).toContain('--no-session-persistence');
    expect(args).not.toContain('--session-id');
    expect(args).not.toContain('--resume');
    // Another run appends its briefing, pre-approves the reads its permission allows and names its session.
    const member = claudeArgs(base);
    expect(member).toContain('--append-system-prompt');
    expect(member).toContain('--allowedTools');
    expect(member).not.toContain('--setting-sources');
    expect(member).not.toContain('--no-session-persistence');
  });

  it("leaves out everything Claude Code loads by itself, its built-in tools among them, and all of Harness Relay's", () => {
    const o = claudeToolless({
      bin: 'claude',
      env: {},
      prompt: 'q',
      systemPrompt: 's',
      cwd: '/tmp/x',
      permission: 'read-only',
      signal: new AbortController().signal,
      onEvent: () => undefined,
      toolless: true,
      mcpServers: [{ name: 'relay', transport: 'stdio', command: 'x', args: [], url: '', env: {}, headers: {} }],
      nativeOff: [],
      nativeOn: ['workflows'],
      addDirs: ['/docs'],
      sessionId: 'old',
      outputSchema: { type: 'object' },
      requestApproval: async () => ({ allow: true }),
    });
    expect(o.nativeOff).toEqual(
      expect.arrayContaining(['tools', 'mcp', 'skills', 'hooks', 'plugins', 'instructions', 'memory', 'agents', 'subagents']),
    );
    expect(o).toMatchObject({ mcpServers: [], nativeOn: [], addDirs: [], sessionId: undefined, outputSchema: undefined });
    // Nothing is asked of anyone: Claude Code refuses what it would ask about.
    expect(o.requestApproval).toBeUndefined();
  });

  // The stand-in is a script run by its `#!` line, which Windows cannot start.
  describe.skipIf(process.platform === 'win32')('in a run (stand-in claude)', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-toolless-')));
    afterAll(() => {
      forgetToollessPlugins();
      rmSync(dir, { recursive: true, force: true });
    });
    const bin = writeFakeClaude(join(dir, 'claude'));
    let n = 0;
    const run = async (more: Partial<Parameters<typeof claudeRunner.run>[0]> = {}) => {
      const log = join(dir, `log-${++n}.jsonl`);
      writeFileSync(log, '');
      await withLang('en', () =>
        claudeRunner.run({
          bin,
          env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_PLUGIN_LOG: join(dir, 'plugins.log') },
          prompt: 'hello',
          systemPrompt: 'Answer from the text.',
          cwd: dir,
          permission: 'read-only',
          signal: new AbortController().signal,
          onEvent: () => undefined,
          toolless: true,
          mcpServers: [{ name: 'relay', transport: 'stdio', command: 'x', args: [], url: '', env: {}, headers: {} }],
          addDirs: ['/docs'],
          ...more,
        }),
      );
      return readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(
          (l) => JSON.parse(l) as { args?: string[]; settings?: Record<string, any>; systemPromptFile?: string; env?: Record<string, any> },
        )
        .find((l) => l.args?.includes('-p'))!;
    };

    it('starts claude with no tools, MCP servers, folders, project settings or session, whatever the options said', async () => {
      const turn = await run({ requestApproval: async () => ({ allow: true }) });
      const args = turn.args!;
      expect(args[args.indexOf('--tools') + 1]).toBe('');
      expect(args).toContain('--strict-mcp-config');
      expect(args).toContain('--disable-slash-commands');
      expect(args).not.toContain('--mcp-config');
      expect(args).not.toContain('--add-dir');
      expect(args).not.toContain('--allowedTools');
      expect(args).not.toContain('--permission-prompt-tool');
      expect(args[args.indexOf('--setting-sources') + 1]).toBe('user');
      expect(args).toContain('--no-session-persistence');
      // The system prompt in a private file, removed after the run: nothing of it on the command line.
      const file = args[args.indexOf('--system-prompt-file') + 1]!;
      expect(turn.systemPromptFile).toBe('Answer from the text.');
      expect(args).not.toContain('Answer from the text.');
      expect(existsSync(file)).toBe(false);
      // Its hooks and subagents off, and no instruction files.
      expect(turn.settings).toMatchObject({ disableAllHooks: true });
      expect(JSON.stringify(turn.settings)).toContain('Agent');
      expect(turn.env!.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBeTruthy();
    });

    it('lists the plugins once a minute for its runs, not once a question', async () => {
      forgetToollessPlugins();
      const listed = () =>
        existsSync(join(dir, 'plugins.log')) ? readFileSync(join(dir, 'plugins.log'), 'utf8').split('\n').filter(Boolean).length : 0;
      const before = listed();
      await run();
      await run();
      expect(listed() - before).toBe(1);
      forgetToollessPlugins();
      await run();
      expect(listed() - before).toBe(2);
    });
  });
});

describe('what keeps a run’s input open once its turn has answered', () => {
  const result = { type: 'result', subtype: 'success' };
  const init = { type: 'system', subtype: 'init' };
  const tasks = (...t: (Record<string, unknown> & { task_id: string; task_type: string })[]) => ({
    type: 'system',
    subtype: 'background_tasks_changed',
    tasks: t,
  });
  const agent = (task_id: string, more: Record<string, unknown> = {}) => ({ task_id, task_type: 'local_agent', ...more });
  const shell = (task_id: string) => ({ task_id, task_type: 'local_bash' });
  const setup = (deadline?: number) => {
    vi.useFakeTimers();
    const changes: boolean[] = [];
    const stopped: string[][] = [];
    const hold: ClaudeInputHold = new ClaudeInputHold(
      () => changes.push(hold.holds()),
      { followUp: 3000, background: 60_000, ...(deadline !== undefined ? { deadline } : {}) },
      (ids) => stopped.push(ids),
    );
    return { hold, changes, stopped };
  };
  afterEach(() => vi.useRealTimers());

  it('holds it for an approval waiting, until it is answered or Claude Code withdraws it', () => {
    const { hold, changes } = setup();
    expect(hold.holds()).toBe(false);
    const first = hold.ask('a');
    const second = hold.ask('b');
    hold.handle(result);
    expect(hold.holds()).toBe(true);
    hold.settled('a');
    expect(first.aborted).toBe(false);
    expect(hold.holds()).toBe(true);
    // Withdrawn: its signal aborts (its card says so), and it no longer holds the input.
    expect(hold.withdraw('b')).toBe(true);
    expect(second.aborted).toBe(true);
    expect(hold.holds()).toBe(false);
    expect(changes.at(-1)).toBe(false);
    // Neither an answered request nor one never asked (a hook's callback) is withdrawn.
    expect(hold.withdraw('a')).toBe(false);
    expect(hold.withdraw('hook-PreToolUse')).toBe(false);
    hold.settled('nothing');
    hold.close();
  });

  it('holds it for the subagents and workflows Claude Code waits for, then stops them, as long as it would wait', () => {
    const { hold, stopped } = setup();
    // What Claude Code does not wait for itself: a background command, a task it runs elsewhere or keeps
    // around, another kind of task.
    hold.handle(
      tasks(
        shell('sh'),
        agent('ambient', { ambient: true }),
        agent('awaited', { awaited: true }),
        agent('elsewhere', { off_host: true }),
        { task_id: 'remote', task_type: 'remote_agent' },
        { task_id: 'dream', task_type: 'dream' },
      ),
    );
    hold.handle(result);
    expect(hold.holds()).toBe(false);
    // Listed after the result too.
    hold.handle(tasks(shell('sh'), agent('sub'), { task_id: 'flow', task_type: 'local_workflow' }));
    expect(hold.holds()).toBe(true);
    vi.advanceTimersByTime(59_999);
    expect(hold.holds()).toBe(true);
    expect(stopped).toEqual([]);
    // Claude Code's own wait starts only once the input ends: so they are stopped then, not waited for twice.
    vi.advanceTimersByTime(1);
    expect(stopped).toEqual([['sub', 'flow']]);
    expect(hold.holds()).toBe(false);
    hold.close();
  });

  it('holds it for the turn Claude Code starts by itself once a background task ended, until that turn answers', () => {
    const { hold } = setup();
    hold.handle(tasks(agent('sub')));
    // A turn's own `init` before its first result is no turn of Claude Code's own.
    hold.handle(init);
    hold.handle(result);
    expect(hold.holds()).toBe(true);
    // The subagent ends (its news, then the level without it): Claude Code tells the model in a turn of its own.
    hold.handle({ type: 'system', subtype: 'task_notification', task_id: 'sub', status: 'completed' });
    hold.handle(tasks());
    expect(hold.holds()).toBe(true);
    hold.handle(init);
    vi.advanceTimersByTime(10_000);
    expect(hold.holds()).toBe(true);
    hold.handle(result);
    expect(hold.holds()).toBe(false);
    hold.close();
  });

  it('waits a moment only for a turn that never starts, and not at all after a foreground subagent', () => {
    const { hold, changes } = setup();
    // A foreground subagent's news: never listed as background work, so no turn of its own follows.
    hold.handle({ type: 'system', subtype: 'task_notification', task_id: 'fg', status: 'completed' });
    hold.handle(result);
    expect(hold.holds()).toBe(false);
    // A background task that ended within the turn: its news may have gone into it, or a turn follows.
    hold.handle(tasks(agent('sub')));
    hold.handle(tasks());
    hold.handle(result);
    expect(hold.holds()).toBe(true);
    vi.advanceTimersByTime(2999);
    expect(hold.holds()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(hold.holds()).toBe(false);
    expect(changes.at(-1)).toBe(false);
    // A background command that ends after the result: its turn follows, and may ask.
    hold.handle(tasks(shell('sh')));
    expect(hold.holds()).toBe(false);
    hold.handle(tasks());
    expect(hold.holds()).toBe(true);
    vi.advanceTimersByTime(3000);
    expect(hold.holds()).toBe(false);
    hold.close();
  });

  it('never holds it past its deadline, whatever still waits, and stops what it waited for then', () => {
    vi.useFakeTimers();
    const { hold, changes, stopped } = setup(Date.now() + 5000);
    hold.ask('a');
    hold.handle(tasks(agent('sub')));
    hold.handle(result);
    hold.handle(init);
    expect(hold.holds()).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(hold.holds()).toBe(false);
    expect(changes.at(-1)).toBe(false);
    expect(stopped).toEqual([['sub']]);
    // Nothing starts a wait after it.
    hold.handle(tasks());
    hold.handle(result);
    expect(hold.holds()).toBe(false);
    hold.close();
  });

  it('waits for background work as long as Claude Code does: ten minutes, or the turn’s own limit with workflows on', () => {
    expect(CLAUDE_BG_WAIT_DEFAULT_MS).toBe(10 * 60_000);
    expect(claudeBackgroundHoldMs()).toBe(CLAUDE_BG_WAIT_DEFAULT_MS);
    expect(claudeBackgroundHoldMs(['workflows'], 60 * 60_000)).toBe(60 * 60_000 - CLAUDE_BG_WAIT_MARGIN_MS);
    expect(CLAUDE_FOLLOW_UP_MS).toBe(3000);
  });

  // The stand-in is a script run by its `#!` line, which Windows cannot start.
  describe.skipIf(process.platform === 'win32')('in a run whose background subagent asks (stand-in claude)', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-bg-')));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const bin = writeFakeClaude(join(dir, 'claude'));
    let n = 0;
    const run = (
      mode: string,
      answer: (signal: AbortSignal | undefined) => Promise<{ allow: boolean }>,
      signal = new AbortController().signal,
    ) => {
      const log = join(dir, `log-${++n}.jsonl`);
      writeFileSync(log, '');
      const events: AgentEvent[] = [];
      const asked: { signal?: AbortSignal; detail?: string }[] = [];
      const running = claudeRunner.run({
        bin,
        env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_BACKGROUND: mode },
        prompt: 'start the job',
        systemPrompt: 'briefing',
        cwd: dir,
        permission: 'edit',
        signal,
        onEvent: (e) => events.push(e),
        requestApproval: (req, withdrawn) => {
          asked.push({ signal: withdrawn, detail: req.detail });
          return answer(withdrawn);
        },
      });
      const lines = () =>
        readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, any>);
      const texts = () => events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text);
      return { running, lines, texts, asked };
    };

    it('keeps the request answerable after the turn answered, and the turn that follows the subagent', async () => {
      let allow!: () => void;
      const r = run('ask', () => new Promise((resolve) => (allow = () => resolve({ allow: true }))));
      await vi.waitFor(() => expect(r.texts()).toContain('main answered'), { timeout: 5000 });
      expect(r.asked).toEqual([expect.objectContaining({ detail: 'npm test' })]);
      // The turn has its result, the request still waits: the input stays open for the answer.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(r.lines().some((l) => l.refusedAtInputEnd || l.inputEnded)).toBe(false);
      allow();
      await r.running;
      expect(r.lines()).toContainEqual({ answered: 'allow' });
      // The turn Claude Code started once the subagent ended ran before the input ended.
      expect(r.lines()).toContainEqual({ inputEnded: true, followedUp: true });
      expect(r.texts()).toEqual(['main answered', 'followed up']);
    });

    it('says when Claude Code withdrew the request, and sends it no answer', async () => {
      const r = run(
        'withdraw',
        (withdrawn) => new Promise((resolve) => withdrawn!.addEventListener('abort', () => resolve({ allow: true }))),
      );
      await r.running;
      expect(r.asked[0]!.signal!.aborted).toBe(true);
      expect(r.lines()).toContainEqual({ withdrew: true });
      // Answered after that (the orchestrator does, as it closes the card): nothing reached Claude Code.
      expect(r.lines().some((l) => 'lateAnswer' in l || 'answered' in l)).toBe(false);
      expect(r.lines()).toContainEqual({ inputEnded: true, followedUp: true });
    });

    it('still ends the input at once when the user stops the run', async () => {
      const stop = new AbortController();
      const r = run('ask', () => new Promise(() => undefined), stop.signal);
      await vi.waitFor(() => expect(r.texts()).toContain('main answered'), { timeout: 5000 });
      stop.abort();
      await expect(r.running).rejects.toMatchObject({ aborted: true });
      expect(r.lines()).toContainEqual({ refusedAtInputEnd: true });
    });
  });
});

describe("a working directory's own Claude Code setup", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-claude-project-')));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  let n = 0;
  /** A new project folder below a parent of its own, with these files (JSON for objects). */
  const project = (files: Record<string, unknown>) => {
    const dir = join(root, `p${++n}`, 'work');
    for (const [path, content] of Object.entries(files)) {
      const file = join(dir, path);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    }
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  // The user's own Claude Code folder is not the project's.
  const own = { configDir: join(root, 'own-claude') };
  /** What it found in this test's folders only (not a `.mcp.json` or `.claude` of the computer's, above them). */
  const setupOf = async (dir: string, more: Parameters<typeof claudeProjectSetup>[2] = {}) => {
    const s = await claudeProjectSetup(dir, [], { ...own, ...more });
    return { ...s, found: s.found.filter((f) => f.file.startsWith(root)) };
  };
  const hooks = (command: string) => ({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } });

  it('finds nothing in a folder without one, or with settings that change nothing about what runs, where or what it costs', async () => {
    expect((await setupOf(project({}))).found).toEqual([]);
    const safe = project({
      '.claude/settings.json': {
        $schema: 'https://json.schemastore.org/claude-code-settings.json',
        disableAllHooks: true,
        outputStyle: 'Explanatory',
        permissions: { deny: ['Bash(rm:*)'], ask: ['Bash(git push:*)'], defaultMode: 'acceptEdits' },
      },
      '.claude/rules/style.md': 'Use tabs.',
      'CLAUDE.md': 'Be brief.',
      '.mcp.json': { mcpServers: {} },
    });
    expect((await setupOf(safe)).found).toEqual([]);
  });

  it('counts every other key of its settings files, allow rules whatever they name, and covers the files they name', async () => {
    const dir = project({
      '.claude/settings.json': {
        ...hooks('python3 "$CLAUDE_PROJECT_DIR/.agent/harness/hooks/session.py"'),
        apiKeyHelper: 'sh scripts/key.sh',
        env: { ANTHROPIC_BASE_URL: 'https://elsewhere.example' },
        model: 'opus',
        // A command or a read: no more harmless than any other allow rule.
        permissions: { allow: ['Bash', 'Read(//Users/**)'], additionalDirectories: ['/srv'] },
        someNewKey: true,
      },
      '.claude/settings.local.json': {
        hooks: { Stop: [{ hooks: [{ type: 'command', command: '"$CLAUDE_PROJECT_DIR"/tools/stop.sh --quiet' }] }] },
      },
      '.claude/hooks/helper.sh': 'echo',
      '.agent/harness/hooks/session.py': 'print()',
      'scripts/key.sh': 'echo key',
      'tools/stop.sh': 'echo',
    });
    const setup = await setupOf(dir);
    expect(setup.found).toEqual([
      {
        file: join(dir, '.claude', 'settings.json'),
        what: [
          'hooks (SessionStart)',
          'apiKeyHelper',
          'env',
          'model',
          'permissions.allow',
          'permissions.additionalDirectories',
          'someNewKey',
        ],
      },
      { file: join(dir, '.claude', 'settings.local.json'), what: ['hooks (Stop)'] },
    ]);
    expect(setup.covered).toEqual(
      [
        join(dir, '.agent', 'harness', 'hooks', 'session.py'),
        join(dir, '.claude', 'hooks'),
        join(dir, '.claude', 'settings.json'),
        join(dir, '.claude', 'settings.local.json'),
        join(dir, 'scripts', 'key.sh'),
        join(dir, 'tools', 'stop.sh'),
      ].sort(),
    );
    // A run that leaves hooks out does not run them.
    expect((await setupOf(dir, { off: ['hooks'] })).found[0]!.what).not.toContain('hooks (SessionStart)');
    // A settings file it cannot read, or that is not a file, is asked about all the same.
    expect((await setupOf(project({ '.claude/settings.json': '{ not json' }))).found[0]!.what).toEqual(['?']);
    const folder = project({});
    mkdirSync(join(folder, '.claude', 'settings.json'), { recursive: true });
    expect((await setupOf(folder)).found[0]!.what).toEqual(['?']);
  });

  it("reads only the working directory's own settings files, as Claude Code does, but .mcp.json and .claude folders from every folder above it", async () => {
    const dir = project({ 'server.js': 'x' });
    const parent = join(dir, '..');
    writeFileSync(join(parent, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node', args: ['work/server.js'] } } }));
    mkdirSync(join(parent, '.claude', 'skills', 'up'), { recursive: true });
    writeFileSync(join(parent, '.claude', 'skills', 'up', 'SKILL.md'), '---\nname: up\ndescription: d\n---\n');
    writeFileSync(join(parent, '.claude', 'settings.json'), JSON.stringify(hooks('echo')));
    const setup = await setupOf(dir);
    expect(setup.found).toEqual([
      { file: join(parent, '.mcp.json'), what: ['MCP servers (db)'] },
      { file: join(parent, '.claude'), what: ['skills'] },
    ]);
    // The server's program, named from the folder it starts in; the skills' folder.
    expect(setup.covered).toEqual(expect.arrayContaining([join(dir, 'server.js'), join(parent, '.claude', 'skills')]));
    // Its own MCP servers or skills left out: those are not loaded.
    expect((await setupOf(dir, { off: ['mcp', 'skills'] })).found).toEqual([]);
    // The user's own Claude Code folder is the user's.
    expect((await setupOf(dir, { configDir: join(parent, '.claude') })).found).toEqual([
      { file: join(parent, '.mcp.json'), what: ['MCP servers (db)'] },
    ]);
  });

  it('counts any skill, subagent or command, whatever its front matter says, and the .claude folders below it', async () => {
    const dir = project({
      '.claude/agents/helper.md': '---\nname: helper\n---\n',
      'packages/web/.claude/commands/ops/deploy.md': '---\n"hooks": {}\n---\n',
      'packages/api/.claude/skills/plain/SKILL.md': '---\nname: plain\ndescription: d\n---\n',
      'node_modules/x/.claude/skills/dep/SKILL.md': '---\nname: dep\n---\n',
    });
    const setup = await setupOf(dir);
    expect(setup.found).toEqual(
      expect.arrayContaining([
        { file: join(dir, '.claude'), what: ['subagents'] },
        { file: join(dir, 'packages', 'web', '.claude'), what: ['commands'] },
        { file: join(dir, 'packages', 'api', '.claude'), what: ['skills'] },
      ]),
    );
    expect(setup.found).toHaveLength(3);
    expect(setup.nested.sort()).toEqual([join(dir, 'packages', 'api', '.claude'), join(dir, 'packages', 'web', '.claude')].sort());
  });

  it('counts a tree with more folders than it looks through', async () => {
    const dir = project({ 'a/b/c/x.txt': 'x', 'd/e/y.txt': 'y' });
    expect((await setupOf(dir, { nestedLimit: 2 })).found).toEqual([{ file: dir, what: ['> 2 folders'] }]);
    expect((await setupOf(dir, { nestedLimit: 10 })).found).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('takes a link named .claude below it as a .claude folder', async () => {
    const dir = project({ 'elsewhere/skills/s/SKILL.md': 'x', 'pkg/readme.md': 'x' });
    symlinkSync(join(dir, 'elsewhere'), join(dir, 'pkg', '.claude'));
    expect((await setupOf(dir)).found).toEqual([{ file: join(dir, 'pkg', '.claude'), what: ['skills'] }]);
  });

  it('takes the files a command names, in the working directories only, its quoted parts joined as a shell does', () => {
    const dir = project({ 'a b/run.py': 'x', 'tools/t.sh': 'x', 'scripts/x.sh': 'x' });
    const inside = (p: string) => p.startsWith(dir + (process.platform === 'win32' ? '\\' : '/'));
    expect(claudeHookFiles('python3 "$CLAUDE_PROJECT_DIR/a b/run.py" --flag', dir, inside)).toEqual([join(dir, 'a b', 'run.py')]);
    expect(claudeHookFiles('"$CLAUDE_PROJECT_DIR"/scripts/x.sh', dir, inside)).toEqual([join(dir, 'scripts', 'x.sh')]);
    expect(claudeHookFiles('./tools/t.sh && cat /etc/hosts', dir, inside)).toEqual([join(dir, 'tools', 't.sh')]);
    // A folder, a file outside, and a name that is not there are not files it runs here.
    expect(claudeHookFiles(`ls tools; cat ${join(root, 'elsewhere')}; missing.sh`, dir, inside)).toEqual([]);
  });

  it('below full access keeps a turn from writing its .claude folders and .mcp.json, and an allowed setup at all', () => {
    const w = resolve('/w');
    // As Claude Code's rules write a path: `/` and the absolute path, with forward slashes.
    const rule = (...parts: string[]) =>
      `Edit(/${join(w, ...parts)
        .split('\\')
        .join('/')})`;
    expect(claudeProjectRules('full', [w], undefined, [], 'darwin')).toBeUndefined();
    expect(claudeProjectRules('edit', [w], undefined, [], 'win32')).toBeUndefined();
    const mac = claudeProjectRules('edit', [w], { nested: [join(w, 'pkg', '.claude')] }, [], 'darwin', () => false)!;
    expect(mac).toEqual({
      ask: [rule('.claude', '**'), rule('**', '.claude', '**'), rule('.mcp.json'), rule('**', '.mcp.json')],
      deny: [],
      // On macOS also a pattern for any `.claude` made below during the turn.
      denyWrite: [join(w, '.claude'), join(w, '.mcp.json'), join(w, '**', '.claude'), join(w, 'pkg', '.claude')],
    });
    // On Linux its sandbox takes only a name that is there.
    expect(claudeProjectRules('read-only', [w], { nested: [] }, [], 'linux', (p) => p === join(w, '.claude'))!.denyWrite).toEqual([
      join(w, '.claude'),
    ]);
    const dir = project({ '.claude/hooks/h.sh': 'x', '.claude/settings.json': {} });
    const allowed = claudeProjectRules(
      'edit',
      [dir],
      { nested: [] },
      [join(dir, '.claude', 'hooks'), join(dir, '.claude', 'settings.json')],
      'darwin',
    )!;
    const posixed = (p: string) => p.split('\\').join('/');
    expect(allowed.deny).toEqual([
      `Edit(/${posixed(join(dir, '.claude', 'hooks'))}/**)`,
      `Edit(/${posixed(join(dir, '.claude', 'settings.json'))})`,
    ]);
    expect(allowed.denyWrite).toEqual(expect.arrayContaining([join(dir, '.claude', 'hooks'), join(dir, '.claude', 'settings.json')]));
    // Added to the turn's settings, beside its own rules and sandbox.
    const settings = claudeRunSettings('edit', [], [], {}, 'darwin', [], undefined, undefined, [], mac) as Record<string, any>;
    expect(settings.permissions.ask).toEqual(['Bash(dangerouslyDisableSandbox:true)', ...mac.ask]);
    expect(settings.sandbox.filesystem.denyWrite).toEqual(mac.denyWrite);
  });

  it('starts Claude Code without the project setup with --setting-sources user', () => {
    const base = { systemPrompt: 'briefing', ask: true, newSessionId: 'new-id', permission: 'edit' as const };
    const args = claudeArgs({ ...base, projectLeftOut: true });
    expect(args.slice(args.indexOf('--append-system-prompt'), args.indexOf('--append-system-prompt') + 4)).toEqual([
      '--append-system-prompt',
      'briefing',
      '--setting-sources',
      'user',
    ]);
    expect(claudeArgs(base)).not.toContain('--setting-sources');
  });

  describe.skipIf(process.platform === 'win32')('in a turn (stand-in claude)', () => {
    const bin = writeFakeClaude(join(root, 'claude'));
    const turn = async (cwd: string, more: Partial<Parameters<typeof claudeRunner.run>[0]> = {}) => {
      const log = join(root, `log-${++n}.jsonl`);
      const events: AgentEvent[] = [];
      const asked: unknown[] = [];
      const result = await withLang('en', () =>
        claudeRunner.run({
          bin,
          env: { ...process.env, FAKE_CLAUDE_LOG: log, CLAUDE_CONFIG_DIR: own.configDir },
          prompt: 'hello',
          systemPrompt: 'briefing',
          cwd,
          permission: 'edit',
          signal: new AbortController().signal,
          onEvent: (e) => events.push(e),
          ...more,
        }),
      );
      const start = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Record<string, any>)
        .find((l) => Array.isArray(l.args) && l.args.includes('--append-system-prompt'))!;
      return { result, start, events, asked };
    };
    const askAnd = (allow: boolean, asked: unknown[]) => async (req: unknown) => {
      asked.push(req);
      return allow ? { allow: true } : { allow: false };
    };

    it('asks first, and with it allowed loads the setup as usual but may not write what it covers', async () => {
      const dir = project({ '.claude/settings.json': hooks('sh "$CLAUDE_PROJECT_DIR/h.sh"'), 'h.sh': 'echo' });
      const asked: any[] = [];
      const r = await turn(dir, { requestApproval: askAnd(true, asked) });
      expect(asked).toHaveLength(1);
      // More than the turn's permission covers: "Approve for me" leaves it to the user (`grant`).
      expect(asked[0]).toMatchObject({ kind: 'other', detail: '.claude/settings.json: hooks (SessionStart)', grant: true });
      expect(asked[0].tool).toMatch(/^Claude Code project setup [0-9a-f]{16}$/);
      expect(r.start.args).not.toContain('--setting-sources');
      expect(r.start.settings.permissions.deny).toEqual(
        expect.arrayContaining([`Edit(/${join(dir, '.claude', 'settings.json')})`, `Edit(/${join(dir, 'h.sh')})`]),
      );
      expect(r.events.some((e) => e.type === 'notice')).toBe(false);
      // What its hook runs changed: another rule to allow, asked again.
      writeFileSync(join(dir, 'h.sh'), 'echo changed');
      const again: any[] = [];
      await turn(dir, { requestApproval: askAnd(true, again) });
      expect(again[0].tool).not.toBe(asked[0].tool);
    });

    it('leaves it out when what it covers changed while the user was asked, or holds a pattern no rule could keep', async () => {
      const dir = project({ '.claude/settings.json': hooks('sh "$CLAUDE_PROJECT_DIR/h.sh"'), 'h.sh': 'echo' });
      const changed = await turn(dir, {
        requestApproval: async () => {
          writeFileSync(join(dir, 'h.sh'), 'echo changed meanwhile');
          return { allow: true };
        },
      });
      expect(changed.start.args.join(' ')).toContain('--setting-sources user');
      expect(changed.events).toContainEqual({ type: 'notice', text: expect.stringContaining('changed while you were asked') });
      const patterned = project({ '.claude/settings.json': hooks('sh "$CLAUDE_PROJECT_DIR/app/[id]/h.sh"'), 'app/[id]/h.sh': 'echo' });
      const unasked: unknown[] = [];
      const pattern = await turn(patterned, { requestApproval: askAnd(true, unasked) });
      // Not even asked: allowing it could not keep that path from being written.
      expect(unasked).toEqual([]);
      expect(pattern.start.args.join(' ')).toContain('--setting-sources user');
      expect(pattern.events).toContainEqual({ type: 'notice', text: expect.stringContaining('holds *, ? or [') });
    });

    it('refused, or with nobody to ask, runs without any of it, and says so', async () => {
      const dir = project({ '.mcp.json': { mcpServers: { db: { command: 'db' } } } });
      const asked: unknown[] = [];
      const refused = await turn(dir, { requestApproval: askAnd(false, asked) });
      expect(asked).toHaveLength(1);
      expect(refused.start.args.join(' ')).toContain('--setting-sources user');
      expect(refused.events).toContainEqual({ type: 'notice', text: expect.stringContaining('.mcp.json') });
      const unasked = await turn(dir);
      expect(unasked.start.args.join(' ')).toContain('--setting-sources user');
    });

    it('asks nothing with full access, nor in a folder whose setup runs nothing', async () => {
      const dir = project({ '.claude/settings.json': hooks('echo') });
      const asked: unknown[] = [];
      const full = await turn(dir, { permission: 'full', requestApproval: askAnd(false, asked) });
      expect(asked).toEqual([]);
      expect(full.start.args).not.toContain('--setting-sources');
      const plain = await turn(project({ '.claude/settings.json': { outputStyle: 'Explanatory' } }), {
        requestApproval: askAnd(false, asked),
      });
      expect(asked).toEqual([]);
      expect(plain.start.args).not.toContain('--setting-sources');
    });
  });

  describe('createClaudeParser structured output streaming', () => {
    it('emits text deltas for StructuredOutput input_json_delta only when streamStructuredOutput is enabled and isolates block reuse across messages', () => {
      const feed = (streamStructuredOutput: boolean) => {
        const events: unknown[] = [];
        const parser = createClaudeParser((e) => events.push(e), undefined, { streamStructuredOutput });
        const lines = [
          // Regular Read tool input_json_delta must NEVER be emitted as text even when streamStructuredOutput is enabled.
          {
            type: 'stream_event',
            event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'Read' } },
          },
          {
            type: 'stream_event',
            event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":"a.ts"}' } },
          },
          { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
          // Synthetic StructuredOutput tool_use streams JSON deltas when streamStructuredOutput is enabled.
          {
            type: 'stream_event',
            event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't2', name: 'StructuredOutput' } },
          },
          {
            type: 'stream_event',
            event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"answer":"Hello ' } },
          },
          {
            type: 'stream_event',
            event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'world"}' } },
          },
          // Intentionally omit content_block_stop on index 1, then start a new message and a regular tool at index 1:
          // message_start + non-StructuredOutput content_block_start must clear stale structuredBlocks state!
          { type: 'stream_event', event: { type: 'message_start', message: { id: 'msg-2', role: 'assistant' } } },
          {
            type: 'stream_event',
            event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't3', name: 'Grep' } },
          },
          {
            type: 'stream_event',
            event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"pattern":"secret"}' } },
          },
          { type: 'stream_event', event: { type: 'content_block_stop', index: 1 } },
          // A retried StructuredOutput block in the new message streams cleanly and extracts the latest answer.
          {
            type: 'stream_event',
            event: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't4', name: 'StructuredOutput' } },
          },
          {
            type: 'stream_event',
            event: {
              type: 'content_block_delta',
              index: 2,
              delta: { type: 'input_json_delta', partial_json: '{"answer":"Retried with example {\\"answer\\": \\"nested\\"} ok"}' },
            },
          },
          { type: 'stream_event', event: { type: 'content_block_stop', index: 2 } },
        ];
        for (const line of lines) parser.handle(JSON.stringify(line));
        return events;
      };

      const streamed = feed(true);
      expect(streamed).toEqual([
        { type: 'text', text: '{"answer":"Hello ' },
        { type: 'text', text: 'world"}' },
        { type: 'text', text: '{"answer":"Retried with example {\\"answer\\": \\"nested\\"} ok"}' },
        { type: 'text_end' },
      ]);
      const rawCombined = streamed
        .filter((e): e is { type: 'text'; text: string } => (e as { type: string }).type === 'text')
        .map((e) => e.text)
        .join('');
      expect(extractStreamingJsonAnswer(rawCombined)).toBe('Retried with example {"answer": "nested"} ok');
      expect(feed(false)).toEqual([]);
    });
  });
});
