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
import { DEFAULT_LIMITS, type ChatMessage, type Conversation, type RunErrorKind, type RunResume } from '../src/shared/types';
import { attemptsOf } from './turnAttempts';

const { CUT_OFF_NOTE, RESENT_NOTE, carryOnNote } = await import('../src/server/prompt');

const CATALOG: ProviderModels = {
  provider: 'claude',
  models: [{ id: 'fable' }, { id: 'opus', efforts: ['low', 'high'] }, { id: 'sonnet', efforts: ['low'] }],
  efforts: ['low', 'high'],
  defaultModel: 'sonnet',
  source: 'builtin',
};

/** An orchestrator that knows the fake CLI's models and accounts, with retries and moves on (as by default). */
function recovering(accounts: string[] | (() => Promise<string[]>) = ['']): InstanceType<typeof Orchestrator> {
  settings.setLimits({ turnRetries: 2, modelSwitches: 2 });
  const o = new Orchestrator(store, new Hub(), settings, {
    context: async () => ({ available: ['claude'], catalog: [], presets: store.listPresets() }),
    models: async () => CATALOG,
    accounts: typeof accounts === 'function' ? accounts : async () => accounts,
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
    // What it missed is given again (the failed attempt was never taken), told it may be in the session already.
    expect(calls[1]!.prompt).toContain('second');
    expect(calls[0]!.prompt).not.toContain(RESENT_NOTE);
    expect(calls[1]!.prompt).toContain(`Note from Harness Relay: ${RESENT_NOTE}`);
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
      'This turn failed on opus: service overloaded or down. It goes on with sonnet.',
    ]);
    // The member keeps its own model; the next turn moves at once, for a while.
    expect(conv.agents[0]!.model).toBe('opus');
    calls.length = 0;
    await withLang('en', () => o.send(conv.id, 'again'));
    await finish(conv.id);
    expect(calls.map((c) => c.model)).toEqual(['sonnet']);
    expect(notices(agentMessages(conv).at(-1)!)).toEqual(['This turn uses sonnet: opus failed a moment ago (service overloaded or down).']);
  });

  it('names the default model that failed, and never moves a member left on it to that same model', async () => {
    const o = recovering();
    settings.setLimits({ turnRetries: 0, modelSwitches: 2 });
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [agents[0]!];
    fake.fail = () => new AgentRunError('API Error: 529 Overloaded');
    await withLang('en', () => o.send(conv.id, 'go'));
    await finish(conv.id);
    // The default (sonnet) ran first; then the other models of its maker, never sonnet again.
    expect(calls.map((c) => c.model)).toEqual([undefined, 'fable', 'opus']);
    expect(notices(agentMessages(conv).at(-1)!)).toEqual([
      'This turn failed on sonnet: service overloaded or down. It goes on with fable.',
      'This turn failed on fable: service overloaded or down. It goes on with opus.',
    ]);
  });

  it('tries a fresh session once a retry failed again in the session it resumed', async () => {
    const o = recovering();
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus' }];
    await o.send(conv.id, 'first');
    await finish(conv.id);
    let failures = 2;
    fake.fail = () => (failures-- > 0 ? new AgentRunError('read ECONNRESET') : undefined);
    calls.length = 0;
    await withLang('en', () => o.send(conv.id, 'second'));
    await finish(conv.id);
    expect(calls.map((c) => [c.model, c.sessionId])).toEqual([
      ['opus', 'session-Alice'],
      ['opus', 'session-Alice'],
      ['opus', undefined],
    ]);
    expect(calls[2]!.prompt).toContain('Here is the group chat so far');
    expect(calls[2]!.prompt).not.toContain(RESENT_NOTE);
    expect(notices(agentMessages(conv).at(-1)!)).toEqual([
      expect.stringContaining('retry 1 of 2'),
      expect.stringContaining('retry 2 of 2'),
    ]);
    expect(agentMessages(conv).at(-1)!.status).toBe('done');
  });

  it('makes exactly the attempts the recovery rules allow when every one fails, whatever the limits', async () => {
    const texts: Partial<Record<RunErrorKind, string>> = {
      connection: 'read ECONNRESET',
      'usage-limit': "You've hit your limit · resets 3pm",
      other: 'the CLI exited with code 1',
    };
    for (const [kind, text] of Object.entries(texts) as [RunErrorKind, string][])
      for (const [retries, switches] of [
        [0, 0],
        [2, 0],
        [0, 2],
        [2, 2],
      ] as const) {
        // Each case on its own: the models an earlier one passed over are passed over no more (`durable_timers`).
        db.exec("DELETE FROM durable_timers WHERE kind = 'model_cooldown'");
        const o = recovering();
        settings.setLimits({ turnRetries: retries, modelSwitches: switches });
        const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
        conv.agents = [{ ...agents[0]!, model: 'opus' }];
        fake.fail = undefined;
        await o.send(conv.id, 'first');
        await finish(conv.id);
        fake.fail = () => new AgentRunError(text);
        calls.length = 0;
        await o.send(conv.id, 'second');
        await finish(conv.id);
        expect(calls.length, `${kind} ${retries} ${switches}`).toBe(attemptsOf(kind, retries, switches));
        expect(agentMessages(conv).at(-1)!.status).toBe('error');
      }
  });

  it('expires at once what its CLI asked and no longer waits for, when an attempt fails', async () => {
    const o = recovering();
    o.retryWaitMs = () => 60_000;
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [agents[0]!];
    await o.send(conv.id, 'first');
    await finish(conv.id);
    // It asked (which counts as doing something): it carries on in its session.
    let asked = false;
    fake.inTurn = async (_name, run) => {
      if (!asked) void run.requestApproval?.({ kind: 'command', detail: 'npm test' });
      asked = true;
    };
    fake.fail = () => new AgentRunError('read ECONNRESET');
    await o.send(conv.id, 'second');
    await vi.waitFor(() => expect(notices(agentMessages(conv).at(-1) ?? { parts: [] })).toHaveLength(1));
    // Waiting for its retry: the card its CLI asked with is over already.
    expect(
      agentMessages(conv)
        .at(-1)!
        .parts.find((p) => p.type === 'approval'),
    ).toMatchObject({ status: 'expired' });
    o.stop(conv.id);
    await finish(conv.id);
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
      "This turn failed on opus (default account): the plan's usage limit. It goes on with opus (Work).",
    ]);
    expect(conv.agentState.a).toMatchObject({ sessionId: 'session-Alice', account: work });

    // While its own account's model is passed over, its turns start on the other account, in the session it has there.
    calls.length = 0;
    await withLang('en', () => o.send(conv.id, 'third'));
    await finish(conv.id);
    expect(calls.map((c) => [c.model, c.sessionId, c.home === defaultHome])).toEqual([['opus', 'session-Alice', false]]);
    expect(calls[0]!.prompt).not.toContain('Here is the group chat so far');
    expect(notices(agentMessages(conv).at(-1)!)).toEqual([
      "This turn uses opus (Work): opus (default account) failed a moment ago (the plan's usage limit).",
    ]);

    // A chat of its own with the same member: moved off the model passed over at once too.
    const other = conversation({ mode: 'roundtable', permission: 'read-only' });
    other.agents = [{ ...agents[0]!, model: 'opus' }];
    calls.length = 0;
    await withLang('en', () => o.send(other.id, 'hello'));
    await finish(other.id);
    expect(calls.map((c) => c.home === defaultHome)).toEqual([false]);
    expect(notices(agentMessages(other).at(-1)!)).toEqual([
      "This turn uses opus (Work): opus (default account) failed a moment ago (the plan's usage limit).",
    ]);

    // Once that is over, back on its own account, in a new session there.
    const now = Date.now();
    o.clock = () => now + 11 * 60_000;
    fake.fail = undefined;
    calls.length = 0;
    await withLang('en', () => o.send(conv.id, 'fourth'));
    await finish(conv.id);
    expect(calls.map((c) => [c.sessionId, c.home === defaultHome])).toEqual([[undefined, true]]);
    expect(notices(agentMessages(conv).at(-1)!)).toEqual([]);

    // Deleting a chat forgets where its members' turns went meanwhile.
    const away = (o as unknown as { movedAway: Map<string, unknown> }).movedAway;
    expect(away.size).toBe(1);
    await o.deleteConversation(other.id);
    expect(away.size).toBe(0);
  });

  it('never brings back a session a fresh retry set aside once the turn moved to another account: none in that home', async () => {
    const work = settings.addAccount('claude', 'Work');
    const o = recovering(['', work]);
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus' }];
    await o.send(conv.id, 'first');
    await finish(conv.id);
    const defaultHome = calls[0]!.home;
    // The session it resumes is gone, so a fresh one is tried; that one meets the plan's usage limit, and so does the
    // other account it moves to (on its model, then on another one there).
    fake.fail = (_name, sessionId) =>
      sessionId === 'session-Alice'
        ? new Error('No conversation found with that session ID')
        : new AgentRunError("You've hit your limit · resets 3pm");
    calls.length = 0;
    // What a crash would leave while it runs in the other account's home.
    const there: { sessionId?: string; account?: string }[] = [];
    fake.inTurn = async (_name, run) => {
      if (run.env?.CLAUDE_CONFIG_DIR !== defaultHome) there.push(new Store(db).get(conv.id)!.agentState.a!);
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await withLang('en', () => o.send(conv.id, 'second'));
      await finish(conv.id);
    } finally {
      warn.mockRestore();
      fake.fail = undefined;
      fake.inTurn = undefined;
    }
    expect(calls.map((c) => [c.sessionId, c.home === defaultHome])).toEqual([
      ['session-Alice', true],
      [undefined, true],
      [undefined, false],
      [undefined, false],
    ]);
    // The default account's session, set aside, is never named in the other account's home: not while it runs there,
    // nor once the turn failed.
    expect(there).toHaveLength(2);
    for (const state of [...there, conv.agentState.a!, new Store(db).get(conv.id)!.agentState.a!]) {
      expect(state.account).toBe(work);
      expect(state.sessionId).toBeUndefined();
    }
  });

  it('ends a move to another account once the user changes the member, as the user guide says to', async () => {
    const work = settings.addAccount('claude', 'Work');
    const o = recovering(['', work]);
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus' }];
    await o.send(conv.id, 'first');
    await finish(conv.id);
    const defaultHome = calls[0]!.home;
    fake.fail = () =>
      calls.at(-1)!.home === defaultHome && calls.at(-1)!.model === 'opus'
        ? new AgentRunError("You've hit your limit · resets 3pm")
        : undefined;
    await o.send(conv.id, 'second');
    await finish(conv.id);
    expect(calls.at(-1)!.home).not.toBe(defaultHome);
    // Another model for the member, or another effort: its turns go back to its own account, on what the user chose.
    conv.agents = [{ ...agents[0]!, model: 'sonnet' }];
    calls.length = 0;
    await withLang('en', () => o.send(conv.id, 'third'));
    await finish(conv.id);
    expect(calls.map((c) => [c.model, c.home === defaultHome])).toEqual([['sonnet', true]]);
    expect(notices(agentMessages(conv).at(-1)!)).toEqual([]);
  });

  it('asks where it may move only once a move comes next, never while retries are left', async () => {
    let asked = 0;
    const o = recovering(async () => {
      asked++;
      return [''];
    });
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus' }];
    let failures = 2;
    fake.fail = () => (failures-- > 0 ? new AgentRunError('read ECONNRESET') : undefined);
    await o.send(conv.id, 'first');
    await finish(conv.id);
    expect(calls).toHaveLength(3);
    expect(asked).toBe(0);
    // Every attempt failing: asked once the retries are used up, to move.
    fake.fail = () => new AgentRunError('read ECONNRESET');
    await o.send(conv.id, 'second');
    await finish(conv.id);
    expect(asked).toBeGreaterThan(0);
  });

  it('keeps its account once it said something, so a sign-in problem there fails the turn', async () => {
    const work = settings.addAccount('claude', 'Work');
    const o = recovering(['', work]);
    const conv = conversation({ mode: 'roundtable', permission: 'read-only' });
    conv.agents = [{ ...agents[0]!, model: 'opus' }];
    await o.send(conv.id, 'first');
    await finish(conv.id);
    fake.inTurn = async (_name, run) => run.onEvent({ type: 'text', text: 'Half of it.' });
    fake.fail = () => new AgentRunError('Invalid API key · Please run /login');
    calls.length = 0;
    await o.send(conv.id, 'second');
    await finish(conv.id);
    expect(calls).toHaveLength(1);
    expect(agentMessages(conv).at(-1)).toMatchObject({ status: 'error' });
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
    // Its turn's own prompt, with nothing new since the attempt that failed, and told to carry on.
    expect(calls[1]!.prompt).toContain('There are no new chat messages since your last turn.');
    expect(calls[1]!.prompt).toContain(`Note from Harness Relay: ${carryOnNote('connection')}`);
    expect(calls[1]!.prompt).not.toContain(RESENT_NOTE);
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
  lang: 'en',
  at: Date.now(),
  ...over,
});

