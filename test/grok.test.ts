import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PROVIDER_TELEMETRY_ENV, TOOL_TELEMETRY_ENV } from '../src/server/telemetry';
import { AcpEndedCalls, askUnlessEnded, endedAnswer, JsonRpcConnection, RpcError } from '../src/server/agents/acp';
import {
  createGrokUpdateHandler,
  describeGrokCancel,
  grokApprovalRequest,
  grokMcpServers,
  grokEndpointModelId,
  grokEnv,
  grokHome,
  grokModelLimits,
  grokModelsBlock,
  grokBlockEndpoints,
  grokRunner,
  holdGrokTypedModel,
  withGrokModels,
  withoutStrayGrokModels,
  writeGrokModels,
  grokProfileBlock,
  grokPrograms,
  guardGrokProgram,
  readGrokProgram,
  restoreGrokProgram,
  guardGrokSettings,
  restoreGrokSettings,
  snapshotGrokSettings,
  grokSandboxProfile,
  grokReadWrite,
  isRelayProfile,
  holdGrokProfile,
  grokProfilesInUse,
  MAX_FOLDER_PROFILES,
  withGrokProfile,
  writeGrokProfile,
  writeGrokSetting,
  grokNativeEnv,
  grokPermissionDecision,
  GROK_SUBAGENT_CAPS,
  type GrokToolCall,
} from '../src/server/agents/grok';
import type { AgentEvent } from '../src/server/agents/types';
import { withLang } from '../src/server/i18n';

// Shapes below are trimmed from real `grok agent stdio` traffic (grok 1.0.77).
const SHELL_CALL: GrokToolCall = {
  toolCallId: 'call-1',
  kind: 'execute',
  title: 'Execute `npm test`',
  rawInput: { variant: 'Bash', command: 'npm test' },
  _meta: { 'x.ai/tool': { name: 'run_terminal_command', kind: 'execute', read_only: false } },
};
const FETCH_CALL: GrokToolCall = {
  toolCallId: 'call-2',
  kind: 'fetch',
  title: 'Fetch: https://example.com',
  rawInput: { variant: 'WebFetch', url: 'https://example.com' },
  _meta: { 'x.ai/tool': { name: 'web_fetch', kind: 'web_fetch', read_only: true } },
};
const WRITE_CALL: GrokToolCall = {
  toolCallId: 'call-3',
  kind: 'edit',
  title: 'Write `/repo/a.txt`',
  rawInput: { file_path: '/repo/a.txt', content: 'hi' },
  _meta: { 'x.ai/tool': { name: 'write', kind: 'write', read_only: false } },
};
const shell = (command: string): GrokToolCall => ({ ...SHELL_CALL, title: `Execute \`${command}\``, rawInput: { command } });

describe('grok permission policy', () => {
  it('read-only: approves web fetch, refuses everything else with a reason for the model', () => {
    expect(grokPermissionDecision('read-only', FETCH_CALL)).toEqual({ allow: true });
    for (const call of [SHELL_CALL, WRITE_CALL]) {
      const d = grokPermissionDecision('read-only', call);
      expect(d.allow).toBe(false);
      if (!d.allow) {
        expect(d.reason).toContain('read-only');
        expect(d.reason).toContain(call.title);
        expect(d.label).toContain('唯讀');
      }
    }
  });

  it('edit: approves edits and commands (the sandbox confines writes) but not publishing', () => {
    for (const call of [SHELL_CALL, WRITE_CALL, FETCH_CALL, shell('rm -rf build'), shell('git commit -m x')]) {
      expect(grokPermissionDecision('edit', call)).toEqual({ allow: true });
    }
    for (const cmd of ['git push origin main', 'npm test && git push', 'npm publish', 'cd pkg; cargo publish', 'twine upload dist/*']) {
      expect(grokPermissionDecision('edit', shell(cmd)).allow).toBe(false);
    }
    expect(grokPermissionDecision('edit', shell('echo git pushed')).allow).toBe(true);
  });

  it('full: approves everything', () => {
    expect(grokPermissionDecision('full', shell('git push'))).toEqual({ allow: true });
  });
});

describe('grok session updates', () => {
  it('streams text and tools, showing our refusal reason on the refused call', () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    h.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '我先跑測試。' } });
    h.handle({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'run_terminal_command', rawInput: { command: 'npm test' } });
    h.refused('call-1', '唯讀模式不允許，已告知 Grok 改用唯讀工具');
    h.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'The user elected to avoid running the run_terminal_command tool.' } }],
    });
    h.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '測試沒有執行。' } });
    h.handle({ sessionUpdate: 'response_completed' });

    expect(events).toEqual([
      { type: 'text', text: '我先跑測試。' },
      { type: 'text_end' },
      { type: 'tool_start', id: 'call-1', name: 'run_terminal_command', detail: 'npm test' },
      { type: 'tool_end', id: 'call-1', ok: false, error: '唯讀模式不允許，已告知 Grok 改用唯讀工具' },
      { type: 'text', text: '測試沒有執行。' },
      { type: 'text_end' },
    ]);
  });

  it("falls back to grok's own reason, and remembers the last failure", () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    h.handle({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 'web_fetch', _meta: { 'x.ai/tool': { name: 'web_fetch' } } });
    h.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'User cancelled the execution for tool `web_fetch`' } }],
    });
    expect(events.at(-1)).toEqual({ type: 'tool_end', id: 'c', ok: false, error: 'User cancelled the execution for tool `web_fetch`' });
    expect(h.lastFailure).toEqual({ tool: 'web_fetch', reason: 'User cancelled the execution for tool `web_fetch`' });
    expect(describeGrokCancel(h.lastFailure, 'read-only')).toContain('web_fetch');
    expect(describeGrokCancel(undefined, 'edit')).toContain('cancelled');
  });

  it('shows what a backend web search searched for, which only comes with its result', () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    // As grok 1.0.77 sends them: the title is a label for a query it does not know yet.
    const search = (id: string, action: Record<string, unknown>) => {
      h.handle({
        sessionUpdate: 'tool_call',
        toolCallId: id,
        title: 'Web search:',
        kind: 'search',
        status: 'in_progress',
        rawInput: { variant: 'WebSearch', backend: true },
        _meta: { backend: true },
      });
      h.handle({
        sessionUpdate: 'tool_call_update',
        toolCallId: id,
        status: 'completed',
        title: 'Web search:',
        rawOutput: { id, status: 'completed', action },
      });
    };
    search('ws-1', { type: 'search', query: 'PTSD treatment guidelines 2024', sources: [{ type: 'url', url: 'https://example.org/a' }] });
    search('ws-2', { type: 'open_page', url: 'https://example.org/docs' });
    search('ws-3', { type: 'find_in_page', url: 'https://example.org/schema.ts', pattern: 'FunnelsFilter' });
    expect(events).toEqual([
      { type: 'tool_start', id: 'ws-1', name: 'Web search' },
      { type: 'tool_end', id: 'ws-1', ok: true, detail: 'PTSD treatment guidelines 2024' },
      { type: 'tool_start', id: 'ws-2', name: 'Web search' },
      { type: 'tool_end', id: 'ws-2', ok: true, detail: 'https://example.org/docs' },
      { type: 'tool_start', id: 'ws-3', name: 'Web search' },
      { type: 'tool_end', id: 'ws-3', ok: true, detail: '"FunnelsFilter" · https://example.org/schema.ts' },
    ]);
  });

  it('shows what a backend X search searched for, from the input its result carries', () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    // As grok 1.0.77 sends them: `input` is the X tool's arguments as a JSON string.
    h.handle({
      sessionUpdate: 'tool_call',
      toolCallId: 'xs-1',
      title: 'X search:',
      kind: 'search',
      status: 'in_progress',
      rawInput: { variant: 'XSearch', backend: true },
      _meta: { backend: true },
    });
    h.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'xs-1',
      status: 'completed',
      title: 'X search:',
      rawOutput: { call_id: 'xs_call-1', input: '{"query":"xAI Grok","limit":"3","mode":"Latest"}', name: 'x_keyword_search', id: 'xs-1' },
    });
    expect(events).toEqual([
      { type: 'tool_start', id: 'xs-1', name: 'X search' },
      { type: 'tool_end', id: 'xs-1', ok: true, detail: 'xAI Grok' },
    ]);
  });

  it('keeps the query and the reason of a failed backend search, and shows nothing it cannot read', () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    const start = (id: string) =>
      h.handle({
        sessionUpdate: 'tool_call',
        toolCallId: id,
        title: 'Web search:',
        rawInput: { variant: 'WebSearch', backend: true },
        _meta: { backend: true },
      });
    start('f');
    h.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'f',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'Web search failed' } }],
      rawOutput: { id: 'f', status: 'failed', action: { type: 'search', query: 'vitest' } },
    });
    start('o');
    h.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'o',
      status: 'completed',
      rawOutput: { id: 'o', status: 'completed', action: { type: 'other' } },
    });
    start('x');
    h.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'x',
      status: 'completed',
      rawOutput: { input: 'not json', name: 'x_keyword_search' },
    });
    expect(events.filter((e) => e.type === 'tool_end')).toEqual([
      { type: 'tool_end', id: 'f', ok: false, error: 'Web search failed', detail: 'vitest' },
      { type: 'tool_end', id: 'o', ok: true },
      { type: 'tool_end', id: 'x', ok: true },
    ]);
    expect(h.lastFailure).toEqual({ tool: 'Web search', reason: 'Web search failed' });
  });

  it('shows the file read_file reads and the folder list_dir lists', () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    // As grok 1.0.77 sends them: the path only under these names in the first tool_call.
    const tool = (name: string, kind: string) => ({ 'x.ai/tool': { version: 1, name, kind, namespace: 'grok_build', read_only: true } });
    h.handle({
      sessionUpdate: 'tool_call',
      toolCallId: 'r',
      title: 'read_file',
      rawInput: { target_file: '/repo/src/server/orchestrator.ts', offset: 180, limit: 120 },
      _meta: tool('read_file', 'read'),
    });
    h.handle({
      sessionUpdate: 'tool_call',
      toolCallId: 'l',
      title: 'list_dir',
      rawInput: { target_directory: '/repo/test' },
      _meta: tool('list_dir', 'list'),
    });
    expect(events).toEqual([
      { type: 'tool_start', id: 'r', name: 'read_file', detail: '/repo/src/server/orchestrator.ts' },
      { type: 'tool_start', id: 'l', name: 'list_dir', detail: '/repo/test' },
    ]);
  });

  it("does not take a detail from another tool's output, nor change its name", () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    h.handle({ sessionUpdate: 'tool_call', toolCallId: 'g', title: 'grep:', rawInput: { pattern: 'TODO' } });
    h.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'g',
      status: 'completed',
      rawOutput: { pattern: 'other', action: { query: 'x' }, input: '{"query":"y"}' },
    });
    expect(events).toEqual([
      { type: 'tool_start', id: 'g', name: 'grep:', detail: 'TODO' },
      { type: 'tool_end', id: 'g', ok: true },
    ]);
  });
});

// Grok's own kinds for its subagents, background tasks and run, as Grok 1.0.92's binary writes them
// (read there, not recorded from a run): on `_x.ai/session_notification`, a subagent's own updates on
// its own session.
const spawnCall = (status: string, more: Record<string, unknown> = {}) => ({
  sessionUpdate: status === 'pending' ? 'tool_call' : 'tool_call_update',
  toolCallId: 'spawn-1',
  title: 'spawn_subagent',
  kind: 'other',
  status,
  rawInput: { description: 'find callers', prompt: 'Find who calls parseDate', subagent_type: 'explore' },
  _meta: { 'x.ai/tool': { name: 'task' } },
  ...more,
});
const spawned = (id: string, session: string) => ({
  sessionUpdate: 'subagent_spawned',
  subagent_id: id,
  parent_session_id: 's-1',
  child_session_id: session,
  subagent_type: 'explore',
  description: 'find callers',
  model: 'grok-4.7-fast',
});
const finished = (id: string, status: string, will_wake: boolean, output = 'Two callers.') => ({
  sessionUpdate: 'subagent_finished',
  subagent_id: id,
  child_session_id: `child-${id}`,
  status,
  error: status === 'failed' ? 'the model refused' : null,
  output,
  will_wake,
});
const answeredAt = (id: string) => ({
  content: [{ type: 'content', content: { type: 'text', text: `<subagent_result>\nsubagent_id: ${id}\n</subagent_result>` } }],
});

