/*
 * A reply's project messages go out together: while that reply is sending (its blocks taken, its writer asked again in
 * the same reply for those it did not send, `asksAgain()`), no task reads any of them, in a turn it starts itself, the
 * user starts or a wake starts, nor is woken by them (`Store.holdSending()`); once it is done they all go out at once
 * (`Store.releaseSending()`), the chats they name woken, also after Harness Relay stops while it is asked again.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
// The harness first: it sets the data folder (where team worktrees go) before any server module reads it.
import {
  Hub,
  Orchestrator,
  SettingsStore,
  Store,
  agentMessages,
  calls,
  conversation,
  db,
  fake,
  finish,
  orchestrator,
  store,
  textOf,
} from './orchestrator-harness';
import { describe, expect, it, vi } from 'vitest';
import { withLang } from '../src/server/i18n';

const REPAIR = 'Harness Relay checked your reply';
// Longer than a project message holds: not sent, so its writer is asked again in the same reply.
const SUMMARY = '摘要'.repeat(4446);

/** A project whose tasks go on by themselves (or wait for the user's review): Alice alone in each of `titles`. */
function project(titles: string[], review?: 'manual') {
  store.createGroup({ id: 'g', name: 'Context' });
  store.setTaskGroup('g', true, 'Improve the context workspace', undefined, review ? { review } : undefined);
  return titles.map((title) => {
    const conv = conversation({ mode: 'relay', permission: 'read-only' });
    conv.title = title;
    conv.agents = [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }];
    store.saveMeta(conv);
    store.moveToGroup(conv.id, 'g');
    return conv;
  });
}

/** A gate a fake run waits at until opened. */
function gate() {
  let open!: () => void;
  const shut = new Promise<void>((r) => (open = r));
  return { shut, open };
}

const runs = () => calls.filter((c) => c.name === 'Alice');
/** The runs given Hooks' messages, or Notes' (a wake's, or any turn's), among the project's messages for their task. */
const tookHooks = () => runs().filter((c) => c.prompt.includes(`<task_message from="thread 'Hooks'`));
const tookNotes = () => runs().filter((c) => c.prompt.includes(`<task_message from="thread 'Notes'`));
const asked = () => runs().some((c) => c.prompt.startsWith(REPAIR));

/**
 * Hooks' reply sends Compare (or every task: `toAll`) "Part A." and a message too long; asked again in the same reply, it
 * sends "Part B.", its run held at `repair` until opened (or stopped). What else a turn says: `others`, by its prompt.
 */
function hooksReply(repair: Promise<void>, o: { others?: Record<string, string>; toAll?: boolean } = {}) {
  const tag = o.toAll ? '<task-message>' : '<task-message to="Compare">';
  fake.reply = (_name, prompt) => {
    if (prompt.startsWith(REPAIR)) return `${tag}Part B.</task-message>`;
    if (!prompt.includes('<user_words>') && prompt.includes('Sum up the hooks'))
      return `Done.\n\n${tag}Part A.</task-message>\n${tag}${SUMMARY}</task-message>`;
    for (const [said, reply] of Object.entries(o.others ?? {})) if (!prompt.includes('<user_words>') && prompt.includes(said)) return reply;
    return 'Read.';
  };
  fake.inTurn = async (_name, run) => {
    // Like a real CLI, it ends when it is stopped.
    if (run.prompt.startsWith(REPAIR))
      await Promise.race([repair, new Promise((r) => run.signal?.addEventListener('abort', r, { once: true }))]);
  };
}

/** Both of Hooks' messages, in one prompt. */
const both = (prompt: string) => prompt.includes('Part A.') && prompt.includes('Part B.');

/** A new server on the same data, as a start after a stop (`test/orchestrator-recovery.test.ts`). */
function restart(): InstanceType<typeof Orchestrator> {
  const o = new Orchestrator(new Store(db), new Hub(), new SettingsStore(db), {
    context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
  });
  o.retryWaitMs = () => 0;
  return o;
}

