/*
 * Harness Relay's own recovery of a member's turn whose model failed (`turnRecovery.ts`: retried on the same model,
 * moved to another model or account), and of a run Harness Relay stopping cut off (`RunResume`: carried on once it
 * starts again).
 */
import { describe, expect, it, vi } from 'vitest';
import type { ProviderModels } from '../src/shared/types';
import {
  AgentRunError,
  Hub,
  Orchestrator,
  SettingsStore,
  Store,
  agentMessages,
  agents,
  calls,
  conversation,
  db,
  fake,
  finish,
  setOrchestrator,
  settings,
  store,
  textOf,
  withLang,
} from './orchestrator-harness';
import type { ChatMessage, Conversation, RunResume } from '../src/shared/types';

const { CUT_OFF_NOTE } = await import('../src/server/prompt');

const CATALOG: ProviderModels = {
  provider: 'claude',
  models: [{ id: 'fable' }, { id: 'opus', efforts: ['low', 'high'] }, { id: 'sonnet', efforts: ['low'] }],
  efforts: ['low', 'high'],
  defaultModel: 'sonnet',
  source: 'builtin',
};

/** An orchestrator that knows the fake CLI's models and accounts, with retries and moves on (as by default). */
function recovering(accounts: string[] = ['']): InstanceType<typeof Orchestrator> {
  settings.setLimits({ turnRetries: 2, modelSwitches: 2 });
  const o = new Orchestrator(store, new Hub(), settings, {
    context: async () => ({ available: ['claude'], catalog: [], presets: store.listPresets() }),
    models: async () => CATALOG,
    accounts: async () => accounts,
  });
  o.retryWaitMs = () => 0;
  setOrchestrator(o);
  return o;
}

const notices = (m: { parts: { type: string; text?: string }[] }) => m.parts.filter((p) => p.type === 'notice').map((p) => p.text!);