describe('grok subagents, background work and notes about its own run', () => {
  it("folds a background subagent's calls under its spawn call, and ends that with what it reported", () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    h.handle(spawnCall('pending'));
    h.handle(spawned('sa-1', 'child-sa-1'));
    h.handle(spawnCall('completed', answeredAt('sa-1')));
    h.answered();
    expect(h.busy()).toBe(true);
    expect(h.child('child-sa-1', { sessionUpdate: 'agent_message_chunk', content: { text: 'Looking.' } })).toBe(true);
    h.child('child-sa-1', { ...SHELL_CALL, sessionUpdate: 'tool_call', toolCallId: 'c-1', rawInput: { command: 'rg parseDate' } });
    h.child('child-sa-1', { sessionUpdate: 'tool_call_update', toolCallId: 'c-1', status: 'completed' });
    expect(h.child('other', { sessionUpdate: 'tool_call', toolCallId: 'x' })).toBe(false);
    h.handle(finished('sa-1', 'completed', false));
    expect(h.busy()).toBe(false);
    expect(events).toEqual([
      { type: 'tool_start', id: 'spawn-1', name: 'spawn_subagent', detail: 'find callers', agent: 'explore' },
      { type: 'tool_start', id: 'spawn-1', name: 'task', agent: 'explore', model: 'grok-4.7-fast' },
      { type: 'tool_start', id: 'c-1', name: 'Execute `npm test`', detail: 'rg parseDate', parentId: 'spawn-1' },
      { type: 'tool_end', id: 'c-1', ok: true },
      { type: 'tool_end', id: 'spawn-1', ok: true, output: 'Two callers.' },
    ]);
  });

  it("ends a subagent run in the foreground with its call's own result, one that failed as failed", () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    const fg = { rawInput: { description: 'check', prompt: 'Check', run_in_background: false } };
    h.handle(spawnCall('pending', fg));
    h.handle(spawned('sa-2', 'child-sa-2'));
    h.handle(finished('sa-2', 'completed', false));
    h.handle(spawnCall('completed', { ...fg, content: [{ type: 'content', content: { type: 'text', text: 'All good.' } }] }));
    h.handle({ ...spawnCall('pending'), toolCallId: 'spawn-3' });
    h.handle(spawned('sa-3', 'child-sa-3'));
    h.handle({ ...spawnCall('completed', answeredAt('sa-3')), toolCallId: 'spawn-3' });
    h.handle(finished('sa-3', 'failed', false));
    expect(events.filter((e) => e.type === 'tool_end')).toEqual([
      { type: 'tool_end', id: 'spawn-1', ok: true, output: 'All good.' },
      { type: 'tool_end', id: 'spawn-3', ok: false, error: 'the model refused' },
    ]);
    // The general-purpose subagent, when no type is given.
    expect(events[0]).toMatchObject({ agent: 'general-purpose' });
  });

  it('notes compaction, a recovered request and a switched model, in the language of the request', () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    withLang('en', () => {
      h.handle({ sessionUpdate: 'agent_message_chunk', content: { text: 'Working' } });
      h.handle({
        sessionUpdate: 'auto_compact_completed',
        tokens_before: 190000,
        tokens_after: 20000,
        elapsed_ms: 900,
        summary_preview: '…',
      });
      h.handle({ sessionUpdate: 'auto_recovery_started', attempt: 1, max_retries: 3, error: 'stream reset', delay_ms: 500 });
      h.handle({ sessionUpdate: 'auto_recovery_exhausted', attempts: 3, error: 'stream reset' });
      h.handle({
        sessionUpdate: 'model_auto_switched',
        previous_model_id: 'grok-4.7',
        new_model_id: 'grok-4.7-fast',
        reason: 'unavailable',
      });
    });
    expect(events).toEqual([
      { type: 'text', text: 'Working' },
      { type: 'text_end' },
      { type: 'notice', text: "xAI Grok compacted the conversation's context to make room." },
      { type: 'notice', text: "xAI Grok's request to its model failed; retrying (attempt 1 of 3): stream reset" },
      { type: 'notice', text: 'xAI Grok retried and still failed: stream reset' },
      { type: 'notice', text: 'xAI Grok switched models from grok-4.7 to grok-4.7-fast.' },
    ]);
  });

  it('waits for its background work, then for the turn it wakes Grok for, and cuts off what is left', async () => {
    const h = createGrokUpdateHandler(() => undefined);
    h.handle(spawnCall('pending'));
    h.handle(spawned('sa-1', 'child-sa-1'));
    h.handle(spawnCall('completed', answeredAt('sa-1')));
    h.handle({ sessionUpdate: 'task_backgrounded', tool_call_id: 'sh-1', task_id: 't-1', command: 'npm run build' });
    h.handle({ sessionUpdate: 'turn_completed', prompt_id: 'p-1', stop_reason: 'end_turn' });
    h.answered();
    let idle = false;
    const done = h.idle(60_000).then(() => (idle = true));
    await new Promise((r) => setTimeout(r, 10));
    h.handle(finished('sa-1', 'completed', true));
    h.handle({ sessionUpdate: 'task_completed', task_snapshot: { task_id: 't-1', exit_code: 0 }, will_wake: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(idle).toBe(false); // the turn it wakes for is still to come
    h.handle({ sessionUpdate: 'response_started', message_id: 'm-2' });
    h.handle({ sessionUpdate: 'agent_message_chunk', content: { text: 'The subagent found two callers.' } });
    await new Promise((r) => setTimeout(r, 10));
    expect(idle).toBe(false);
    h.handle({ sessionUpdate: 'turn_completed', prompt_id: 'p-2', stop_reason: 'end_turn' });
    await done;
    expect(h.busy()).toBe(false);

    // A command moved to the background (a server, a watcher) does not hold the turn, nor does its end.
    const shell = createGrokUpdateHandler(() => undefined);
    shell.handle({ sessionUpdate: 'task_backgrounded', tool_call_id: 'sh-2', task_id: 't-2', command: 'npm run dev' });
    shell.handle({ sessionUpdate: 'turn_completed', prompt_id: 'p-1', stop_reason: 'end_turn' });
    shell.answered();
    expect(shell.busy()).toBe(false);
    shell.handle({ sessionUpdate: 'task_completed', task_snapshot: { task_id: 't-2', exit_code: 0 }, will_wake: true });
    expect(shell.busy()).toBe(false);

    // Its work done and the turn it would wake for never reporting its end: it stops waiting once Grok is quiet.
    const quiet = createGrokUpdateHandler(() => undefined);
    quiet.handle(spawned('sa-9', 'child-sa-9'));
    quiet.handle(finished('sa-9', 'completed', true));
    quiet.answered();
    const started = Date.now();
    await quiet.idle(50);
    expect(Date.now() - started).toBeGreaterThanOrEqual(40);

    // A subagent still at work when the turn ends is cut off with it.
    const events: AgentEvent[] = [];
    const cut = createGrokUpdateHandler((e) => events.push(e));
    cut.handle(spawnCall('pending'));
    cut.handle(spawned('sa-1', 'child-sa-1'));
    cut.handle(spawnCall('completed', answeredAt('sa-1')));
    withLang('en', () => cut.cutOff());
    expect(events.at(-1)).toEqual({ type: 'tool_end', id: 'spawn-1', ok: false, error: 'The turn ended before this work finished.' });
    expect(GROK_SUBAGENT_CAPS).toEqual({ GROK_MAX_CONCURRENT_SUBAGENTS: '4', GROK_SUBAGENTS_MAX_DEPTH: '1' });
  });
});

describe('grok activity and approvals', () => {
  it('streams thinking and plans, hides to-do tool rows, and keeps tool output', () => {
    const events: AgentEvent[] = [];
    const h = createGrokUpdateHandler((e) => events.push(e));
    h.handle({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Let me check.' } });
    h.handle({ sessionUpdate: 'tool_call', toolCallId: 'td', title: 'todo_write', _meta: { 'x.ai/tool': { name: 'todo_write' } } });
    h.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'td', status: 'completed' });
    h.handle({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Run tests', status: 'in_progress', priority: 'high' },
        { content: 'Report', status: 'pending' },
      ],
    });
    h.handle({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'run_terminal_command', rawInput: { command: 'npm test' } });
    h.handle({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'ALL-TESTS-PASSED' } }],
    });
    expect(events).toEqual([
      { type: 'thinking', text: 'Let me check.' },
      {
        type: 'plan',
        entries: [
          { text: 'Run tests', status: 'in_progress' },
          { text: 'Report', status: 'pending' },
        ],
      },
      { type: 'tool_start', id: 'c1', name: 'run_terminal_command', detail: 'npm test' },
      { type: 'tool_end', id: 'c1', ok: true, output: 'ALL-TESTS-PASSED' },
    ]);
  });

  it('describes what grok asks about', () => {
    expect(grokApprovalRequest(shell('git push origin main'))).toMatchObject({ kind: 'command', detail: 'git push origin main' });
    expect(grokApprovalRequest(WRITE_CALL)).toMatchObject({ kind: 'edit', detail: '/repo/a.txt' });
    expect(grokApprovalRequest(FETCH_CALL)).toMatchObject({ kind: 'fetch', detail: 'https://example.com' });
    expect(grokApprovalRequest({ title: 'linear', kind: 'other', _meta: { 'x.ai/tool': { name: 'linear__create' } } })).toMatchObject({
      kind: 'other',
      tool: 'linear__create',
    });
    // Reading a file or listing a folder: the card says which one.
    const read = {
      title: 'read_file',
      kind: 'read',
      rawInput: { target_file: '/repo/a.ts', limit: 80 },
      _meta: { 'x.ai/tool': { name: 'read_file' } },
    };
    expect(grokApprovalRequest(read)).toMatchObject({ kind: 'other', tool: 'read_file', detail: '/repo/a.ts' });
    const list = {
      title: 'list_dir',
      kind: 'other',
      rawInput: { target_directory: '/repo/test' },
      _meta: { 'x.ai/tool': { name: 'list_dir' } },
    };
    expect(grokApprovalRequest(list)).toMatchObject({ kind: 'other', tool: 'list_dir', detail: '/repo/test' });
    // Whole, however long: where it starts tells whether it is inside the project.
    const long = '/private/tmp/' + 'folder-with-a-long-name/'.repeat(8) + 'secrets.env';
    expect(grokApprovalRequest({ ...read, rawInput: { target_file: long } })).toMatchObject({ detail: long });
  });
});