/** A run a server that stopped left in its record (`durable_runs`, still `running`): where its turns stood, its restarts. */
function cutOff(convId: string, resume: RunResume, opts: { resumes?: number; clean?: boolean } = {}): string {
  return store.durable.createRun({ conversationId: convId, origin: 'user', checkpoint: { resume, lang: resume.lang }, ...opts }).id;
}

/** The conversations a restart would carry on: their run's record still `running`, with where its turns stand. */
const resumable = (s = store) => s.durable.interruptedRuns().flatMap((r) => (r.checkpoint.resume ? [r.conversationId] : []));

/** The record a restart would carry on of this conversation's run, read as a new server would. */
const record = (convId: string, s = new Store(db)) =>
  s.durable.interruptedRuns().find((r) => r.conversationId === convId && r.checkpoint.resume);

const later = () => new Promise((r) => setTimeout(r, 5));

describe('a run Harness Relay stopping cut off', () => {
  it('keeps where the turns stand while they run, and nothing once they are over or stopped', async () => {
    const { orchestrator } = await import('./orchestrator-harness');
    const conv = conversation({ mode: 'roundtable' });
    let open!: () => void;
    fake.gates.Alice = new Promise((r) => (open = r));
    await withLang('en', () => orchestrator.send(conv.id, 'go'));
    await vi.waitFor(() => expect(resumable()).toEqual([conv.id]));
    expect(record(conv.id, store)).toMatchObject({
      origin: 'user',
      phase: 'turns',
      resumes: 0,
      clean: false,
      checkpoint: { resume: { mode: 'roundtable', active: ['a'], rest: [{ agentId: 'b' }], round: 1, rounds: 1, lang: 'en' } },
    });
    open();
    await finish(conv.id);
    expect(resumable()).toEqual([]);
    expect(store.durable.listRuns(conv.id)[0]).toMatchObject({ status: 'completed', phase: 'done' });
    expect(store.durable.listRuns(conv.id)[0]!.checkpoint.resume).toBeUndefined();

    fake.gates.Alice = new Promise(() => {});
    await orchestrator.send(conv.id, 'again');
    await vi.waitFor(() => expect(resumable()).toEqual([conv.id]));
    orchestrator.stop(conv.id);
    await finish(conv.id);
    expect(resumable()).toEqual([]);
    expect(store.durable.listRuns(conv.id)[0]).toMatchObject({ status: 'aborted', phase: 'done' });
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
    // Clean only once every CLI is gone (`killAll()`, then `stoppedCleanly()`): a server that dies before is a crash.
    expect(record(conv.id)).toMatchObject({ clean: false, checkpoint: { resume: { active: ['a'] } } });
    orchestrator.stoppedCleanly();
    expect(record(conv.id)).toMatchObject({ clean: true, checkpoint: { resume: { active: ['a'] } } });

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
    expect(record(conv.id)).toBeUndefined();
    // The same run, carried on: one record, counted once, over.
    expect(store.durable.listRuns(conv.id).slice(0, 2)).toMatchObject([{ status: 'completed', resumes: 1 }, { status: 'completed' }]);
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
    cutOff(conv.id, standing({ mode: 'relay', active: ['a'], rest: [{ agentId: 'b', handedBy: 'Alice' }], hopsLeft: 3, at }));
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
    cutOff(conv.id, standing({ mode: 'roundtable', active: ['a'] }), { resumes: DEFAULT_LIMITS.restartResumes });
    let next = restart();
    await next.resumeInterrupted();
    expect(calls).toEqual([]);
    let after = new Store(db).get(conv.id)!;
    expect(record(conv.id)).toBeUndefined();
    expect(textOf(after.messages.at(-1)!)).toBe(
      `Harness Relay stopped while the team was replying. It already carried on by itself ${DEFAULT_LIMITS.restartResumes} times in a row, so this time it waits: press Let the team continue to go on.`,
    );

    settings.setLimits({ restartResumes: 0 });
    cutOff(conv.id, standing({ mode: 'roundtable', active: ['a'], lang: 'zh-TW' }));
    next = restart();
    await next.resumeInterrupted();
    expect(calls).toEqual([]);
    after = new Store(db).get(conv.id)!;
    expect(record(conv.id)).toBeUndefined();
    expect(textOf(after.messages.at(-1)!)).toMatch(/^Harness Relay 停止時團隊正在回覆。/);
  });

  it('leaves alone a run whose mode changed, or whose members all finished', async () => {
    const conv = conversation({ mode: 'roundtable' });
    cutOff(conv.id, standing({ mode: 'parallel', active: ['a', 'b'] }));
    await restart().resumeInterrupted();
    expect(calls).toEqual([]);
    expect(record(conv.id)).toBeUndefined();

    const at = Date.now();
    leave(conv, { id: 'a1', agentId: 'a', agentName: 'Alice', createdAt: at + 1, status: 'done', text: 'ok' });
    cutOff(conv.id, standing({ mode: 'roundtable', active: ['a'], at }));
    await restart().resumeInterrupted();
    expect(calls).toEqual([]);
    expect(record(conv.id)).toBeUndefined();
  });

  it('tells only the member it cut off, and keeps the sessions of those that had finished, in every round', async () => {
    const { orchestrator } = await import('./orchestrator-harness');
    const conv = conversation({ mode: 'roundtable', rounds: 2 });
    await orchestrator.send(conv.id, 'first');
    await finish(conv.id);
    await later();
    const at = Date.now();
    // A crash after Alice's turn ended and before Bob's began: the record still names Alice.
    leave(conv, { id: 'alice-done', agentId: 'a', agentName: 'Alice', createdAt: at + 1, status: 'done', text: 'ok' });
    cutOff(conv.id, standing({ mode: 'roundtable', active: ['a'], rest: [{ agentId: 'b' }], rounds: 2, at }));
    calls.length = 0;
    const next = restart();
    await next.resumeInterrupted();
    await until(next, conv.id);
    expect(calls.map((c) => [c.name, c.sessionId])).toEqual([
      ['Bob', 'session-Bob'],
      ['Alice', 'session-Alice'],
      ['Bob', 'session-Bob'],
    ]);
    for (const c of calls) expect(c.prompt).not.toContain(CUT_OFF_NOTE);
  });

  it('starts nothing while Harness Relay is shutting down again, the record kept as it was', async () => {
    const conv = conversation({ mode: 'roundtable' });
    cutOff(conv.id, standing({ mode: 'roundtable', active: ['a'], rest: [{ agentId: 'b' }] }));
    calls.length = 0;
    const next = restart();
    next.stopAll();
    await next.resumeInterrupted();
    const after = new Store(db).get(conv.id)!;
    expect(record(conv.id)).toMatchObject({ resumes: 0, checkpoint: { resume: { active: ['a'] } } });
    expect(
      after.messages
        .filter((m) => m.author.kind === 'system')
        .map(textOf)
        .filter((n) => n.includes('Harness Relay')),
    ).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('drops the record of a conversation taken for something else meanwhile, so that no later start carries it on', async () => {
    const conv = conversation({ mode: 'roundtable' });
    const id = cutOff(conv.id, standing({ mode: 'roundtable', active: ['a'], rest: [{ agentId: 'b' }] }));
    calls.length = 0;
    const next = restart();
    // A request about to change it (or a command holding its folder): no run of its own.
    (next as unknown as { reserved: Map<string, Promise<void>> }).reserved.set(conv.id, new Promise(() => {}));
    await next.resumeInterrupted();
    expect(record(conv.id)).toBeUndefined();
    expect(store.durable.getRun(id)).toMatchObject({ status: 'aborted', phase: 'done' });
    expect(calls).toEqual([]);
  });

  it('leaves a run started meanwhile alone, its record replacing the one cut off', async () => {
    const conv = conversation({ mode: 'roundtable' });
    const old = cutOff(conv.id, standing({ mode: 'roundtable', active: ['a'], rest: [{ agentId: 'b' }] }));
    const next = restart();
    let open!: () => void;
    fake.gates.Alice = new Promise((r) => (open = r));
    await next.send(conv.id, 'new question');
    expect(store.durable.getRun(old)).toMatchObject({ status: 'aborted' });
    await next.resumeInterrupted();
    // The run going on is left as it is.
    await vi.waitFor(() => expect(record(conv.id)?.id).not.toBe(old));
    expect(record(conv.id)).toBeDefined();
    // Nothing said about carrying on (only git's own note, the folder made a repository).
    const notes = new Store(db)
      .get(conv.id)!
      .messages.filter((m) => m.author.kind === 'system')
      .map(textOf);
    expect(notes.filter((n) => n.includes('Harness Relay'))).toEqual([]);
    open();
    await until(next, conv.id);
    expect(record(conv.id)).toBeUndefined();
    expect(store.durable.listRuns(conv.id)[0]).toMatchObject({ status: 'completed' });
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob']);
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
    cutOff(conv.id, standing({ mode: 'parallel', active: ['a', 'b'], at }), { resumes: 1, clean: true });
    calls.length = 0;
    fake.gates.Bob = new Promise(() => {});
    const next = restart();
    await next.resumeInterrupted();
    await vi.waitFor(() => expect(calls.map((c) => c.name)).toEqual(['Bob']));
    // Counted before it starts: a stop now would find it at 2.
    await vi.waitFor(() => expect(record(conv.id)).toMatchObject({ resumes: 2, clean: false, checkpoint: { resume: { active: ['b'] } } }));
    next.stop(conv.id);
    await until(next, conv.id);
  });
});