describe('a reply’s project messages while it is asked again', () => {
  it('starts not the chat they name when its own run ends meanwhile: none is there for it yet; once, with both, after', async () => {
    const [hooks, compare] = project(['Hooks', 'Compare']);
    const repair = gate();
    const busy = gate();
    hooksReply(repair.shut);
    const inTurn = fake.inTurn!;
    fake.inTurn = async (name, o) => {
      if (o.prompt.includes('Look around')) await busy.shut;
      await inTurn(name, o);
    };
    // Compare is at work when Hooks' reply comes.
    await withLang('en', () => orchestrator.send(compare!.id, 'Look around'));
    await vi.waitFor(() => expect(runs()).toHaveLength(1));
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(asked()).toBe(true));
    // "Part A." is on the board, and waits for no task yet: none reads it, nor is woken by it.
    expect(store.taskMessages('g').map((m) => m.text)).toEqual(['Part A.']);
    expect(store.pendingTaskWake(compare!.id)).toBeUndefined();
    expect(store.taskWaiting('g')).toEqual({});
    busy.open();
    await finish(compare!.id);
    expect(tookHooks()).toEqual([]);
    expect(orchestrator.wakeThread(compare!.id)).toBe(false);
    // Hooks' reply done: both go out, and Compare starts once, with both.
    repair.open();
    await finish(hooks!.id);
    await vi.waitFor(() => expect(tookHooks()).toHaveLength(1));
    await finish(compare!.id);
    expect(tookHooks()).toHaveLength(1);
    expect(both(tookHooks()[0]!.prompt)).toBe(true);
    expect(store.get(compare!.id)!.messages.filter((m) => m.taskWake)).toHaveLength(1);
  });

  it('gives a chat another task’s reply wakes meanwhile that reply’s message alone; both of its at its next wake', async () => {
    const [hooks, compare, notes] = project(['Hooks', 'Compare', 'Notes']);
    const repair = gate();
    hooksReply(repair.shut, { others: { 'Write the notes': 'Noted.\n\n<task-message to="Compare">The notes are ready.</task-message>' } });
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(asked()).toBe(true));
    // Notes sends Compare a message by name, and its reply is done while Hooks is asked again: Compare starts with it.
    await withLang('en', () => orchestrator.send(notes!.id, 'Write the notes'));
    await finish(notes!.id);
    await vi.waitFor(() => expect(tookNotes()).toHaveLength(1));
    await finish(compare!.id);
    expect(tookHooks()).toEqual([]);
    // Hooks' reply done: Compare starts again, with both of its messages, and Notes' not again.
    repair.open();
    await finish(hooks!.id);
    await vi.waitFor(() => expect(tookHooks()).toHaveLength(1));
    await finish(compare!.id);
    expect(both(tookHooks()[0]!.prompt)).toBe(true);
    expect(tookHooks()[0]!.prompt).not.toContain('The notes are ready.');
  });

  it('gives a turn the user starts meanwhile none of them, and its next turn both', async () => {
    const [hooks, notes] = project(['Hooks', 'Notes']);
    const repair = gate();
    // To every task: Notes is given them at its turns.
    hooksReply(repair.shut, { toAll: true });
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(asked()).toBe(true));
    // The user writes in Notes while Hooks is asked again: its turn reads none of Hooks' messages.
    await withLang('en', () => orchestrator.send(notes!.id, 'What is new?'));
    await finish(notes!.id);
    const during = runs().find((c) => c.prompt.includes('What is new?'))!;
    expect(during.prompt).not.toMatch(/Part [AB]\./);
    repair.open();
    await finish(hooks!.id);
    // To every task: they start nobody, and Notes reads both at its next turn.
    expect(orchestrator.isRunning(notes!.id)).toBe(false);
    await withLang('en', () => orchestrator.send(notes!.id, 'And now?'));
    await finish(notes!.id);
    expect(both(runs().find((c) => c.prompt.includes('And now?'))!.prompt)).toBe(true);
  });

  it('keeps what the user’s review held waiting for the reply when the project stops asking for reviews meanwhile', async () => {
    const [hooks, compare, notes] = project(['Hooks', 'Compare', 'Notes'], 'manual');
    // Notes' message to Compare waits for the user's review, as do Hooks'.
    fake.reply = (_name, prompt) =>
      prompt.includes('Write the notes') ? 'Noted.\n\n<task-message to="Compare">The notes are ready.</task-message>' : undefined;
    await withLang('en', () => orchestrator.send(notes!.id, 'Write the notes'));
    await finish(notes!.id);
    const repair = gate();
    hooksReply(repair.shut);
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(asked()).toBe(true));
    expect([store.heldTaskMessages('g', notes!.id), store.heldTaskMessages('g', hooks!.id)]).toEqual([1, 1]);
    // The project stops asking for reviews while Hooks is asked again: Notes' message goes out, and Compare starts with it;
    // Hooks' "Part A." waits for Hooks' reply, no longer for the user.
    store.setTaskGroup('g', true, undefined, undefined, { review: 'auto' });
    await withLang('en', () => orchestrator.taskReviewChanged('g'));
    expect([store.heldTaskMessages('g', notes!.id), store.heldTaskMessages('g', hooks!.id)]).toEqual([0, 0]);
    await vi.waitFor(() => expect(tookNotes()).toHaveLength(1));
    await finish(compare!.id);
    expect(tookHooks()).toEqual([]);
    repair.open();
    await finish(hooks!.id);
    await vi.waitFor(() => expect(tookHooks()).toHaveLength(1));
    await finish(compare!.id);
    expect(both(tookHooks()[0]!.prompt)).toBe(true);
  });

  it('sends them as before once the run asking it again is stopped', async () => {
    const [hooks, compare] = project(['Hooks', 'Compare']);
    const repair = gate();
    hooksReply(repair.shut);
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(asked()).toBe(true));
    // The user stops the run that asks.
    orchestrator.stop(hooks!.id);
    await finish(hooks!.id);
    expect(agentMessages(store.get(hooks!.id)!).at(-1)!.status).toBe('done');
    // What it sent goes on: Compare takes "Part A." up.
    await vi.waitFor(() => expect(tookHooks()).toHaveLength(1));
    await finish(compare!.id);
    expect(tookHooks()[0]!.prompt).toContain('Part A.');
    expect(textOf(agentMessages(store.get(compare!.id)!).at(-1)!)).toBe('Read.');
  });

  it('sends them when Harness Relay stops while it is asked again: the chat they name starts with them at the next start', async () => {
    const [hooks, compare] = project(['Hooks', 'Compare']);
    hooksReply(new Promise(() => {}));
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(asked()).toBe(true));
    orchestrator.stopAll();
    await orchestrator.settled(10_000);
    // The reply ended with the server: what it sent went out, and nothing started while Harness Relay stopped.
    expect(store.isSending(hooks!.id)).toBe(false);
    expect(store.pendingTaskWakeThreads().map((t) => t.id)).toEqual([compare!.id]);
    expect(tookHooks()).toEqual([]);
    const next = restart();
    await withLang('en', () => next.resumeInterrupted());
    await vi.waitFor(() => expect(tookHooks()).toHaveLength(1));
    await vi.waitFor(() => expect(next.isRunning(compare!.id)).toBe(false), { timeout: 20_000, interval: 50 });
    expect(tookHooks()[0]!.prompt).toContain('Part A.');
  });

  it('sends them at the next start when the server died while it was asked again (its replies never ended)', async () => {
    const [hooks, compare] = project(['Hooks', 'Compare']);
    hooksReply(new Promise(() => {}));
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(asked()).toBe(true));
    expect(store.pendingTaskWakeThreads()).toEqual([]);
    // The server dies with the reply still sending: the next one, on the same data, sends what it held. (This test's first
    // server, still running, is stopped first: it wakes nobody while it stops, and has nothing left to send.)
    const next = restart();
    expect(store.pendingTaskWakeThreads().map((t) => t.id)).toEqual([compare!.id]);
    orchestrator.stopAll();
    await orchestrator.settled(10_000);
    expect(tookHooks()).toEqual([]);
    await withLang('en', () => next.wakePending());
    await vi.waitFor(() => expect(tookHooks()).toHaveLength(1));
    await vi.waitFor(() => expect(next.isRunning(compare!.id)).toBe(false), { timeout: 20_000, interval: 50 });
    expect(tookHooks()[0]!.prompt).toContain('Part A.');
    expect(store.taskMessages('g', 'all').map((m) => m.text)).toEqual(['Part A.']);
  });

  it("leaves them waiting at the next start while the user's Stop holds the chat they name, until the user goes on there", async () => {
    const [hooks, compare] = project(['Hooks', 'Compare']);
    hooksReply(new Promise(() => {}));
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(asked()).toBe(true));
    // The user's Stop holds Compare (a card's command they stopped there, say), saved with the chat; then the server dies
    // with the reply still sending.
    const held = store.get(compare!.id)!;
    held.heldByStop = true;
    store.saveHeldByStop(held);
    const next = restart();
    const nextStore = (next as unknown as { store: InstanceType<typeof Store> }).store;
    expect(nextStore.get(compare!.id)!.heldByStop).toBe(true);
    orchestrator.stopAll();
    await orchestrator.settled(10_000);
    // The wake at the next start is Harness Relay's own: it waits for the user, nothing started, the messages kept.
    await withLang('en', () => next.wakePending());
    await new Promise((r) => setTimeout(r, 100));
    expect(next.isRunning(compare!.id)).toBe(false);
    expect(tookHooks()).toEqual([]);
    expect(nextStore.pendingTaskWakeThreads().map((t) => t.id)).toEqual([compare!.id]);
    expect(nextStore.get(compare!.id)!.heldByStop).toBe(true);
    // The user goes on there: their message ends the hold, and what was sent goes with that run.
    await withLang('en', () => next.send(compare!.id, 'Go on'));
    await vi.waitFor(() => expect(tookHooks()).toHaveLength(1));
    await vi.waitFor(() => expect(next.isRunning(compare!.id)).toBe(false), { timeout: 20_000, interval: 50 });
    expect(tookHooks()[0]!.prompt).toContain('Part A.');
    expect(nextStore.get(compare!.id)!.heldByStop).toBeUndefined();
  });

  it('wakes the chat an earlier message named, held for the user’s review and let go meanwhile, once the reply is done', async () => {
    const [hooks, compare] = project(['Hooks', 'Compare'], 'manual');
    const repair = gate();
    // Hooks' first reply sends Compare a message by name, which waits for the user's review; its next reply sends every
    // task its two, the second too long.
    hooksReply(repair.shut, { toAll: true, others: { 'First pass': 'Done.\n\n<task-message to="Compare">Early note.</task-message>' } });
    await withLang('en', () => orchestrator.send(hooks!.id, 'First pass'));
    await finish(hooks!.id);
    expect(store.heldTaskMessages('g', hooks!.id)).toBe(1);
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(asked()).toBe(true));
    // The project stops asking for reviews while Hooks is asked again: "Early note." waits for Hooks' reply now, so the
    // wake that letting it go starts finds nothing for Compare yet.
    store.setTaskGroup('g', true, undefined, undefined, { review: 'auto' });
    await withLang('en', () => orchestrator.taskReviewChanged('g'));
    expect(store.heldTaskMessages('g', hooks!.id)).toBe(0);
    expect(orchestrator.isRunning(compare!.id)).toBe(false);
    expect(store.pendingTaskWake(compare!.id)).toBeUndefined();
    // Hooks' reply done: what it held goes out, and the chat "Early note." names starts with it, though this reply named
    // nobody.
    repair.open();
    await finish(hooks!.id);
    await vi.waitFor(() => expect(tookHooks()).toHaveLength(1));
    await finish(compare!.id);
    expect(tookHooks()).toHaveLength(1);
    expect(tookHooks()[0]!.prompt).toContain('Early note.');
    expect(both(tookHooks()[0]!.prompt)).toBe(true);
  });

  it('does not treat a reply cut off when Harness Relay stopped (`interrupted`) as the user’s Stop when waking a project chat', async () => {
    // 1. Cut-off reply (`interrupted: true`) without a hand-back: a named project message wakes the chat.
    const [hooks, cutOffChat] = project(['Hooks', 'Compare']);
    const cutOffMsg = {
      id: 'cut-1',
      author: { kind: 'agent' as const, agentId: 'b' },
      agentName: 'Bob',
      createdAt: 1,
      parts: [{ type: 'text' as const, text: 'Halfway' }],
      status: 'aborted' as const,
      interrupted: true as const,
    };
    cutOffChat!.messages.push(cutOffMsg);
    store.saveMessage(cutOffChat!.id, cutOffMsg);
    store.addTaskMessage('g', {
      from: { threadId: hooks!.id, title: 'Hooks', name: 'Alice' },
      text: 'Named after cut-off',
      to: { threadId: cutOffChat!.id, title: 'Compare' },
    });
    expect(withLang('en', () => orchestrator.wakeThread(cutOffChat!.id))).toBe(true);
    await finish(cutOffChat!.id);
    expect(tookHooks().some((c) => c.prompt.includes('Named after cut-off'))).toBe(true);

    // 2. Cut-off reply handed back at the restart limit (`handBack: 'relay'`): an agent's message still waits on
    // `handedBack()`, while the user's own board message (no `from`) wakes it — whereas a user-stopped reply blocks both.
    const cutOffHanded = conversation({ mode: 'relay', permission: 'read-only' });
    cutOffHanded.title = 'Handed';
    cutOffHanded.agents = cutOffChat!.agents;
    store.saveMeta(cutOffHanded);
    store.moveToGroup(cutOffHanded.id, 'g');
    const cutOff2 = { ...cutOffMsg, id: 'cut-2' };
    const handBackNote = {
      id: 'hb-1',
      author: { kind: 'system' as const },
      createdAt: 2,
      parts: [{ type: 'text' as const, text: 'Did not carry on', handBack: 'relay' as const }],
      status: 'done' as const,
    };
    cutOffHanded.messages.push(cutOff2, handBackNote);
    store.saveMessage(cutOffHanded.id, cutOff2);
    store.saveMessage(cutOffHanded.id, handBackNote);
    store.addTaskMessage('g', {
      from: { threadId: hooks!.id, title: 'Hooks', name: 'Alice' },
      text: 'From agent while handed back',
      to: { threadId: cutOffHanded.id, title: 'Handed' },
    });
    expect(withLang('en', () => orchestrator.wakeThread(cutOffHanded.id))).toBe(false);
    store.addTaskMessage('g', {
      text: 'From user on board',
      to: { threadId: cutOffHanded.id, title: 'Handed' },
    });
    expect(withLang('en', () => orchestrator.wakeThread(cutOffHanded.id))).toBe(true);
    await finish(cutOffHanded.id);
    expect(tookHooks().some((c) => c.prompt.includes('From user on board'))).toBe(true);

    // 3. A reply the user actually stopped (no `interrupted`) still blocks both agent and board-user wakes.
    const userStopped = conversation({ mode: 'relay', permission: 'read-only' });
    userStopped.title = 'Stopped';
    userStopped.agents = cutOffChat!.agents;
    store.saveMeta(userStopped);
    store.moveToGroup(userStopped.id, 'g');
    const stoppedMsg = {
      id: 'stop-1',
      author: { kind: 'agent' as const, agentId: 'b' },
      agentName: 'Bob',
      createdAt: 1,
      parts: [{ type: 'text' as const, text: 'Halfway' }],
      status: 'aborted' as const,
    };
    userStopped.messages.push(stoppedMsg);
    store.saveMessage(userStopped.id, stoppedMsg);
    store.addTaskMessage('g', {
      text: 'Blocked by user stop',
      to: { threadId: userStopped.id, title: 'Stopped' },
    });
    expect(withLang('en', () => orchestrator.wakeThread(userStopped.id))).toBe(false);
  });
});