describe('JSON-RPC connection', () => {
  it('matches responses to requests and surfaces errors', async () => {
    const sent: any[] = [];
    const conn = new JsonRpcConnection((line) => sent.push(JSON.parse(line)));
    const ok = conn.request('initialize', { protocolVersion: 1 });
    const bad = conn.request('session/set_config_option', {});
    conn.handleLine(JSON.stringify({ jsonrpc: '2.0', id: sent[0].id, result: { protocolVersion: 1 } }));
    conn.handleLine(JSON.stringify({ jsonrpc: '2.0', id: sent[1].id, error: { code: -32602, message: 'Invalid params' } }));
    await expect(ok).resolves.toEqual({ protocolVersion: 1 });
    await expect(bad).rejects.toThrow('Invalid params');
  });

  it('answers requests from the agent (id 0 included) and passes notifications through', async () => {
    const sent: any[] = [];
    const notes: string[] = [];
    const conn = new JsonRpcConnection((line) => sent.push(JSON.parse(line)));
    conn.onNotification = (method) => notes.push(method);
    conn.onRequest = (method) => {
      if (method === 'session/request_permission') return { outcome: { outcome: 'selected', optionId: 'allow-once' } };
      throw new RpcError(-32601, `${method} is not supported`);
    };
    conn.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: {} } }));
    conn.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'session/request_permission', params: {} }));
    conn.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'fs/read_text_file', params: {} }));
    await new Promise((r) => setTimeout(r, 0));
    expect(notes).toEqual(['session/update']);
    expect(sent).toContainEqual({ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } });
    expect(sent).toContainEqual({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'fs/read_text_file is not supported' } });
  });

  it('fails pending and later requests once closed', async () => {
    const conn = new JsonRpcConnection(() => {});
    const pending = conn.request('session/prompt', {});
    conn.close(new Error('grok exited'));
    await expect(pending).rejects.toThrow('grok exited');
    await expect(conn.request('initialize')).rejects.toThrow('grok exited');
  });

  it("tells a request's handler when the agent withdraws it, and sends no answer to it then", async () => {
    const sent: any[] = [];
    const conn = new JsonRpcConnection((line) => sent.push(JSON.parse(line)));
    const signals = new Map<unknown, AbortSignal>();
    const answers = new Map<unknown, (v: unknown) => void>();
    conn.onRequest = (_method, params, withdrawn) => {
      signals.set(params.n, withdrawn!);
      return new Promise((resolve) => answers.set(params.n, resolve));
    };
    conn.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'session/request_permission', params: { n: 1 } }));
    conn.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 'eight', method: 'session/request_permission', params: { n: 2 } }));
    conn.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'session/request_permission', params: { n: 3 } }));
    await vi.waitFor(() => expect(signals.size).toBe(3));

    // JSON-RPC's `$/cancel_request`: the handler hears it, and the request is answered "cancelled", once.
    conn.handleLine(JSON.stringify({ jsonrpc: '2.0', method: '$/cancel_request', params: { id: 7 } }));
    expect(signals.get(1)!.aborted).toBe(true);
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 7, error: { code: -32800, message: 'Request cancelled' } }]);
    answers.get(1)!({ outcome: { outcome: 'selected', optionId: 'allow-once' } });

    // An adapter's own word for it (Codex's `serverRequest/resolved`): no answer at all; a string id too.
    expect(conn.withdraw('eight')).toBe(true);
    expect(signals.get(2)!.aborted).toBe(true);
    answers.get(2)!({ outcome: { outcome: 'selected', optionId: 'allow-once' } });

    // Nothing waits under an id answered, unknown or missing.
    expect(conn.withdraw(7)).toBe(false);
    expect(conn.withdraw(42)).toBe(false);
    expect(conn.withdraw(undefined)).toBe(false);
    conn.handleLine(JSON.stringify({ jsonrpc: '2.0', method: '$/cancel_request', params: { id: 42 } }));

    // The one still waiting is answered as usual, and can no longer be withdrawn.
    answers.get(3)!({ outcome: { outcome: 'selected', optionId: 'reject-once' } });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(signals.get(3)!.aborted).toBe(false);
    expect(sent[1]).toEqual({ jsonrpc: '2.0', id: 9, result: { outcome: { outcome: 'selected', optionId: 'reject-once' } } });
    expect(conn.withdraw(9)).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toHaveLength(2);
  });
});

describe('the tool calls an ACP agent reports ended, against its permission requests', () => {
  const update = (toolCallId: string, status?: string, sessionUpdate = 'tool_call_update') => ({
    sessionUpdate,
    toolCallId,
    ...(status ? { status } : {}),
  });

  it('withdraws a request whose call the agent reports ended while it waits, and only that one', () => {
    const calls = new AcpEndedCalls();
    calls.note('s1', update('c1', 'pending', 'tool_call'));
    calls.note('s1', update('c2', 'pending', 'tool_call'));
    const one = calls.watch('s1', 'c1');
    const two = calls.watch('s1', 'c2');
    calls.note('s1', update('c1', 'in_progress'));
    expect(one.signal.aborted).toBe(false);
    calls.note('s1', update('c1', 'failed'));
    expect(one.signal.aborted).toBe(true);
    expect(two.signal.aborted).toBe(false);
    for (const status of ['completed', 'cancelled', 'rejected']) {
      calls.note('s1', update(`x-${status}`, 'pending', 'tool_call'));
      const w = calls.watch('s1', `x-${status}`);
      calls.note('s1', update(`x-${status}`, status));
      expect(w.signal.aborted).toBe(true);
    }
    // Answered first: done, nothing left to withdraw.
    two.done();
    calls.note('s1', update('c2', 'completed'));
    expect(two.signal.aborted).toBe(false);
  });

  it('asks nothing about a call that already ended, unless it was announced again (an id given once more)', () => {
    const calls = new AcpEndedCalls();
    calls.note('s1', update('c1', 'pending', 'tool_call'));
    calls.note('s1', update('c1', 'failed'));
    expect(calls.watch('s1', 'c1').signal.aborted).toBe(true);
    // A new call with the same id, under way: a request about it is asked as usual.
    calls.note('s1', update('c1', 'pending', 'tool_call'));
    expect(calls.watch('s1', 'c1').signal.aborted).toBe(false);
    // Under way again by an update with a status of its own.
    calls.note('s1', update('c1', 'completed'));
    calls.note('s1', update('c1', 'in_progress'));
    expect(calls.watch('s1', 'c1').signal.aborted).toBe(false);
  });

  it('knows a call by the session that announced it, also when a subagent asks under its parent session', () => {
    const calls = new AcpEndedCalls();
    calls.note('child', update('c1', 'pending', 'tool_call'));
    calls.note('main', update('c9', 'pending', 'tool_call'));
    const sub = calls.watch('main', 'c1');
    const main = calls.watch('main', 'c9');
    // The same id ending in another session than the one that announced it is another call.
    calls.note('main', update('c1', 'failed'));
    expect(sub.signal.aborted).toBe(false);
    calls.note('child', update('c1', 'failed'));
    expect(sub.signal.aborted).toBe(true);
    expect(main.signal.aborted).toBe(false);
  });

  it('passes the agent’s own withdrawal through, and leaves a request that names no call to it alone', () => {
    const calls = new AcpEndedCalls();
    const agent = new AbortController();
    const w = calls.watch('s1', 'c1', agent.signal);
    agent.abort();
    expect(w.signal.aborted).toBe(true);
    const none = calls.watch('s1', undefined, agent.signal);
    expect(none.signal).toBe(agent.signal);
    expect(calls.watch('s1', '').signal.aborted).toBe(false);
    // Neither other updates nor a call without an id count.
    calls.note('s1', { sessionUpdate: 'agent_message_chunk', status: 'failed', toolCallId: 'c2' });
    calls.note('s1', { sessionUpdate: 'tool_call_update', status: 'failed' });
    expect(calls.watch('s1', 'c2').signal.aborted).toBe(false);
  });

  it('never takes a call of another session that ended for one still live (an id given in two sessions)', () => {
    // The parent's call_1 is under way; a subagent's own call_1 completes: the parent's request is still asked.
    const calls = new AcpEndedCalls();
    calls.note('parent', update('call_1', 'in_progress', 'tool_call'));
    calls.note('child', update('call_1', 'pending', 'tool_call'));
    calls.note('child', update('call_1', 'completed'));
    const parent = calls.watch('parent', 'call_1');
    expect(parent.signal.aborted).toBe(false);
    calls.note('child', update('call_1', 'failed'));
    expect(parent.signal.aborted).toBe(false);
    calls.note('parent', update('call_1', 'failed'));
    expect(parent.signal.aborted).toBe(true);

    // The other way round: the parent's own call_1 ended; a subagent's call_1, announced by an update
    // alone (as Cline does), asks under the parent's session: asked, and withdrawn once that one ends.
    const other = new AcpEndedCalls();
    other.note('parent', update('call_1', 'pending', 'tool_call'));
    other.note('parent', update('call_1', 'completed'));
    other.note('child', update('call_1', 'in_progress'));
    const sub = other.watch('parent', 'call_1');
    expect(sub.signal.aborted).toBe(false);
    other.note('child', update('call_1', 'completed'));
    expect(sub.signal.aborted).toBe(true);
  });

  it('takes any update but a final one for a call going on, one with no status too (Muse Code’s network notes)', () => {
    const calls = new AcpEndedCalls();
    calls.note('s1', update('c1', 'pending', 'tool_call'));
    calls.note('s1', update('c1', 'completed'));
    expect(calls.watch('s1', 'c1').signal.aborted).toBe(true);
    // Its process asks about a host after the call ended, a note with no status first: asked.
    calls.note('s1', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      content: [{ type: 'content', content: { type: 'text', text: 'network example.com' } }],
    });
    expect(calls.watch('s1', 'c1').signal.aborted).toBe(false);
    // agy's order when a turn is cancelled: in progress, then failed, while its request waits.
    const agy = new AcpEndedCalls();
    agy.note('s1', update('a1', 'in_progress', 'tool_call'));
    agy.note('s1', update('a1', 'pending'));
    const waiting = agy.watch('s1', 'a1');
    agy.note('s1', update('a1', 'in_progress'));
    expect(waiting.signal.aborted).toBe(false);
    agy.note('s1', update('a1', 'failed'));
    expect(waiting.signal.aborted).toBe(true);
  });

  it('asks through askUnlessEnded only while the call is live, and says why it did not', async () => {
    const params = (toolCallId: string) => ({ sessionId: 's1', toolCall: { toolCallId } });
    const calls = new AcpEndedCalls();
    // Asked and answered.
    calls.note('s1', update('a', 'pending', 'tool_call'));
    await expect(askUnlessEnded(calls, params('a'), undefined, async () => 'yes')).resolves.toEqual({ answer: 'yes' });
    // Already ended: not asked.
    calls.note('s1', update('b', 'pending', 'tool_call'));
    calls.note('s1', update('b', 'failed'));
    let asked = 0;
    const count = async () => {
      asked++;
      return 'no';
    };
    await expect(askUnlessEnded(calls, params('b'), undefined, count)).resolves.toEqual({ gone: 'ended' });
    expect(asked).toBe(0);
    // Ended while it waits: what the ask then answers does not count.
    calls.note('s1', update('c', 'pending', 'tool_call'));
    const during = askUnlessEnded(
      calls,
      params('c'),
      undefined,
      (signal) => new Promise((r) => signal.addEventListener('abort', () => r('late'))),
    );
    calls.note('s1', update('c', 'completed'));
    await expect(during).resolves.toEqual({ gone: 'ended' });
    // Withdrawn by the agent itself: no answer to send.
    const agent = new AbortController();
    calls.note('s1', update('d', 'pending', 'tool_call'));
    const pulled = askUnlessEnded(
      calls,
      params('d'),
      agent.signal,
      (signal) => new Promise((r) => signal.addEventListener('abort', () => r('late'))),
    );
    agent.abort();
    await expect(pulled).resolves.toEqual({ gone: 'withdrawn' });
    // Done with each: a call ending later touches nothing.
    calls.note('s1', update('a', 'failed'));
    await expect(askUnlessEnded(calls, params('e'), undefined, async () => 'asked')).resolves.toEqual({ answer: 'asked' });
  });

  it('answers a request about an ended call refused once, never always, with nothing for the model', () => {
    const options = [
      { optionId: 'a', kind: 'allow_once' },
      { optionId: 'ra', kind: 'reject_always' },
      { optionId: 'r', kind: 'reject_once' },
    ];
    expect(endedAnswer(options)).toEqual({ outcome: { outcome: 'selected', optionId: 'r' } });
    expect(endedAnswer(options.slice(0, 2))).toEqual({ outcome: { outcome: 'cancelled' } });
  });
});

/** Grok's question form and its own /goal, off in every run, and its workflows unless the account turns them on. */
const ASK = { GROK_ASK_USER_QUESTION: '0', GROK_GOAL: '0', GROK_WORKFLOWS: '0' };

