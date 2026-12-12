/*
 * A project message starts the chat it names only once the reply that sent it is done: while that reply's writer is
 * asked again in the same reply (`asksAgain()`), its other messages still to come, no chat starts on part of them,
 * however its wake comes (its own run ending, another task's reply, the user's approval).
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
// The harness first: it sets the data folder (where team worktrees go) before any server module reads it.
import { agentMessages, calls, conversation, fake, finish, orchestrator, store, textOf } from './orchestrator-harness';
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
/** The runs given the project's messages to Compare (a wake's, or any turn's). */
const tookMessages = () => runs().filter((c) => /Part A\.|The notes are ready\./.test(c.prompt));

/**
 * Hooks' reply sends Compare "Part A." and a message too long; asked again in the same reply, it sends "Part B.", held
 * at `repair` until opened. What else a turn says: `others`, by what its prompt holds.
 */
function hooksReply(repair: Promise<void>, others: Record<string, string> = {}) {
  fake.reply = (_name, prompt) => {
    if (prompt.startsWith(REPAIR)) return '<task-message to="Compare">Part B.</task-message>';
    if (prompt.includes('Sum up the hooks'))
      return `Done.\n\n<task-message to="Compare">Part A.</task-message>\n<task-message to="Compare">${SUMMARY}</task-message>`;
    for (const [asked, said] of Object.entries(others)) if (prompt.includes(asked)) return said;
    return 'Read.';
  };
  fake.inTurn = async (_name, o) => {
    // Like a real CLI, it ends when it is stopped.
    if (o.prompt.startsWith(REPAIR))
      await Promise.race([repair, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
  };
}

describe('a project message’s wake while the reply that sent it is asked again', () => {
  it('does not start the chat it names when that chat’s own run ends meanwhile: it starts once, with all the reply sent', async () => {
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
    // Hooks is asked again, and waits there.
    await vi.waitFor(() => expect(runs().some((c) => c.prompt.startsWith(REPAIR))).toBe(true));
    expect(store.pendingTaskWake(compare!.id)).toBeDefined();
    // Compare's run ends meanwhile: it does not start on "Part A." alone.
    busy.open();
    await finish(compare!.id);
    expect(tookMessages()).toEqual([]);
    expect(orchestrator.wakeThread(compare!.id)).toBe(false);
    // Hooks' reply done: Compare starts once, with both.
    repair.open();
    await finish(hooks!.id);
    await vi.waitFor(() => expect(tookMessages()).toHaveLength(1));
    await finish(compare!.id);
    expect(tookMessages()).toHaveLength(1);
    expect(tookMessages()[0]!.prompt).toContain('Part A.');
    expect(tookMessages()[0]!.prompt).toContain('Part B.');
    expect(store.get(compare!.id)!.messages.filter((m) => m.taskWake)).toHaveLength(1);
  });

  it('does not start it when another task’s reply wakes the project’s chats meanwhile: once, with both replies’ messages', async () => {
    const [hooks, compare, notes] = project(['Hooks', 'Compare', 'Notes']);
    const repair = gate();
    hooksReply(repair.shut, { 'Write the notes': 'Noted.\n\n<task-message to="Compare">The notes are ready.</task-message>' });
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(runs().some((c) => c.prompt.startsWith(REPAIR))).toBe(true));
    // Notes sends Compare a message by name, and its reply is done while Hooks is asked again.
    await withLang('en', () => orchestrator.send(notes!.id, 'Write the notes'));
    await finish(notes!.id);
    expect(tookMessages()).toEqual([]);
    expect(orchestrator.isRunning(compare!.id)).toBe(false);
    repair.open();
    await finish(hooks!.id);
    await vi.waitFor(() => expect(tookMessages()).toHaveLength(1));
    await finish(compare!.id);
    expect(tookMessages()).toHaveLength(1);
    for (const said of ['Part A.', 'Part B.', 'The notes are ready.']) expect(tookMessages()[0]!.prompt).toContain(said);
  });

  it('does not start it when the project stops waiting for the user’s review meanwhile: what was held goes out, and it starts once, with all', async () => {
    const [hooks, compare, notes] = project(['Hooks', 'Compare', 'Notes'], 'manual');
    // Notes' message to Compare waits for the user's review, as does what Hooks sends.
    fake.reply = (_name, prompt) =>
      prompt.includes('Write the notes') ? 'Noted.\n\n<task-message to="Compare">The notes are ready.</task-message>' : undefined;
    await withLang('en', () => orchestrator.send(notes!.id, 'Write the notes'));
    await finish(notes!.id);
    const repair = gate();
    hooksReply(repair.shut);
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(runs().some((c) => c.prompt.startsWith(REPAIR))).toBe(true));
    expect([store.heldTaskMessages('g', notes!.id), store.heldTaskMessages('g', hooks!.id)]).toEqual([1, 1]);
    // The project stops asking for reviews while Hooks is asked again: all that was held goes out, "Part A." too, and
    // Compare waits for the rest of Hooks' reply.
    store.setTaskGroup('g', true, undefined, undefined, { review: 'auto' });
    await withLang('en', () => orchestrator.taskReviewChanged('g'));
    expect([store.heldTaskMessages('g', notes!.id), store.heldTaskMessages('g', hooks!.id)]).toEqual([0, 0]);
    expect(store.pendingTaskWake(compare!.id)).toBeDefined();
    expect(orchestrator.isRunning(compare!.id)).toBe(false);
    repair.open();
    await finish(hooks!.id);
    await vi.waitFor(() => expect(tookMessages()).toHaveLength(1));
    await finish(compare!.id);
    expect(tookMessages()).toHaveLength(1);
    for (const said of ['Part A.', 'Part B.', 'The notes are ready.']) expect(tookMessages()[0]!.prompt).toContain(said);
  });

  it('starts a chat whose wake it kept waiting once it is done, though it named nobody: every chat it kept is tried again', async () => {
    const [hooks, compare, notes] = project(['Hooks', 'Compare', 'Notes']);
    const repair = gate();
    hooksReply(repair.shut, { 'Write the notes': 'Noted.\n\n<task-message to="Compare">The notes are ready.</task-message>' });
    // Hooks writes to every task, never to one by name.
    const reply = fake.reply!;
    fake.reply = (name, prompt) => {
      const said = reply(name, prompt);
      return prompt.includes('Write the notes') ? said : said?.replaceAll('<task-message to="Compare">', '<task-message>');
    };
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(runs().some((c) => c.prompt.startsWith(REPAIR))).toBe(true));
    // Notes' reply wakes Compare by name while Hooks is asked again: Compare would take "Part A." too, so it waits.
    await withLang('en', () => orchestrator.send(notes!.id, 'Write the notes'));
    await finish(notes!.id);
    expect(orchestrator.isRunning(compare!.id)).toBe(false);
    repair.open();
    await finish(hooks!.id);
    // Compare's runs: the one given Notes' message (Notes' own turn, which the user started, read "Part A." as any turn does).
    const compares = () => runs().filter((c) => c.prompt.includes('The notes are ready.'));
    await vi.waitFor(() => expect(compares()).toHaveLength(1));
    await finish(compare!.id);
    expect(compares()).toHaveLength(1);
    for (const said of ['Part A.', 'Part B.']) expect(compares()[0]!.prompt).toContain(said);
    expect(store.get(compare!.id)!.messages.filter((m) => m.taskWake)).toHaveLength(1);
  });

  it('starts it as before once the reply asked again is stopped', async () => {
    const [hooks, compare] = project(['Hooks', 'Compare']);
    const repair = gate();
    hooksReply(repair.shut);
    await withLang('en', () => orchestrator.send(hooks!.id, 'Sum up the hooks'));
    await vi.waitFor(() => expect(runs().some((c) => c.prompt.startsWith(REPAIR))).toBe(true));
    // The user stops the run that asks.
    orchestrator.stop(hooks!.id);
    await finish(hooks!.id);
    expect(agentMessages(store.get(hooks!.id)!).at(-1)!.status).toBe('done');
    // What it sent goes on: Compare takes "Part A." up.
    await vi.waitFor(() => expect(tookMessages()).toHaveLength(1));
    await finish(compare!.id);
    expect(tookMessages()[0]!.prompt).toContain('Part A.');
    expect(textOf(agentMessages(store.get(compare!.id)!).at(-1)!)).toBe('Read.');
  });
});