describe('a project chat’s members replying at once (parallel), each asked again', () => {
  const REPLIES = ['Alice A.', 'Alice B.', 'Bob A.', 'Bob B.'];

  /** Hooks, with Alice and Bob in parallel, and Compare, with Carol; each member's run asking again held at its gate. */
  function team(o: { aliceFails?: boolean } = {}) {
    store.createGroup({ id: 'g', name: 'Context' });
    store.setTaskGroup('g', true, 'Improve the context workspace');
    const chat = (title: string, mode: 'parallel' | 'relay', names: string[]) => {
      const conv = conversation({ mode, permission: 'read-only' });
      conv.title = title;
      conv.agents = names.map((name) => ({ id: name.toLowerCase(), name, provider: 'claude' as const, role: '' }));
      store.saveMeta(conv);
      store.moveToGroup(conv.id, 'g');
      return conv;
    };
    const hooks = chat('Hooks', 'parallel', ['Alice', 'Bob']);
    const compare = chat('Compare', 'relay', ['Carol']);
    const gates = { Alice: gate(), Bob: gate() };
    fake.reply = (name, prompt) => {
      if (name === 'Carol') return 'Read.';
      if (prompt.includes('Once more')) return `<task-message to="Compare">${name} again.</task-message>`;
      if (prompt.startsWith(REPAIR)) return `<task-message to="Compare">${name} B.</task-message>`;
      return `Done.\n\n<task-message to="Compare">${name} A.</task-message>\n<task-message to="Compare">${SUMMARY}</task-message>`;
    };
    fake.inTurn = async (name, run) => {
      if (!run.prompt.startsWith(REPAIR) || (name !== 'Alice' && name !== 'Bob')) return;
      await Promise.race([gates[name].shut, new Promise((r) => run.signal?.addEventListener('abort', r, { once: true }))]);
      if (name === 'Alice' && o.aliceFails) throw new Error('rate limited');
    };
    return { hooks, compare, gates };
  }
  const carol = () => calls.filter((c) => c.name === 'Carol');
  const askedBoth = () => ['Alice', 'Bob'].every((name) => calls.some((c) => c.name === name && c.prompt.startsWith(REPAIR)));
  const ended = (convId: string, agentId: string) =>
    agentMessages(store.get(convId)!).some((m) => m.author.kind === 'agent' && m.author.agentId === agentId && m.status !== 'streaming');

  it('sends what both replies held once the second is done, not when the first is', async () => {
    const { hooks, compare, gates } = team();
    await withLang('en', () => orchestrator.send(hooks.id, 'Go'));
    await vi.waitFor(() => expect(askedBoth()).toBe(true));
    gates.Alice.open();
    await vi.waitFor(() => expect(ended(hooks.id, 'alice')).toBe(true));
    // Bob is still asked again: none of the chat's messages is read yet, Alice's included.
    expect(store.isSending(hooks.id)).toBe(true);
    expect(store.pendingTaskWake(compare.id)).toBeUndefined();
    expect(store.taskWaiting('g')).toEqual({});
    expect(carol()).toEqual([]);
    gates.Bob.open();
    await finish(hooks.id);
    expect(store.isSending(hooks.id)).toBe(false);
    await vi.waitFor(() => expect(carol()).toHaveLength(1));
    await finish(compare.id);
    expect(carol()).toHaveLength(1);
    for (const said of REPLIES) expect(carol()[0]!.prompt).toContain(said);
  });

  it('leaves nothing held when one fails and the other is stopped: the chat’s next replies go out at once', async () => {
    const { hooks, compare, gates } = team({ aliceFails: true });
    await withLang('en', () => orchestrator.send(hooks.id, 'Go'));
    await vi.waitFor(() => expect(askedBoth()).toBe(true));
    // Alice's run asking her again fails: Bob still sends.
    gates.Alice.open();
    await vi.waitFor(() => expect(ended(hooks.id, 'alice')).toBe(true));
    expect(store.isSending(hooks.id)).toBe(true);
    expect(carol()).toEqual([]);
    // The user stops the chat: what both sent goes out, and Compare takes it up.
    orchestrator.stop(hooks.id);
    await finish(hooks.id);
    expect(store.isSending(hooks.id)).toBe(false);
    await vi.waitFor(() => expect(carol()).toHaveLength(1));
    await finish(compare.id);
    for (const said of ['Alice A.', 'Bob A.']) expect(carol()[0]!.prompt).toContain(said);
    // Nothing is left held: the chat's next replies wake Compare as soon as they are done.
    await withLang('en', () => orchestrator.send(hooks.id, 'Once more'));
    await finish(hooks.id);
    expect(store.isSending(hooks.id)).toBe(false);
    await vi.waitFor(() => expect(carol()).toHaveLength(2));
    await finish(compare.id);
    for (const said of ['Alice again.', 'Bob again.']) expect(carol()[1]!.prompt).toContain(said);
  });
});