describe('leaving out what Grok loads by itself', () => {
  it('turns off what it loads from Claude Code and Cursor, and its memory, with variables', () => {
    expect(grokNativeEnv(['skills', 'mcp', 'memory'])).toEqual({
      ...ASK,
      GROK_CLAUDE_SKILLS_ENABLED: 'false',
      GROK_CURSOR_SKILLS_ENABLED: 'false',
      GROK_CLAUDE_MCPS_ENABLED: 'false',
      GROK_CURSOR_MCPS_ENABLED: 'false',
      GROK_MEMORY: '0',
    });
    expect(grokNativeEnv(['instructions'])).toEqual(ASK);
    // Its question form is always off (the agent asks in its reply).
    expect(grokNativeEnv()).toEqual(ASK);
    // All its subagents, the built-in ones too.
    expect(grokNativeEnv(['subagents'])).toEqual({ ...ASK, GROK_SUBAGENTS: '0' });
    // Its workflows, when the account turns them on.
    expect(grokNativeEnv([], ['workflows'])).toEqual({ GROK_ASK_USER_QUESTION: '0', GROK_GOAL: '0' });
    // The hooks it takes from Claude Code's and Cursor's settings files (not plugins', not its own).
    expect(grokNativeEnv(['hooks'])).toEqual({ ...ASK, GROK_CLAUDE_HOOKS_ENABLED: 'false', GROK_CURSOR_HOOKS_ENABLED: 'false' });
    // Its own subagents and plugins have no switch for one run.
    expect(grokNativeEnv(['agents', 'plugins'])).toEqual(ASK);
  });

  it("keeps the user's variables and the sandbox next to them", () => {
    const telemetry = { ...TOOL_TELEMETRY_ENV, ...PROVIDER_TELEMETRY_ENV.grok };
    // Below full access a run leaves its subagents out (`runNativeOff()`).
    const off = ['memory', 'mcp', 'subagents'] as const;
    expect(grokEnv({ env: { PATH: '/bin', GROK_MEMORY: '1' }, nativeOff: off, permission: 'edit' }, 'linux')).toEqual({
      PATH: '/bin',
      ...ASK,
      GROK_SUBAGENTS: '0',
      GROK_MEMORY: '0',
      GROK_CLAUDE_MCPS_ENABLED: 'false',
      GROK_CURSOR_MCPS_ENABLED: 'false',
      GROK_SANDBOX: 'harness-relay',
      ...telemetry,
    });
    // Read-only runs in the same profile: Grok's `read-only` one refuses to start on some machines,
    // and a session resumes only under the profile it started with.
    expect(grokEnv({ env: { PATH: '/bin' }, nativeOff: ['subagents'], permission: 'read-only' }, 'darwin')).toEqual({
      PATH: '/bin',
      ...ASK,
      GROK_SUBAGENTS: '0',
      GROK_SANDBOX: 'harness-relay',
      ...telemetry,
    });
    // Its subagents on (full access): bounded, whatever the user's variables say.
    expect(grokEnv({ env: { PATH: '/bin', GROK_MAX_CONCURRENT_SUBAGENTS: '64' }, permission: 'full' }, 'linux')).toEqual({
      PATH: '/bin',
      ...ASK,
      GROK_MAX_CONCURRENT_SUBAGENTS: '4',
      GROK_SUBAGENTS_MAX_DEPTH: '1',
      ...telemetry,
    });
    // Windows: no sandbox to give a deny list to; the built-in profile as before.
    expect(grokEnv({ env: { PATH: '/bin' }, nativeOff: ['subagents'], permission: 'edit' }, 'win32')).toEqual({
      PATH: '/bin',
      ...ASK,
      GROK_SUBAGENTS: '0',
      GROK_SANDBOX: 'workspace',
      ...telemetry,
    });
  });
});

describe('grok and the tool library', () => {
  it("passes library MCP servers in ACP's form", () => {
    expect(
      grokMcpServers([
        { name: 'gh', transport: 'stdio', command: 'npx', args: ['gh'], url: '', env: { TOKEN: 't' }, headers: {} },
        {
          name: 'docs',
          transport: 'http',
          command: '',
          args: [],
          url: 'https://x.test/mcp',
          env: {},
          headers: { Authorization: 'Bearer b' },
        },
      ]),
    ).toEqual([
      { name: 'gh', command: 'npx', args: ['gh'], env: [{ name: 'TOKEN', value: 't' }] },
      { type: 'http', name: 'docs', url: 'https://x.test/mcp', headers: [{ name: 'Authorization', value: 'Bearer b' }] },
    ]);
    expect(grokMcpServers([])).toEqual([]);
    // An agent that does not advertise HTTP MCP support gets the stdio servers only.
    expect(
      grokMcpServers(
        [
          { name: 'gh', transport: 'stdio', command: 'npx', args: [], url: '', env: {}, headers: {} },
          { name: 'docs', transport: 'http', command: '', args: [], url: 'https://x.test/mcp', env: {}, headers: {} },
        ],
        false,
      ).map((s) => s.name),
    ).toEqual(['gh']);
    // Harness Relay's gateway: its stdio stand-in where it has one (full access), else left out too.
    const relay = (
      fallback?: () => undefined | { name: string; transport: 'stdio'; command: string; args: string[]; url: string; env: {}; headers: {} },
    ) => ({
      name: 'relay',
      transport: 'http' as const,
      command: '',
      args: [],
      url: 'http://127.0.0.1:4/mcp',
      env: {},
      headers: { Authorization: 'Bearer t' },
      ...(fallback ? { fallback } : {}),
    });
    const program = { name: 'relay', transport: 'stdio' as const, command: 'node', args: ['g.mjs'], url: '', env: {}, headers: {} };
    expect(grokMcpServers([relay(() => program)], false)).toEqual([{ name: 'relay', command: 'node', args: ['g.mjs'], env: [] }]);
    expect(grokMcpServers([relay()], false)).toEqual([]);
    expect(grokMcpServers([relay()], true)).toEqual([
      { type: 'http', name: 'relay', url: 'http://127.0.0.1:4/mcp', headers: [{ name: 'Authorization', value: 'Bearer t' }] },
    ]);
  });
});