describe('a turn whose model fails', () => {
  it('is tried again on the same model and session after a connection error, saying so in the reply', async () => {
    const o = recovering();
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus' }];
    await o.send(conv.id, 'first');
    await finish(conv.id);
    let failures = 1;
    fake.fail = () => (failures-- > 0 ? new AgentRunError('read ECONNRESET') : undefined);
    calls.length = 0;
    await withLang('en', () => o.send(conv.id, 'second'));
    await finish(conv.id);
    expect(calls.map((c) => [c.model, c.sessionId])).toEqual([
      ['opus', 'session-Alice'],
      ['opus', 'session-Alice'],
    ]);
    // What it missed is given again (the failed attempt was never taken), not the carry-on prompt.
    expect(calls[1]!.prompt).toContain('second');
    const reply = agentMessages(conv).at(-1)!;
    expect(reply).toMatchObject({ status: 'done' });
    expect(textOf(reply)).toBe('Alice done');
    expect(notices(reply)).toEqual([expect.stringContaining('trying again on the same model in 0 s (retry 1 of 2)')]);
  });

  it('moves to another model once the retries are used up, and passes the failed one over in the next turns', async () => {
    const o = recovering();
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus', effort: 'high' }];
    fake.fail = () => (calls.at(-1)!.model === 'opus' ? new AgentRunError('API Error: 529 Overloaded') : undefined);
    await withLang('en', () => o.send(conv.id, 'go'));
    await finish(conv.id);
    // 1 + 2 retries on opus, then the account's default model; an effort it does not take becomes the default.
    expect(calls.map((c) => c.model)).toEqual(['opus', 'opus', 'opus', 'sonnet']);
    expect(calls.at(-1)!.effort).toBeUndefined();
    const reply = agentMessages(conv).at(-1)!;
    expect(reply.status).toBe('done');
    expect(notices(reply)).toEqual([
      expect.stringContaining('retry 1 of 2'),
      expect.stringContaining('retry 2 of 2'),
      'opus failed (service overloaded or down); this turn goes on with sonnet.',
    ]);
    // The member keeps its own model; the next turn moves at once, for a while.
    expect(conv.agents[0]!.model).toBe('opus');
    calls.length = 0;
    await withLang('en', () => o.send(conv.id, 'again'));
    await finish(conv.id);
    expect(calls.map((c) => c.model)).toEqual(['sonnet']);
    expect(notices(agentMessages(conv).at(-1)!)).toEqual([
      'opus failed a moment ago (service overloaded or down); this turn uses sonnet instead.',
    ]);
  });

  it('moves at once, without a retry, for a usage limit: to the same model on another account, with a new session', async () => {
    const work = settings.addAccount('claude', 'Work');
    const o = recovering(['', work]);
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus' }];
    await o.send(conv.id, 'first');
    await finish(conv.id);
    const defaultHome = calls[0]!.home;
    fake.fail = () => (calls.at(-1)!.home === defaultHome ? new AgentRunError("You've hit your limit · resets 3pm") : undefined);
    calls.length = 0;
    await withLang('en', () => o.send(conv.id, 'second'));
    await finish(conv.id);
    expect(calls.map((c) => [c.model, c.sessionId])).toEqual([
      ['opus', 'session-Alice'],
      ['opus', undefined],
    ]);
    expect(calls[1]!.home).not.toBe(defaultHome);
    // A new session in the other account's home: the whole chat.
    expect(calls[1]!.prompt).toContain('Here is the group chat so far');
    expect(notices(agentMessages(conv).at(-1)!)).toEqual([
      "opus (default account) failed (the plan's usage limit); this turn goes on with opus (Work).",
    ]);
    expect(conv.agentState.a).toMatchObject({ sessionId: 'session-Alice', account: work });
  });

  it('carries on in its session when it fails after saying something, keeping what it said', async () => {
    const o = recovering();
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus' }];
    await o.send(conv.id, 'first');
    await finish(conv.id);
    let failures = 1;
    fake.inTurn = async (_name, run) => {
      if (failures > 0) run.onEvent({ type: 'text', text: 'Half of it. ' });
    };
    fake.fail = () => (failures-- > 0 ? new AgentRunError('stream disconnected before completion') : undefined);
    calls.length = 0;
    await o.send(conv.id, 'second');
    await finish(conv.id);
    expect(calls.map((c) => c.sessionId)).toEqual(['session-Alice', 'session-Alice']);
    expect(calls[1]!.prompt).toMatch(/^Your reply was cut off by a connection error/);
    expect(calls[1]!.prompt).not.toContain('second');
    const reply = agentMessages(conv).at(-1)!;
    expect(reply.status).toBe('done');
    expect(textOf(reply)).toBe('Half of it. Alice done');
    // The message it was given counts as given.
    calls.length = 0;
    await o.send(conv.id, 'third');
    await finish(conv.id);
    expect(calls[0]!.prompt).not.toContain('second');
  });

  it('fails as it is after saying something with no session to carry on in, for an error of no known kind, and once moves run out', async () => {
    const o = recovering();
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus' }];
    // Its first turn: no session yet.
    fake.inTurn = async (_name, run) => run.onEvent({ type: 'text', text: 'Half of it.' });
    fake.fail = () => new AgentRunError('socket hang up');
    await o.send(conv.id, 'one');
    await finish(conv.id);
    expect(calls).toHaveLength(1);
    expect(agentMessages(conv).at(-1)).toMatchObject({ status: 'error', error: 'socket hang up' });

    fake.inTurn = undefined;
    fake.fail = () => new AgentRunError('the CLI exited with code 1');
    calls.length = 0;
    await o.send(conv.id, 'two');
    await finish(conv.id);
    expect(calls).toHaveLength(1);

    // Always overloaded: 1 + 2 retries + 2 moves, then it fails.
    fake.fail = () => new AgentRunError('Overloaded');
    calls.length = 0;
    await o.send(conv.id, 'three');
    await finish(conv.id);
    expect(calls.map((c) => c.model)).toEqual(['opus', 'opus', 'opus', 'sonnet', 'fable']);
    expect(agentMessages(conv).at(-1)).toMatchObject({ status: 'error', error: 'Overloaded' });
  });

  it('is never tried again once stopped, also while it waits for a retry', async () => {
    const o = recovering();
    o.retryWaitMs = () => 60_000;
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [agents[0]!];
    fake.fail = () => new AgentRunError('Overloaded');
    await o.send(conv.id, 'go');
    await vi.waitFor(() => expect(notices(agentMessages(conv).at(-1) ?? { parts: [] })).toHaveLength(1));
    o.stop(conv.id);
    await finish(conv.id);
    expect(calls).toHaveLength(1);
    expect(agentMessages(conv).at(-1)).toMatchObject({ status: 'aborted' });
    expect(agentMessages(conv).at(-1)!.interrupted).toBeUndefined();
  });

  it('does nothing of the kind with both limits at 0', async () => {
    const o = recovering();
    settings.setLimits({ turnRetries: 0, modelSwitches: 0 });
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus' }];
    fake.fail = () => new AgentRunError('Overloaded');
    await o.send(conv.id, 'go');
    await finish(conv.id);
    expect(calls).toHaveLength(1);
    expect(notices(agentMessages(conv).at(-1)!)).toEqual([]);
  });
});

/** Harness Relay starting again on the same database: a store, settings and orchestrator of its own. */
function restart(): InstanceType<typeof Orchestrator> {
  const o = new Orchestrator(new Store(db), new Hub(), new SettingsStore(db), {
    context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
  });
  o.retryWaitMs = () => 0;
  return o;
}

