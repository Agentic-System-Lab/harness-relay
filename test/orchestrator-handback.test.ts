/*
 * Harness Relay stopping the team at one of its limits and handing the chat back to the user: the relay's
 * handoffs running out marks its note, the chat needs the user (the sidebar's summary, in memory and read again
 * from the database, the alert rule the page, push and the inbox share) until a message or a reply comes, and a
 * project's chat handed back waits for the user: Relay's own project wake does not start it, the user's own
 * message from the board does.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
// The harness first: it sets the data folder (where team worktrees go) before any server module reads it.
import { Store, agentMessages, conversation, db, fake, finish, orchestrator, store, textOf, withLang } from './orchestrator-harness';
import { describe, expect, it } from 'vitest';
import { handBackNote, handedBack } from '../src/shared/handBack';
import { AlertTracker, alertDetail, needsOf } from '../src/shared/notify';
import type { Conversation, ConversationSummary } from '../src/shared/types';

/** The conversation as the sidebar gets it: from memory (`live`), or read again from the database (as after a restart). */
function summary(conv: Conversation, from: 'live' | 'stored' = 'live'): ConversationSummary {
  if (from === 'stored') store.flush(conv.id);
  const list = (from === 'live' ? store : new Store(db)).list((id) => orchestrator.isRunning(id));
  return list.find((c) => c.id === conv.id)!;
}

describe('a team Harness Relay stopped at one of its limits', () => {
  it('at the relay limit: its note hands the chat back, which needs the user (one alert, not a reply done) until Let the team continue', () =>
    withLang('en', async () => {
      const conv = conversation({ mode: 'relay', permission: 'read-only', maxHops: 1 });
      // Alice hands off to Bob, but one handoff is all the run has.
      fake.reply = (name) => (name === 'Alice' ? '@Bob over to you.' : undefined);
      const alerts = new AlertTracker();
      alerts.next(store.list((id) => orchestrator.isRunning(id)));
      await orchestrator.send(conv.id, 'question');
      await finish(conv.id);

      const note = conv.messages.at(-1)!;
      expect(note.author.kind).toBe('system');
      expect(textOf(note)).toBe('Reached the relay limit (1 hand-offs); back to you. Press "Let the team continue" to keep going.');
      expect(note.parts).toEqual([{ type: 'text', text: textOf(note), handBack: 'relay' }]);
      expect(handBackNote(conv.messages)).toBe(note);
      for (const from of ['live', 'stored'] as const) {
        expect(summary(conv, from)).toMatchObject({ handedBack: true, handBackReason: 'relay', running: false, lastStatus: 'done' });
        expect(needsOf(summary(conv, from))).toBe('handback');
      }
      // Kept with its reason: read again from the database, the note still hands the chat back.
      expect(new Store(db).get(conv.id)!.messages.at(-1)!.parts[0]).toMatchObject({ handBack: 'relay' });
      // Told once, as a need: not "Alice finished replying". Relay's words, no agent's.
      const told = alerts.next(store.list((id) => orchestrator.isRunning(id)));
      expect(told.map((a) => [a.conv.id, a.kind])).toEqual([[conv.id, 'handback']]);
      expect(alertDetail(conv, 'handback')).toEqual({ text: textOf(note), handBack: 'relay' });
      expect(alerts.next(store.list((id) => orchestrator.isRunning(id)))).toEqual([]);

      // Let the team continue: Bob takes the floor, and the chat no longer waits for the user.
      fake.reply = () => 'Done.';
      await orchestrator.send(conv.id, '');
      await finish(conv.id);
      expect(textOf(agentMessages(conv).at(-1)!)).toBe('Done.');
      for (const from of ['live', 'stored'] as const) {
        expect(summary(conv, from).handedBack).toBeUndefined();
        expect(needsOf(summary(conv, from))).toBeUndefined();
      }
      expect(alerts.next(store.list((id) => orchestrator.isRunning(id))).map((a) => a.kind)).toEqual(['done']);
    }));

  it("is ended by the user's message too, and a later note of Relay's (a stop) leaves it waiting", () =>
    withLang('en', async () => {
      const conv = conversation({ mode: 'relay', permission: 'read-only', maxHops: 1 });
      fake.reply = (name) => (name === 'Alice' ? '@Bob over to you.' : undefined);
      await orchestrator.send(conv.id, 'question');
      await finish(conv.id);
      orchestrator.systemNote(conv, 'A note of Relay’s that says nothing of the team.');
      expect(summary(conv, 'stored').handedBack).toBe(true);
      expect(summary(conv).handedBack).toBe(true);

      fake.reply = () => 'Answered.';
      await orchestrator.send(conv.id, '@Alice something else');
      await finish(conv.id);
      expect(handedBack(conv.messages)).toBe(false);
      expect(summary(conv, 'stored').handedBack).toBeUndefined();
    }));

  it("in a project, a chat handed back waits for the user: a member's message by name does not start it, the user's own from the board does", () =>
    withLang('en', async () => {
      store.createGroup({ id: 'g', name: 'Launch' });
      store.setTaskGroup('g', true, 'Ship v2');
      const writer = conversation({ mode: 'relay', permission: 'read-only' });
      const api = conversation({ mode: 'relay', permission: 'read-only', maxHops: 1 });
      for (const [conv, title] of [
        [writer, 'Writer'],
        [api, 'API'],
      ] as const) {
        conv.title = title;
        store.saveMeta(conv);
        store.moveToGroup(conv.id, 'g');
      }

      // API's team runs out of handoffs: handed back.
      fake.reply = (name) => (name === 'Alice' ? '@Bob over to you.' : undefined);
      await orchestrator.send(api.id, 'build the API');
      await finish(api.id);
      expect(handedBack(api.messages)).toBe(true);

      // Writer's member sends API a message by name: API's team would start a turn for it by itself, but waits.
      fake.reply = (name) => (name === 'Alice' ? 'Ready.\n\n<task-message to="API">The schema is ready.</task-message>' : undefined);
      await orchestrator.send(writer.id, '@Alice tell API');
      await finish(writer.id);
      await finish(api.id);
      expect(api.messages.filter((m) => m.taskWake)).toEqual([]);
      expect(store.taskWaiting('g')).toEqual({ [api.id]: 1 });
      expect(orchestrator.wakeThread(api.id)).toBe(false);
      expect(summary(api).handedBack).toBe(true);

      // The user's own message to it from the board is their say: it starts the team.
      store.addTaskMessage('g', { to: { threadId: api.id, title: 'API' }, text: 'Go on, the schema is in.' });
      fake.reply = () => 'On it.';
      expect(orchestrator.wakeThread(api.id)).toBe(true);
      await finish(api.id);
      expect(api.messages.find((m) => m.taskWake)!.taskWake).toEqual({ byUser: true });
      expect(handedBack(api.messages)).toBe(false);
      expect(summary(api).handedBack).toBeUndefined();
    }));
});