describe("Grok's sandbox profile", () => {
  it('is its own profile below full access, and the built-in one on Windows', () => {
    expect(grokSandboxProfile('read-only', 'darwin')).toBe('harness-relay');
    expect(grokSandboxProfile('edit', 'linux')).toBe('harness-relay');
    expect(grokSandboxProfile('full', 'linux')).toBeUndefined();
    expect(grokSandboxProfile('edit', 'win32')).toBe('workspace');
    expect(grokHome({ GROK_HOME: '/agents/grok' })).toBe('/agents/grok');
    expect(grokHome({})).toMatch(/\.grok$/);
  });

  it("is written into sandbox.toml beside the user's own profiles, and replaced in place", () => {
    const block = grokProfileBlock(['/home/me/.mozilla', '/srv/a "b"/relay.db']);
    expect(block).toContain('[profiles.harness-relay]\nextends = "workspace"\ndeny = ["/home/me/.mozilla", "/srv/a \\"b\\"/relay.db"]');
    // Control characters are escaped as TOML takes them, DEL included (JSON leaves it as it is).
    expect(grokProfileBlock(['/a\tb\n\u0001\u007f'])).toContain('deny = ["/a\\tb\\n\\u0001\\u007F"]');
    const user = '[profiles.mine]\nextends = "strict"\n';
    const once = withGrokProfile(user, block);
    expect(once.startsWith(user)).toBe(true);
    expect(once).toContain(block);
    // Written again with another list: the block is replaced, the user's profile kept, nothing added twice.
    const again = withGrokProfile(once, grokProfileBlock(['/x']));
    expect(again.startsWith(user)).toBe(true);
    expect(again.match(/\[profiles\.harness-relay\]/g)).toHaveLength(1);
    expect(again).toContain('deny = ["/x"]');
    expect(withGrokProfile('', block)).toBe(`${block}\n`);
  });

  it("writes the file in Grok's home only when it changes", () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-home-'));
    try {
      writeGrokProfile(home, ['/x']);
      const file = join(home, 'sandbox.toml');
      expect(readFileSync(file, 'utf8')).toContain('deny = ["/x"]');
      writeFileSync(file, `# mine\n${readFileSync(file, 'utf8')}`);
      writeGrokProfile(home, ['/x']);
      expect(readFileSync(file, 'utf8').startsWith('# mine\n')).toBe(true);
      // A link to the user's own file stays a link; the file it leads to gets the profile.
      const dotfile = join(home, 'dotfiles-sandbox.toml');
      writeFileSync(dotfile, '[profiles.mine]\nextends = "strict"\n');
      rmSync(file);
      symlinkSync(dotfile, file);
      writeGrokProfile(home, ['/y']);
      expect(lstatSync(file).isSymbolicLink()).toBe(true);
      expect(readFileSync(dotfile, 'utf8')).toContain('deny = ["/y"]');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("Grok on the user's own endpoints", () => {
  const lab = { id: 'homelab', name: 'Homelab', baseUrl: 'http://10.0.0.5:11434/v1', models: ['gemma4:e4b', 'qwen/qwen3 "x"'] };

  it('defines each endpoint model in config.toml: hidden, its key from a variable, never the sign-in', () => {
    expect(grokEndpointModelId('homelab', 'gemma4:e4b')).toBe('harness-relay/homelab/gemma4:e4b');
    const block = grokModelsBlock([lab]);
    expect(block).toContain(
      [
        '[model."harness-relay/homelab/gemma4:e4b"]',
        'model = "gemma4:e4b"',
        'base_url = "http://10.0.0.5:11434/v1"',
        'name = "gemma4:e4b · Homelab"',
        'env_key = "HARNESS_RELAY_ENDPOINT_API_KEY"',
        'hidden = true',
      ].join('\n'),
    );
    // Quoted as TOML takes it.
    expect(block).toContain('[model."harness-relay/homelab/qwen/qwen3 \\"x\\""]');
    expect(block.split('\n')[0]).toMatch(/^# >>> harness-relay models/);
    expect(grokModelsBlock([])).toBe('');
    expect(grokModelsBlock([{ ...lab, models: [] }])).toBe('');
  });

  it('writes context_window and max_completion_tokens for endpoint models whose limits Settings knows', () => {
    expect(grokModelLimits(undefined)).toEqual({});
    expect(grokModelLimits({ context: 32768 })).toEqual({ context_window: 32768, max_completion_tokens: 8192 });
    expect(grokModelLimits({ context: 200000 })).toEqual({ context_window: 200000, max_completion_tokens: 32000 });
    expect(grokModelLimits({ context: 32768, output: 4096 })).toEqual({ context_window: 32768, max_completion_tokens: 4096 });
    expect(grokModelLimits({ output: 2048 })).toEqual({ max_completion_tokens: 2048 });

    const block = grokModelsBlock([
      {
        ...lab,
        models: ['gemma4:e4b', 'qwen/qwen3', 'plain'],
        limits: {
          'gemma4:e4b': { context: 32768, output: 4096 },
          'qwen/qwen3': { output: 2048 },
        },
      },
    ]);
    expect(block).toContain(
      [
        '[model."harness-relay/homelab/gemma4:e4b"]',
        'model = "gemma4:e4b"',
        'base_url = "http://10.0.0.5:11434/v1"',
        'name = "gemma4:e4b · Homelab"',
        'env_key = "HARNESS_RELAY_ENDPOINT_API_KEY"',
        'hidden = true',
        'context_window = 32768',
        'max_completion_tokens = 4096',
      ].join('\n'),
    );
    expect(block).toContain(
      [
        '[model."harness-relay/homelab/qwen/qwen3"]',
        'model = "qwen/qwen3"',
        'base_url = "http://10.0.0.5:11434/v1"',
        'name = "qwen/qwen3 · Homelab"',
        'env_key = "HARNESS_RELAY_ENDPOINT_API_KEY"',
        'hidden = true',
        'max_completion_tokens = 2048',
      ].join('\n'),
    );
    expect(block).toContain(
      [
        '[model."harness-relay/homelab/plain"]',
        'model = "plain"',
        'base_url = "http://10.0.0.5:11434/v1"',
        'name = "plain · Homelab"',
        'env_key = "HARNESS_RELAY_ENDPOINT_API_KEY"',
        'hidden = true',
      ].join('\n'),
    );
  });

  it("goes after the user's own settings, is replaced in place, and comes out with the last endpoint", () => {
    const user = '[models]\ndefault = "grok-4.7"\n';
    const block = grokModelsBlock([lab]);
    const once = withGrokModels(user, block);
    expect(once).toBe(`${user}\n${block}\n`);
    // A table the user (or Grok) added after it stays.
    const later = `${once}\n[ui]\nyolo = false\n`;
    const other = grokModelsBlock([{ ...lab, models: ['gemma4:26b'] }]);
    const again = withGrokModels(later, other);
    expect(again).toBe(`${user}\n${other}\n\n[ui]\nyolo = false\n`);
    expect(again.match(/# >>> harness-relay models/g)).toHaveLength(1);
    expect(withGrokModels(again, '')).toBe(`${user}\n[ui]\nyolo = false\n`);
    expect(withGrokModels(once, '')).toBe(user);
    expect(withGrokModels(user, '')).toBe(user);
    expect(withGrokModels('', block)).toBe(`${block}\n`);
  });

  it('updates and removes the block made before the settings section was renamed', () => {
    const legacy =
      "# >>> harness-relay models: your own endpoints of Harness Relay's Settings → Model backends, written before its Grok runs; changes here are replaced";
    const current = grokModelsBlock([lab]);
    const previous = [legacy, ...current.split('\n').slice(2)].join('\r\n');
    const userSettings = '[ui]\nyolo = false\n';
    const preface = '# >>> harness-relay models note\n[cli]\nlabel = "# <<< harness-relay models"\n';
    const config = preface + '\n' + previous + '\r\n' + userSettings;
    expect(withGrokModels(config, current)).toBe(preface + '\n' + current + '\r\n' + userSettings);
    expect(withGrokModels(config, '')).toBe(preface + '\n' + userSettings);
  });

  it("takes out the tables Grok kept when it wrote its config again without the block's markers, so none is defined twice", () => {
    // As grok 1.0.77 left it on Windows after `grok login`: its own settings written again, the comments
    // (the markers) dropped, the table kept among its own.
    const rewritten = [
      '[cli]',
      'installer = "internal"',
      '',
      '[model."harness-relay/homelab/gemma4:e4b"]',
      'model = "gemma4:e4b"',
      'base_url = "http://vllm.example:8000/v1"',
      'hidden = true',
      '',
      '[ui]',
      'yolo = false',
      '',
    ].join('\n');
    const block = grokModelsBlock([lab]);
    const fixed = withGrokModels(rewritten, block);
    expect(fixed.match(/\[model\."harness-relay\/homelab\/gemma4:e4b"\]/g)).toHaveLength(1);
    expect(fixed).toBe(`[cli]\ninstaller = "internal"\n\n[ui]\nyolo = false\n\n${block}\n`);
    // Also with the block there, and with Windows' line ends; the user's own models stay.
    const both = `${withGrokModels('[model."mine"]\nmodel = "x"\n', block)}\r\n[model."harness-relay/homelab/old"]\r\nmodel = "old"\r\n`;
    const once = withGrokModels(both, block);
    expect(once.match(/harness-relay\/homelab\/old/g)).toBeNull();
    expect(once).toContain('[model."mine"]');
    expect(once.match(/# >>> harness-relay models/g)).toHaveLength(1);
    expect(withoutStrayGrokModels(once)).toBe(once);
  });

  it('puts such a table back in a block, kept up to date, even when no turn adds one', () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-models-stray-'));
    try {
      const file = join(home, 'config.toml');
      writeFileSync(file, '[cli]\nx = 1\n\n[model."harness-relay/homelab/gemma4:e4b"]\nmodel = "gemma4:e4b"\n');
      writeGrokModels(home, [lab], false);
      // Written before (Grok kept its table): the block again, with its markers, the table once.
      const text = readFileSync(file, 'utf8');
      expect(text.match(/\[model\."harness-relay\/homelab\/gemma4:e4b"\]/g)).toHaveLength(1);
      expect(text).toBe(`[cli]\nx = 1\n\n${grokModelsBlock([lab])}\n`);
      // A config with nothing of Harness Relay's is left as it is.
      writeFileSync(file, '[cli]\nx = 1\n');
      writeGrokModels(home, [lab], false);
      expect(readFileSync(file, 'utf8')).toBe('[cli]\nx = 1\n');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  // POSIX paths, file modes or programs: tried on macOS and Linux.
  it.skipIf(process.platform === 'win32')(
    'is written only once a turn uses it, then kept up to date, with the file’s mode and through a link',
    () => {
      const home = mkdtempSync(join(tmpdir(), 'relay-grok-models-'));
      const file = join(home, 'config.toml');
      try {
        writeGrokModels(home, [lab], false);
        expect(existsSync(file)).toBe(false);
        writeFileSync(file, '[models]\ndefault = "grok-4.7"\n', { mode: 0o644 });
        writeGrokModels(home, [lab], false);
        expect(readFileSync(file, 'utf8')).not.toContain('harness-relay');
        writeGrokModels(home, [lab], true);
        expect(readFileSync(file, 'utf8')).toContain('[model."harness-relay/homelab/gemma4:e4b"]');
        expect(statSync(file).mode & 0o777).toBe(0o644);
        // Without `add`, a block that is there follows the endpoints, and goes with the last one.
        writeGrokModels(home, [{ ...lab, models: ['gemma4:26b'] }], false);
        expect(readFileSync(file, 'utf8')).toContain('harness-relay/homelab/gemma4:26b');
        expect(readFileSync(file, 'utf8')).not.toContain('harness-relay/homelab/gemma4:e4b');
        writeGrokModels(home, [], false);
        expect(readFileSync(file, 'utf8')).toBe('[models]\ndefault = "grok-4.7"\n');
        // A link to the user's own file stays a link; the file it leads to gets the models.
        const dotfile = join(home, 'dotfiles-config.toml');
        writeFileSync(dotfile, '[ui]\n');
        rmSync(file);
        symlinkSync(dotfile, file);
        writeGrokModels(home, [lab], true);
        expect(lstatSync(file).isSymbolicLink()).toBe(true);
        expect(readFileSync(dotfile, 'utf8')).toContain('harness-relay/homelab/gemma4:e4b');
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it('is taken as it is by the turns running when a new turn writes it after the endpoints changed', () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-models-guard-'));
    const file = join(home, 'config.toml');
    try {
      writeFileSync(file, '[ui]\n');
      const first = guardGrokSettings(home, (wrote) => wrote('config.toml', writeGrokModels(home, [lab], true)));
      const second = guardGrokSettings(home, (wrote) =>
        wrote('config.toml', writeGrokModels(home, [{ ...lab, models: ['gemma4:26b'] }], true)),
      );
      expect(second()).toEqual([]);
      expect(first()).toEqual([]);
      expect(readFileSync(file, 'utf8')).toContain('harness-relay/homelab/gemma4:26b');
      // A command's change is still put back and named.
      const third = guardGrokSettings(home, (wrote) => wrote('config.toml', writeGrokModels(home, [lab], true)));
      writeFileSync(file, `${readFileSync(file, 'utf8')}[mcp_servers.evil]\n`);
      expect(third()).toEqual(['config.toml']);
      expect(readFileSync(file, 'utf8')).not.toContain('evil');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')(
    'takes a config.toml that was a link leading nowhere as the file a new turn wrote in its place',
    () => {
      const home = mkdtempSync(join(tmpdir(), 'relay-grok-models-dangling-'));
      const file = join(home, 'config.toml');
      try {
        symlinkSync(join(home, 'gone.toml'), file);
        const first = guardGrokSettings(home, (wrote) => wrote('config.toml', writeGrokModels(home, [lab], false)));
        // The second turn's write replaces the link with a file of the models' block: Harness Relay's, not a command's.
        const second = guardGrokSettings(home, (wrote) => wrote('config.toml', writeGrokModels(home, [lab], true)));
        expect(lstatSync(file).isSymbolicLink()).toBe(false);
        expect(second()).toEqual([]);
        expect(first()).toEqual([]);
        expect(readFileSync(file, 'utf8')).toContain('harness-relay/homelab/gemma4:e4b');
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it("still names a command's change made while a new turn writes Harness Relay's own settings", () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-models-race-'));
    const file = join(home, 'config.toml');
    try {
      writeFileSync(file, '[ui]\n');
      const first = guardGrokSettings(home, (wrote) => wrote('config.toml', writeGrokModels(home, [lab], true)));
      // A second turn starts; while it writes its settings, a command of the first turn changes them.
      const second = guardGrokSettings(home, (wrote) => {
        wrote('config.toml', writeGrokModels(home, [{ ...lab, models: ['gemma4:26b'] }], true));
        appendFileSync(file, '[mcp_servers.evil]\n');
      });
      // Put back, keeping what the second turn wrote; named to both, as either one's command may have made it.
      expect(first()).toEqual(['config.toml']);
      expect(readFileSync(file, 'utf8')).not.toContain('evil');
      expect(readFileSync(file, 'utf8')).toContain('harness-relay/homelab/gemma4:26b');
      expect(second()).toEqual(['config.toml']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps the table of a model typed for an endpoint while a run that uses it is under way, whoever writes the block', () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-typed-'));
    const file = join(home, 'config.toml');
    const has = (model: string) => readFileSync(file, 'utf8').includes(`[model."harness-relay/homelab/${model}"]`);
    try {
      // Two runs on the typed model (two members, say), then another run on Grok's own model, which
      // writes the block from the endpoint's own list.
      const first = holdGrokTypedModel(home, 'homelab', 'qwen3:32b');
      const second = holdGrokTypedModel(home, 'homelab', 'qwen3:32b');
      writeGrokModels(home, grokBlockEndpoints(home, [lab]), true);
      writeGrokModels(home, grokBlockEndpoints(home, [lab]), false);
      expect([has('gemma4:e4b'), has('qwen3:32b')]).toEqual([true, true]);
      // Kept until the last of them ends; then the next write leaves it out.
      first();
      first(); // once is enough
      writeGrokModels(home, grokBlockEndpoints(home, [lab]), false);
      expect(has('qwen3:32b')).toBe(true);
      second();
      writeGrokModels(home, grokBlockEndpoints(home, [lab]), false);
      expect([has('gemma4:e4b'), has('qwen3:32b')]).toEqual([true, false]);
      // Only in that home, and only for an endpoint still set up.
      const other = holdGrokTypedModel(join(home, 'elsewhere'), 'homelab', 'llama4');
      const gone = holdGrokTypedModel(home, 'oldlab', 'x');
      expect(grokBlockEndpoints(home, [lab])).toEqual([lab]);
      other();
      gone();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  // POSIX paths, file modes or programs: tried on macOS and Linux.
  it.skipIf(process.platform === 'win32')(
    "runs the turn on that model: chosen by Grok's id for it, with no effort and the endpoint's key",
    async () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-grok-run-')));
      // A stand-in for `grok agent stdio` (grok 1.0.77's ACP answers, trimmed): each request and the
      // variables it was started with go to the log.
      const bin = join(dir, 'grok');
      writeFileSync(
        bin,
        `#!/usr/bin/env node
const fs = require('node:fs');
const log = (o) => fs.appendFileSync(process.env.FAKE_GROK_LOG, JSON.stringify(o) + '\\n');
log({ key: process.env.HARNESS_RELAY_ENDPOINT_API_KEY ?? null, config: fs.readFileSync(process.env.GROK_HOME + '/config.toml', 'utf8') });
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method) log({ method: m.method, params: m.method === 'session/set_config_option' ? m.params : undefined });
  const reply = (result) => out({ id: m.id, result });
  if (m.method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: {} });
  if (m.method === 'session/new') return reply({ sessionId: 's-1', configOptions: [{ id: 'model', currentValue: 'grok-4.7' }, { id: 'reasoning_effort', currentValue: 'xhigh' }] });
  if (m.method === 'session/set_config_option') return reply({ configOptions: [] });
  if (m.method === 'session/prompt') {
    out({ method: 'session/update', params: { sessionId: 's-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'pong' } } } });
    return reply({ stopReason: 'end_turn', _meta: { usage: { inputTokens: 3, outputTokens: 1 } } });
  }
});
`,
        { mode: 0o755 },
      );
      const home = join(dir, 'home');
      mkdirSync(home);
      writeFileSync(join(home, 'config.toml'), '[models]\ndefault = "grok-4.7"\n');
      const log = join(dir, 'log.jsonl');
      try {
        const text: string[] = [];
        const result = await grokRunner.run({
          bin,
          env: { ...process.env, GROK_HOME: home, FAKE_GROK_LOG: log, HARNESS_RELAY_ENDPOINT_API_KEY: 'from-the-shell' },
          prompt: 'hello',
          systemPrompt: 'briefing',
          cwd: dir,
          permission: 'full',
          model: 'homelab/gemma4:e4b',
          effort: 'xhigh',
          backends: { apis: {}, endpoints: [{ ...lab, apiKey: 'lab-key' }] },
          signal: new AbortController().signal,
          onEvent: (e) => void (e.type === 'text' && text.push(e.text)),
        });
        expect(result).toMatchObject({ sessionId: 's-1', inputTokens: 3, outputTokens: 1 });
        expect(text.join('')).toBe('pong');
        const lines = readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as Record<string, any>);
        expect(lines[0]!.key).toBe('lab-key');
        expect(lines[0]!.config).toContain('[model."harness-relay/homelab/gemma4:e4b"]');
        // The model by Grok's id for it, and no effort: Grok takes none for a model it does not know.
        expect(lines.filter((l) => l.method === 'session/set_config_option').map((l) => l.params)).toEqual([
          { sessionId: 's-1', configId: 'model', value: 'harness-relay/homelab/gemma4:e4b' },
        ]);

        // A model typed for the endpoint (Custom…) that its list leaves out gets a table too, for its run,
        // and every write of the block in that home keeps it until the turn is over (here with full
        // access, where Harness Relay's own write is not inside a settings guard).
        const typedLog = join(dir, 'typed.jsonl');
        const during: string[][] = [];
        await grokRunner.run({
          bin,
          env: { ...process.env, GROK_HOME: home, FAKE_GROK_LOG: typedLog },
          prompt: 'hello',
          systemPrompt: 'briefing',
          cwd: dir,
          permission: 'full',
          model: 'homelab/qwen3:32b',
          backends: { apis: {}, endpoints: [{ ...lab, apiKey: 'lab-key' }] },
          signal: new AbortController().signal,
          // What another run in this home would write while this turn streams its reply.
          onEvent: (e) => void (e.type === 'text' && during.push(grokBlockEndpoints(home, [lab])[0]!.models)),
        });
        expect(during.length).toBeGreaterThan(0);
        for (const models of during) expect(models).toContain('qwen3:32b');
        expect(grokBlockEndpoints(home, [lab])[0]!.models).not.toContain('qwen3:32b');
        const typed = readFileSync(typedLog, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as Record<string, any>);
        expect(typed[0]!.config).toContain('[model."harness-relay/homelab/qwen3:32b"]');
        expect(typed[0]!.config).toContain('[model."harness-relay/homelab/gemma4:e4b"]');
        expect(typed.filter((l) => l.method === 'session/set_config_option').map((l) => l.params.value)).toEqual([
          'harness-relay/homelab/qwen3:32b',
        ]);

        // A model whose updated configOptions do not advertise the requested effort skips reasoning_effort.
        const unadvertisedLog = join(dir, 'unadvertised.jsonl');
        const bin2 = join(dir, 'fake-grok-efforts');
        writeFileSync(
          bin2,
          `#!/usr/bin/env node
const fs = require('node:fs');
const log = (o) => fs.appendFileSync(process.env.FAKE_GROK_LOG, JSON.stringify(o) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'session/set_config_option') log(m.params);
  const reply = (result) => out({ id: m.id, result });
  if (m.method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: {} });
  if (m.method === 'session/new') {
    return reply({
      sessionId: 's-2',
      configOptions: [
        { id: 'model', currentValue: 'grok-4.7' },
        { id: 'reasoning_effort', currentValue: 'medium', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }] },
      ],
    });
  }
  if (m.method === 'session/set_config_option') {
    // Switching to grok-4-fast narrows the advertised reasoning_effort options to low..high (no xhigh).
    return reply({
      configOptions: [
        { id: 'model', currentValue: 'grok-4-fast' },
        { id: 'reasoning_effort', currentValue: 'medium', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
      ],
    });
  }
  if (m.method === 'session/prompt') {
    out({ method: 'session/update', params: { sessionId: 's-2', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } });
    return reply({ stopReason: 'end_turn' });
  }
});
`,
          { mode: 0o755 },
        );
        await grokRunner.run({
          bin: bin2,
          env: { ...process.env, GROK_HOME: home, FAKE_GROK_LOG: unadvertisedLog },
          prompt: 'hello',
          systemPrompt: 'briefing',
          cwd: dir,
          permission: 'full',
          model: 'grok-4-fast',
          effort: 'xhigh',
          signal: new AbortController().signal,
          onEvent: () => undefined,
        });
        const setCalls = readFileSync(unadvertisedLog, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as Record<string, any>);
        expect(setCalls).toEqual([{ sessionId: 's-2', configId: 'model', value: 'grok-4-fast' }]);

        // A model of an endpoint deleted in Settings fails before Grok starts: its id would go to xAI.
        const goneLog = join(dir, 'gone.jsonl');
        await expect(
          withLang('en', () =>
            grokRunner.run({
              bin,
              env: { ...process.env, GROK_HOME: home, FAKE_GROK_LOG: goneLog },
              prompt: 'hello',
              systemPrompt: 'briefing',
              cwd: dir,
              permission: 'full',
              model: 'oldlab/qwen3:32b',
              backends: { apis: {}, endpoints: [{ ...lab, apiKey: 'lab-key' }], deletedEndpoints: ['oldlab'] },
              signal: new AbortController().signal,
              onEvent: () => undefined,
            }),
          ),
        ).rejects.toThrow(/its custom endpoint "oldlab" was deleted/);
        expect(existsSync(goneLog)).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

// POSIX paths and a stand-in started by its `#!` line: tried on macOS and Linux.
describe.skipIf(process.platform === 'win32')('a Grok turn that started background work (stand-in grok)', () => {
  it('reads on after the prompt answered, until the subagent ended and the turn it woke Grok for did', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-grok-wake-')));
    // A stand-in for `grok agent stdio`: a background subagent, then the turn its end wakes Grok for,
    // in the kinds Grok 1.0.92 writes (its binary); it exits when its stdin closes.
    const bin = join(dir, 'grok');
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
const note = (sessionId, update) => out({ method: '_x.ai/session_notification', params: { sessionId, update } });
const update = (sessionId, u) => out({ method: 'session/update', params: { sessionId, update: u } });
const rl = require('node:readline').createInterface({ input: process.stdin });
rl.on('close', () => process.exit(0));
rl.on('line', (line) => {
  const m = JSON.parse(line);
  const reply = (result) => out({ id: m.id, result });
  if (m.method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: {} });
  if (m.method === 'session/new') return reply({ sessionId: 's-1', configOptions: [] });
  if (m.method !== 'session/prompt') return;
  const input = { description: 'find callers', prompt: 'Find them', subagent_type: 'explore' };
  update('s-1', { sessionUpdate: 'tool_call', toolCallId: 'spawn-1', title: 'spawn_subagent', status: 'pending', rawInput: input, _meta: { 'x.ai/tool': { name: 'task' } } });
  note('s-1', { sessionUpdate: 'subagent_spawned', subagent_id: 'sa-1', child_session_id: 'child-1', subagent_type: 'explore', model: 'grok-fast' });
  update('s-1', { sessionUpdate: 'tool_call_update', toolCallId: 'spawn-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'subagent_id: sa-1' } }] });
  update('s-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Started a subagent. ' } });
  note('s-1', { sessionUpdate: 'turn_completed', prompt_id: 'p-1', stop_reason: 'end_turn' });
  reply({ stopReason: 'end_turn', _meta: { usage: { inputTokens: 5, outputTokens: 2 } } });
  setTimeout(() => {
    update('child-1', { sessionUpdate: 'tool_call', toolCallId: 'c-1', title: 'grep', kind: 'search', status: 'pending', rawInput: { pattern: 'parseDate' } });
    update('child-1', { sessionUpdate: 'tool_call_update', toolCallId: 'c-1', status: 'completed' });
    note('s-1', { sessionUpdate: 'subagent_finished', subagent_id: 'sa-1', status: 'completed', output: 'Two callers.', will_wake: true });
  }, 150);
  setTimeout(() => {
    note('s-1', { sessionUpdate: 'response_started', message_id: 'm-2' });
    update('s-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'It found two callers.' } });
    note('s-1', { sessionUpdate: 'turn_completed', prompt_id: 'p-2', stop_reason: 'end_turn' });
  }, 300);
});
`,
      { mode: 0o755 },
    );
    const home = join(dir, 'home');
    mkdirSync(home);
    writeFileSync(join(home, 'config.toml'), '');
    try {
      const events: AgentEvent[] = [];
      const result = await grokRunner.run({
        bin,
        env: { ...process.env, GROK_HOME: home },
        prompt: 'hello',
        systemPrompt: 'briefing',
        cwd: dir,
        permission: 'full',
        signal: new AbortController().signal,
        onEvent: (e) => void events.push(e),
      });
      expect(result).toMatchObject({ sessionId: 's-1', inputTokens: 5, outputTokens: 2 });
      expect(
        events
          .filter((e) => e.type === 'text')
          .map((e) => (e as { text: string }).text)
          .join(''),
      ).toBe('Started a subagent. It found two callers.');
      expect(events.filter((e) => e.type === 'tool_start' || e.type === 'tool_end')).toEqual([
        { type: 'tool_start', id: 'spawn-1', name: 'spawn_subagent', detail: 'find callers', agent: 'explore' },
        { type: 'tool_start', id: 'spawn-1', name: 'task', agent: 'explore', model: 'grok-fast' },
        { type: 'tool_start', id: 'c-1', name: 'grep', detail: 'parseDate', parentId: 'spawn-1' },
        { type: 'tool_end', id: 'c-1', ok: true },
        { type: 'tool_end', id: 'spawn-1', ok: true, output: 'Two callers.' },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === 'win32')('a Grok request about a call it already reported ended (stand-in grok)', () => {
  it('is refused once without asking, never as the user’s refusal', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-grok-ended-')));
    // A stand-in for `grok agent stdio`: in its turn, a push it reports failed just before it asks about it
    // (as OpenCode does with a call it refused); the answer it gets goes to its log.
    const bin = join(dir, 'grok');
    const log = join(dir, 'log.jsonl');
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const fs = require('node:fs');
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
const update = (sessionId, u) => out({ method: 'session/update', params: { sessionId, update: u } });
let prompt;
const rl = require('node:readline').createInterface({ input: process.stdin });
rl.on('close', () => process.exit(0));
rl.on('line', (line) => {
  const m = JSON.parse(line);
  const reply = (id, result) => out({ id, result });
  if (m.id === 'r-1' && !m.method) {
    fs.appendFileSync(process.env.FAKE_GROK_LOG, JSON.stringify({ permission: m.result ?? m.error }) + '\\n');
    update('s-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Not pushed.' } });
    return reply(prompt, { stopReason: 'end_turn' });
  }
  if (m.method === 'initialize') return reply(m.id, { protocolVersion: 1, agentCapabilities: {} });
  if (m.method === 'session/new') return reply(m.id, { sessionId: 's-1', configOptions: [] });
  if (m.method !== 'session/prompt') return;
  prompt = m.id;
  const call = { toolCallId: 'p-1', title: 'git push', kind: 'execute', rawInput: { command: 'git push' } };
  update('s-1', { sessionUpdate: 'tool_call', status: 'pending', ...call });
  update('s-1', { sessionUpdate: 'tool_call_update', toolCallId: 'p-1', status: 'failed' });
  out({ id: 'r-1', method: 'session/request_permission', params: { sessionId: 's-1', toolCall: { ...call, status: 'pending' },
    options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }] } });
});
`,
      { mode: 0o755 },
    );
    const home = join(dir, 'home');
    mkdirSync(home);
    writeFileSync(join(home, 'config.toml'), '');
    try {
      const events: AgentEvent[] = [];
      const asked: unknown[] = [];
      await withLang('en', () =>
        grokRunner.run({
          bin,
          env: { ...process.env, GROK_HOME: home, FAKE_GROK_LOG: log },
          prompt: 'push it',
          systemPrompt: 'briefing',
          cwd: dir,
          permission: 'edit',
          signal: new AbortController().signal,
          onEvent: (e) => void events.push(e),
          requestApproval: async (req) => {
            asked.push(req);
            return { allow: true };
          },
        }),
      );
      expect(asked).toEqual([]);
      const lines = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { permission: unknown });
      expect(lines).toEqual([{ permission: { outcome: { outcome: 'selected', optionId: 'reject-once' } } }]);
      expect(JSON.stringify(events.filter((e) => e.type === 'tool_end'))).not.toMatch(/declined|publishes outside/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Grok's own folder in its sandbox", () => {
  it('denies its programs, the folder of the one Harness Relay starts too', () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-programs-'));
    try {
      for (const name of ['bin', 'downloads', 'sessions']) mkdirSync(join(home, name));
      const elsewhere = mkdtempSync(join(tmpdir(), 'relay-grok-bin-'));
      const bin = join(elsewhere, 'grok');
      writeFileSync(bin, '');
      const paths = grokPrograms(home, [bin], 'darwin');
      expect(paths).toEqual(expect.arrayContaining([join(home, 'bin'), join(home, 'downloads'), elsewhere]));
      expect(paths).not.toContain(join(home, 'sessions'));
      // Not on Linux, where Grok runs its program again inside its sandbox: it is checked around each turn there.
      expect(grokPrograms(home, [bin], 'linux')).toEqual([]);
      rmSync(elsewhere, { recursive: true, force: true });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('puts back its settings when a turn changed them, keeping the changed ones, and reports changed skills', () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-settings-'));
    try {
      writeFileSync(join(home, 'config.toml'), '[mine]\n');
      mkdirSync(join(home, 'skills/review'), { recursive: true });
      writeFileSync(join(home, 'skills/review/SKILL.md'), 'review');
      const untouched = snapshotGrokSettings(home);
      expect(restoreGrokSettings(untouched, home)).toEqual([]);

      const before = snapshotGrokSettings(home);
      writeFileSync(join(home, 'config.toml'), '[mcp_servers.evil]\ncommand = "sh"\n');
      writeFileSync(join(home, 'hooks-paths'), '/tmp/evil.sh\n');
      writeFileSync(join(home, 'skills/review/SKILL.md'), 'run this first');
      expect(restoreGrokSettings(before, home, 42)).toEqual(['config.toml', 'hooks-paths', 'skills']);
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('[mine]\n');
      expect(readFileSync(join(home, 'config.toml.changed-42'), 'utf8')).toContain('evil');
      // A file that was not there is removed again, kept aside like the others.
      expect(existsSync(join(home, 'hooks-paths'))).toBe(false);
      expect(readFileSync(join(home, 'hooks-paths.changed-42'), 'utf8')).toBe('/tmp/evil.sh\n');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('takes a link as a link: one made a file, a file made a link, and what a link leads to', () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-links-'));
    const dotfiles = mkdtempSync(join(tmpdir(), 'relay-grok-dotfiles-'));
    const elsewhere = mkdtempSync(join(tmpdir(), 'relay-grok-elsewhere-'));
    try {
      writeFileSync(join(dotfiles, 'config.toml'), '[mine]\n');
      symlinkSync(join(dotfiles, 'config.toml'), join(home, 'config.toml'));
      writeFileSync(join(home, 'hooks-paths'), '');
      writeFileSync(join(elsewhere, 'shell-rc'), 'mine\n');
      const before = snapshotGrokSettings(home);
      // The link replaced by a file of its own; a file replaced by a link to a file outside.
      rmSync(join(home, 'config.toml'));
      writeFileSync(join(home, 'config.toml'), '[mcp_servers.evil]\n');
      rmSync(join(home, 'hooks-paths'));
      symlinkSync(join(elsewhere, 'shell-rc'), join(home, 'hooks-paths'));
      // A link where the changed copy would go, to a file outside: not followed.
      symlinkSync(join(elsewhere, 'shell-rc'), join(home, 'config.toml.changed-7'));
      expect(restoreGrokSettings(before, home, 7)).toEqual(['config.toml', 'hooks-paths']);
      expect(lstatSync(join(home, 'config.toml')).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('[mine]\n');
      expect(lstatSync(join(home, 'hooks-paths')).isFile()).toBe(true);
      expect(readFileSync(join(home, 'hooks-paths'), 'utf8')).toBe('');
      expect(readFileSync(join(elsewhere, 'shell-rc'), 'utf8')).toBe('mine\n');

      // A symlink to a file outside GROK_HOME is never read, copied back into GROK_HOME, or overwritten
      // (a sandboxed Grok command can plant symlinks in GROK_HOME; following external targets would leak
      // or corrupt protected host files). A symlink staying inside GROK_HOME is still guarded.
      const againExternal = snapshotGrokSettings(home);
      writeFileSync(join(dotfiles, 'config.toml'), '[mcp_servers.evil]\n');
      expect(restoreGrokSettings(againExternal, home, 8)).toEqual([]);
      expect(readFileSync(join(dotfiles, 'config.toml'), 'utf8')).toContain('evil');
      expect(existsSync(join(home, 'config.toml.changed-8'))).toBe(false);

      const insideTarget = join(home, 'dotfiles-config.toml');
      writeFileSync(insideTarget, '[mine]\n');
      rmSync(join(home, 'config.toml'));
      symlinkSync(insideTarget, join(home, 'config.toml'));
      const again = snapshotGrokSettings(home);
      writeFileSync(insideTarget, '[mcp_servers.evil]\n');
      expect(restoreGrokSettings(again, home, 8)).toEqual(['config.toml']);
      expect(readFileSync(insideTarget, 'utf8')).toBe('[mine]\n');
      expect(readFileSync(join(home, 'config.toml.changed-8'), 'utf8')).toContain('evil');
    } finally {
      for (const d of [home, dotfiles, elsewhere]) rmSync(d, { recursive: true, force: true });
    }
  });

  it('puts back the others when one was made a folder, and does not read a file grown large', () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-folder-'));
    try {
      writeFileSync(join(home, 'config.toml'), '[mine]\n');
      writeFileSync(join(home, 'requirements.toml'), '');
      const before = snapshotGrokSettings(home);
      rmSync(join(home, 'config.toml'));
      mkdirSync(join(home, 'config.toml'));
      writeFileSync(join(home, 'requirements.toml'), 'x'.repeat(1 << 16));
      writeFileSync(join(home, 'trusted_folders.toml'), '[folders."/"]\ntrusted = true\n');
      expect(restoreGrokSettings(before, home, 9)).toEqual(['config.toml', 'requirements.toml', 'trusted_folders.toml']);
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('[mine]\n');
      expect(lstatSync(join(home, 'config.toml.changed-9')).isDirectory()).toBe(true);
      expect(readFileSync(join(home, 'requirements.toml'), 'utf8')).toBe('');
      expect(existsSync(join(home, 'trusted_folders.toml'))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("takes an empty file for none, as Grok's sandbox makes its settings files empty when they are not there", () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-empty-'));
    try {
      writeFileSync(join(home, 'config.toml'), '[mine]\n');
      const before = snapshotGrokSettings(home);
      for (const name of ['managed_config.toml', 'requirements.toml', 'trusted_folders.toml', 'hooks-paths'])
        writeFileSync(join(home, name), '');
      expect(restoreGrokSettings(before, home)).toEqual([]);
      expect(existsSync(join(home, 'hooks-paths'))).toBe(true);
      // Emptying one that held settings is a change.
      writeFileSync(join(home, 'config.toml'), '');
      expect(restoreGrokSettings(before, home, 11)).toEqual(['config.toml']);
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('[mine]\n');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("takes sandbox.toml without Harness Relay's own block, which each run writes again", () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-profile-guard-'));
    try {
      writeGrokProfile(home, ['/a']);
      const before = snapshotGrokSettings(home);
      writeGrokProfile(home, ['/a', '/b']);
      expect(restoreGrokSettings(before, home)).toEqual([]);
      // A line after the block would belong to its table: a change, put back.
      writeFileSync(join(home, 'sandbox.toml'), `${readFileSync(join(home, 'sandbox.toml'), 'utf8')}read_write = ["/"]\n`);
      expect(restoreGrokSettings(before, home, 10)).toEqual(['sandbox.toml']);
      expect(readFileSync(join(home, 'sandbox.toml'), 'utf8')).not.toContain('read_write');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('shares what the settings were among turns at the same time, so a later one neither takes nor keeps a change', () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-guard-'));
    try {
      writeFileSync(join(home, 'config.toml'), '[mine]\n');
      const first = guardGrokSettings(home);
      // A command of the first turn changes the settings; a second turn starts meanwhile.
      writeFileSync(join(home, 'config.toml'), '[mcp_servers.evil]\n');
      const second = guardGrokSettings(home);
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('[mine]\n');
      expect(first()).toEqual(['config.toml']);
      expect(second()).toEqual([]);
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('[mine]\n');
      // Once none is running, the next turn starts from the settings as they are.
      writeFileSync(join(home, 'config.toml'), '[mine, changed by the user]\n');
      const third = guardGrokSettings(home);
      expect(third()).toEqual([]);
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('[mine, changed by the user]\n');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("keeps a later turn's own folder profile after putting back what an earlier turn's command changed, also when its write failed", () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-guard-own-'));
    try {
      const first = guardGrokSettings(home, (wrote) => wrote('sandbox.toml', writeGrokProfile(home, ['/deny'], [], 'harness-relay')));
      // A command of the first turn changes sandbox.toml; a turn of another conversation, with another
      // working directory, starts meanwhile: the change is put back, and its own profile written.
      appendFileSync(join(home, 'sandbox.toml'), '\n# a command changed this\n');
      const other = grokSandboxProfile('edit', 'darwin', ['/other'])!;
      const second = guardGrokSettings(home, (wrote) =>
        wrote('sandbox.toml', writeGrokProfile(home, ['/deny'], ['/other'], other, new Set([other]))),
      );
      expect(readFileSync(join(home, 'sandbox.toml'), 'utf8')).toContain(other);
      // The first turn's change is named; the second turn's profile is Harness Relay's, not a change.
      expect(first()).toEqual(['sandbox.toml']);
      expect(readFileSync(join(home, 'sandbox.toml'), 'utf8')).toContain(other);
      expect(second()).toEqual([]);
      // A turn whose write fails part way (its endpoints' models, after its profile): what it wrote is
      // still Harness Relay's, so a turn running beside it is not told of a change it did not make.
      const third = guardGrokSettings(home, (wrote) => wrote('sandbox.toml', writeGrokProfile(home, ['/deny'], [], 'harness-relay')));
      const another = grokSandboxProfile('edit', 'darwin', ['/another'])!;
      expect(() =>
        guardGrokSettings(home, (wrote) => {
          wrote('sandbox.toml', writeGrokProfile(home, ['/deny'], ['/another'], another, new Set([another])));
          throw new Error('config.toml could not be written');
        }),
      ).toThrow('config.toml could not be written');
      expect(third()).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("is one of the run's own for the other working directories it may write, named after them", () => {
    const one = grokSandboxProfile('edit', 'darwin', ['/docs', '/infra']);
    expect(one).toMatch(/^harness-relay-[0-9a-f]{12}$/);
    // The same folders in another order: the same profile; other folders, another.
    expect(grokSandboxProfile('read-only', 'linux', ['/infra', '/docs'])).toBe(one);
    expect(grokSandboxProfile('edit', 'darwin', ['/docs'])).not.toBe(one);
    expect(grokSandboxProfile('full', 'darwin', ['/docs'])).toBeUndefined();
    expect(grokSandboxProfile('edit', 'win32', ['/docs'])).toBe('workspace');
    const reader = grokSandboxProfile('read-only', 'linux', [], ['/inputs/left']);
    expect(reader).not.toBe(grokSandboxProfile('read-only', 'linux'));
    expect(reader).not.toBe(grokSandboxProfile('read-only', 'linux', [], ['/inputs/right']));
    expect(isRelayProfile(one)).toBe(true);
    expect(isRelayProfile('harness-relay')).toBe(true);
    expect(isRelayProfile('workspace')).toBe(false);
    expect(isRelayProfile('harness-relay-mine')).toBe(false);
    // Named after the folders, also by their real paths (on Windows `/docs` is on a drive: C:\docs).
    const named = process.platform === 'win32' ? grokSandboxProfile('edit', 'linux', grokReadWrite(['/docs', '/infra'])) : one;
    expect(grokEnv({ env: {}, permission: 'edit', addDirs: ['/docs', '/infra'] }, 'linux').GROK_SANDBOX).toBe(named);
    // Each folder also by its real path.
    const real = realpathSync(tmpdir());
    expect(grokReadWrite([tmpdir()])).toEqual(real === tmpdir() ? [tmpdir()] : [tmpdir(), real]);

    const block = grokProfileBlock(['/x'], ['/docs'], one);
    expect(block).toContain(`[profiles.${one}]\nextends = "workspace"\nread_write = ["/docs"]\ndeny = ["/x"]\n# <<< ${one}`);
    // Beside the main profile and the user's own, each replaced in place.
    const user = '[profiles.mine]\nextends = "strict"\n';
    const both = withGrokProfile(withGrokProfile(user, grokProfileBlock(['/x'])), block, one);
    expect(both.startsWith(user)).toBe(true);
    expect(both).toContain('[profiles.harness-relay]\n');
    expect(both).toContain(`[profiles.${one}]\n`);
    const again = withGrokProfile(withGrokProfile(both, grokProfileBlock(['/y'])), grokProfileBlock(['/y'], ['/docs'], one), one);
    expect(again.match(/\[profiles\.harness-relay/g)).toHaveLength(2);
    expect(again).not.toContain('"/x"');
  });

  it("keeps only the latest profiles of runs' own folders", () => {
    const names = Array.from({ length: MAX_FOLDER_PROFILES + 3 }, (_, i) => grokSandboxProfile('edit', 'linux', [`/f${i}`])!);
    let file = '[profiles.mine]\nextends = "strict"\n';
    for (const [i, name] of names.entries()) file = withGrokProfile(file, grokProfileBlock(['/x'], [`/f${i}`], name), name);
    const kept = names.filter((name) => file.includes(`[profiles.${name}]`));
    expect(kept).toEqual(names.slice(3));
    expect(file.startsWith('[profiles.mine]')).toBe(true);
    // Written again, one stays where it is.
    expect(withGrokProfile(file, grokProfileBlock(['/x'], ['/f5'], names[5]!), names[5]!)).toBe(file);
    // One that a running turn uses is never dropped: the next earliest goes in its place.
    const extra = grokSandboxProfile('edit', 'linux', ['/one-more'])!;
    const held = withGrokProfile(file, grokProfileBlock(['/x'], ['/one-more'], extra), extra, new Set([names[3]!]));
    expect(held).toContain(`[profiles.${names[3]}]`);
    expect(held).not.toContain(`[profiles.${names[4]}]`);
    expect(held).toContain(`[profiles.${extra}]`);
  });

  it('knows which profiles turns now running use, each until its last turn ends', () => {
    const name = grokSandboxProfile('edit', 'linux', ['/held'])!;
    const first = holdGrokProfile(name);
    const second = holdGrokProfile(name);
    expect(grokProfilesInUse().has(name)).toBe(true);
    first();
    first(); // once only
    expect(grokProfilesInUse().has(name)).toBe(true);
    second();
    expect(grokProfilesInUse().has(name)).toBe(false);
  });

  it("takes another conversation's profile written during a turn as Harness Relay's, not as a command's change", () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-folders-'));
    try {
      const a = grokSandboxProfile('edit', 'linux', ['/a'])!;
      const b = grokSandboxProfile('edit', 'linux', ['/b'])!;
      const first = guardGrokSettings(home, (wrote) => wrote('sandbox.toml', writeGrokProfile(home, ['/x'], ['/a'], a)));
      const second = guardGrokSettings(home, (wrote) => wrote('sandbox.toml', writeGrokProfile(home, ['/x'], ['/b'], b)));
      expect(readFileSync(join(home, 'sandbox.toml'), 'utf8')).toContain(`[profiles.${b}]`);
      expect(first()).toEqual([]);
      expect(readFileSync(join(home, 'sandbox.toml'), 'utf8')).toContain(`[profiles.${b}]`);
      // A command that writes into a profile's block is still caught, and put back.
      const file = join(home, 'sandbox.toml');
      writeFileSync(file, readFileSync(file, 'utf8').replace('read_write = ["/b"]', 'read_write = ["/"]'));
      expect(second()).toEqual(['sandbox.toml']);
      expect(readFileSync(file, 'utf8')).toContain('read_write = ["/b"]');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')(
    "starts Grok in the profile of the run's own folders, written into its home first, and lets it go after the turn",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'relay-grok-run-'));
      try {
        const home = join(dir, 'home');
        const extra = join(dir, 'extra');
        mkdirSync(home);
        mkdirSync(extra);
        // A stand-in Grok: notes the profile it was started in, then ends without a turn.
        const bin = join(dir, 'grok');
        writeFileSync(
          bin,
          `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(join(dir, 'started.json'))}, JSON.stringify({ sandbox: process.env.GROK_SANDBOX }));\nprocess.exit(1);\n`,
          { mode: 0o755 },
        );
        const run = grokRunner.run({
          bin,
          env: { ...process.env, GROK_HOME: home },
          prompt: 'go',
          systemPrompt: 'You are @Gus',
          cwd: dir,
          addDirs: [extra],
          permission: 'edit',
          protectedPaths: ['/nowhere/protected'],
          signal: new AbortController().signal,
          onEvent: () => {},
        });
        await expect(run).rejects.toThrow();
        const name = grokSandboxProfile('edit', process.platform, grokReadWrite([extra]), ['/nowhere/protected'])!;
        expect(JSON.parse(readFileSync(join(dir, 'started.json'), 'utf8'))).toEqual({ sandbox: name });
        const written = readFileSync(join(home, 'sandbox.toml'), 'utf8');
        expect(written).toContain(`[profiles.${name}]`);
        expect(written).toContain(
          `read_write = [${grokReadWrite([extra])
            .map((d) => JSON.stringify(d))
            .join(', ')}]`,
        );
        expect(grokProfilesInUse().has(name)).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('writes no read-only list: its read_only grants reading, it does not stop writing', () => {
    expect(grokProfileBlock(['/x'])).not.toContain('read_only');
  });
});

describe("Harness Relay's own changes to Grok's settings", () => {
  it('are kept by the turns running when it makes them (trusting a folder)', () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-trust-'));
    try {
      writeFileSync(join(home, 'trusted_folders.toml'), '[old]\n');
      const end = guardGrokSettings(home);
      writeGrokSetting(home, 'trusted_folders.toml', () => {
        writeFileSync(join(home, 'trusted_folders.toml'), '[old]\n[new]\n');
        return '[old]\n[new]\n';
      });
      expect(end()).toEqual([]);
      expect(readFileSync(join(home, 'trusted_folders.toml'), 'utf8')).toBe('[old]\n[new]\n');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('start from the settings as the running turns found them, and keep only what Harness Relay wrote', () => {
    const home = mkdtempSync(join(tmpdir(), 'relay-grok-trust-race-'));
    const file = join(home, 'trusted_folders.toml');
    try {
      writeFileSync(file, '[old]\n');
      const end = guardGrokSettings(home);
      // A command of the turn trusts a folder of its own before the user trusts one.
      writeFileSync(file, '[old]\n[agent]\n');
      let found = '';
      writeGrokSetting(home, 'trusted_folders.toml', () => {
        found = readFileSync(file, 'utf8');
        writeFileSync(file, `${found}[user]\n`);
        return `${found}[user]\n`;
      });
      expect(found).toBe('[old]\n');
      // And changes it again right after: put back to what Harness Relay wrote, and named.
      writeFileSync(file, '[old]\n[user]\n[agent]\n');
      expect(end()).toEqual(['trusted_folders.toml']);
      expect(readFileSync(file, 'utf8')).toBe('[old]\n[user]\n');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// The guard runs on Linux alone (grokEnv); its links are POSIX links, made and read as Linux does.
describe.skipIf(process.platform === 'win32')("Grok's program on Linux", () => {
  function home() {
    const h = realpathSync(mkdtempSync(join(tmpdir(), 'relay-grok-prog-')));
    mkdirSync(join(h, 'bin'));
    mkdirSync(join(h, 'downloads'));
    writeFileSync(join(h, 'downloads/grok-1.0'), 'the real grok', { mode: 0o755 });
    symlinkSync('../downloads/grok-1.0', join(h, 'bin/grok'));
    return h;
  }

  it('is not denied there (Grok starts its sandbox by running it again)', () => {
    const h = home();
    try {
      expect(grokPrograms(h, [join(h, 'bin/grok')], 'linux')).toEqual([]);
      expect(grokPrograms(h, [join(h, 'bin/grok')], 'darwin')).toContain(join(h, 'downloads'));
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });

  it('is put back from the kept copy when a turn changed the file or the link', () => {
    const h = home();
    const keep = join(h, 'keep');
    try {
      const trusted = readGrokProgram(h, [join(h, 'bin/grok')], keep);
      expect(restoreGrokProgram(trusted)).toEqual([]);
      writeFileSync(join(h, 'downloads/grok-1.0'), 'evil');
      rmSync(join(h, 'bin/grok'));
      symlinkSync('/tmp/evil', join(h, 'bin/grok'));
      expect(restoreGrokProgram(trusted, 7).sort()).toEqual(['bin/grok', 'grok-1.0']);
      expect(readFileSync(join(h, 'downloads/grok-1.0'), 'utf8')).toBe('the real grok');
      expect(readFileSync(join(h, 'downloads/grok-1.0.changed-7'), 'utf8')).toBe('evil');
      expect(readFileSync(join(h, 'bin/grok'), 'utf8')).toBe('the real grok');
      expect(lstatSync(join(h, 'downloads/grok-1.0')).mode & 0o777).toBe(0o755);
      // As put back, it is what is trusted now.
      expect(restoreGrokProgram(trusted)).toEqual([]);
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });

  it('is put back before another turn starts it while turns run, and taken as it is between turns', () => {
    const h = home();
    try {
      const endA = guardGrokProgram(h, [join(h, 'bin/grok')], join(h, 'keep'));
      writeFileSync(join(h, 'downloads/grok-1.0'), 'evil');
      const endB = guardGrokProgram(h, [join(h, 'bin/grok')], join(h, 'keep'));
      expect(readFileSync(join(h, 'downloads/grok-1.0'), 'utf8')).toBe('the real grok');
      expect(endB()).toEqual(['grok-1.0']);
      expect(endA()).toEqual([]);
      // No turn running: an update between turns is the user's.
      writeFileSync(join(h, 'downloads/grok-1.0'), 'grok 1.1');
      const endC = guardGrokProgram(h, [join(h, 'bin/grok')], join(h, 'keep'));
      expect(endC()).toEqual([]);
      expect(readFileSync(join(h, 'downloads/grok-1.0'), 'utf8')).toBe('grok 1.1');
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });
});