async function until(o: InstanceType<typeof Orchestrator>, id: string): Promise<void> {
  await vi.waitFor(() => expect(o.isRunning(id)).toBe(false), { timeout: 20_000, interval: 50 });
}

/** A member's reply as a server that stopped left it, kept as the conversation's own. */
function leave(conv: Conversation, m: Omit<ChatMessage, 'author' | 'parts'> & { agentId: string; text?: string }): void {
  const { agentId, text, ...rest } = m;
  const msg: ChatMessage = { ...rest, author: { kind: 'agent', agentId }, parts: text ? [{ type: 'text', text }] : [] };
  conv.messages.push(msg);
  store.saveMessage(conv.id, msg, true);
}

/** Where the turns stood, as a server that stopped while they ran left it. */
const standing = (over: Partial<RunResume> & Pick<RunResume, 'mode' | 'active'>): RunResume => ({
  rest: [],
  participants: ['a', 'b'],
  round: 1,
  rounds: 1,
  resumes: 0,
  lang: 'en',
  at: Date.now(),
  ...over,
});

const later = () => new Promise((r) => setTimeout(r, 5));

describe('a run Harness Relay stopping cut off', () => {
  it('keeps where the turns stand while they run, and nothing once they are over or stopped', async () => {
    const { orchestrator } = await import('./orchestrator-harness');
    const conv = conversation({ mode: 'roundtable' });
    let open!: () => void;
    fake.gates.Alice = new Promise((r) => (open = r));
    await withLang('en', () => orchestrator.send(conv.id, 'go'));
    await vi.waitFor(() => expect(store.resumable()).toEqual([conv.id]));
    expect(conv.resume).toMatchObject({
      mode: 'roundtable',
      active: ['a'],
      rest: [{ agentId: 'b' }],
      round: 1,
      rounds: 1,
      resumes: 0,
      lang: 'en',
    });
    expect(conv.resume!.clean).toBeUndefined();
    open();
    await finish(conv.id);
    expect(store.resumable()).toEqual([]);
    expect(conv.resume).toBeUndefined();

    fake.gates.Alice = new Promise(() => {});
    await orchestrator.send(conv.id, 'again');
    await vi.waitFor(() => expect(store.resumable()).toEqual([conv.id]));
    orchestrator.stop(conv.id);
    await finish(conv.id);
    expect(store.resumable()).toEqual([]);
    expect(agentMessages(conv).at(-1)).toMatchObject({ status: 'aborted' });
    expect(agentMessages(conv).at(-1)!.interrupted).toBeUndefined();
  });

  it('carries on after a shutdown: the member cut off in its session, told so, then the rest', async () => {
    const { orchestrator } = await import('./orchestrator-harness');
    const conv = conversation({ mode: 'roundtable' });
    await orchestrator.send(conv.id, 'first');
    await finish(conv.id);
    fake.gates.Alice = new Promise(() => {});
    await withLang('en', () => orchestrator.send(conv.id, 'second'));
    await vi.waitFor(() => expect(calls.filter((c) => c.name === 'Alice')).toHaveLength(2));
    orchestrator.stopAll();
    await orchestrator.settled(10_000);
    const cut = agentMessages(conv).at(-1)!;
    expect(cut).toMatchObject({ agentName: 'Alice', status: 'aborted', interrupted: true });
    expect(conv.resume).toMatchObject({ active: ['a'], clean: true });

    fake.gates = {};
    calls.length = 0;
    const next = restart();
    await next.resumeInterrupted();
    await until(next, conv.id);
    expect(calls.map((c) => [c.name, c.sessionId])).toEqual([
      ['Alice', 'session-Alice'],
      ['Bob', 'session-Bob'],
    ]);
    expect(calls[0]!.prompt).toContain(CUT_OFF_NOTE);
    expect(calls[1]!.prompt).not.toContain(CUT_OFF_NOTE);
    const after = new Store(db).get(conv.id)!;
    expect(after.messages.find((m) => m.id === cut.id)).toMatchObject({ status: 'aborted', interrupted: true });
    expect(after.messages.filter((m) => m.author.kind === 'system').map(textOf)).toContain(
      'Harness Relay stopped while the team was replying; carrying on now with @Alice, @Bob.',
    );
    expect(
      agentMessages(after)
        .slice(-2)
        .map((m) => [m.agentName, m.status]),
    ).toEqual([
      ['Alice', 'done'],
      ['Bob', 'done'],
    ]);
    expect(after.resume).toBeUndefined();
  });

  it('after a crash, starts the member cut off in a fresh session with the whole history, and leaves its replies marked', async () => {
    const { orchestrator } = await import('./orchestrator-harness');
    const conv = conversation({ mode: 'relay' });
    await orchestrator.send(conv.id, 'first');
    await finish(conv.id);
    expect(conv.agentState.a!.sessionId).toBe('session-Alice');
    await later();
    const at = Date.now();
    // As a server that died mid-turn leaves it: the reply still streaming, where the turns stood not marked clean.
    leave(conv, { id: 'cut', agentId: 'a', agentName: 'Alice', createdAt: at + 1, status: 'streaming' });
    store.saveResume(conv.id, standing({ mode: 'relay', active: ['a'], rest: [{ agentId: 'b', handedBy: 'Alice' }], hopsLeft: 3, at }));
    calls.length = 0;
    const next = restart();
    // The new server's store marks what was streaming as cut off.
    expect(new Store(db).get(conv.id)!.messages.find((m) => m.id === 'cut')).toMatchObject({ status: 'aborted', interrupted: true });
    await next.resumeInterrupted();
    await until(next, conv.id);
    expect(calls.map((c) => [c.name, c.sessionId])).toEqual([
      ['Alice', undefined],
      ['Bob', undefined],
    ]);
    expect(calls[0]!.prompt).toContain('Here is the group chat so far');
    expect(calls[0]!.prompt).toContain(CUT_OFF_NOTE);
    expect(calls[1]!.prompt).toContain('@Alice handed the floor to you');
  });

  it('does not carry on past the limit in a row, nor at 0, and says to Continue', async () => {
    const conv = conversation({ mode: 'roundtable' });
    store.saveResume(conv.id, standing({ mode: 'roundtable', active: ['a'], resumes: 2 }));
    let next = restart();
    await next.resumeInterrupted();
    expect(calls).toEqual([]);
    let after = new Store(db).get(conv.id)!;
    expect(after.resume).toBeUndefined();
    expect(textOf(after.messages.at(-1)!)).toBe(
      'Harness Relay stopped while the team was replying. It already carried on by itself 2 times in a row, so this time it waits: press Continue to go on.',
    );

    settings.setLimits({ restartResumes: 0 });
    store.saveResume(conv.id, standing({ mode: 'roundtable', active: ['a'], lang: 'zh-TW' }));
    next = restart();
    await next.resumeInterrupted();
    expect(calls).toEqual([]);
    after = new Store(db).get(conv.id)!;
    expect(after.resume).toBeUndefined();
    expect(textOf(after.messages.at(-1)!)).toMatch(/^Harness Relay 停止時團隊正在回覆。/);
  });

  it('leaves alone a run whose mode changed, or whose members all finished', async () => {
    const conv = conversation({ mode: 'roundtable' });
    store.saveResume(conv.id, standing({ mode: 'parallel', active: ['a', 'b'] }));
    await restart().resumeInterrupted();
    expect(calls).toEqual([]);
    expect(new Store(db).get(conv.id)!.resume).toBeUndefined();

    const at = Date.now();
    leave(conv, { id: 'a1', agentId: 'a', agentName: 'Alice', createdAt: at + 1, status: 'done', text: 'ok' });
    store.saveResume(conv.id, standing({ mode: 'roundtable', active: ['a'], at }));
    await restart().resumeInterrupted();
    expect(calls).toEqual([]);
    expect(new Store(db).get(conv.id)!.resume).toBeUndefined();
  });

  it('counts each restart it carries on, and leaves a parallel member that finished alone', async () => {
    const { orchestrator } = await import('./orchestrator-harness');
    const conv = conversation({ mode: 'parallel', permission: 'read-only' });
    await orchestrator.send(conv.id, 'first');
    await finish(conv.id);
    await later();
    const at = Date.now();
    // Alice answered after the round started; Bob was cut off.
    leave(conv, { id: 'alice-done', agentId: 'a', agentName: 'Alice', createdAt: at + 1, status: 'done', text: 'ok' });
    leave(conv, { id: 'bob-cut', agentId: 'b', agentName: 'Bob', createdAt: at + 2, status: 'streaming' });
    store.saveResume(conv.id, standing({ mode: 'parallel', active: ['a', 'b'], resumes: 1, clean: true, at }));
    calls.length = 0;
    fake.gates.Bob = new Promise(() => {});
    const next = restart();
    await next.resumeInterrupted();
    await vi.waitFor(() => expect(calls.map((c) => c.name)).toEqual(['Bob']));
    // Counted before it starts: a stop now would find it at 2.
    expect(new Store(db).get(conv.id)!.resume).toMatchObject({ active: ['b'], resumes: 2 });
    next.stop(conv.id);
    await until(next, conv.id);
  });
});
